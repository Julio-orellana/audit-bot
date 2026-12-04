/**
 * Lo mínimo de la API de bots de Telegram que usa el Worker: los tipos del update
 * que se leen, el envío de mensajes y la partición de textos largos (003-T14).
 */
import type { Env } from "./env";
import { registrar } from "./registro";

export interface Chat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
}

/** Una nota de voz (`voice`) o un archivo de audio (`audio`): de los dos se lee lo mismo. */
export interface AudioRecibido {
  file_id: string;
  /** Segundos, según quien lo envió. */
  duration: number;
  /** Bytes, según Telegram. Puede faltar. */
  file_size?: number;
}

export interface Mensaje {
  message_id: number;
  chat: Chat;
  text?: string;
  voice?: AudioRecibido;
  audio?: AudioRecibido;
}

/** El dueño tocó un botón de un mensaje del bot. */
export interface Boton {
  id: string;
  data: string;
  /** El mensaje que lleva el botón. */
  message: Pick<Mensaje, "message_id" | "chat">;
}

export interface Update {
  update_id: number;
  message?: Mensaje;
  callback_query?: Boton;
}

/** Límite de Telegram para un mensaje de texto (recibido o enviado), en unidades UTF-16 (lo que mide `String.length`). */
export const LIMITE_MENSAJE = 4096;

const TIPOS_DE_CHAT: ReadonlySet<string> = new Set(["private", "group", "supergroup", "channel"]);

function esMensaje(valor: unknown): valor is Mensaje {
  if (typeof valor !== "object" || valor === null) return false;
  const m = valor as Record<string, unknown>;
  if (!Number.isSafeInteger(m.message_id)) return false;
  if (typeof m.chat !== "object" || m.chat === null) return false;
  const c = m.chat as Record<string, unknown>;
  return Number.isSafeInteger(c.id) && typeof c.type === "string" && TIPOS_DE_CHAT.has(c.type) &&
    (m.text === undefined || (typeof m.text === "string" && m.text.length <= LIMITE_MENSAJE)) &&
    [m.voice, m.audio].every((a) => a === undefined || esAudio(a));
}

function esAudio(valor: unknown): valor is AudioRecibido {
  if (typeof valor !== "object" || valor === null) return false;
  const a = valor as Record<string, unknown>;
  return typeof a.file_id === "string" && typeof a.duration === "number" && a.duration >= 0 &&
    (a.file_size === undefined || (typeof a.file_size === "number" && a.file_size >= 0));
}

function esBoton(valor: unknown): valor is Boton {
  if (typeof valor !== "object" || valor === null) return false;
  const b = valor as Record<string, unknown>;
  return typeof b.id === "string" && typeof b.data === "string" && esMensaje(b.message);
}

/**
 * Valida la forma mínima de un update sin confiar en el resto del cuerpo. Un mensaje tiene
 * que cumplir entero el tipo `Mensaje`: su `message_id`, un chat con id y un tipo de los
 * que existen, y, si trae texto, de no más de lo que Telegram deja escribir (A2-14).
 */
export function esUpdate(valor: unknown): valor is Update {
  if (typeof valor !== "object" || valor === null) return false;
  const u = valor as Record<string, unknown>;
  return Number.isSafeInteger(u.update_id) &&
    (u.message === undefined || esMensaje(u.message)) &&
    (u.callback_query === undefined || esBoton(u.callback_query));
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

/**
 * Cómo le fue a un envío. `ok` es verdadero SOLO si Telegram lo confirmó: HTTP 2xx y un JSON con
 * `ok: true` (auditoría A4b-14; `reporte/aviso_pedido.py` exige lo mismo desde A4a-06).
 *
 * Cuando no consta, hay tres casos:
 *   - `sinTiempo`: no se intentó, porque ya no quedaba plazo;
 *   - `rechazado`: Telegram contestó que NO lo entregó (HTTP 4xx, o un JSON con `ok: false`);
 *   - ninguno de los dos: no se sabe. La petición salió y la respuesta se perdió, llegó cortada o
 *     no era la de Telegram. El mensaje pudo llegar.
 * `http` es el código de la respuesta, si la hubo. `parcial`: el texto iba en varios mensajes y
 * alguno anterior sí se entregó.
 */
export type ResultadoEnvio = { ok: true } | { ok: false; http?: number; sinTiempo?: true; rechazado?: true; parcial?: true };

/**
 * Regla del proyecto (`spec/constitution/mission.md`): ningún texto que vea el usuario lleva
 * comillas angulares (U+00AB y U+00BB); se usan comillas rectas. Los textos fijos ya no las
 * traen. Esta es la última protección, para lo que no escribe este código: un motivo o un
 * nombre escrito en Audit App, o lo que redacte el modelo.
 */
export function comillasRectas(texto: string): string {
  return texto.replace(/[\u00ab\u00bb]/g, '"');
}

/** Lo más que espera un `sendMessage`. */
export const TIEMPO_ENVIO_MS = 10_000;
/** Bytes que se leen de la respuesta de Telegram: su JSON de un mensaje enviado es mucho más corto. */
export const MAX_RESPUESTA_BYTES = 64 * 1024;

/** Los bytes de un cuerpo, o `null` si no hay cuerpo o pasa de `maximo`: se cuentan al leerlos. Lanza si se corta. */
export async function leerBytes(cuerpo: ReadableStream<Uint8Array> | null, maximo: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (cuerpo === null) return null;
  const lector = cuerpo.getReader();
  const trozos: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximo) {
      await lector.cancel().catch(() => undefined);
      return null;
    }
    trozos.push(value);
  }
  const bytes = new Uint8Array(total);
  let lugar = 0;
  for (const trozo of trozos) {
    bytes.set(trozo, lugar);
    lugar += trozo.byteLength;
  }
  return bytes;
}

