/**
 * El pedido de un PDF (005 T8): topes, firma y disparo de `pdf-a-pedido.yml`. Lo llama
 * `index.ts` cuando la conversación terminó con un `pedir_pdf` válido, una vez por mensaje.
 *
 * Los pedidos se anotan en el objeto global (`estado.ts`, `anotarPdf`), con el hash del chat,
 * nunca su id. Revisar los tres topes y anotar es una sola operación: dos pedidos simultáneos
 * no pasan los dos. Se anota ANTES de llamar a GitHub y se suelta, solo ese, si GitHub lo rechaza.
 * Si no se sabe si salió, sigue contando y no se repite (A4b-07 a 09). Del mismo registro sale la respuesta a «¿ya está mi PDF?».
 */
import { avisarAJulio, despachar, URL_DESPACHO_PDF } from "./despachar";
import type { Env } from "./env";
import { aTiempo, conVencimiento, estadoGlobal, type PdfPedido, type TopePdf } from "./estado";
import { escribirEmitido, firmar, identidadDelPedido, referencia, secretoDeFirma, type Entradas } from "./firma";
import { ahoraEnGuatemala, periodoCorto } from "./formato";
import type { Resultado } from "./herramientas/pedir_pdf";
import { preguntaPorSuPdf } from "./pedido_pdf";
import { claveUltima, leerUltima } from "./seguimiento";
import { registrar } from "./registro";
import type { Plazo } from "./telegram";
import { confirmacionPdf, estadoPdf, TEXTOS } from "./textos";
import { momentoGuatemala } from "./topes";

export const MAX_POR_CHAT = 3;
export const MAX_ENTRE_TODOS = 10;
/** El flujo tarda uno o dos minutos; si algo falla allá, el chat no queda bloqueado más que esto. `estadoPdf` lo dice. */
export const EN_CURSO_MS = 5 * 60_000;

export const ESPERA_REINTENTO_PDF_MS = 1_000;
export const TIEMPO_DESPACHO_PDF_MS = 5_000;
/** Lo que se aparta del plazo de entrega para avisarle a Julio y contestarle al dueño. */
const RESERVA_AVISO_MS = 4_000;
const RESERVA_RESPUESTA_MS = 2_000;

export const AVISO_PDF =
  "No pude pedirle a GitHub un PDF a pedido. Revise GITHUB_DISPATCH_TOKEN y PDF_FIRMA_SECRETO del Worker " +
  "y la pestaña Actions del repositorio.";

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
  pedido_id: /^[A-Za-z0-9_-]{22}$/,
};

/** Las entradas del flujo, firmadas. `null` si alguna no tiene la forma que acepta. `mensaje` es el update que lo pidió. */
async function entradasFirmadas(secreto: string, chatId: number, mensaje: number | string, pedido: Resultado, ahora: Date) {
  const entradas: Entradas = {
    categorias: pedido.categoria_ids.join(","),
    desde: pedido.periodo_resuelto.desde,
    destino_ref: await referencia(secreto, chatId),
    emitido: escribirEmitido(ahora),
    hasta: pedido.periodo_resuelto.hasta,
    pedido_id: await identidadDelPedido(secreto, chatId, mensaje),
    productos: pedido.productos.map((p) => p.producto_id).join(","),
  };
  const valida = Object.entries(FORMA).every(([clave, forma]) => forma.test(entradas[clave as keyof Entradas]));
  return valida ? { ...entradas, firma: await firmar(secreto, entradas) } : null;
}

const RESPUESTA_TOPE: Record<TopePdf, Respuesta> = {
  chat: { texto: TEXTOS.pdfTopeChat, funcion: "pdf_tope_chat" },
  todos: { texto: TEXTOS.pdfTopeTodos, funcion: "pdf_tope_todos" },
  en_curso: { texto: TEXTOS.pdfEnCurso, funcion: "pdf_en_curso" },
};

/**
 * «¿Ya está mi pdf?»: el texto fijo con el estado, sin modelo. `null` si el mensaje no pregunta
 * por un PDF ya pedido. No pide nada ni toca los topes de PDF.
 */
