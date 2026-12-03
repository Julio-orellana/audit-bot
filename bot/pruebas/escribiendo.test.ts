/**
 * «escribiendo…» (003 plan §2, paso 6): el primero se espera antes de consultar (800 ms como
 * mucho) y queda en el registro; después se repite cada 4 s hasta que se contesta.
 */
import { createExecutionContext, reset, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CADA_ESCRIBIENDO_MS, mostrarEscribiendo, TOPE_PRIMER_ESCRIBIENDO_MS } from "../src/telegram";
import { noDisponible, TEXTOS } from "../src/textos";
import { DUENO, env, interceptarRed, llamar, solicitud, TOKEN, update, URL_OPENAI } from "./utiles";

const CHAT = "0123456789abcdef";

let lineas: string[] = [];
beforeEach(async () => {
  await reset();
  lineas = [];
  for (const salida of ["log", "error"] as const) {
    vi.spyOn(console, salida).mockImplementation((linea: unknown) => void lineas.push(String(linea)));
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const registros = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);
const deEscribiendo = () => registros().filter((r) => r.evento === "escribiendo");

/** Una petición que no contesta nunca: solo la corta su señal, como a un `fetch` de verdad. */
function sinContestar(senal?: AbortSignal | null): Promise<Response> {
  return new Promise((_, rechazar) => senal?.addEventListener("abort", () => rechazar(new Error("cortada"))));
}

/** Cambia solo lo que contesta `sendChatAction`, y anota en qué orden pasan las cosas. */
function conAccion(contestar: (senal?: AbortSignal | null) => Promise<Response>) {
  const red = interceptarRed();
  const original = red.espia.getMockImplementation()!;
  const pasos: { que: string; ms: number }[] = [];
  const inicio = Date.now();
  const anotar = (que: string) => void pasos.push({ que, ms: Date.now() - inicio });
  red.espia.mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url.endsWith("/sendChatAction")) {
      anotar("accion sale");
      try {
        return await contestar(init?.signal);
      } finally {
        anotar("accion termina");
      }
    }
    if (url === URL_OPENAI) anotar("modelo");
    if (url.endsWith("/sendMessage")) anotar("mensaje");
    return original(entrada, init);
  });
  const cuando = (que: string) => pasos.find((p) => p.que === que)!.ms;
  return { ...red, pasos, cuando };
}

const despues = (ms: number, respuesta = () => Response.json({ ok: true })) =>
  () => new Promise<Response>((resolver) => setTimeout(() => resolver(respuesta()), ms));

describe("mostrarEscribiendo", () => {
  test("espera la respuesta del primero antes de devolver el control", async () => {
    let contestar!: (r: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise((resolver) => { contestar = resolver; }));
    let listo = false;
    const espera = mostrarEscribiendo(env, DUENO, CHAT).then((parar) => { listo = true; return parar; });
    await new Promise((r) => setTimeout(r, 100));
    expect(listo).toBe(false);
    contestar(Response.json({ ok: true }));
    (await espera)();
    expect(listo).toBe(true);
  });

  test("sale de inmediato, se repite cada 4 s y para cuando se le pide", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { acciones, enviados } = interceptarRed();
    const parar = await mostrarEscribiendo(env, DUENO, CHAT);
    expect(CADA_ESCRIBIENDO_MS).toBe(4_000);
    expect(acciones).toEqual([{ chat_id: DUENO, action: "typing" }]);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(acciones).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(acciones).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(acciones).toHaveLength(4);
    parar();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(acciones).toHaveLength(4);
    expect(enviados).toEqual([]);
    // Solo el primero queda en el registro.
    expect(deEscribiendo()).toHaveLength(1);
  });

  test("los siguientes no se esperan, van a waitUntil y parar no corta lo que ya salió", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const senales: AbortSignal[] = [];
    const pendientes: ((r: Response) => void)[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      senales.push(init!.signal!);
      if (senales.length === 1) return Promise.resolve(Response.json({ ok: true }));
      return new Promise((resolver) => pendientes.push(resolver));
    });
    const ctx = { waitUntil: vi.fn<(p: Promise<unknown>) => void>() };
    const parar = await mostrarEscribiendo(env, DUENO, CHAT, ctx);
    // El segundo no contestó y aun así sale el tercero.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(senales).toHaveLength(3);
    expect(ctx.waitUntil).toHaveBeenCalledTimes(3);
    parar();
    expect(senales.map((s) => s.aborted)).toEqual([false, false, false]);
    for (const contestar of pendientes) contestar(Response.json({ ok: true }));
    await expect(Promise.all(ctx.waitUntil.mock.calls.map(([p]) => p))).resolves.toEqual(["ok", "ok", "ok"]);
  });

  test.each([
    ["ok", () => Promise.resolve(Response.json({ ok: true }))],
    ["http_403", () => Promise.resolve(new Response("{}", { status: 403 }))],
    ["error", () => Promise.reject(new Error(`https://api.telegram.org/bot${TOKEN}/sendChatAction`))],
  ])("el registro dice %s y cuánto tardó, sin texto ni token", async (estado, contestar) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(contestar);
    (await mostrarEscribiendo(env, DUENO, CHAT))();
    expect(deEscribiendo()).toEqual([
      { evento: "escribiendo", chat: CHAT, escribiendo_ms: expect.any(Number), escribiendo_estado: estado },
    ]);
    expect(lineas.join("\n")).not.toContain(TOKEN);
  });
});

