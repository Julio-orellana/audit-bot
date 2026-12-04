/**
 * 006 · Aviso automático de inventario bajo (inventario_bajo.ts). Telegram está simulado.
 *
 * Las cifras salen de Postgres: cada prueba registra sus compras y ventas dentro de una
 * transacción que nunca se confirma, y la revisión lee por esa misma conexión como
 * `reportes_lector`. Así no cambian los datos de las demás pruebas, que usan la misma base.
 *
 * Las pruebas marcadas A4b son las de la auditoría A4b: con el código anterior fallan.
 */
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { argumentos, cargar, ErrorBase, TIPOS, type Fila, type NombreConsulta, type Valores } from "../src/consultas";
import { CRON_REPORTE, URL_DESPACHO } from "../src/despachar";
import type { Env } from "../src/env";
import worker from "../src/index";
import {
  ATRAS_AL_EMPEZAR_MS, AVISO_FALLA, AVISO_INCIERTO, AVISO_INCOMPLETO, AVISO_REINICIO, CLAVE_ENVIO, CLAVE_ESTADO, MAX_ENVIOS_POR_REVISION,
  revisarInventario, type EstadoInventario, type ProductoSeguido,
} from "../src/inventario_bajo";
import { hashChat } from "../src/registro";
import { LIMITE_MENSAJE } from "../src/telegram";
import { ADMIN, DUENO, SECRETO, TOKEN, TUTEO, env } from "./utiles";
import wrangler from "../wrangler.toml?raw";

const base = env as unknown as { HYPERDRIVE: Hyperdrive; PRUEBAS_CON_BASE: string; PRUEBAS_BASE_ADMIN: string };
const DUENO_2 = 5550002222;
/** Los de [env.produccion.triggers]: el horario se cambia editando solo wrangler.toml. */
const CRONES = [.../\[env\.produccion\.triggers\]\s*crons = \[([^\]]*)\]/.exec(wrangler)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
const CRON_INVENTARIO = CRONES[1]!;
// Jueves 3/12/2026, 8:05 p. m. en Guatemala.
const AHORA = new Date("2026-12-03T20:05:00-06:00");
const HOY = "2026-12-03";
/** La primera revisión del día siguiente: es completa. */
const MANANA = new Date("2026-12-04T00:05:00-06:00");
/** Desde cuándo cuentan las cargas en casi todas las pruebas: el 3/12 a las 10:00. */
const INICIO = "2026-12-03T10:00:00-06:00";
/** Desde cuándo cuentan en una revisión que empieza sin estado: 24 horas antes (el 2/12 a las 8:05 p. m.). */
const UN_DIA_ANTES = "2026-12-03T02:05:00.000Z";

/**
 * Telegram simulado. `bloqueados` contestan 403 con `ok: false` (un rechazo confirmado).
 * A los `perdidos` el mensaje les LLEGA, pero la respuesta no vuelve. Cualquier otra dirección
 * se anota en `otras`.
 */
function simularRed({ bloqueados = [], perdidos = [] }: { bloqueados?: readonly number[]; perdidos?: readonly number[] } = {}) {
  const recibidos: { chat_id: number; text: string }[] = [];
  const intentos: number[] = [];
  const otras: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    if (!url.startsWith("https://api.telegram.org/")) {
      otras.push(url);
      return new Response(null, { status: 204 });
    }
    const { chat_id, text } = JSON.parse(String(init?.body));
    intentos.push(chat_id);
    if (bloqueados.includes(chat_id)) return Response.json({ ok: false, error_code: 403, description: "bloqueado" }, { status: 403 });
    recibidos.push({ chat_id, text });
    if (perdidos.includes(chat_id)) throw new TypeError(`sin respuesta de https://api.telegram.org/bot${TOKEN}/sendMessage`);
    return Response.json({ ok: true, result: { message_id: recibidos.length } });
  });
  /** Los mensajes que recibió un chat desde la última vez que se preguntó por él. */
  const nuevos = (chat = DUENO) => {
    const textos = recibidos.filter((e) => e.chat_id === chat).map((e) => e.text);
    for (let i = recibidos.length - 1; i >= 0; i--) if (recibidos[i]!.chat_id === chat) recibidos.splice(i, 1);
    return textos;
  };
  return { recibidos, intentos, otras, nuevos };
}

let lineas: string[];
const eventos = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);

const leerEstado = async () => (await env.ESTADO.get<EstadoInventario>(CLAVE_ESTADO, "json"))!;
const leerProducto = async (id: number): Promise<ProductoSeguido | undefined> => (await leerEstado()).productos[id];

/** Deja el estado de una revisión anterior, en la que las cargas cuentan desde `inicio`. */
async function sembrar(cambios: Partial<EstadoInventario> = {}): Promise<void> {
  const estado: EstadoInventario = { v: 2, inicio: INICIO, cursor: cambios.inicio ?? INICIO, completa: HOY, vistos: [], tanda: null, productos: {}, ...cambios };
  await env.ESTADO.put(CLAVE_ESTADO, JSON.stringify(estado));
}

/** KV que cuenta sus operaciones y puede fallar en las que diga `falla`. */
function contarKv(falla: (operacion: "get" | "put", clave: string) => boolean = () => false) {
  const kv = env.ESTADO;
  const operaciones = { get: 0, put: 0, list: 0, delete: 0 };
  const estado = {
    async get(clave: string, ...resto: unknown[]) {
      operaciones.get++;
      if (falla("get", clave)) throw new Error("KV de prueba");
      return (kv.get as (...a: unknown[]) => Promise<unknown>).call(kv, clave, ...resto);
    },
    async put(clave: string, valor: string, opciones?: KVNamespacePutOptions) {
      operaciones.put++;
      if (falla("put", clave)) throw new Error("KV de prueba");
      return kv.put(clave, valor, opciones);
    },
    async list(...a: unknown[]) {
      operaciones.list++;
      return (kv.list as (...b: unknown[]) => Promise<unknown>).call(kv, ...a);
    },
    async delete(clave: string) {
      operaciones.delete++;
      return kv.delete(clave);
    },
  } as unknown as KVNamespace;
  return { estado, operaciones };
}

/** Una fila de `inventario_bajo.sql`, para las pruebas que no leen la base. */
function fila(cambios: Record<string, unknown> = {}): Fila {
  return {
    producto_id: 7, producto: "Cerveza Uno", activo: true, lote_id: 70, lote_ocurrido: "2026-12-03T11:00:00.000123-06:00",
    cargado: 100, cargado_dia: HOY, referencia: 100, existencias: 16, porcentaje: 16, nivel: "bajo", rearmar: false,
    cursor: "2026-12-03T11:00:00.000456-06:00", vistos: [70], ...cambios,
  };
}

/** Una base de mentira que contesta siempre las mismas filas y anota lo que le piden. */
function baseFija(filas: Fila[]) {
  const pedidos: { nombre: string; valores: Valores }[] = [];
  const abrir = async () => ({
    async consulta<F extends Fila>(nombre: NombreConsulta, valores: Valores = {}) {
      pedidos.push({ nombre, valores });
      return filas as F[];
    },
    async cerrar() {},
  });
  return { abrir, pedidos };
}