export async function estadoDelPdf(
  env: Env, chat: string, mensaje: string, ahora: Date, plazo?: Plazo,
): Promise<Respuesta | null> {
  const pregunta = preguntaPorSuPdf(mensaje);
  if (pregunta === null) return null;
  const pdf = await aTiempo<PdfPedido | null>(estadoGlobal(env).pdfEnCurso(chat, ahora.getTime(), EN_CURSO_MS), plazo);
  if (pdf === null) return pregunta === "siempre" ? { texto: TEXTOS.pdfNinguno, funcion: "pdf_estado" } : null;
  const periodo = periodoCorto(pdf, ahoraEnGuatemala(ahora).dia);
  if (periodo === null) return { texto: TEXTOS.pdfEnCurso, funcion: "pdf_estado" };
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
  /** El hash del chat. */
  chat: string;
  /** El del intento de contestar el mensaje: soltar este no suelta otro que sí salió. */
  id: string;
  /** El update que lo pidió, el mismo en todos sus intentos: de él sale `pedido_id` (A5-13). */
  mensaje: number | string;
  pedido: Resultado;
  ahora: Date;
  /** El plazo de entrega de la respuesta: aquí se aparta tiempo para el aviso y el envío. */
  plazo: Plazo;
  esperar?: (ms: number) => Promise<void>;
}

/** Pide el PDF y devuelve lo que se le contesta al dueño. Solo lanza si no se puede anotar el pedido. */
export async function pedirPdf(env: Env, solicitud: SolicitudPdf): Promise<Respuesta> {
  const { chatId, chat, id, mensaje, pedido, ahora, plazo } = solicitud;
  const nombres = [...pedido.productos.map((p) => p.producto), ...pedido.categorias];
  const { desde, hasta } = pedido.periodo_resuelto;
  // Lo que se espere aquí deja tiempo para el aviso y la respuesta.
  const plazoEstado = { ...plazo, vence: plazo.vence - RESERVA_AVISO_MS };
  const global = estadoGlobal(env);
  const tope = await conVencimiento<TopePdf | null>((vence) => global.anotarPdf(
    { id, chat, dia: momentoGuatemala(ahora).dia, en: ahora.getTime(), nombres, desde, hasta },
    { porChat: MAX_POR_CHAT, entreTodos: MAX_ENTRE_TODOS, enCursoMs: EN_CURSO_MS }, vence,
  ), plazoEstado).catch((error: unknown) => {
    // Pudo quedar anotado aunque la respuesta no llegara: este pedido no va a salir.
    global.soltarPdf(id).catch(() => undefined);
    throw error;
  });
  if (tope !== null) return RESPUESTA_TOPE[tope];

  const secreto = secretoDeFirma(env.PDF_FIRMA_SECRETO);
  // La primera vez se firma aquí para comprobar las entradas; cada intento se vuelve a firmar.
  const firmadas = () => entradasFirmadas(secreto!, chatId, mensaje, pedido, new Date());
  const valido = secreto !== null && (await firmadas()) !== null;
  const despacho = !valido ? "rechazado" : await despachar(env, {
    url: URL_DESPACHO_PDF, evento: "despacho_pdf",
    cuerpo: async () => ({ ref: "main", inputs: await firmadas() }),
    esperaMs: ESPERA_REINTENTO_PDF_MS, tiempoMs: TIEMPO_DESPACHO_PDF_MS, sinRepetir: true,
    plazo: plazoEstado,
    ...(solicitud.esperar ? { esperar: solicitud.esperar } : {}),
  });

  if (despacho === "rechazado") {
    const plazoAviso = { ...plazo, vence: plazo.vence - RESERVA_RESPUESTA_MS };
    const [avisado] = await Promise.all([
      avisarAJulio(env, AVISO_PDF, plazoAviso),
      // Si no se puede soltar, deja de estar en preparación a los 5 minutos.
      aTiempo<void>(global.soltarPdf(id), plazoAviso).catch(() => undefined),
    ]);
    return { texto: avisado ? TEXTOS.pdfFalla : TEXTOS.pdfFallaSinAviso, funcion: "pdf_fallido" };
  }
  // Si era la respuesta a «¿de qué fecha quiere el PDF?», esa pregunta ya no está pendiente.
  try {
    const ultimas = await aTiempo(leerUltima(env, chat, ahora), plazoEstado);
    if (ultimas.some((c) => c.funcion === "pedir_pdf")) await aTiempo(env.ESTADO.delete(claveUltima(chat)), plazoEstado);
  } catch {
    // El PDF ya se pidió: si KV falla aquí, la pregunta pendiente vence sola.
  }
  if (despacho === "incierto") return { texto: TEXTOS.pdfIncierto, funcion: "pdf_incierto" };
  const periodo = periodoCorto(pedido.periodo_resuelto, ahoraEnGuatemala(ahora).dia)!;
  return { texto: confirmacionPdf(nombres, periodo, desde !== hasta), funcion: "pedir_pdf" };
}

