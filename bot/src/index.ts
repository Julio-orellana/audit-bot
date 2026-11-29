/**
 * Webhook de Telegram (003-T7).
 *
 *   POST /telegram
 *     1. Secreto: X-Telegram-Bot-Api-Secret-Token contra TELEGRAM_WEBHOOK_SECRET, en tiempo constante → si no, 401.
 *     2. Solo chats privados y de la lista blanca (TELEGRAM_CHAT_IDS + TELEGRAM_CHAT_ID_ADMIN) → si no, 200 sin hacer nada.
 *     3. 200 inmediato; el resto corre en ctx.waitUntil:
 *        duplicado por update_id (KV `upd:<id>`, 24 h) → topes → respuesta → envío.
 *   Cualquier otra ruta o método → 404.
 *
 * Por ahora no llama al modelo ni a la base: contesta los textos fijos de textos.ts.
 */
import type { Env } from "./env";
import { hashChat, registrar, type Evento } from "./registro";
import { enviarMensaje, esUpdate, type Mensaje } from "./telegram";
import { TEXTOS } from "./textos";
import { contarMensaje, hayPresupuesto, leerTopes, type Topes } from "./topes";

export const RUTA_WEBHOOK = "/telegram";
export const ENCABEZADO_SECRETO = "X-Telegram-Bot-Api-Secret-Token";
/** Telegram reintenta un update durante horas como mucho; 24 h cubre de sobra (003 plan §6). */
export const TTL_DUPLICADO_S = 86_400;
export const claveDuplicado = (updateId: number) => `upd:${updateId}`;

const codificador = new TextEncoder();

async function resumen(texto: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", codificador.encode(texto));
}

/**
 * Compara en tiempo constante. Se comparan los SHA-256 de los dos valores para
 * que también el largo quede oculto (timingSafeEqual exige largos iguales).
 */
export async function secretoValido(recibido: string | null, esperado: string | undefined): Promise<boolean> {
  if (!esperado || recibido === null) return false;
  const [a, b] = await Promise.all([resumen(recibido), resumen(esperado)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Ids autorizados como texto. Acepta comas, espacios o saltos de línea entre ellos. */
export function chatsAutorizados(env: Env): Set<string> {
  const ids = `${env.TELEGRAM_CHAT_IDS ?? ""},${env.TELEGRAM_CHAT_ID_ADMIN ?? ""}`
    .split(/[\s,]+/)
    .filter((id) => /^-?\d+$/.test(id));
  return new Set(ids);
}

const vacia = (status: number) => new Response(null, { status });

async function registrarChat(evento: Evento, chatId: number, env: Env): Promise<void> {
  registrar({ evento, chat: await hashChat(chatId, env.TELEGRAM_WEBHOOK_SECRET) });
}

const COMANDO = /^\/(start|ayuda|help)(?:@\w+)?(?:\s|$)/i;

type Respuesta = { evento: Evento; funcion: string; texto: string };

async function elegirRespuesta(env: Env, mensaje: Mensaje, ahora: Date, topes: Topes): Promise<Respuesta> {
  if (mensaje.text === undefined) return { evento: "mensaje", funcion: "solo_texto", texto: TEXTOS.soloTexto };
  const comando = COMANDO.exec(mensaje.text.trim())?.[1]?.toLowerCase();
  if (comando === "start") return { evento: "mensaje", funcion: "start", texto: TEXTOS.saludo };
  if (comando) return { evento: "mensaje", funcion: "ayuda", texto: TEXTOS.ayuda };
  // Lo que sigue es una pregunta: aquí se llamará al modelo (003-T9), así que antes se mira el gasto.
  if (!(await hayPresupuesto(env, ahora, topes))) return { evento: "tope_gasto", funcion: "tope", texto: TEXTOS.topeDia };
  return { evento: "mensaje", funcion: "en_preparacion", texto: TEXTOS.enPreparacion };
}

async function responder(env: Env, chatId: number, texto: string, chat: string): Promise<boolean> {
  const envio = await enviarMensaje(env, chatId, texto);
  if (!envio.ok) {
    registrar({
      evento: "envio_fallido", chat,
      codigo_error: envio.http === undefined ? "telegram_red" : "telegram_http", http: envio.http,
    });
  }
  return envio.ok;
}

/** Todo lo que pasa después del 200. Nunca lanza: los errores quedan en el registro. */
export async function procesar(env: Env, updateId: number, mensaje: Mensaje, ahora = new Date()): Promise<void> {
  const inicio = Date.now();
  const chatId = mensaje.chat.id;
  let chat: string | undefined;
  try {
    chat = await hashChat(chatId, env.TELEGRAM_WEBHOOK_SECRET);

    const clave = claveDuplicado(updateId);
    if ((await env.ESTADO.get(clave)) !== null) {
      registrar({ evento: "duplicado", chat });
      return;
    }
    await env.ESTADO.put(clave, "1", { expirationTtl: TTL_DUPLICADO_S });

    const topes = leerTopes(env);
    if (topes.configInvalida) registrar({ evento: "error", codigo_error: "config_invalida" });

    const cupo = await contarMensaje(env, chat, ahora, topes);
    if (!cupo.permitido) {
      registrar({ evento: cupo.motivo === "dia" ? "tope_mensajes_dia" : "tope_mensajes_minuto", chat });
      if (cupo.avisar) await responder(env, chatId, cupo.motivo === "dia" ? TEXTOS.topeDia : TEXTOS.topeMinuto, chat);
      return;
    }

    const respuesta = await elegirRespuesta(env, mensaje, ahora, topes);
    await responder(env, chatId, respuesta.texto, chat);
    registrar({ evento: respuesta.evento, chat, funcion: respuesta.funcion, duracion_ms: Date.now() - inicio });
  } catch {
    registrar({ evento: "error", chat, codigo_error: "inesperado", duracion_ms: Date.now() - inicio });
    if (chat) await responder(env, chatId, TEXTOS.falla, chat).catch(() => undefined);
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST" || pathname !== RUTA_WEBHOOK) return vacia(404);

    if (!(await secretoValido(request.headers.get(ENCABEZADO_SECRETO), env.TELEGRAM_WEBHOOK_SECRET))) {
      registrar({ evento: "secreto_invalido" });
      return vacia(401);
    }

    // Con el secreto correcto el cuerpo viene de Telegram; si algo no se entiende se
    // contesta 200 igual, para que Telegram no lo reintente sin fin.
    let cuerpo: unknown;
    try {
      cuerpo = await request.json();
    } catch {
      registrar({ evento: "update_invalido" });
      return vacia(200);
    }
    if (!esUpdate(cuerpo)) {
      registrar({ evento: "update_invalido" });
      return vacia(200);
    }
    const mensaje = cuerpo.message;
    if (!mensaje) {
      registrar({ evento: "update_ignorado" });
      return vacia(200);
    }
    if (mensaje.chat.type !== "private") {
      ctx.waitUntil(registrarChat("no_privado", mensaje.chat.id, env));
      return vacia(200);
    }
    if (!chatsAutorizados(env).has(String(mensaje.chat.id))) {
      ctx.waitUntil(registrarChat("no_autorizado", mensaje.chat.id, env));
      return vacia(200);
    }

    ctx.waitUntil(procesar(env, cuerpo.update_id, mensaje));
    return vacia(200);
  },
} satisfies ExportedHandler<Env>;