beforeEach(async () => {
  lineas = [];
  for (const metodo of ["log", "error"] as const) {
    vi.spyOn(console, metodo).mockImplementation((linea: unknown) => { lineas.push(String(linea)); });
  }
  for (const { name } of (await env.ESTADO.list({ prefix: "inventario:" })).keys) await env.ESTADO.delete(name);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const BAJO_16 = "⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 16 de 100 (16 %).\nRecomiendo comprar más mercancía.";
const AGOTADO = "⛔ AGOTADO\nCerveza Uno: ya no quedan unidades (se cargaron 100 hoy).\nRecomiendo comprar más mercancía.";

// ------------------------------------------------------------------ cron

describe("scheduled por event.cron", () => {
  async function correr(cron: string) {
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ scheduledTime: AHORA.getTime(), cron }), { ...env, GITHUB_DISPATCH_TOKEN: "x" }, ctx);
    await waitOnExecutionContext(ctx);
  }

  test("el del reporte pide el reporte y no toca el inventario (CA-5)", async () => {
    const red = simularRed();
    await correr(CRON_REPORTE);
    expect(red.otras).toEqual([URL_DESPACHO]);
    expect(await env.ESTADO.get(CLAVE_ESTADO)).toBeNull();
  });

  test("el del inventario lo revisa y no pide el reporte", async () => {
    const red = simularRed();
    await correr(CRON_INVENTARIO);
    expect(red.otras).toEqual([]);
    // Con base o sin ella, lo que corrió fue la revisión del inventario.
    expect(eventos().map((e) => String(e.evento).split("_")[0])).toContain("inventario");
  });

  test("wrangler.toml: el cron del reporte es el del código, y el del inventario no corre con el bar cerrado (CA-5)", () => {
    expect(CRONES).toEqual([CRON_REPORTE, expect.any(String)]);
    const horas = CRON_INVENTARIO.split(" ")[1];
    const enGuatemala = horas!.split(",").flatMap((tramo) => {
      const [a, b = a] = tramo.split("-").map(Number) as [number, number?];
      return Array.from({ length: b! - a + 1 }, (_, i) => (a + i + 18) % 24);
    });
    expect(enGuatemala.length).toBeGreaterThan(0);
    // Abre a las 10:00 a. m. y cierra a la 1:00 a. m.; la última revisión es a las 2:05.
    expect(enGuatemala.filter((h) => h > 2 && h < 10)).toEqual([]);
  });
});

// ------------------------------------------------------------------ sin base

