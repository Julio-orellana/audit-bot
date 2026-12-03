/**
 * El pedido de un PDF (005 T8): topes, firma y disparo de `pdf-a-pedido.yml`. Lo llama
 * `index.ts` cuando la conversación terminó con un `pedir_pdf` válido, una vez por mensaje.
 *
 * Claves de KV (namespace ESTADO), con el hash del chat, nunca su id:
 *   pdf:<AAAA-MM-DD>:<hash chat>:<update_id>   un PDF pedido   TTL 2 días
 *   pdf_en_curso:<hash chat>                   hay uno en preparación   TTL 5 minutos
 *                                              (guarda qué PDF es y a qué hora se pidió, para `estadoDelPdf`)
 *
 * Las dos se escriben ANTES de llamar a GitHub y se borran si el disparo falla: solo cuentan
 * los pedidos que salieron. KV no es atómico: dos pedidos simultáneos podrían pasar los dos
 * (el riesgo residual de A2-04).
 */
import { avisarAJulio, despachar, URL_DESPACHO_PDF } from "./despachar";
import type { Env } from "./env";
import { escribirEmitido, firmar, referencia, secretoDeFirma, type Entradas } from "./firma";
import { ahoraEnGuatemala, periodoCorto } from "./formato";
import type { Resultado } from "./herramientas/pedir_pdf";
import { preguntaPorSuPdf } from "./pedido_pdf";
import { claveUltima, leerUltima } from "./seguimiento";
import type { Plazo } from "./telegram";
import { confirmacionPdf, estadoPdf, TEXTOS } from "./textos";
import { momentoGuatemala } from "./topes";

export const MAX_POR_CHAT = 3;
export const MAX_ENTRE_TODOS = 10;
/** El flujo tarda uno o dos minutos; si algo falla allá, el chat no queda bloqueado más que esto. `estadoPdf` lo dice. */
export const TTL_EN_CURSO_S = 5 * 60;
const TTL_PEDIDO_S = 2 * 86_400;

export const ESPERA_REINTENTO_PDF_MS = 1_000;
export const TIEMPO_DESPACHO_PDF_MS = 5_000;
/** Lo que se aparta del plazo de entrega para avisarle a Julio y contestarle al dueño. */
const RESERVA_AVISO_MS = 4_000;
const RESERVA_RESPUESTA_MS = 2_000;

export const AVISO_PDF =
  "No pude pedirle a GitHub un PDF a pedido. Revise GITHUB_DISPATCH_TOKEN y PDF_FIRMA_SECRETO del Worker " +
  "y la pestaña Actions del repositorio.";

export const claveEnCurso = (chat: string) => `pdf_en_curso:${chat}`;
const prefijoDelDia = (dia: string) => `pdf:${dia}:`;
export const clavePedido = (dia: string, chat: string, id: string) => `${prefijoDelDia(dia)}${chat}:${id}`;

/** Lo que acepta el primer paso del flujo: si algo no pasa, termina sin avisarle a nadie. */
const ID = "[1-9][0-9]{0,17}";
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const FORMA: Record<keyof Entradas, RegExp> = {
  productos: new RegExp(`^(?:${ID}(?:,${ID}){0,4})?$`),
  categorias: new RegExp(`^(?:${ID}(?:,${ID}){0,2})?$`),
  desde: FECHA,
  hasta: FECHA,
  emitido: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
  destino_ref: /^[A-Za-z0-9_-]{22}$/,
};

/** Las entradas del flujo, firmadas. `null` si alguna no tiene la forma que acepta. */
async function entradasFirmadas(secreto: string, chatId: number, pedido: Resultado, ahora: Date) {
  const entradas: Entradas = {
    categorias: pedido.categoria_ids.join(","),
    desde: pedido.periodo_resuelto.desde,
    destino_ref: await referencia(secreto, chatId),
    emitido: escribirEmitido(ahora),
    hasta: pedido.periodo_resuelto.hasta,
    productos: pedido.productos.map((p) => p.producto_id).join(","),
  };
  const valida = Object.entries(FORMA).every(([clave, forma]) => forma.test(entradas[clave as keyof Entradas]));
  return valida ? { ...entradas, firma: await firmar(secreto, entradas) } : null;
}

/** ¿Algún tope impide pedirlo? Lee todo lo del día con un solo `list`. */
async function topeAlcanzado(env: Env, chat: string, dia: string): Promise<Respuesta | null> {
  const [{ keys }, enCurso] = await Promise.all([
    // Nunca hay más de unas decenas de claves: cabe en la primera página.
    env.ESTADO.list({ prefix: prefijoDelDia(dia) }),
    env.ESTADO.get(claveEnCurso(chat)),
  ]);
  const delChat = keys.filter((k) => k.name.startsWith(`${prefijoDelDia(dia)}${chat}:`)).length;
  if (delChat >= MAX_POR_CHAT) return { texto: TEXTOS.pdfTopeChat, funcion: "pdf_tope_chat" };
  if (keys.length >= MAX_ENTRE_TODOS) return { texto: TEXTOS.pdfTopeTodos, funcion: "pdf_tope_todos" };
  return enCurso === null ? null : { texto: TEXTOS.pdfEnCurso, funcion: "pdf_en_curso" };
}

/** Lo que se guarda del PDF en preparación: los nombres del catálogo y las fechas, nunca texto del chat. */
interface EnCurso {
  /** Cuándo se pidió, en milisegundos. */
  en: number;
  nombres: string[];
  desde: string;
  hasta: string;
}