// ------------------------------------------------------------------ el reclamo del pedido (A5-13)

/**
 * `POST /interno/reclamar-pdf`. Lo llama `reporte/a_pedido.py` con el pedido ya verificado (firma,
 * hora y destino) y ANTES de abrir la base:
 *
 *     { "pedido_id": "…22…", "emitido": "2026-12-02T15:04:05Z", "reclamante": "…32 hex…" }
 *
 * Contesta `{ "reclamado": true }` al primero que llega con ese `pedido_id`, y `false` a los
 * demás: el mismo pedido firmado no genera dos PDF dentro de su vigencia. Comprobar y anotar es
 * una sola operación del objeto global. `reclamante` identifica a la ejecución del flujo: si
 * repite el reclamo porque no le llegó la respuesta, vuelve a recibir `true`.
 *
 * El reclamo se guarda hasta que la firma ya no sirve para nada: 30 minutos desde `emitido`
 * (15 de vigencia, 2 de adelanto y lo que dura el flujo). Uno que llega después no se atiende.
 * El secreto (`INTERNO_SECRETO`) lo comprueba `index.ts`. El cuerpo no lleva chats ni nombres.
 */
export const RUTA_RECLAMO = "/interno/reclamar-pdf";
export const VIGENCIA_RECLAMO_MS = 30 * 60_000;
/** Lo más que `emitido` puede ir por delante del reloj del Worker. */
const ADELANTO_RECLAMO_MS = 5 * 60_000;
const FORMA_RECLAMO = { pedido_id: FORMA.pedido_id, emitido: FORMA.emitido, reclamante: /^[0-9a-f]{32}$/ } as const;

export async function atenderReclamo(env: Env, cuerpo: unknown, ahora = new Date()): Promise<Response> {
  const campos = Object.keys(FORMA_RECLAMO) as (keyof typeof FORMA_RECLAMO)[];
  const dato = typeof cuerpo === "object" && cuerpo !== null && !Array.isArray(cuerpo) ? cuerpo as Record<string, unknown> : null;
  const valido = dato !== null && Object.keys(dato).sort().join() === [...campos].sort().join()
    && campos.every((c) => typeof dato[c] === "string" && FORMA_RECLAMO[c].test(dato[c]));
  const emitido = valido ? Date.parse(dato.emitido as string) : NaN;
  if (Number.isNaN(emitido)) return new Response(null, { status: 400 });

  const caduca = emitido + VIGENCIA_RECLAMO_MS;
  let reclamado = false;
  if (caduca > ahora.getTime() && emitido - ahora.getTime() <= ADELANTO_RECLAMO_MS) {
    try {
      reclamado = await conVencimiento<boolean>(
        (vence) => estadoGlobal(env).reclamarPdf(dato!.pedido_id as string, dato!.reclamante as string, caduca, vence),
      );
    } catch {
      registrar({ evento: "error", funcion: "pedir_pdf", codigo_error: "estado" });
      return new Response(null, { status: 503 });
    }
  }
  registrar({ evento: reclamado ? "pdf_reclamado" : "pdf_repetido" });
  return Response.json({ reclamado });
}
