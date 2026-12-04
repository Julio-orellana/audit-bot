/**
 * A4b-14 · Una entrega consta solo si Telegram la confirma: HTTP 2xx y un JSON con `ok: true`
 * (telegram.ts). De eso dependen el aviso a Julio (despachar.ts) y lo que el bot le dice al dueño
 * cuando un PDF no se pudo pedir: sin confirmación, el texto no dice «Ya le avisé a Julio».
 * `fetch` está simulado: nada sale a la red.
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AVISO_DESPACHO, avisarAJulio, despacharReporte, URL_DESPACHO_PDF } from "../src/despachar";
import type { Env } from "../src/env";
import type { Resultado } from "../src/herramientas/pedir_pdf";
import { AVISO_PDF, pedirPdf } from "../src/pdf";
import { hashChat } from "../src/registro";
import { enviarMensaje, MAX_RESPUESTA_BYTES } from "../src/telegram";
import { TEXTOS } from "../src/textos";
import { ADMIN, DUENO, env, SECRETO, TOKEN } from "./utiles";

const DESCRIPCION = "descripcion-de-telegram-que-no-debe-salir";

let lineas: string[];
beforeEach(async () => {
  await reset();
  lineas = [];
  for (const metodo of ["log", "error"] as const) {
    vi.spyOn(console, metodo).mockImplementation((linea: unknown) => void lineas.push(String(linea)));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Telegram contesta `respuesta()` a cada `sendMessage`. Devuelve los chats a los que se intentó escribir. */
function telegramContesta(respuesta: () => Response | Promise<Response>) {
  const destinos: number[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url === URL_DESPACHO_PDF || url.startsWith("https://api.github.com/")) return new Response(null, { status: 503 });
    if (!url.endsWith("/sendMessage")) throw new Error("ruta sin simular");
    destinos.push(JSON.parse(String(init?.body)).chat_id);
    return respuesta();
  });
  return destinos;
}

describe("enviarMensaje: cuándo consta una entrega", () => {
  test("HTTP 200 y ok: true", async () => {
    telegramContesta(() => Response.json({ ok: true, result: { message_id: 7 } }));
    expect(await enviarMensaje(env, DUENO, "hola")).toEqual({ ok: true });
  });

  test.each([
    ["HTTP 200 con ok: false", () => Response.json({ ok: false, description: DESCRIPCION }), { ok: false, http: 200, rechazado: true }],
    ["HTTP 403 con ok: false", () => Response.json({ ok: false, error_code: 403, description: DESCRIPCION }, { status: 403 }),
      { ok: false, http: 403, rechazado: true }],
    ["HTTP 400 sin JSON", () => new Response("Bad Request", { status: 400 }), { ok: false, http: 400, rechazado: true }],
    ["HTTP 200 sin cuerpo", () => new Response(null, { status: 200 }), { ok: false, http: 200 }],
    ["HTTP 200 con un JSON sin ok", () => Response.json({ result: {} }), { ok: false, http: 200 }],
    ["HTTP 200 con ok que no es booleano", () => Response.json({ ok: "true" }), { ok: false, http: 200 }],
    ["HTTP 200 con otra cosa", () => new Response("<html>ok: true</html>"), { ok: false, http: 200 }],
    ["HTTP 200 con una lista", () => Response.json([{ ok: true }]), { ok: false, http: 200 }],
    ["HTTP 502 de un intermediario", () => new Response("Bad Gateway", { status: 502 }), { ok: false, http: 502 }],
    ["HTTP 500 con ok: false", () => Response.json({ ok: false }, { status: 500 }), { ok: false, http: 500, rechazado: true }],
  ])("%s no es una entrega", async (_caso, respuesta, esperado) => {
    telegramContesta(respuesta);
    expect(await enviarMensaje(env, DUENO, "hola")).toEqual(esperado);
    expect(lineas.join("\n")).not.toContain(DESCRIPCION);
  });

  test("la red caída o una respuesta perdida no son un rechazo: no se sabe si llegó", async () => {
    telegramContesta(() => { throw new TypeError(`fallo de red hacia https://api.telegram.org/bot${TOKEN}/sendMessage`); });
    expect(await enviarMensaje(env, DUENO, "hola")).toEqual({ ok: false });
    expect(lineas.join("\n")).not.toContain(TOKEN);
  });

  test("la respuesta se lee con tope: una más larga que el tope no consta", async () => {
    const larga = JSON.stringify({ ok: true, relleno: "x".repeat(MAX_RESPUESTA_BYTES) });
    telegramContesta(() => new Response(larga, { headers: { "content-type": "application/json" } }));
    expect(await enviarMensaje(env, DUENO, "hola")).toEqual({ ok: false, http: 200 });
  });

  test("un mensaje partido consta solo si constan todos sus trozos, y se detiene en el primero que no", async () => {
    let n = 0;
    const destinos = telegramContesta(() => Response.json({ ok: ++n < 2 }));
    expect(await enviarMensaje(env, DUENO, `${"a".repeat(4000)} ${"b".repeat(4000)} ${"c".repeat(4000)}`))
      .toEqual({ ok: false, http: 200, rechazado: true, parcial: true });
    expect(destinos).toHaveLength(2);
  });
});

