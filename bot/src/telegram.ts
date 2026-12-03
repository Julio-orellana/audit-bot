/**
 * Lo mínimo de la API de bots de Telegram que usa el Worker: los tipos del update
 * que se leen, el envío de mensajes y la partición de textos largos (003-T14).
 */
import type { Env } from "./env";

export interface Chat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
}

export interface Mensaje {
  message_id: number;
  chat: Chat;
  text?: string;
}

export interface Update {
  update_id: number;
  message?: Mensaje;
}

/** Límite de Telegram para un mensaje de texto (recibido o enviado), en unidades UTF-16 (lo que mide `String.length`). */
export const LIMITE_MENSAJE = 4096;

const TIPOS_DE_CHAT: ReadonlySet<string> = new Set(["private", "group", "supergroup", "channel"]);

/**
 * Valida la forma mínima de un update sin confiar en el resto del cuerpo. Un mensaje tiene
 * que cumplir entero el tipo `Mensaje`: su `message_id`, un chat con id y un tipo de los
 * que existen, y, si trae texto, de no más de lo que Telegram deja escribir (A2-14).
 */
export function esUpdate(valor: unknown): valor is Update {
  if (typeof valor !== "object" || valor === null) return false;
  const u = valor as Record<string, unknown>;
  if (!Number.isSafeInteger(u.update_id)) return false;
  if (u.message === undefined) return true;
  if (typeof u.message !== "object" || u.message === null) return false;
  const m = u.message as Record<string, unknown>;
  if (!Number.isSafeInteger(m.message_id)) return false;
  if (typeof m.chat !== "object" || m.chat === null) return false;
  const c = m.chat as Record<string, unknown>;
  return Number.isSafeInteger(c.id) && typeof c.type === "string" && TIPOS_DE_CHAT.has(c.type) &&
    (m.text === undefined || (typeof m.text === "string" && m.text.length <= LIMITE_MENSAJE));
}


/** Dónde se puede cortar: espacio, tabulador o salto de línea. El espacio duro (U+00A0) no. */
const ES_CORTE = /[ \t\r\n]/;

function esSurrogateAlto(codigo: number): boolean {
  return codigo >= 0xd800 && codigo <= 0xdbff;
}

/**
 * Parte un texto en trozos de hasta `limite` caracteres sin cortar palabras ni cifras.
 * Prefiere cortar en un párrafo, después en un salto de línea y si no en un espacio.
 * Solo si una «palabra» sola pasa el límite se corta dentro de ella (sin partir un emoji).
 * Los espacios del corte se descartan y nunca sale un trozo vacío.
 */
export function partirMensaje(texto: string, limite = LIMITE_MENSAJE): string[] {
  if (!Number.isInteger(limite) || limite < 2) throw new RangeError("limite");
  const trozos: string[] = [];
  let resto = texto.trim();
  while (resto.length > limite) {
    let corte = -1;
    // Si justo después de la ventana hay un corte, la ventana entera cabe.
    if (ES_CORTE.test(resto[limite])) corte = limite;
    if (corte < 0) {
      const ventana = resto.slice(0, limite);
      const parrafo = ventana.lastIndexOf("\n\n");
      const linea = ventana.lastIndexOf("\n");
      let espacio = -1;
      for (let i = ventana.length - 1; i > 0; i--) {
        if (ES_CORTE.test(ventana[i])) { espacio = i; break; }
      }
      // Un párrafo o una línea solo se prefieren si no dejan el trozo demasiado corto.
      const minimo = Math.floor(limite / 2);
      if (parrafo >= minimo) corte = parrafo;
      else if (linea >= minimo) corte = linea;
      else if (espacio > 0) corte = espacio;
    }
    if (corte <= 0) {
      corte = limite;
      if (esSurrogateAlto(resto.charCodeAt(corte - 1))) corte -= 1;
    }
    const trozo = resto.slice(0, corte).trimEnd();
    if (trozo) trozos.push(trozo);
    resto = resto.slice(corte).trimStart();
  }
  if (resto) trozos.push(resto);
  return trozos;
}

export type ResultadoEnvio = { ok: true } | { ok: false; http?: number; sinTiempo?: true };

/** Lo más que espera un `sendMessage`. */
export const TIEMPO_ENVIO_MS = 10_000;

/** Hasta cuándo se puede seguir enviando: un instante absoluto, en ms del `reloj`. */
export interface Plazo {
  vence: number;
  reloj?: () => number;
}

/**
 * Envía un texto plano (sin parse_mode) y lo parte si pasa de 4096 caracteres.
 *
 * Con `plazo`, cada trozo espera como mucho el tiempo que QUEDA hasta `vence` (y nunca más
 * de 10 s): Cloudflare corta `waitUntil` a los 30 s, así que un trozo al final del plazo no
 * recibe 10 s nuevos (A2-11). Sin tiempo, el trozo no se envía.
 */
export async function enviarMensaje(env: Env, chatId: number, texto: string, plazo?: Plazo): Promise<ResultadoEnvio> {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const reloj = plazo?.reloj ?? Date.now;
  for (const trozo of partirMensaje(texto)) {
    const tiempo = plazo === undefined ? TIEMPO_ENVIO_MS : Math.min(TIEMPO_ENVIO_MS, Math.floor(plazo.vence - reloj()));
    if (tiempo <= 0) return { ok: false, sinTiempo: true };
    let respuesta: Response;
    try {
      respuesta = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: trozo, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(tiempo),
      });
    } catch {
      // El mensaje del error puede traer la URL, y la URL lleva el token: no se propaga.
      return { ok: false };
    }
    // Se consume el cuerpo para liberar la conexión.
    await respuesta.body?.cancel();
    if (!respuesta.ok) return { ok: false, http: respuesta.status };
  }
  return { ok: true };
}

const TIEMPO_ACCION_MS = 3_000;
/** Telegram borra «escribiendo…» a los 5 s: se vuelve a mandar antes. */
export const CADA_ESCRIBIENDO_MS = 4_000;

/**
 * `sendChatAction: typing` (003 plan §2, paso 6): el dueño ve «escribiendo…» mientras
 * se consulta. Es solo cortesía: si falla no se registra, y nunca lanza.
 */
async function enviarEscribiendo(env: Env, chatId: number, parar: AbortSignal): Promise<void> {
  try {
    const respuesta = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendChatAction`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
      signal: AbortSignal.any([parar, AbortSignal.timeout(TIEMPO_ACCION_MS)]),
    });
    await respuesta.body?.cancel();
  } catch {
    // El mensaje del error puede traer la URL con el token: no se propaga.
  }
}

/**
 * Muestra «escribiendo…» desde ya y lo repite cada 4 s hasta que se llame a la función que
 * devuelve. Nadie espera estas peticiones: un fallo o una demora no frena la respuesta. Al
 * parar se corta la que esté en camino, para que «escribiendo…» no aparezca tras la respuesta.
 */
export function mostrarEscribiendo(env: Env, chatId: number): () => void {
  const control = new AbortController();
  const enviar = () => void enviarEscribiendo(env, chatId, control.signal);
  enviar();
  const repeticion = setInterval(enviar, CADA_ESCRIBIENDO_MS);
  return () => {
    clearInterval(repeticion);
    control.abort();
  };
}
