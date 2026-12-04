import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { env as envCrudo } from "cloudflare:workers";
import { vi } from "vitest";
import type { Env } from "../src/env";
import { estadoDelChat, estadoGlobal, type EstadoChat, type EstadoGlobal } from "../src/estado";
import worker, { ENCABEZADO_SECRETO } from "../src/index";

/** El env de las pruebas, con los tipos del Worker. */
export const env = envCrudo as unknown as Env;

export const SECRETO = "secreto-de-prueba";
export const TOKEN = "000000:token-de-prueba";
export const DUENO = 5550001111;
export const ADMIN = 5550003333;
export const EXTRANO = 5559999999;

let siguienteUpdate = 1;

export function update(opciones: {
  chat?: number;
  tipo?: "private" | "group" | "supergroup";
  texto?: string | null;
  updateId?: number;
} = {}) {
  const chat = opciones.chat ?? DUENO;
  const mensaje: Record<string, unknown> = {
    message_id: 1,
    date: 1_764_400_000,
    chat: { id: chat, type: opciones.tipo ?? "private" },
    from: { id: Math.abs(chat), is_bot: false, first_name: "Prueba" },
  };
  if (opciones.texto === null) mensaje.photo = [{ file_id: "x", width: 1, height: 1 }];
  else mensaje.text = opciones.texto ?? "¿cuántas cervezas hay?";
  return { update_id: opciones.updateId ?? siguienteUpdate++, message: mensaje };
}

export function solicitud(cuerpo: unknown, opciones: { secreto?: string | null; ruta?: string; metodo?: string } = {}) {
  const headers = new Headers({ "content-type": "application/json" });
  const secreto = opciones.secreto === undefined ? SECRETO : opciones.secreto;
  if (secreto !== null) headers.set(ENCABEZADO_SECRETO, secreto);
  const metodo = opciones.metodo ?? "POST";
  return new Request(`https://bot.ejemplo${opciones.ruta ?? "/telegram"}`, {
    method: metodo,
    headers,
    body: metodo === "GET" || metodo === "HEAD" ? undefined : JSON.stringify(cuerpo),
  });
}

/** Llama al Worker y espera también lo que dejó en waitUntil. */
export async function llamar(req: Request, entorno: Env = env) {
  const ctx = createExecutionContext();
  const respuesta = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, entorno, ctx);
  await waitOnExecutionContext(ctx);
  return respuesta;
}

export interface Enviado {
  url: string;
  chat_id: number;
  text: string;
}

// ------------------------------------------------------------------ proveedor del modelo simulado

export const URL_OPENAI = "https://api.openai.com/v1/responses";
export const URL_ANTHROPIC = "https://api.anthropic.com/v1/messages";
export const PROVEEDORES = ["openai", "anthropic"] as const;
export type ProveedorPrueba = (typeof PROVEEDORES)[number];

/** El env de las pruebas apuntando a un proveedor. Las claves son inventadas (vitest.config.ts). */
export function envCon(proveedor: ProveedorPrueba, extra: Partial<Env> = {}): Env {
  return {
    ...env,
    MODELO_PROVEEDOR: proveedor,
    MODELO_ID: proveedor === "openai" ? "gpt-6-luna" : "claude-haiku-5-5",
    ...extra,
  };
}

/** Un paso del guion: lo que «contesta» el modelo en una petición. */
export interface Paso {
  texto?: string;
  llamadas?: { nombre: string; argumentos: unknown }[];
  /** Tokens de `usage`; por defecto 100 de entrada y 20 de salida. */
  uso?: { entrada: number; salida: number };
  /** Milisegundos que tarda en contestar (para los tiempos límite). */
  demoraMs?: number;
  /** Responde con este código HTTP en lugar de una respuesta normal. */
  http?: number;
  /** Cuerpo JSON tal cual, en lugar del armado con `texto` y `llamadas`. */
  cuerpo?: unknown;
}

let siguienteLlamada = 1;

/** El cuerpo de la respuesta del proveedor para un paso, con la forma real de cada API. */
export function cuerpoDelProveedor(proveedor: ProveedorPrueba, paso: Paso): unknown {
  if (paso.cuerpo !== undefined) return paso.cuerpo;
  const uso = paso.uso ?? { entrada: 100, salida: 20 };
  const llamadas = (paso.llamadas ?? []).map((l) => ({ ...l, id: `llamada_${siguienteLlamada++}` }));
  if (proveedor === "openai") {
    return {
      id: "resp_prueba", object: "response", status: "completed",
      output: [
        // Un elemento de razonamiento, como los que manda un modelo que razona: debe volver tal cual.
        { type: "reasoning", id: `rs_${siguienteLlamada++}`, summary: [], encrypted_content: "cifrado-de-prueba" },
        ...llamadas.map((l) => ({
          type: "function_call", id: `fc_${l.id}`, call_id: l.id, name: l.nombre,
          arguments: JSON.stringify(l.argumentos), status: "completed",
        })),
        ...(paso.texto === undefined ? [] : [{
          type: "message", id: "msg_prueba", role: "assistant", status: "completed",
          content: [{ type: "output_text", text: paso.texto, annotations: [] }],
        }]),
      ],
      usage: { input_tokens: uso.entrada, output_tokens: uso.salida, total_tokens: uso.entrada + uso.salida },
    };
  }
  return {
    id: "msg_prueba", type: "message", role: "assistant", model: "claude-haiku-5-5",
    content: [
      // Un bloque de pensamiento vacío con firma, como los de Haiku 5.5: debe volver tal cual.
      { type: "thinking", thinking: "", signature: "firma-de-prueba" },
      ...(paso.texto === undefined ? [] : [{ type: "text", text: paso.texto }]),
      ...llamadas.map((l) => ({ type: "tool_use", id: l.id, name: l.nombre, input: l.argumentos })),
    ],
    stop_reason: llamadas.length > 0 ? "tool_use" : "end_turn",
    usage: { input_tokens: uso.entrada, output_tokens: uso.salida },
  };
}