/**
 * El `ok` del JSON de la respuesta: `true`, `false`, o `undefined` si no se pudo leer (vacía,
 * cortada, demasiado larga o sin un `ok` booleano). Nunca lanza, y no devuelve nada más del
 * cuerpo: la descripción de un error de Telegram no sale de aquí.
 */
async function okDeLaRespuesta(respuesta: Response): Promise<boolean | undefined> {
  try {
    const bytes = await leerBytes(respuesta.body, MAX_RESPUESTA_BYTES);
    if (bytes === null) return undefined;
    const datos = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    const ok = typeof datos === "object" && datos !== null ? (datos as { ok?: unknown }).ok : undefined;
    return typeof ok === "boolean" ? ok : undefined;
  } catch {
    return undefined;
  }
}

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
 *
 * Un trozo consta como enviado solo con HTTP 2xx y `ok: true` en el JSON (A4b-14). Un 200 con
 * `ok: false`, con otro cuerpo o sin cuerpo no es una entrega.
 *
 * Aquí se cambian las comillas angulares que pudiera traer el texto (`comillasRectas`). El bot
 * solo escribe por otro lado en `enviarArchivo`, que hace lo mismo.
 *
 * `extra` son otros campos de `sendMessage` (botones, formato), para textos que caben en un mensaje.
 */
export async function enviarMensaje(
  env: Env, chatId: number, texto: string, plazo?: Plazo, extra: Record<string, unknown> = {},
): Promise<ResultadoEnvio> {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const reloj = plazo?.reloj ?? Date.now;
  for (const [i, trozo] of partirMensaje(comillasRectas(texto)).entries()) {
    const parcial = i > 0 && { parcial: true as const };
    const tiempo = plazo === undefined ? TIEMPO_ENVIO_MS : Math.min(TIEMPO_ENVIO_MS, Math.floor(plazo.vence - reloj()));
    if (tiempo <= 0) return { ok: false, sinTiempo: true, ...parcial };
    let respuesta: Response;
    try {
      respuesta = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: trozo, link_preview_options: { is_disabled: true }, ...extra }),
        signal: AbortSignal.timeout(tiempo),
      });
    } catch {
      // El mensaje del error puede traer la URL, y la URL lleva el token: no se propaga.
      return { ok: false, ...parcial };
    }
    // Leer el cuerpo, con tope, también libera la conexión.
    const ok = await okDeLaRespuesta(respuesta);
    if (respuesta.ok && ok === true) continue;
    const rechazado = ok === false || (respuesta.status >= 400 && respuesta.status < 500);
    return { ok: false, http: respuesta.status, ...(rechazado && { rechazado: true as const }), ...parcial };
  }
  return { ok: true };
}

/** Lo más que espera cada paso de bajar un archivo o de contestar un botón. */
const TIEMPO_METODO_MS = 8_000;

const senalHasta = (plazo: Plazo) =>
  AbortSignal.timeout(Math.max(0, Math.min(TIEMPO_METODO_MS, Math.floor(plazo.vence - (plazo.reloj ?? Date.now)()))));

/**
 * Los demás métodos de Telegram. Un `FormData` lleva un archivo. Nunca lanza: `null` si falló.
 * No sigue redirecciones (A5-02): una respuesta 3xx no es de la API y cuenta como falla.
 */