describe("sin base", () => {
  describe("R2: una revisión que empieza sin estado (la primera después de desplegar)", () => {
    test("pide las cargas de las últimas 24 horas, completas, y avisa en esa misma revisión", async () => {
      const red = simularRed();
      expect(ATRAS_AL_EMPEZAR_MS).toBe(24 * 60 * 60 * 1000);
      const { abrir, pedidos } = baseFija([fila()]);
      await revisarInventario(env, { ahora: AHORA, abrir });
      expect(pedidos).toEqual([{
        nombre: "inventario_bajo", valores: { inicio: UN_DIA_ANTES, cursor: UN_DIA_ANTES, completa: true, estado: "[]", vistos: [] },
      }]);
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(await leerEstado()).toMatchObject({
        v: 2, inicio: UN_DIA_ANTES, cursor: "2026-12-03T11:00:00.000456-06:00", completa: HOY, vistos: [70],
        productos: { 7: { lote_id: 70, referencia: 100, entregas: { bajo: { [await hashChat(DUENO, SECRETO)]: "entregado" } } } },
      });
      expect(eventos()).toEqual([{ evento: "inventario_inicio", duracion_ms: expect.any(Number) }]);
      expect(red.nuevos(ADMIN)).toEqual([]);
    });

    test("sin cargas en esas 24 horas, guarda desde cuándo cuentan y la siguiente ya no empieza de nuevo", async () => {
      const red = simularRed();
      const { abrir, pedidos } = baseFija([]);
      const { estado, operaciones } = contarKv();
      await revisarInventario({ ...env, ESTADO: estado }, { ahora: AHORA, abrir });
      expect(operaciones).toEqual({ get: 2, put: 1, list: 0, delete: 0 });
      expect(await leerEstado()).toEqual({ v: 2, inicio: UN_DIA_ANTES, cursor: UN_DIA_ANTES, completa: HOY, vistos: [], tanda: null, productos: {} });
      await revisarInventario(env, { ahora: new Date(AHORA.getTime() + 3_600_000), abrir });
      expect(pedidos[1]!.valores).toMatchObject({ inicio: UN_DIA_ANTES, cursor: UN_DIA_ANTES, completa: false });
      expect(eventos().map((e) => e.evento)).toEqual(["inventario_inicio", "inventario_revisado"]);
      expect(red.intentos).toEqual([]);
    });

    test("si la base falla, no queda estado: la siguiente vuelve a tomar sus últimas 24 horas", async () => {
      const red = simularRed();
      await revisarInventario(env, { ahora: AHORA, abrir: async () => { throw new ErrorBase("base_no_disponible"); } });
      expect(await env.ESTADO.get(CLAVE_ESTADO)).toBeNull();
      expect(red.nuevos(ADMIN)).toEqual([AVISO_FALLA]);
      const { abrir, pedidos } = baseFija([fila()]);
      await revisarInventario(env, { ahora: new Date(AHORA.getTime() + 3_600_000), abrir });
      expect(pedidos[0]!.valores).toMatchObject({ inicio: "2026-12-03T03:05:00.000Z", completa: true });
      expect(red.nuevos()).toEqual([BAJO_16]);
    });

    test("si se corta después de enviar y antes de guardar, la siguiente no repite el aviso", async () => {
      const red = simularRed();
      const { abrir } = baseFija([fila()]);
      const { estado } = contarKv((operacion, clave) => operacion === "put" && clave === CLAVE_ESTADO);
      await revisarInventario({ ...env, ESTADO: estado }, { ahora: AHORA, abrir });
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(await env.ESTADO.get(CLAVE_ESTADO)).toBeNull();
      expect(red.nuevos(ADMIN)).toEqual([AVISO_FALLA]);
      // Sigue sin estado, pero lo que se apuntó antes de enviar pudo llegar: queda incierto.
      await revisarInventario(env, { ahora: AHORA, abrir });
      expect(red.nuevos()).toEqual([]);
      expect(red.nuevos(DUENO_2)).toHaveLength(1);
      expect((await leerProducto(7))!.entregas).toEqual({
        bajo: { [await hashChat(DUENO, SECRETO)]: "incierta", [await hashChat(DUENO_2, SECRETO)]: "incierta" },
      });
      expect(red.nuevos(ADMIN)).toEqual([AVISO_INCIERTO]);
      await revisarInventario(env, { ahora: AHORA, abrir });
      expect(red.intentos.filter((c) => c !== ADMIN)).toHaveLength(2);
    });
  });

  test("si la base falla, Julio recibe el texto fijo y el estado no cambia", async () => {
    const red = simularRed();
    await sembrar();
    const antes = await env.ESTADO.get(CLAVE_ESTADO);
    await revisarInventario(env, { ahora: AHORA, abrir: async () => { throw new ErrorBase("base_no_disponible"); } });
    expect(red.recibidos).toEqual([{ chat_id: ADMIN, text: AVISO_FALLA }]);
    expect(await env.ESTADO.get(CLAVE_ESTADO)).toBe(antes);
    expect(eventos()).toEqual([{ evento: "inventario_fallido", duracion_ms: expect.any(Number), codigo_error: "base_no_disponible" }]);
  });

  test("si el aviso a Julio tampoco sale, queda en el registro con su código", async () => {
    simularRed({ bloqueados: [ADMIN] });
    await sembrar();
    await revisarInventario(env, { ahora: AHORA, abrir: async () => { throw new ErrorBase("base_tiempo_agotado"); } });
    expect(eventos()).toEqual([
      { evento: "inventario_fallido", duracion_ms: expect.any(Number), codigo_error: "base_tiempo_agotado" },
      { evento: "inventario_falla_sin_aviso", codigo_error: "telegram_http", http: 403 },
    ]);
  });

  test("un estado que no se entiende empieza de nuevo y Julio lo sabe", async () => {
    const red = simularRed();
    for (const roto of ["{", JSON.stringify({ v: 1, cursor: INICIO }), JSON.stringify({ v: 2, inicio: INICIO, cursor: INICIO, completa: HOY, vistos: ["x"], tanda: null, productos: {} })]) {
      await env.ESTADO.put(CLAVE_ESTADO, roto);
      const { abrir, pedidos } = baseFija([]);
      await revisarInventario(env, { ahora: AHORA, abrir });
      // Empieza como una primera revisión: con las cargas de las últimas 24 horas.
      expect(pedidos[0]!.valores).toMatchObject({ inicio: UN_DIA_ANTES, cursor: UN_DIA_ANTES, completa: true, estado: "[]" });
      expect((await leerEstado()).inicio).toBe(UN_DIA_ANTES);
      expect(red.nuevos(ADMIN)).toEqual([AVISO_REINICIO]);
    }
    expect(eventos().at(-1)).toEqual({ evento: "inventario_inicio", duracion_ms: expect.any(Number), codigo_error: "estado_invalido" });
  });

  test("sin ningún chat en TELEGRAM_CHAT_IDS la revisión falla antes de leer la base", async () => {
    const red = simularRed();
    await sembrar();
    const abrir = vi.fn();
    await revisarInventario({ ...env, TELEGRAM_CHAT_IDS: " , " }, { ahora: AHORA, abrir });
    expect(abrir).not.toHaveBeenCalled();
    expect(red.recibidos).toEqual([{ chat_id: ADMIN, text: AVISO_FALLA }]);
    expect(eventos()[0]).toMatchObject({ evento: "inventario_fallido", codigo_error: "config_invalida" });
  });

  test("los textos fijos tratan de usted y no llevan comillas angulares ni datos", () => {
    for (const texto of [AVISO_FALLA, AVISO_INCOMPLETO, AVISO_INCIERTO, AVISO_REINICIO]) {
      expect(texto).not.toMatch(TUTEO);
      expect(texto).not.toMatch(/[«»]/);
      expect(texto).not.toMatch(/\d/);
    }
  });

  describe("A4b-06: TypeScript solo escribe el texto; las cifras y el nivel son los de la consulta", () => {
    test("le pasa a la consulta lo que recuerda y guarda lo que ella contesta, sin tocarlo", async () => {
      simularRed();
      const seguido: ProductoSeguido = { lote_id: 69, lote_ocurrido: "2026-12-03T10:30:00.000001-06:00", cargado: 40, referencia: 55 };
      await sembrar({ cursor: "2026-12-03T10:59:59.999999-06:00", vistos: [69], productos: { 7: seguido } });
      const { abrir, pedidos } = baseFija([fila()]);
      await revisarInventario(env, { ahora: AHORA, abrir });
      expect(pedidos).toEqual([{
        nombre: "inventario_bajo",
        valores: {
          inicio: INICIO, cursor: "2026-12-03T10:59:59.999999-06:00", completa: false, vistos: [69],
          estado: JSON.stringify([{ producto_id: 7, lote_id: 69, ocurrido: "2026-12-03T10:30:00.000001-06:00", cargado: 40, referencia: 55 }]),
        },
      }]);
      const estado = await leerEstado();
      expect(estado).toMatchObject({ cursor: "2026-12-03T11:00:00.000456-06:00", vistos: [70], inicio: INICIO });
      expect(estado.productos[7]).toMatchObject({ lote_id: 70, lote_ocurrido: "2026-12-03T11:00:00.000123-06:00", cargado: 100, referencia: 100 });
    });

    test("la primera revisión de cada día pide la revisión completa", async () => {
      simularRed();
      await sembrar();
      const { abrir, pedidos } = baseFija([]);
      await revisarInventario(env, { ahora: AHORA, abrir });
      await revisarInventario(env, { ahora: MANANA, abrir });
      await revisarInventario(env, { ahora: new Date("2026-12-04T01:05:00-06:00"), abrir });
      expect(pedidos.map((p) => p.valores.completa)).toEqual([false, true, false]);
      expect((await leerEstado()).completa).toBe("2026-12-04");
    });

    test("escribe el porcentaje y las cantidades que llegan, aunque no cuadren entre sí", async () => {
      const red = simularRed();
      await sembrar();
      // Si TypeScript volviera a dividir, diría 16 %: dice lo que dice la consulta.
      await revisarInventario(env, { ahora: AHORA, abrir: baseFija([fila({ porcentaje: 37, referencia: 1234 })]).abrir });
      expect(red.nuevos()).toEqual(["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 16 de 1,234 (37 %).\nRecomiendo comprar más mercancía."]);
    });

    test.each([
      ["normal, con cantidades que parecen bajas", { nivel: "normal", existencias: 1, referencia: 1000, porcentaje: 0 }, []],
      ["bajo, con cantidades que parecen altas", { nivel: "bajo", existencias: 900, referencia: 1000, porcentaje: 90 },
        ["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 900 de 1,000 (90 %).\nRecomiendo comprar más mercancía."]],
      ["agotado, aunque diga que quedan", { nivel: "agotado", existencias: 5 }, [AGOTADO]],
      ["bajo con el porcentaje en 0", { nivel: "bajo", existencias: 1, referencia: 1200, porcentaje: 0 },
        ["⚠️ INVENTARIO BAJO\nCerveza Uno: queda 1 de 1,200 (menos de 1 %).\nRecomiendo comprar más mercancía."]],
      ["bajo sin porcentaje", { nivel: "bajo", porcentaje: null }, ["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 16 de 100.\nRecomiendo comprar más mercancía."]],
    ])("el nivel manda: %s", async (_caso, cambios, esperado) => {
      const red = simularRed();
      await sembrar();
      await revisarInventario(env, { ahora: AHORA, abrir: baseFija([fila(cambios)]).abrir });
      expect(red.nuevos()).toEqual(esperado);
    });

    test("el día de la carga es el que da la consulta", async () => {
      const red = simularRed();
      await sembrar();
      await revisarInventario(env, { ahora: AHORA, abrir: baseFija([fila({ nivel: "agotado", cargado: 1, cargado_dia: "2026-11-30" })]).abrir });
      expect(red.nuevos()).toEqual(["⛔ AGOTADO\nCerveza Uno: ya no quedan unidades (se cargó 1 el lunes 30).\nRecomiendo comprar más mercancía."]);
    });

    test("`rearmar` de la consulta vuelve a dejar listos los avisos de la misma carga", async () => {
      const red = simularRed();
      const h = await hashChat(DUENO, SECRETO);
      const h2 = await hashChat(DUENO_2, SECRETO);
      const entregas = { agotado: { [h]: "entregado", [h2]: "entregado" } } as const;
      await sembrar({ productos: { 7: { lote_id: 70, lote_ocurrido: "x", cargado: 100, referencia: 100, entregas } } });
      await revisarInventario(env, { ahora: AHORA, abrir: baseFija([fila({ nivel: "normal", rearmar: true, referencia: 150 })]).abrir });
      expect(red.intentos).toEqual([]);
      expect((await leerProducto(7))!.entregas).toBeUndefined();
      await revisarInventario(env, { ahora: AHORA, abrir: baseFija([fila({ nivel: "bajo", referencia: 150, existencias: 30, porcentaje: 20 })]).abrir });
      expect(red.nuevos()).toEqual(["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 30 de 150 (20 %).\nRecomiendo comprar más mercancía."]);
    });
  });

  describe("A4b-05: operaciones de KV por revisión", () => {
    const muchos = (n: number, cambios: Record<string, unknown> = {}) =>
      Array.from({ length: n }, (_, i) => fila({ producto_id: 1000 + i, producto: `Producto ${1000 + i}`, lote_id: 5000 + i, ...cambios }));

    test.each([0, 50, 500])("con %i productos seguidos y sin cambios: 2 lecturas, ninguna escritura y ningún list", async (n) => {
      simularRed();
      const filas = muchos(n, { nivel: "normal", existencias: 90, porcentaje: 90 });
      await sembrar();
      // Una revisión para que el estado ya tenga los productos…
      await revisarInventario(env, { ahora: AHORA, abrir: baseFija(filas).abrir });
      // …y la que se mide.
      const { estado, operaciones } = contarKv();
      await revisarInventario({ ...env, ESTADO: estado }, { ahora: AHORA, abrir: baseFija(filas).abrir });
      expect(operaciones).toEqual({ get: 2, put: 0, list: 0, delete: 0 });
      expect(Object.keys((await leerEstado()).productos)).toHaveLength(n);
    });

    test.each([1, 50, 500])("con %i productos que pasan a agotados: 2 lecturas y 2 escrituras", async (n) => {
      const red = simularRed();
      await sembrar();
      const { estado, operaciones } = contarKv();
      await revisarInventario({ ...env, ESTADO: estado }, { ahora: AHORA, abrir: baseFija(muchos(n, { nivel: "agotado", existencias: 0, porcentaje: 0 })).abrir });
      expect(operaciones).toEqual({ get: 2, put: 2, list: 0, delete: 0 });
      // Todos quedaron revisados y avisados, no solo los de una primera página.
      const productos = Object.values((await leerEstado()).productos);
      expect(productos).toHaveLength(n);
      const h = await hashChat(DUENO, SECRETO);
      expect(productos.every((p) => p.entregas?.agotado?.[h] === "entregado")).toBe(true);
      expect(red.nuevos().join("\n").match(/Producto \d+: ya no quedan/g)).toHaveLength(n);
      expect(red.intentos.length).toBeLessThanOrEqual(MAX_ENVIOS_POR_REVISION);
    });

    test("cada aviso cabe en un mensaje de Telegram, y lo que pasa del tope de envíos sale en la revisión siguiente", async () => {
      const red = simularRed();
      await sembrar();
      const largo = "x".repeat(150);
      const filas = Array.from({ length: 500 }, (_, i) => fila({
        producto_id: 1000 + i, producto: `Producto ${1000 + i} ${largo}`, lote_id: 5000 + i, nivel: "agotado", existencias: 0, porcentaje: 0,
      }));
      const { abrir } = baseFija(filas);
      await revisarInventario(env, { ahora: AHORA, abrir });
      expect(red.intentos).toHaveLength(MAX_ENVIOS_POR_REVISION);
      const primera = red.nuevos();
      expect(primera).toHaveLength(MAX_ENVIOS_POR_REVISION / 2);
      expect(primera.every((m) => m.length <= LIMITE_MENSAJE)).toBe(true);
      await revisarInventario(env, { ahora: AHORA, abrir });
      const segunda = red.nuevos();
      const avisados = [...primera, ...segunda].join("\n").match(/Producto \d+ /g)!;
      // Ninguno dos veces y ninguno de menos.
      expect(avisados).toHaveLength(500);
      expect(new Set(avisados).size).toBe(500);
      await revisarInventario(env, { ahora: AHORA, abrir });
      expect(red.nuevos()).toEqual([]);
    });
  });
});

