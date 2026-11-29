import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as envCrudo } from "cloudflare:workers";
import { vi } from "vitest";
import type { Env } from "../src/env";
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

/** Reemplaza fetch: nada sale a la red y se guarda cada sendMessage. */
export function interceptarTelegram() {
  const enviados: Enviado[] = [];
  const espia = vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    const cuerpo = JSON.parse(String(init?.body ?? "{}"));
    enviados.push({ url, chat_id: cuerpo.chat_id, text: cuerpo.text });
    return Response.json({ ok: true, result: {} });
  });
  return { enviados, espia };
}

export async function clavesKv(entorno: Env = env): Promise<string[]> {
  return (await entorno.ESTADO.list()).keys.map((k) => k.name);
}