async function llamar(env: Env, metodo: string, cuerpo: unknown, plazo: Plazo): Promise<unknown> {
  try {
    const respuesta = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${metodo}`, {
      method: "POST",
      ...(cuerpo instanceof FormData ? { body: cuerpo } : { headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) }),
      redirect: "manual",
      signal: senalHasta(plazo),
    });
    const bytes = await leerBytes(respuesta.body, MAX_RESPUESTA_BYTES);
    return respuesta.ok && bytes !== null ? (JSON.parse(new TextDecoder().decode(bytes)) as { result?: unknown }).result ?? null : null;
  } catch {
    // El mensaje del error puede traer la URL con el token: no se propaga.
    return null;
  }
}

/**
 * Las rutas de archivo que se descargan (A5-02): hasta tres carpetas y un nombre con una sola
 * extensión, como `voice/file_12.oga`. Sin `..`, barras al principio, `%`, `?` ni `#`: la ruta va
 * en la dirección de la descarga, después del token.
 */
const RUTA_DE_ARCHIVO = /^(?:[A-Za-z0-9_-]{1,64}\/){0,3}[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9]{1,8}$/;

/** ¿Un tamaño declarado pasa de `maximo`? Uno que falta o no es un número no dice nada: decide el siguiente control. */
const pasaDe = (declarado: unknown, maximo: number) => typeof declarado === "number" && !(declarado <= maximo);

/**
 * Descarga un archivo del chat, de `maximo` bytes o menos. Nunca lanza: `null` si no se pudo.
 *
 * El cuerpo solo se pide y se lee si todo lo anterior pasa (A5-01 y A5-02), en este orden:
 *   1. `declarado`, el tamaño que trae el update, no pasa de `maximo`: si pasa, ni se llama a `getFile`;
 *   2. la ruta de `getFile` es de las admitidas y `admite(ruta)` acepta su extensión;
 *   3. el tamaño que informa `getFile` no pasa de `maximo`;
 *   4. la descarga contesta 2xx sin redirección, y su `Content-Length`, si viene, no pasa de `maximo`.
 * Al leer se cuentan los bytes de verdad, por si los tamaños faltan o mienten.
 */
export async function bajarArchivo(
  env: Env, archivo: { file_id: string; file_size?: number }, maximo: number, plazo: Plazo, admite: (ruta: string) => boolean,
): Promise<{ ruta: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  if (pasaDe(archivo.file_size, maximo)) return null;
  const datos = (await llamar(env, "getFile", { file_id: archivo.file_id }, plazo)) as { file_path?: unknown; file_size?: unknown } | null;
  const ruta = datos?.file_path;
  if (typeof ruta !== "string" || !RUTA_DE_ARCHIVO.test(ruta) || !admite(ruta)) return null;
  if (pasaDe(datos?.file_size, maximo)) return null;
  try {
    const respuesta = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${ruta}`, {
      redirect: "manual", signal: senalHasta(plazo),
    });
    const largo = respuesta.headers.get("content-length");
    if (!respuesta.ok || (largo !== null && !(/^\d{1,15}$/.test(largo) && Number(largo) <= maximo))) {
      // Sin leerlo: se suelta la conexión.
      await respuesta.body?.cancel().catch(() => undefined);
      return null;
    }
    const bytes = await leerBytes(respuesta.body, maximo);
    return bytes === null ? null : { ruta, bytes };
  } catch {
    return null;
  }
}

/** Un archivo con un texto corto. `false` si Telegram no confirmó que lo entregó. Nunca lanza. */
export async function enviarArchivo(
  env: Env, chatId: number, nombre: string, contenido: string, texto: string, plazo: Plazo, tipo = "application/json",
): Promise<boolean> {
  const cuerpo = new FormData();
  cuerpo.append("chat_id", String(chatId));
  cuerpo.append("caption", comillasRectas(texto));
  cuerpo.append("document", new Blob([contenido], { type: tipo }), nombre);
  return await llamar(env, "sendDocument", cuerpo, plazo) !== null;
}

/** Una fila de botones por cada lista. */
export type Filas = readonly (readonly { text: string; callback_data: string }[])[];

/** Contesta el toque de un botón, con un aviso opcional. Con `filas`, cambia los botones de su mensaje. Nunca lanza. */
export async function contestarBoton(env: Env, boton: Boton, plazo: Plazo, aviso?: string, filas?: Filas): Promise<void> {
  const { message_id, chat } = boton.message;
  await Promise.all([
    llamar(env, "answerCallbackQuery", { callback_query_id: boton.id, ...(aviso !== undefined && { text: aviso }) }, plazo),
    filas && llamar(env, "editMessageReplyMarkup", { chat_id: chat.id, message_id, reply_markup: { inline_keyboard: filas } }, plazo),
  ]);
}

/** Contesta el toque y le quita los botones a su mensaje. Nunca lanza. */
export const cerrarBotones = (env: Env, boton: Boton, plazo: Plazo, aviso?: string) => contestarBoton(env, boton, plazo, aviso, []);

/** Lo más que dura una petición de `sendChatAction`, aunque ya nadie la espere. */
const TIEMPO_ACCION_MS = 3_000;
/** Lo más que la consulta espera al primer «escribiendo…». */
export const TOPE_PRIMER_ESCRIBIENDO_MS = 800;
/** Telegram borra «escribiendo…» a los 5 s: se vuelve a mandar antes. */
export const CADA_ESCRIBIENDO_MS = 4_000;

/** Cómo le fue a `sendChatAction`. `tope`: no contestó en `TOPE_PRIMER_ESCRIBIENDO_MS`. */
export type EstadoEscribiendo = "ok" | `http_${number}` | "error" | "tope";

/** `sendChatAction: typing`. Nunca lanza: devuelve cómo le fue. `corte` la cancela antes de su plazo. */
async function enviarEscribiendo(env: Env, chatId: number, corte: AbortSignal): Promise<EstadoEscribiendo> {
  try {
    const respuesta = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendChatAction`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" }),
      signal: AbortSignal.any([corte, AbortSignal.timeout(TIEMPO_ACCION_MS)]),
    });
    // Un fallo al soltar el cuerpo no cambia lo que Telegram ya contestó.
    await respuesta.body?.cancel().catch(() => undefined);
    return respuesta.ok ? "ok" : `http_${respuesta.status}`;
  } catch {
    // El mensaje del error puede traer la URL con el token: no se propaga.
    return "error";
  }
}