// ------------------------------------------------------------------ contra Postgres

describe.skipIf(base.PRUEBAS_CON_BASE !== "1")("por la conexión de producción (Hyperdrive, solo lectura)", () => {
  test("lee los lotes de los casos de referencia, deja las referencias y no avisa; el registro no lleva conteos (A4b-12)", async () => {
    const red = simularRed();
    await sembrar({ inicio: "2026-11-17T00:00:00-06:00" });
    await revisarInventario(env, { ahora: AHORA });
    expect(eventos()).toEqual([{ evento: "inventario_revisado", duracion_ms: expect.any(Number) }]);
    expect(await leerProducto(1)).toMatchObject({ lote_id: 1, referencia: 100 });
    expect(await leerProducto(2)).toMatchObject({ lote_id: 2, referencia: 24 });
    expect(red.intentos).toEqual([]);
  });
});

describe.skipIf(!base.PRUEBAS_BASE_ADMIN)("contra Postgres", () => {
  let cliente: Client;
  const PRODUCTO = 9001;
  const OTRO = 9002;
  const CUBETAZO = 9003;

  beforeEach(async () => {
    cliente = new Client({ connectionString: base.PRUEBAS_BASE_ADMIN, types: TIPOS });
    cliente.on("error", () => {});
    await cliente.connect();
    await cliente.query("BEGIN");
    await cliente.query(`
      INSERT INTO public.inventario_producto
        (id, nombre, precio_venta_actual, activo, creado_en, categoria_id, producto_base_id, factor_equivalencia)
      VALUES (${PRODUCTO}, 'Cerveza Uno', 20, true, now(), 1, NULL, 1),
             (${OTRO}, 'Cerveza Dos', 20, true, now(), 1, NULL, 1),
             (${CUBETAZO}, 'Cubetazo Uno', 100, true, now(), 2, ${PRODUCTO}, 6)`);
    await sembrar();
  });
  afterEach(async () => {
    await cliente.query("ROLLBACK");
    await cliente.end();
  });

  let siguiente = 900_000;
  /** Una hora en Guatemala, con los decimales que se escriban. Sin día, el 3/12/2026. */
  const hora = (h: string) => (h.includes("T") ? `${h}-06:00` : `2026-12-03T${h}-06:00`);

  /** `llego`: cuándo entró al servidor, si no fue en el momento. */
  async function carga(producto: number, cantidad: number, ocurrio: string, llego = ocurrio): Promise<number> {
    const id = siguiente++;
    await cliente.query(`
      INSERT INTO public.inventario_lotecompra
        (id, fecha, cantidad, costo_unitario, creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
      VALUES ($1, '2026-12-03', $2, 10, $3, 1, $4, gen_random_uuid(), $5, false)`, [id, cantidad, hora(llego), producto, hora(ocurrio)]);
    return id;
  }

  async function venta(producto: number, cantidad: number, ocurrio: string) {
    await cliente.query(`
      INSERT INTO public.inventario_movimientosalida
        (id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot, creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
      VALUES ($1, '2026-12-03', 'venta', $2, 20, 10, $3, 1, $4, gen_random_uuid(), $3, false)`, [siguiente++, cantidad, hora(ocurrio), producto]);
  }

  /** Una revisión que lee por la conexión de la prueba, como `reportes_lector`. */
  async function revisar(entorno: Env = env, ahora = AHORA): Promise<void> {
    await revisarInventario(entorno, {
      ahora,
      abrir: async () => ({
        async consulta<F extends Fila>(nombre: NombreConsulta, valores: Valores = {}) {
          const consulta = cargar(nombre);
          await cliente.query("SET LOCAL ROLE reportes_lector");
          try {
            return (await cliente.query(consulta.sql, argumentos(consulta, valores))).rows as F[];
          } finally {
            await cliente.query("RESET ROLE");
          }
        },
        async cerrar() {},
      }),
    });
  }

  test("CA-1, CA-3 y CA-4: un aviso al llegar al 20 %, otro al agotarse, y una carga nueva los re-arma", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 78, "12:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([]); // quedan 22

    await venta(PRODUCTO, 6, "13:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([BAJO_16]);
    await revisar();
    await venta(PRODUCTO, 3, "14:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([]);

    await venta(PRODUCTO, 13, "15:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([AGOTADO]);
    await venta(PRODUCTO, 1, "15:30:00");
    await revisar();
    expect(red.nuevos()).toEqual([]);

    await carga(PRODUCTO, 51, "16:00:00"); // −1 + 51
    await venta(PRODUCTO, 40, "17:00:00");
    await revisar();
    expect(red.nuevos()).toEqual(["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 10 de 50 (20 %).\nRecomiendo comprar más mercancía."]);
    await venta(PRODUCTO, 10, "18:00:00");
    await revisar();
    expect(red.nuevos()).toEqual(["⛔ AGOTADO\nCerveza Uno: ya no quedan unidades (se cargaron 51 hoy).\nRecomiendo comprar más mercancía."]);
    // El otro dueño recibió lo mismo, y Julio nada.
    expect(red.nuevos(DUENO_2)).toHaveLength(4);
    expect(red.nuevos(ADMIN)).toEqual([]);
  });

  test("CA-2: quedaban 10 y se cargan 100: avisa con 22, no con 23", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 10, "09:00:00"); // antes de que cuenten las cargas
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 87, "12:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([]);
    await venta(PRODUCTO, 1, "13:00:00");
    await revisar();
    expect(red.nuevos()).toEqual(["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 22 de 110 (20 %).\nRecomiendo comprar más mercancía."]);
  });

  test("R2: una carga anterior al inicio no arma ningún aviso, ni en la revisión completa", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "09:00:00");
    await venta(PRODUCTO, 100, "12:00:00");
    await revisar();
    await revisar(env, MANANA);
    expect(red.intentos).toEqual([]);
    expect(await leerProducto(PRODUCTO)).toBeUndefined();
  });

  describe("R2 (decisión del 3/12/2026): la primera revisión toma las cargas de las últimas 24 horas", () => {
    beforeEach(async () => { await env.ESTADO.delete(CLAVE_ESTADO); });

    test("avisa de una carga de ayer por la noche, no de una de hace 25 horas, y no lo repite", async () => {
      const red = simularRed();
      // AHORA es el 3/12 a las 8:05 p. m.: cuentan las cargas que llegaron después del 2/12 a las 8:05 p. m.
      await carga(OTRO, 100, "2026-12-02T19:00:00");
      await venta(OTRO, 100, "2026-12-02T22:00:00");
      await carga(PRODUCTO, 100, "2026-12-02T21:00:00");
      await venta(PRODUCTO, 84, "2026-12-03T12:00:00");
      await revisar();
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
      expect(red.nuevos(ADMIN)).toEqual([]);
      const estado = await leerEstado();
      expect(estado.inicio).toBe(UN_DIA_ANTES);
      expect(Object.keys(estado.productos)).toEqual([String(PRODUCTO)]);
      expect(eventos()).toEqual([{ evento: "inventario_inicio", duracion_ms: expect.any(Number) }]);

      await revisar();
      await revisar(env, MANANA);
      expect(red.intentos).toHaveLength(2);
      // Lo que se venda después sigue su curso: al agotarse, el otro aviso.
      await venta(PRODUCTO, 16, "2026-12-03T20:30:00");
      await revisar(env, MANANA);
      expect(red.nuevos()).toEqual(["⛔ AGOTADO\nCerveza Uno: ya no quedan unidades (se cargaron 100 el miércoles 2).\nRecomiendo comprar más mercancía."]);
    });

    test("lo que cuenta es cuándo llegó la carga al servidor, no cuándo ocurrió", async () => {
      const red = simularRed();
      // Ocurrió hace dos días y llegó hace una hora: entra. Ocurrió hace una hora… no puede haber llegado antes.
      await carga(PRODUCTO, 100, "2026-12-01T21:00:00", "2026-12-03T19:00:00");
      await venta(PRODUCTO, 100, "2026-12-03T19:30:00");
      await revisar();
      expect(red.nuevos()).toHaveLength(1);
      expect((await leerProducto(PRODUCTO))!.cargado).toBe(100);
    });

    test("una carga justo en el borde de las 24 horas no cuenta; un microsegundo después, sí", async () => {
      simularRed();
      await carga(OTRO, 100, "2026-12-02T20:05:00.000000");
      await carga(PRODUCTO, 100, "2026-12-02T20:05:00.000001");
      await revisar();
      expect(Object.keys((await leerEstado()).productos)).toEqual([String(PRODUCTO)]);
    });
  });

  test("regla del proyecto: un nombre que trae comillas angulares de la base llega con comillas rectas", async () => {
    const red = simularRed();
    // Como lo escribiría alguien en Audit App.
    await cliente.query("UPDATE public.inventario_producto SET nombre = 'Cerveza «Uno» de «barril»' WHERE id = $1", [PRODUCTO]);
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 84, "12:00:00");
    await revisar();
    await venta(PRODUCTO, 16, "13:00:00");
    await revisar();
    const enviados = red.recibidos.map((e) => e.text);
    expect(enviados.slice(0, 1)).toEqual(['⚠️ INVENTARIO BAJO\nCerveza "Uno" de "barril": quedan 16 de 100 (16 %).\nRecomiendo comprar más mercancía.']);
    expect(enviados).toHaveLength(4);
    for (const texto of enviados) expect(texto).not.toMatch(/[«»]/);
  });

  test("CA-6: lo que se vende en una presentación descuenta de su base", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(CUBETAZO, 14, "12:00:00"); // 14 × 6 = 84
    await revisar();
    expect(red.nuevos()).toEqual([BAJO_16]);
  });

  test("no son cargas: el lote de una presentación ni uno de 0 unidades", async () => {
    simularRed();
    await carga(CUBETAZO, 5, "11:00:00");
    await carga(OTRO, 0, "11:30:00");
    await revisar();
    expect((await leerEstado()).productos).toEqual({});
  });

  test("CA-7 y A4b-12: la revisión solo necesita leer, y el registro lleva evento y duración, sin conteos ni nombres", async () => {
    simularRed();
    await carga(PRODUCTO, 137, "11:00:00");
    await venta(PRODUCTO, 118, "12:00:00");
    await revisar();
    expect(eventos()).toEqual([{ evento: "inventario_revisado", duracion_ms: expect.any(Number) }]);
    // Ni lotes, ni productos, ni avisos, ni las cifras de la carga: solo esas dos claves.
    expect(lineas.join("\n")).not.toMatch(/lotes|productos|avisos|137|118|Cerveza/);
    // El rol con que se leyó todo no puede escribir.
    await cliente.query("SAVEPOINT s; SET LOCAL ROLE reportes_lector");
    await expect(cliente.query("UPDATE public.inventario_producto SET activo = false")).rejects.toMatchObject({ code: "42501" });
    await cliente.query("ROLLBACK TO s");
  });

  describe("A4b-02: ninguna carga se queda sin ver", () => {
    test("una segunda carga que se hace visible después con el mismo creado_en", async () => {
      simularRed();
      const primero = await carga(PRODUCTO, 100, "11:00:00.123456");
      await revisar();
      expect((await leerEstado()).cursor).toContain(".123456");
      expect((await leerEstado()).vistos).toEqual([primero]);
      const segundo = await carga(OTRO, 50, "11:00:00.123456");
      await revisar();
      expect(await leerProducto(OTRO)).toMatchObject({ lote_id: segundo, referencia: 50 });
    });

    test("una carga que se hace visible más tarde con un id menor", async () => {
      simularRed();
      await carga(PRODUCTO, 100, "11:00:00");
      await revisar();
      const nuevo = await carga(PRODUCTO, 50, "12:00:00");
      // Como una secuencia reservada antes y publicada después.
      await cliente.query("UPDATE public.inventario_lotecompra SET id = 800000 WHERE id = $1", [nuevo]);
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: 800000, referencia: 150, cargado: 50 });
    });

    test("una carga con el creado_en anterior al cursor, dentro de la ventana", async () => {
      simularRed();
      await carga(PRODUCTO, 100, "15:00:00");
      await revisar();
      // Su transacción terminó tarde: entró con la hora de las 11:30.
      const tarde = await carga(OTRO, 30, "11:30:00");
      await revisar();
      expect(await leerProducto(OTRO)).toMatchObject({ lote_id: tarde, referencia: 30 });
    });

    test("el solapamiento no cuenta dos veces: una carga atrasada suma una sola vez a una referencia que ya salió de la ventana", async () => {
      simularRed();
      await sembrar({ inicio: hora("2026-12-01T10:00:00") });
      const vigente = await carga(PRODUCTO, 100, "2026-12-01T11:00:00");
      await revisar();
      // Otra carga mueve el cursor al día 3: la del día 1 ya no se vuelve a leer.
      await carga(OTRO, 10, "12:00:00");
      await revisar();
      expect((await leerEstado()).vistos).not.toContain(vigente);
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: vigente, referencia: 100 });

      const atrasada = await carga(PRODUCTO, 25, "2026-12-01T10:30:00", "13:00:00");
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: vigente, referencia: 125, cargado: 100 });
      // Vuelve a salir en cada revisión mientras esté en la ventana, y ya no suma.
      await revisar();
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: vigente, referencia: 125 });
      expect((await leerEstado()).vistos).toContain(atrasada);
      // Y la revisión completa, que la calcula de nuevo, dice lo mismo.
      await revisar(env, MANANA);
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: vigente, referencia: 125 });
    });

    test("un atraso más largo que la ventana lo recupera la revisión completa del día siguiente", async () => {
      const red = simularRed();
      await sembrar({ inicio: hora("2026-12-01T10:00:00") });
      const vigente = await carga(PRODUCTO, 100, "2026-12-01T11:00:00");
      await revisar();
      // El lote de una presentación no es una carga, pero mueve el cursor al día 3.
      await carga(CUBETAZO, 1, "12:00:00");
      await revisar();
      expect((await leerEstado()).cursor).toContain("2026-12-03");
      // Se hacen visibles ahora con un creado_en de hace más de 24 horas: la ventana no las alcanza.
      const vieja = await carga(PRODUCTO, 60, "2026-12-01T10:30:00", "2026-12-02T09:00:00");
      const deOtro = await carga(OTRO, 40, "2026-12-01T13:00:00", "2026-12-02T09:30:00");
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: vigente, referencia: 100 });
      expect(await leerProducto(OTRO)).toBeUndefined();
      expect((await leerEstado()).vistos).not.toContain(vieja);
      // La primera revisión del día siguiente es completa.
      await revisar(env, MANANA);
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: vigente, referencia: 160 });
      expect(await leerProducto(OTRO)).toMatchObject({ lote_id: deOtro, referencia: 40 });
      expect((await leerEstado()).completa).toBe("2026-12-04");
      expect(red.intentos).toEqual([]);
    });

    test("la revisión completa corrige la referencia de una carga cuya cantidad se editó", async () => {
      simularRed();
      await sembrar({ inicio: hora("2026-12-01T10:00:00") });
      const lote = await carga(PRODUCTO, 100, "2026-12-01T11:00:00");
      await revisar();
      await carga(OTRO, 10, "12:00:00");
      await revisar();
      await cliente.query("UPDATE public.inventario_lotecompra SET cantidad = 80 WHERE id = $1", [lote]);
      // Fuera de la ventana, la revisión de cada hora conserva la que tenía.
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: lote, referencia: 100 });
      await revisar(env, MANANA);
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: lote, referencia: 80, cargado: 80 });
    });
  });

  describe("A4b-03: el orden y las horas son los de Postgres, con microsegundos", () => {
    test("dos cargas en el mismo milisegundo: la vigente es la que ocurrió de último, no la de id mayor", async () => {
      simularRed();
      const ultimaReal = await carga(PRODUCTO, 100, "11:00:00.000900");
      const anteriorReal = await carga(PRODUCTO, 50, "11:00:00.000100");
      expect(anteriorReal).toBeGreaterThan(ultimaReal);
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: ultimaReal, referencia: 150, cargado: 100 });
    });

    test("llegan en revisiones distintas: la que ocurrió 800 µs antes es una carga atrasada", async () => {
      simularRed();
      const ultimaReal = await carga(PRODUCTO, 100, "11:00:00.000900");
      await revisar();
      await carga(PRODUCTO, 50, "11:00:00.000100", "12:00:00");
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: ultimaReal, referencia: 150, cargado: 100 });
    });

    test("lo que se guarda en KV es el texto de SQL, con sus microsegundos", async () => {
      simularRed();
      await carga(PRODUCTO, 100, "11:00:00.000900", "11:00:01.654321");
      await revisar();
      const estado = await leerEstado();
      expect(estado.productos[PRODUCTO]!.lote_ocurrido).toMatch(/\.0009\d*[+-]\d\d:\d\d$/);
      expect(estado.cursor).toMatch(/\.654321[+-]\d\d:\d\d$/);
      // Un Date escribiría «.000Z» y «.654Z».
      expect(JSON.stringify(estado.productos)).not.toMatch(/\.\d{3}Z/);
      expect(estado.cursor).not.toMatch(/Z$/);
    });
  });

  test("dos lotes en la misma revisión: la referencia es lo que había después del último", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 40, "11:00:00");
    await venta(PRODUCTO, 10, "11:30:00");
    const ultimo = await carga(PRODUCTO, 70, "12:00:00");
    await revisar();
    expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: ultimo, referencia: 100 });
    await venta(PRODUCTO, 84, "13:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([BAJO_16]);
  });

  describe("lote atrasado", () => {
    test("suma a la referencia sin cambiar el lote, y no repite el aviso si sigue bajo", async () => {
      const red = simularRed();
      const lote = await carga(PRODUCTO, 100, "12:00:00");
      await venta(PRODUCTO, 95, "13:00:00");
      await revisar();
      expect(red.nuevos()).toHaveLength(1);

      await carga(PRODUCTO, 10, "11:00:00", "14:00:00"); // quedan 15 de 110
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: lote, referencia: 110 });
      expect(red.nuevos()).toEqual([]);
    });

    test("si deja el producto por encima del umbral, los avisos vuelven a estar listos", async () => {
      const red = simularRed();
      const lote = await carga(PRODUCTO, 100, "12:00:00");
      await venta(PRODUCTO, 100, "13:00:00");
      await revisar();
      expect(red.nuevos()).toEqual([AGOTADO]);

      await carga(PRODUCTO, 50, "11:00:00", "14:00:00"); // quedan 50 de 150
      await revisar();
      const producto = await leerProducto(PRODUCTO);
      expect(producto).toMatchObject({ lote_id: lote, referencia: 150 });
      expect(producto!.entregas).toBeUndefined();
      expect(red.nuevos()).toEqual([]);
      await venta(PRODUCTO, 20, "15:00:00");
      await revisar();
      expect(red.nuevos()).toEqual(["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 30 de 150 (20 %).\nRecomiendo comprar más mercancía."]);
    });

    test("si llega en la misma revisión que el más reciente, no se suma dos veces", async () => {
      simularRed();
      const reciente = await carga(PRODUCTO, 100, "12:00:00");
      await carga(PRODUCTO, 10, "11:00:00", "12:30:00");
      await revisar();
      await revisar();
      expect(await leerProducto(PRODUCTO)).toMatchObject({ lote_id: reciente, referencia: 110 });
    });
  });

  test("varios productos: un solo mensaje, con un renglón por producto", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await carga(OTRO, 1200, "11:00:00");
    await venta(PRODUCTO, 100, "12:00:00");
    await venta(OTRO, 1199, "12:00:00");
    await revisar();
    const [mensaje, ...mas] = red.nuevos();
    expect(mas).toEqual([]);
    expect(mensaje).toBe(
      "⛔ AGOTADO\nCerveza Uno: ya no quedan unidades (se cargaron 100 hoy).\n\n" +
      "⚠️ INVENTARIO BAJO\nCerveza Dos: queda 1 de 1,200 (menos de 1 %).\n\n" +
      "Recomiendo comprar más mercancía.",
    );
    expect(mensaje).not.toMatch(/[«»]/);
    expect(mensaje).not.toMatch(TUTEO);
  });

  test("de más del 20 % a 0 entre dos revisiones sale solo AGOTADO, y después no sale el de INVENTARIO BAJO", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 100, "12:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([AGOTADO]);
    // Un sobrante confirmado lo deja en 5: bajo, pero de esa carga ya se avisó lo más grave.
    await cliente.query(`
      INSERT INTO public.inventario_movimientosalida
        (id, fecha, tipo, cantidad, costo_unitario_snapshot, creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
      VALUES ($1, '2026-12-03', 'ajuste', -5, 10, $2, 1, $3, gen_random_uuid(), $2, false)`, [siguiente++, hora("13:00:00"), PRODUCTO]);
    await revisar();
    expect(red.nuevos()).toEqual([]);
  });

  test("R5: un producto inactivo no avisa; si se reactiva, sí", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 100, "12:00:00");
    await cliente.query("UPDATE public.inventario_producto SET activo = false WHERE id = $1", [PRODUCTO]);
    await revisar();
    expect(red.intentos).toEqual([]);
    await cliente.query("UPDATE public.inventario_producto SET activo = true WHERE id = $1", [PRODUCTO]);
    await revisar();
    expect(red.nuevos()).toEqual([AGOTADO]);
  });

  describe("destinos (A4b-01)", () => {
    beforeEach(async () => {
      await carga(PRODUCTO, 100, "11:00:00");
      await venta(PRODUCTO, 84, "12:00:00");
    });
    const chats = (red: ReturnType<typeof simularRed>) => red.recibidos.map((e) => e.chat_id).sort();

    test("solo los chats de TELEGRAM_CHAT_IDS; el administrador no recibe copia", async () => {
      const red = simularRed();
      await revisar();
      expect(chats(red)).toEqual([DUENO, DUENO_2]);
    });

    test("una variable de copia que quedara configurada ya no hace nada", async () => {
      const red = simularRed();
      await revisar({ ...env, ALERTAS_COPIA_ADMIN: "true" } as Env);
      expect(chats(red)).toEqual([DUENO, DUENO_2]);
    });

    test("si Julio también está en TELEGRAM_CHAT_IDS, lo recibe una vez, como dueño", async () => {
      const red = simularRed();
      await revisar({ ...env, TELEGRAM_CHAT_IDS: `${DUENO},${ADMIN}, ${ADMIN}` });
      expect(chats(red)).toEqual([DUENO, ADMIN]);
    });
  });

  describe("A4b-04: entrega por carga, umbral y destinatario", () => {
    beforeEach(async () => {
      await carga(PRODUCTO, 100, "11:00:00");
      await venta(PRODUCTO, 84, "12:00:00");
    });
    const hashes = async () => [await hashChat(DUENO, SECRETO), await hashChat(DUENO_2, SECRETO)] as const;

    test("lo entregado queda anotado por destinatario con el hash del chat, nunca su id", async () => {
      simularRed();
      await revisar();
      const [h, h2] = await hashes();
      expect((await leerProducto(PRODUCTO))!.entregas).toEqual({ bajo: { [h]: "entregado", [h2]: "entregado" } });
      const guardado = `${await env.ESTADO.get(CLAVE_ESTADO)}${await env.ESTADO.get(CLAVE_ENVIO)}`;
      for (const chat of [DUENO, DUENO_2, ADMIN]) expect(guardado).not.toContain(String(chat));
    });

    test("si a un dueño no le llega, se reintenta solo a él; a los demás no se les repite", async () => {
      let red = simularRed({ bloqueados: [DUENO_2] });
      await revisar();
      const [h, h2] = await hashes();
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(red.nuevos(DUENO_2)).toEqual([]);
      expect((await leerProducto(PRODUCTO))!.entregas).toEqual({ bajo: { [h]: "entregado", [h2]: "pendiente" } });
      // Julio se entera con un texto fijo, sin el aviso.
      expect(red.nuevos(ADMIN)).toEqual([AVISO_INCOMPLETO]);
      expect(eventos().at(-1)).toEqual({ evento: "inventario_revisado", duracion_ms: expect.any(Number), codigo_error: "aviso_pendiente" });

      // Sigue bloqueado: se intenta otra vez, solo a él, y a Julio no se le repite el texto.
      await revisar();
      expect(red.intentos.filter((c) => c === DUENO)).toHaveLength(1);
      expect(red.intentos.filter((c) => c === DUENO_2)).toHaveLength(2);
      expect(red.nuevos(ADMIN)).toEqual([]);

      // Desbloquea al bot: le llega a él, y solo a él.
      vi.mocked(fetch).mockRestore();
      red = simularRed();
      await revisar();
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
      expect(red.intentos).toEqual([DUENO_2]);
      expect((await leerProducto(PRODUCTO))!.entregas).toEqual({ bajo: { [h]: "entregado", [h2]: "entregado" } });
      await revisar();
      expect(red.nuevos(DUENO_2)).toEqual([]);
    });

    test("si no le llega a nadie, la próxima revisión lo manda", async () => {
      let red = simularRed({ bloqueados: [DUENO, DUENO_2] });
      await revisar();
      expect(red.nuevos(ADMIN)).toEqual([AVISO_INCOMPLETO]);
      vi.mocked(fetch).mockRestore();
      red = simularRed();
      await revisar();
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
    });

    test("una respuesta perdida queda como entrega incierta: no se duplica y Julio lo sabe", async () => {
      const red = simularRed({ perdidos: [DUENO_2] });
      await revisar();
      const [h, h2] = await hashes();
      // El mensaje sí le llegó; lo que no llegó fue la respuesta.
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
      expect((await leerProducto(PRODUCTO))!.entregas).toEqual({ bajo: { [h]: "entregado", [h2]: "incierta" } });
      expect(red.nuevos(ADMIN)).toEqual([AVISO_INCIERTO]);
      expect(eventos().at(-1)).toEqual({ evento: "inventario_revisado", duracion_ms: expect.any(Number), codigo_error: "aviso_incierto" });
      expect(lineas.join("\n")).not.toContain(TOKEN);
      await revisar();
      await revisar();
      expect(red.nuevos(DUENO_2)).toEqual([]);
      expect(red.nuevos(ADMIN)).toEqual([]);
    });

    test("si KV falla después de la entrega, el aviso no se repite en la revisión siguiente", async () => {
      const red = simularRed();
      const { estado } = contarKv((operacion, clave) => operacion === "put" && clave === CLAVE_ESTADO);
      await revisar({ ...env, ESTADO: estado });
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
      expect(red.nuevos(ADMIN)).toEqual([AVISO_FALLA]);
      expect(eventos().at(-1)).toMatchObject({ evento: "inventario_fallido", codigo_error: "kv" });
      expect((await leerEstado()).productos).toEqual({});

      // KV ya funciona. Lo que se apuntó antes de enviar no tiene resultado: queda incierto.
      await revisar();
      expect(red.nuevos()).toEqual([]);
      expect(red.nuevos(DUENO_2)).toEqual([]);
      const [h, h2] = await hashes();
      expect((await leerProducto(PRODUCTO))!.entregas).toEqual({ bajo: { [h]: "incierta", [h2]: "incierta" } });
      expect(red.nuevos(ADMIN)).toEqual([AVISO_INCIERTO]);
      await revisar();
      expect(red.intentos.filter((c) => c !== ADMIN)).toHaveLength(2);
      expect(red.nuevos(ADMIN)).toEqual([]);
    });

    test("si KV falla al apuntar el envío, no se envía nada y la próxima revisión lo manda", async () => {
      const red = simularRed();
      const { estado } = contarKv((operacion, clave) => operacion === "put" && clave === CLAVE_ENVIO);
      await revisar({ ...env, ESTADO: estado });
      expect(red.intentos).toEqual([ADMIN]);
      expect(red.nuevos(ADMIN)).toEqual([AVISO_FALLA]);
      await revisar();
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
      expect(red.nuevos(ADMIN)).toEqual([]);
    });

    test("si KV no se puede leer, la revisión falla sin consultar la base ni enviar", async () => {
      const red = simularRed();
      const { estado } = contarKv((operacion) => operacion === "get");
      await revisar({ ...env, ESTADO: estado });
      expect(red.intentos).toEqual([ADMIN]);
      expect(eventos().at(-1)).toMatchObject({ evento: "inventario_fallido", codigo_error: "kv" });
    });

    test("el estado es de esa carga: con una carga nueva, a todos les toca otra vez", async () => {
      const red = simularRed({ perdidos: [DUENO_2] });
      await revisar();
      expect(red.nuevos(DUENO_2)).toEqual([BAJO_16]);
      await carga(PRODUCTO, 34, "13:00:00"); // 16 + 34 = 50
      await venta(PRODUCTO, 40, "14:00:00");
      vi.mocked(fetch).mockRestore();
      const otra = simularRed();
      await revisar();
      const esperado = "⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 10 de 50 (20 %).\nRecomiendo comprar más mercancía.";
      expect(otra.nuevos()).toEqual([esperado]);
      expect(otra.nuevos(DUENO_2)).toEqual([esperado]);
    });

    test("un dueño que entra después a la lista recibe lo que sigue pendiente para él", async () => {
      const red = simularRed();
      await revisar({ ...env, TELEGRAM_CHAT_IDS: String(DUENO) });
      expect(red.intentos).toEqual([DUENO]);
      await revisar();
      expect(red.intentos).toEqual([DUENO, DUENO_2]);
    });
  });
});
