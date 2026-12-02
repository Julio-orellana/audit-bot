/**
 * 002 · Cron Trigger del reporte diario (despachar.ts). `fetch` está simulado: ninguna
 * prueba llama a GitHub ni a Telegram de verdad.
 */
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  AGENTE, AVISO_DESPACHO, CUERPO_DESPACHO, ESPERA_REINTENTO_MS, URL_DESPACHO, despacharReporte,
} from "../src/despachar";
import type { Env } from "../src/env";
import worker from "../src/index";
import { ADMIN, TOKEN, env } from "./utiles";

const TOKEN_GITHUB = "github_pat_11PRUEBA0000000000_token-inventado-que-no-debe-salir";
const CUERPO_GITHUB = "respuesta-de-github-que-no-debe-salir";
const entorno: Env = { ...env, GITHUB_DISPATCH_TOKEN: TOKEN_GITHUB };

interface PedidoGitHub {
  url: string;
  metodo: string;
  encabezados: Record<string, string>;
  cuerpo: unknown;
}

/**
 * Reemplaza `fetch`. GitHub contesta, en orden, los códigos de `respuestas` (`"red"` = la
 * petición falla sin respuesta); Telegram contesta `telegram` (200 por defecto).
 */
function simular(respuestas: (number | "red")[], telegram = 200) {
  const github: PedidoGitHub[] = [];
  const avisos: { url: string; chat_id: number; text: string }[] = [];
  const otras: string[] = [];
  const espia = vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    if (url.startsWith("https://api.github.com/")) {
      github.push({
        url, metodo: init?.method ?? "GET",
        encabezados: Object.fromEntries(new Headers(init?.headers).entries()),
        cuerpo: JSON.parse(String(init?.body)),
      });
      const r = respuestas.shift() ?? 204;
      if (r === "red") throw new TypeError(`fallo de red hacia ${url} con ${TOKEN_GITHUB}`);
      return new Response(r === 204 ? null : JSON.stringify({ message: CUERPO_GITHUB }), { status: r });
    }
    if (url.startsWith("https://api.telegram.org/")) {
      const cuerpo = JSON.parse(String(init?.body));
      avisos.push({ url, chat_id: cuerpo.chat_id, text: cuerpo.text });
      return Response.json({ ok: telegram === 200, description: CUERPO_GITHUB }, { status: telegram });
    }
    otras.push(url);
    throw new Error("fetch a una dirección que las pruebas no simulan");
  });
  return { github, avisos, otras, espia };
}

const METODOS = ["log", "info", "warn", "error", "debug"] as const;

function capturarConsola() {
  const lineas: string[] = [];
  for (const metodo of METODOS) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
      lineas.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  return lineas;
}