/**
 * La línea del primer «escribiendo…», para verla con `wrangler tail`. Sin texto: el hash del
 * chat, los milisegundos y un estado de los de `EstadoEscribiendo`. Sale por `registrar()`.
 */
function registrarEscribiendo(chat: string, ms: number, estado: EstadoEscribiendo): void {
  registrar({ evento: "escribiendo", chat, escribiendo_ms: ms, escribiendo_estado: estado });
}

/**
 * Muestra «escribiendo…» (003 plan §2, paso 6) y lo repite cada 4 s hasta que se llame a la
 * función que devuelve.
 *
 * El primer envío SE ESPERA, como mucho `TOPE_PRIMER_ESCRIBIENDO_MS`, y queda en el registro.
 * Los siguientes no se esperan. Con `ctx`, todos van a `waitUntil` para que el Worker no los
 * corte. Es cortesía: nunca lanza.
 *
 * Al parar (auditoría A4b-15) se detiene la repetición y se CANCELAN las peticiones que sigan en
 * vuelo: la respuesta ya va a salir, y un «escribiendo…» que Telegram procesara después la
 * taparía hasta 5 s. Lo que Telegram ya recibió queda fuera del control del Worker. Si algo falla
 * aquí adentro, también se detiene todo antes de devolver el control.
 *
 * `chat` es el hash del chat (`hashChat`), solo para el registro.
 */
export async function mostrarEscribiendo(
  env: Env, chatId: number, chat: string, ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<() => void> {
  const corte = new AbortController();
  let repeticion: ReturnType<typeof setInterval> | undefined;
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const parar = () => {
    clearInterval(repeticion);
    clearTimeout(temporizador);
    corte.abort();
  };
  try {
    const enviar = () => {
      const envio = enviarEscribiendo(env, chatId, corte.signal);
      ctx?.waitUntil(envio);
      return envio;
    };
    const inicio = Date.now();
    const primero = enviar();
    repeticion = setInterval(() => void enviar(), CADA_ESCRIBIENDO_MS);
    const tope = new Promise<"tope">((resolver) => {
      temporizador = setTimeout(() => resolver("tope"), TOPE_PRIMER_ESCRIBIENDO_MS);
    });
    const estado = await Promise.race([primero, tope]);
    clearTimeout(temporizador);
    registrarEscribiendo(chat, Date.now() - inicio, estado);
  } catch {
    // Ni `waitUntil` ni el registro pueden dejar un temporizador vivo.
    parar();
  }
  return parar;
}
