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