/** `null`: no es de este formato (la versión anterior guardaba solo «1»). */
function leerEnCurso(crudo: string): EnCurso | null {
  try {
    const { en, nombres, desde, hasta } = JSON.parse(crudo) as Partial<EnCurso>;
    const bien = Number.isFinite(en) && Array.isArray(nombres) && nombres.every((n) => typeof n === "string")
      && FECHA.test(String(desde)) && FECHA.test(String(hasta));
    return bien ? { en: en!, nombres, desde: desde!, hasta: hasta! } : null;
  } catch {
    return null;
  }
}

/**
 * «¿Ya está mi pdf?»: el texto fijo con el estado, sin modelo. `null` si el mensaje no pregunta
 * por un PDF ya pedido. No pide nada ni toca los topes de PDF.
 */
export async function estadoDelPdf(env: Env, chat: string, mensaje: string, ahora: Date): Promise<Respuesta | null> {
  const pregunta = preguntaPorSuPdf(mensaje);
  if (pregunta === null) return null;
  const crudo = await env.ESTADO.get(claveEnCurso(chat));
  if (crudo === null) return pregunta === "siempre" ? { texto: TEXTOS.pdfNinguno, funcion: "pdf_estado" } : null;
  const pdf = leerEnCurso(crudo);
  const periodo = periodoCorto(pdf, ahoraEnGuatemala(ahora).dia);
  if (pdf === null || periodo === null) return { texto: TEXTOS.pdfEnCurso, funcion: "pdf_estado" };
  const hora = ahoraEnGuatemala(new Date(pdf.en)).texto.split(", ").at(-1)!;
  return { texto: estadoPdf(hora, pdf.nombres, periodo, pdf.desde !== pdf.hasta), funcion: "pdf_estado" };
}

interface Respuesta {
  texto: string;
  /** Para el registro: `pedir_pdf` si se pidió; si no, por qué no. */
  funcion: string;
}

export interface SolicitudPdf {
  chatId: number;
  /** El hash del chat, para las claves de KV. */
  chat: string;
  /** El update_id: un mismo mensaje no cuenta dos veces. */
  id: string;
  pedido: Resultado;
  ahora: Date;
  /** El plazo de entrega de la respuesta: aquí se aparta tiempo para el aviso y el envío. */
  plazo: Plazo;
  esperar?: (ms: number) => Promise<void>;
}

/** Pide el PDF y devuelve lo que se le contesta al dueño. Solo lanza si KV falla antes de pedirlo. */
export async function pedirPdf(env: Env, solicitud: SolicitudPdf): Promise<Respuesta> {
  const { chatId, chat, id, pedido, ahora, plazo } = solicitud;
  const { dia } = momentoGuatemala(ahora);
  const tope = await topeAlcanzado(env, chat, dia);
  if (tope !== null) return tope;

  const nombres = [...pedido.productos.map((p) => p.producto), ...pedido.categorias];
  const { desde, hasta } = pedido.periodo_resuelto;
  const enCurso = JSON.stringify({ en: ahora.getTime(), nombres, desde, hasta } satisfies EnCurso);
  const marcas = [clavePedido(dia, chat, id), claveEnCurso(chat)] as const;
  await Promise.all([
    env.ESTADO.put(marcas[0], "1", { expirationTtl: TTL_PEDIDO_S }),
    env.ESTADO.put(marcas[1], enCurso, { expirationTtl: TTL_EN_CURSO_S }),
  ]);

  const secreto = secretoDeFirma(env.PDF_FIRMA_SECRETO);
  // La primera vez se firma aquí para comprobar las entradas; cada intento se vuelve a firmar.
  const firmadas = () => entradasFirmadas(secreto!, chatId, pedido, new Date());
  const valido = secreto !== null && (await firmadas()) !== null;
  const aceptado = valido && await despachar(env, {
    url: URL_DESPACHO_PDF, evento: "despacho_pdf",
    cuerpo: async () => ({ ref: "main", inputs: await firmadas() }),
    esperaMs: ESPERA_REINTENTO_PDF_MS, tiempoMs: TIEMPO_DESPACHO_PDF_MS,
    plazo: { ...plazo, vence: plazo.vence - RESERVA_AVISO_MS },
    ...(solicitud.esperar ? { esperar: solicitud.esperar } : {}),
  });

  if (!aceptado) {
    const [avisado] = await Promise.all([
      avisarAJulio(env, AVISO_PDF, { ...plazo, vence: plazo.vence - RESERVA_RESPUESTA_MS }),
      // Si no se pueden borrar, vencen solas.
      ...marcas.map((clave) => env.ESTADO.delete(clave).catch(() => undefined)),
    ]);
    return { texto: avisado ? TEXTOS.pdfFalla : TEXTOS.pdfFallaSinAviso, funcion: "pdf_fallido" };
  }
  // Si era la respuesta a «¿de qué producto o categoría?», esa pregunta ya no está pendiente.
  try {
    if ((await leerUltima(env, chat, ahora)).some((c) => c.funcion === "pedir_pdf")) await env.ESTADO.delete(claveUltima(chat));
  } catch {
    // El PDF ya se pidió: si KV falla aquí, la pregunta pendiente vence sola.
  }
  const periodo = periodoCorto(pedido.periodo_resuelto, ahoraEnGuatemala(ahora).dia)!;
  return { texto: confirmacionPdf(nombres, periodo, desde !== hasta), funcion: "pedir_pdf" };
}