describe("el aviso a Julio (despachar.ts)", () => {
  test("con HTTP 200 y ok: false no consta, y el registro lo dice sin el cuerpo", async () => {
    const destinos = telegramContesta(() => Response.json({ ok: false, description: DESCRIPCION }));
    expect(await avisarAJulio(env, AVISO_DESPACHO)).toBe(false);
    expect(destinos).toEqual([ADMIN]);
    expect(lineas.map((l) => JSON.parse(l))).toEqual([{ evento: "despacho_aviso_fallido", http: 200 }]);
    expect(lineas.join("\n")).not.toContain(DESCRIPCION);
  });

  test("con HTTP 200 y ok: true sí consta", async () => {
    telegramContesta(() => Response.json({ ok: true, result: {} }));
    expect(await avisarAJulio(env, AVISO_DESPACHO)).toBe(true);
    expect(lineas.map((l) => JSON.parse(l))).toEqual([{ evento: "despacho_aviso_enviado" }]);
  });

  test("el reporte diario que no se pudo pedir: el aviso sin confirmar queda como fallido", async () => {
    const destinos = telegramContesta(() => new Response(null, { status: 200 }));
    expect(await despacharReporte({ ...env, GITHUB_DISPATCH_TOKEN: "x" }, { esperar: async () => undefined })).toBe(false);
    expect(destinos).toEqual([ADMIN]);
    expect(lineas.map((l) => JSON.parse(l).evento).at(-1)).toBe("despacho_aviso_fallido");
  });
});

describe("el PDF que no se pudo pedir", () => {
  const PEDIDO: Resultado = {
    periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18", etiqueta: "miércoles 18 de noviembre de 2026" },
    productos: [{ producto_id: 12, producto: "Gallo" }], categoria_ids: [], categorias: [],
  };
  const entorno: Env = { ...env, GITHUB_DISPATCH_TOKEN: "github_pat_inventado", PDF_FIRMA_SECRETO: "secreto-de-prueba-0123456789abcdef" };
  const pedir = async () => pedirPdf(entorno, {
    chatId: DUENO, chat: await hashChat(DUENO, SECRETO), id: "1", mensaje: 1, pedido: PEDIDO,
    ahora: new Date("2026-11-19T12:00:00-06:00"), plazo: { vence: Date.now() + 29_000 }, esperar: async () => undefined,
  });

  test.each([
    ["HTTP 200 y ok: false", () => Response.json({ ok: false })],
    ["HTTP 200 sin cuerpo", () => new Response(null, { status: 200 })],
    ["HTTP 403", () => Response.json({ ok: false }, { status: 403 })],
  ])("si el aviso a Julio contesta %s, el dueño no lee «Ya le avisé a Julio»", async (_caso, respuesta) => {
    const destinos = telegramContesta(respuesta);
    const { texto, funcion } = await pedir();
    expect(texto).toBe(TEXTOS.pdfFallaSinAviso);
    expect(texto).not.toContain("Julio");
    expect(funcion).toBe("pdf_fallido");
    expect(destinos).toEqual([ADMIN]);
  });

  test("si Telegram confirma el aviso, sí lo dice", async () => {
    const textos: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
      if (String(entrada) === URL_DESPACHO_PDF) return new Response(null, { status: 503 });
      textos.push(JSON.parse(String(init?.body)).text);
      return Response.json({ ok: true, result: {} });
    });
    expect((await pedir()).texto).toBe(TEXTOS.pdfFalla);
    expect(textos).toEqual([AVISO_PDF]);
  });
});
