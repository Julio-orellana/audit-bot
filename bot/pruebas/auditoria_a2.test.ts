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
import { esUpdate } from "../src/telegram";
import { DUENO } from "./utiles";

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