describe("en el webhook", () => {
  test("la consulta empieza cuando Telegram ya contestó el primer «escribiendo…»", async () => {
    const { pasos, cuando, enviados } = conAccion(despues(150));
    await llamar(solicitud(update({ texto: "gracias" })));
    expect(pasos.map((p) => p.que)).toEqual(["accion sale", "accion termina", "modelo", "mensaje"]);
    expect(cuando("modelo")).toBeGreaterThanOrEqual(150);
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.cortesia]);
    expect(deEscribiendo()).toMatchObject([{ escribiendo_estado: "ok" }]);
  });

  test("un Telegram lento no retrasa la consulta más de 800 ms", async () => {
    expect(TOPE_PRIMER_ESCRIBIENDO_MS).toBe(800);
    const { cuando, enviados } = conAccion(despues(2_500));
    const ctx = createExecutionContext();
    const { default: worker } = await import("../src/index");
    await worker.fetch(solicitud(update({ texto: "gracias" })) as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    // `waitUntil` espera también al «escribiendo…» atrasado: termina bien y no se pierde.
    await waitOnExecutionContext(ctx);
    expect(cuando("modelo")).toBeGreaterThanOrEqual(750);
    expect(cuando("modelo")).toBeLessThan(1_500);
    expect(cuando("mensaje")).toBeLessThan(cuando("accion termina"));
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.cortesia]);
    const [linea] = deEscribiendo();
    expect(linea.escribiendo_estado).toBe("tope");
    expect(linea.escribiendo_ms).toBeGreaterThanOrEqual(750);
  });

  test.each([
    ["falla la red", "error", () => Promise.reject(new Error("sin red"))],
    ["Telegram responde 429", "http_429", () => Promise.resolve(new Response("{}", { status: 429 }))],
    ["nunca contesta", "tope", sinContestar],
  ])("si sendChatAction %s, la respuesta sale igual y el registro dice %s", async (_caso, estado, contestar) => {
    const { enviados, cuando } = conAccion(contestar);
    await llamar(solicitud(update({ texto: "gracias" })));
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.cortesia]);
    expect(cuando("mensaje")).toBeLessThan(2_000);
    expect(deEscribiendo()).toEqual([
      { evento: "escribiendo", chat: expect.stringMatching(/^[0-9a-f]{16}$/), escribiendo_ms: expect.any(Number), escribiendo_estado: estado },
    ]);
    // La línea de la pregunta sigue saliendo.
    expect(registros().some((r) => r.evento === "mensaje")).toBe(true);
  }, 10_000);

  test("lo que no consulta nada no muestra «escribiendo…»", async () => {
    const { acciones, peticiones, enviados } = interceptarRed();
    for (const texto of ["/start", "mandame el pdf de ayer", "Puedes generar un pdf de reporte de gallos de ayer", "hacé un excel de las ventas"]) {
      await llamar(solicitud(update({ texto })));
    }
    expect(acciones).toEqual([]);
    expect(deEscribiendo()).toEqual([]);
    // Los pedidos de archivos: la respuesta fija, sin modelo ni herramientas.
    expect(peticiones).toEqual([]);
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.saludo, noDisponible("PDF"), noDisponible("PDF"), noDisponible("Excel")]);
  });
});
