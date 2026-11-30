/**
 * Las pruebas de la auditoría de seguridad A2 del bot (29/11/2026), una sección por
 * hallazgo corregido. Comprueban el comportamiento ya corregido; lo diferido (A2-04 con
 * Durable Objects y A2-10) está en 003 tasks.md.
 *
 * Nada sale a la red: Telegram y el proveedor del modelo están simulados (utiles.ts).
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import gitignore from "../../.gitignore?raw";
import paquete from "../package.json";
import leeme from "../README.md";
import { MAX_CUERPO_BYTES, MAX_PREGUNTA } from "../src/index";
import { esUpdate } from "../src/telegram";
import { TEXTOS } from "../src/textos";
import { DUENO, clavesKv, interceptarRed, llamar, solicitud, update } from "./utiles";

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ------------------------------------------------------------------ A2-12 y A2-13 (configuración)

describe("A2-12 · secretos locales de cada entorno de Wrangler", () => {
  test("el repositorio ignora .dev.vars y sus variantes por entorno", () => {
    const lineas = gitignore.split(/\r?\n/);
    expect(lineas).toContain(".dev.vars");
    expect(lineas).toContain(".dev.vars.*");
  });
});

describe("A2-13 · el CLI del despliegue está fijado en el proyecto", () => {
  test("wrangler tiene versión exacta en devDependencies", () => {
    expect(String(Reflect.get(paquete.devDependencies, "wrangler") ?? "")).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("el README no usa un wrangler resuelto fuera del lockfile", () => {
    const comandos = leeme.split("\n").filter((l) => /^\s*(?:npx|npm exec)\b.*\bwrangler\b/.test(l));
    expect(comandos.length).toBeGreaterThan(0);
    for (const comando of comandos) expect(comando, comando).toMatch(/^\s*npx --no-install wrangler\b/);
  });
});

// ------------------------------------------------------------------ A2-14

describe("A2-14 · el validador de un update exige el mensaje completo", () => {
  const mensaje = { message_id: 1, chat: { id: DUENO, type: "private" }, text: "Hola" };

  test("un mensaje bien formado pasa, con texto o sin él", () => {
    expect(esUpdate({ update_id: 1, message: mensaje })).toBe(true);
    expect(esUpdate({ update_id: 1, message: { message_id: 1, chat: mensaje.chat, photo: [] } })).toBe(true);
    expect(esUpdate({ update_id: 1 })).toBe(true);
  });

  test.each([
    ["sin message_id", { chat: mensaje.chat, text: "Hola" }],
    ["message_id que no es un entero", { ...mensaje, message_id: "1" }],
    ["tipo de chat desconocido", { ...mensaje, chat: { id: DUENO, type: "privado" } }],
    ["chat sin tipo", { ...mensaje, chat: { id: DUENO } }],
    ["id de chat que no es un entero", { ...mensaje, chat: { id: String(DUENO), type: "private" } }],
    ["texto que no es texto", { ...mensaje, text: 7 }],
    ["texto más largo de lo que deja Telegram", { ...mensaje, text: "a".repeat(4097) }],
  ])("%s → no es un update válido", (_caso, message) => {
    expect(esUpdate({ update_id: 1, message })).toBe(false);
  });
});

// ------------------------------------------------------------------ A2-09

describe("A2-09 · el cuerpo se limita antes de interpretarlo", () => {
  test("un tamaño declarado excesivo se descarta sin leer el cuerpo", async () => {
    const red = interceptarRed();
    const req = solicitud(update());
    req.headers.set("content-length", "100000000");
    const json = vi.spyOn(req, "json");
    const respuesta = await llamar(req);
    expect(respuesta.status).toBe(200);
    expect(json).not.toHaveBeenCalled();
    expect(req.bodyUsed).toBe(false);
    expect(red.espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
  });

  test.each(["-1", "1e3", "muchos", ""])("un tamaño declarado ilegible (%j) también se descarta", async (declarado) => {
    const red = interceptarRed();
    const req = solicitud(update());
    req.headers.set("content-length", declarado);
    expect((await llamar(req)).status).toBe(200);
    expect(red.espia).not.toHaveBeenCalled();
  });

  test("sin el encabezado se cuentan los bytes reales: un cuerpo que pasa del tope no se interpreta", async () => {
    const red = interceptarRed();
    const enorme = JSON.stringify({ ...update(), relleno: "x".repeat(MAX_CUERPO_BYTES) });
    const flujo = new ReadableStream<Uint8Array>({
      start(control) {
        control.enqueue(new TextEncoder().encode(enorme));
        control.close();
      },
    });
    const base = solicitud(update());
    const req = new Request(base.url, { method: "POST", headers: base.headers, body: flujo, duplex: "half" } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    expect((await llamar(req)).status).toBe(200);
    expect(red.espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
  });

  test("un cuerpo normal por debajo del tope se atiende", async () => {
    const red = interceptarRed();
    await llamar(solicitud(update({ texto: "/ayuda" })));
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.ayuda]);
  });

  test("una «pregunta» más larga que una pregunta no se le entrega al modelo", async () => {
    const red = interceptarRed();
    await llamar(solicitud(update({ texto: "¿cuánto se vendió ayer? ".repeat(60) })));
    expect("¿cuánto se vendió ayer? ".repeat(60).length).toBeGreaterThan(MAX_PREGUNTA);
    expect(red.peticiones).toEqual([]);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.muyLargo]);
  });
});
