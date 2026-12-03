/** «escribiendo…» (003 plan §2, paso 6): desde que se admite la pregunta hasta que se contesta. */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CADA_ESCRIBIENDO_MS, mostrarEscribiendo } from "../src/telegram";
import { noDisponible, TEXTOS } from "../src/textos";
import { DUENO, env, interceptarRed, llamar, solicitud, update } from "./utiles";

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("mostrarEscribiendo", () => {
  test("sale de inmediato, se repite cada 4 s y para cuando se le pide", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { acciones, enviados } = interceptarRed();
    const parar = mostrarEscribiendo(env, DUENO);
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
  });

  test("al parar se corta la petición que esté en camino", async () => {
    let senal: AbortSignal | null | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      senal = init?.signal;
      return new Promise((_, rechazar) => senal!.addEventListener("abort", () => rechazar(new Error("cortada"))));
    });
    const parar = mostrarEscribiendo(env, DUENO);
    expect(senal!.aborted).toBe(false);
    parar();
    expect(senal!.aborted).toBe(true);
  });
});

describe("en el webhook", () => {
  /** Cambia solo lo que contesta `sendChatAction`. */
  function conAccion(contestar: () => Promise<Response>) {
    const red = interceptarRed();
    const original = red.espia.getMockImplementation()!;
    red.espia.mockImplementation((entrada, init) =>
      (String(entrada).endsWith("/sendChatAction") ? contestar() : original(entrada, init)));
    return red;
  }

  test.each([
    ["falla la red", () => Promise.reject(new Error("sin red"))],
    ["Telegram responde 429", () => Promise.resolve(new Response("{}", { status: 429 }))],
    ["nunca contesta", () => new Promise<Response>(() => undefined)],
  ])("si sendChatAction %s, la respuesta sale igual", async (_caso, contestar) => {
    const { enviados } = conAccion(contestar);
    const inicio = Date.now();
    await llamar(solicitud(update({ texto: "gracias" })));
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.cortesia]);
    expect(Date.now() - inicio).toBeLessThan(2_000);
  });

  test("lo que no consulta nada no muestra «escribiendo…»", async () => {
    const { acciones, peticiones, enviados } = interceptarRed();
    for (const texto of ["/start", "mandame el pdf de ayer", "Puedes generar un pdf de reporte de gallos de ayer", "hacé un excel de las ventas"]) {
      await llamar(solicitud(update({ texto })));
    }
    expect(acciones).toEqual([]);
    // Los pedidos de archivos: la respuesta fija, sin modelo ni herramientas.
    expect(peticiones).toEqual([]);
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.saludo, noDisponible("PDF"), noDisponible("PDF"), noDisponible("Excel")]);
  });
});