export interface Peticion {
  url: string;
  encabezados: Record<string, string>;
  cuerpo: Record<string, unknown>;
}

function dormir(ms: number, senal?: AbortSignal | null): Promise<void> {
  return new Promise((resolver, rechazar) => {
    const temporizador = setTimeout(resolver, ms);
    senal?.addEventListener("abort", () => {
      clearTimeout(temporizador);
      rechazar(new DOMException("La operación se canceló", "AbortError"));
    });
  });
}

/**
 * Reemplaza `fetch`: nada sale a la red.
 *   - Telegram: se guarda cada `sendMessage` (`enviados`) y cada `sendChatAction` (`acciones`).
 *   - Proveedor del modelo: contesta el guion, un paso por petición, y guarda cada
 *     petición (`peticiones`). Sin guion, o cuando se acaba, contesta la clave GRACIAS (el dueño recibe `TEXTOS.cortesia`).
 *   - Cualquier otra dirección hace fallar la prueba: ninguna llama a una API real.
 */
export function interceptarRed(guion: readonly Paso[] = []) {
  const enviados: Enviado[] = [];
  const acciones: { chat_id: number; action: string }[] = [];
  const peticiones: Peticion[] = [];
  const desconocidas: string[] = [];
  const espia = vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    const cuerpo = JSON.parse(String(init?.body ?? "{}"));
    if (url.startsWith("https://api.telegram.org/")) {
      if (url.endsWith("/sendChatAction")) acciones.push({ chat_id: cuerpo.chat_id, action: cuerpo.action });
      else enviados.push({ url, chat_id: cuerpo.chat_id, text: cuerpo.text });
      return Response.json({ ok: true, result: {} });
    }
    if (url === URL_OPENAI || url === URL_ANTHROPIC) {
      const paso = guion[peticiones.length] ?? { texto: "GRACIAS" };
      peticiones.push({ url, encabezados: Object.fromEntries(new Headers(init?.headers).entries()), cuerpo });
      if (paso.demoraMs) await dormir(paso.demoraMs, init?.signal);
      if (paso.http) return Response.json({ error: { message: "mensaje-del-proveedor", type: "error" } }, { status: paso.http });
      return Response.json(cuerpoDelProveedor(url === URL_OPENAI ? "openai" : "anthropic", paso));
    }
    desconocidas.push(url);
    throw new Error("fetch a una dirección que las pruebas no simulan");
  });
  return { enviados, acciones, peticiones, desconocidas, espia };
}

/** Nombre anterior: las pruebas del webhook base solo miran Telegram. */
export const interceptarTelegram = interceptarRed;

/** El período completo de CONTRATO §4.2 con `null` donde no aplica. */
export const periodo = (tipo: string, resto: Record<string, unknown> = {}) => ({
  tipo, n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null, ...resto,
});

export async function clavesKv(entorno: Env = env): Promise<string[]> {
  return (await entorno.ESTADO.list()).keys.map((k) => k.name);
}

/** Las filas de una consulta al objeto de un chat, sin pasar por sus métodos. */
export const filasDelChat = (chat: string, sql: string, ...valores: unknown[]) =>
  runInDurableObject(estadoDelChat(env, chat), (_o: EstadoChat, ctx) => ctx.storage.sql.exec(sql, ...valores).toArray());

/** Las filas de una consulta al objeto global. */
export const filasGlobales = (sql: string, ...valores: unknown[]) =>
  runInDurableObject(estadoGlobal(env), (_o: EstadoGlobal, ctx) => ctx.storage.sql.exec(sql, ...valores).toArray());

/** Lo guardado como aclaración pendiente de un chat, sin gastarla. */
export const aclaracionGuardada = async (chat: string): Promise<string | null> =>
  ((await filasDelChat(chat, "SELECT valor FROM aclaracion"))[0]?.valor as string | undefined) ?? null;

/** El env con los Durable Objects vigilados: `usos` dice qué se les pidió. */
export function vigilarObjetos(entorno: Env = env) {
  const usos: string[] = [];
  const vigilado = <T extends object>(espacio: T) => new Proxy(espacio, {
    get(objeto, clave) {
      usos.push(String(clave));
      const valor = Reflect.get(objeto, clave);
      return typeof valor === "function" ? valor.bind(objeto) : valor;
    },
  });
  return { usos, entorno: { ...entorno, CHATS: vigilado(entorno.CHATS), GLOBAL: vigilado(entorno.GLOBAL) } as Env };
}

/**
 * El bot trata de usted (decisión de Julio, 2/12/2026): ni «te», «tu», «vendiste» o «ganaste».
 * Con límites de palabra que entienden las tildes: «teórico» no es «te», y «existe» no es un «-iste».
 * «¿Me lo escribe?» sí es de usted; «escribe» solo, no.
 */
export const TUTEO =
  /(?<!\p{L})(?:tus?|tú|te|ti|vos|puedes|podés|quieres|querés|tienes|tenés|(?<!me lo )escribe|escríbeme|pregúntame|dime|(?!exist|consist|trist)\p{L}+(?:aste|iste))(?!\p{L})/iu;