/** Las esperas entre intentos, sin esperar de verdad. */
function reloj() {
  const esperas: number[] = [];
  return { esperas, esperar: async (ms: number) => { esperas.push(ms); } };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("despacharReporte", () => {
  test("204 a la primera: pide el flujo con tipo auto y destino duenos, y no avisa a nadie", async () => {
    const red = simular([204]);
    const lineas = capturarConsola();
    const { esperas, esperar } = reloj();

    expect(await despacharReporte(entorno, { esperar })).toBe(true);

    expect(red.github).toHaveLength(1);
    const [pedido] = red.github;
    expect(pedido.url).toBe("https://api.github.com/repos/Julio-orellana/audit-bot/actions/workflows/reporte-diario.yml/dispatches");
    expect(pedido.url).toBe(URL_DESPACHO);
    expect(pedido.metodo).toBe("POST");
    expect(pedido.cuerpo).toEqual({ ref: "main", inputs: { tipo: "auto", destino: "duenos" } });
    expect(pedido.cuerpo).toEqual(CUERPO_DESPACHO);
    expect(pedido.encabezados.authorization).toBe(`Bearer ${TOKEN_GITHUB}`);
    expect(pedido.encabezados.accept).toBe("application/vnd.github+json");
    expect(pedido.encabezados["x-github-api-version"]).toBe("2022-11-28");
    expect(pedido.encabezados["user-agent"]).toBe(AGENTE);
    expect(red.avisos).toEqual([]);
    expect(esperas).toEqual([]);
    expect(lineas.map((l) => JSON.parse(l))).toEqual([{ evento: "despacho_reporte", intento: 1, http: 204 }]);
  });

  test("un error y luego 204: reintenta una vez, tras esperar, y no avisa", async () => {
    const red = simular([502, 204]);
    const lineas = capturarConsola();
    const { esperas, esperar } = reloj();

    expect(await despacharReporte(entorno, { esperar })).toBe(true);

    expect(red.github).toHaveLength(2);
    expect(esperas).toEqual([ESPERA_REINTENTO_MS]);
    expect(red.avisos).toEqual([]);
    expect(lineas.map((l) => JSON.parse(l))).toEqual([
      { evento: "despacho_reporte_fallido", intento: 1, http: 502 },
      { evento: "despacho_reporte", intento: 2, http: 204 },
    ]);
  });

  test.each([
    ["dos errores de GitHub", [500, 503] as (number | "red")[]],
    ["token rechazado (401)", [401, 401] as (number | "red")[]],
    ["sin respuesta (red)", ["red", "red"] as (number | "red")[]],
    ["un 200 no es un 204", [200, 200] as (number | "red")[]],
  ])("%s: dos intentos y después el aviso fijo a Julio", async (_caso, respuestas) => {
    const red = simular(respuestas);
    capturarConsola();
    const { esperar } = reloj();

    expect(await despacharReporte(entorno, { esperar })).toBe(false);

    expect(red.github).toHaveLength(2);
    expect(red.avisos).toHaveLength(1);
    expect(red.avisos[0].chat_id).toBe(ADMIN);
    expect(red.avisos[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(red.avisos[0].text).toBe(AVISO_DESPACHO);
    expect(red.otras).toEqual([]);
  });

  test("sin GITHUB_DISPATCH_TOKEN no llama a GitHub y avisa a Julio", async () => {
    const red = simular([]);
    const lineas = capturarConsola();
    const sinToken: Env = { ...env, GITHUB_DISPATCH_TOKEN: undefined };

    expect(await despacharReporte(sinToken, reloj())).toBe(false);

    expect(red.github).toEqual([]);
    expect(red.avisos.map((a) => a.text)).toEqual([AVISO_DESPACHO]);
    expect(lineas.map((l) => JSON.parse(l))).toEqual([
      { evento: "despacho_reporte_fallido", codigo_error: "sin_token" },
      { evento: "despacho_aviso_enviado" },
    ]);
  });

  test("si también falla el aviso, queda en el registro y no lanza", async () => {
    simular([500, 500], 500);
    const lineas = capturarConsola();

    await expect(despacharReporte(entorno, reloj())).resolves.toBe(false);
    expect(JSON.parse(lineas.at(-1)!)).toEqual({ evento: "despacho_aviso_fallido", http: 500 });
  });

  test("el token y la respuesta de GitHub nunca salen en el registro ni en el aviso", async () => {
    for (const respuestas of [[204], [500, 204], [403, 403], ["red", "red"]] as (number | "red")[][]) {
      vi.restoreAllMocks();
      const red = simular(respuestas);
      const lineas = capturarConsola();
      await despacharReporte(entorno, reloj());
      const todo = [...lineas, ...red.avisos.map((a) => a.text)].join("\n");
      expect(todo).not.toContain(TOKEN_GITHUB);
      expect(todo).not.toContain("github_pat_");
      expect(todo).not.toContain(CUERPO_GITHUB);
      expect(todo).not.toContain(TOKEN);
      expect(todo).not.toContain("api.github.com");
      // Cada línea es solo el evento, el intento y el código de estado (o un código cerrado).
      for (const linea of lineas) {
        const campos = Object.keys(JSON.parse(linea));
        expect(campos.every((c) => ["evento", "intento", "http", "codigo_error"].includes(c))).toBe(true);
      }
    }
  });
});

describe("scheduled (Cron Trigger)", () => {
  test("el Worker exporta scheduled y despacha el flujo", async () => {
    const red = simular([204]);
    capturarConsola();
    const ctx = createExecutionContext();
    const controlador = createScheduledController({ scheduledTime: Date.UTC(2026, 11, 3, 12, 47), cron: "47 12 * * *" });

    await worker.scheduled!(controlador, entorno, ctx);
    await waitOnExecutionContext(ctx);

    expect(red.github).toHaveLength(1);
    expect(red.github[0].url).toBe(URL_DESPACHO);
    expect(red.avisos).toEqual([]);
  });

  test("con GitHub caído, el Cron Trigger termina sin lanzar y avisa a Julio", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const red = simular([500, 500]);
      capturarConsola();
      const ctx = createExecutionContext();
      const controlador = createScheduledController({ scheduledTime: Date.now(), cron: "47 12 * * *" });

      await worker.scheduled!(controlador, entorno, ctx);
      await vi.advanceTimersByTimeAsync(ESPERA_REINTENTO_MS);
      await waitOnExecutionContext(ctx);

      expect(red.github).toHaveLength(2);
      expect(red.avisos.map((a) => a.text)).toEqual([AVISO_DESPACHO]);
    } finally {
      vi.useRealTimers();
    }
  });
});
