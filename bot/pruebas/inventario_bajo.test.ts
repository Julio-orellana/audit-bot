/**
 * 006 · Aviso automático de inventario bajo (inventario_bajo.ts). Telegram está simulado.
 *
 * Las cifras salen de Postgres: cada prueba registra sus compras y ventas dentro de una
 * transacción que nunca se confirma, y la revisión lee por esa misma conexión como
 * `reportes_lector`. Así no cambian los datos de las demás pruebas, que usan la misma base.
 */
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { argumentos, cargar, ErrorBase, TIPOS, type Fila, type NombreConsulta, type Valores } from "../src/consultas";
import { CRON_REPORTE, URL_DESPACHO } from "../src/despachar";
import type { Env } from "../src/env";
import worker from "../src/index";
import {
  AVISO_FALLA, AVISO_INCOMPLETO, CLAVE_CURSOR, PREFIJO_PRODUCTO, revisarInventario, type EstadoProducto,
} from "../src/inventario_bajo";
import { ADMIN, DUENO, TUTEO, env } from "./utiles";
import wrangler from "../wrangler.toml?raw";

const base = env as unknown as { HYPERDRIVE: Hyperdrive; PRUEBAS_CON_BASE: string; PRUEBAS_BASE_ADMIN: string };
const DUENO_2 = 5550002222;
/** Los de [env.produccion.triggers]: el horario se cambia editando solo wrangler.toml. */
const CRONES = [.../\[env\.produccion\.triggers\]\s*crons = \[([^\]]*)\]/.exec(wrangler)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
const CRON_INVENTARIO = CRONES[1]!;
// Jueves 3/12/2026, 8:05 p. m. en Guatemala.
const AHORA = new Date("2026-12-03T20:05:00-06:00");
const CURSOR = "2026-12-03T10:00:00-06:00";

/** Telegram simulado: los chats de `caidos` contestan 403. Cualquier otra dirección falla. */
function simularRed(caidos: readonly number[] = []) {
  const enviados: { chat_id: number; text: string }[] = [];
  const otras: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = entrada instanceof Request ? entrada.url : String(entrada);
    if (!url.startsWith("https://api.telegram.org/")) {
      otras.push(url);
      return new Response(null, { status: 204 });
    }
    const { chat_id, text } = JSON.parse(String(init?.body));
    enviados.push({ chat_id, text });
    // Telegram confirma con `ok: true`; a un chat que bloqueó al bot le contesta 403 con `ok: false`.
    return caidos.includes(chat_id) ? Response.json({ ok: false, error_code: 403 }, { status: 403 }) : Response.json({ ok: true, result: {} });
  });
  /** Los mensajes que recibió un chat desde la última vez que se preguntó por él. */
  const nuevos = (chat = DUENO) => {
    const textos = enviados.filter((e) => e.chat_id === chat).map((e) => e.text);
    for (let i = enviados.length - 1; i >= 0; i--) if (enviados[i]!.chat_id === chat) enviados.splice(i, 1);
    return textos;
  };
  return { enviados, otras, nuevos };
}

let lineas: string[];
const eventos = () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>);

const leerCursor = () => env.ESTADO.get(CLAVE_CURSOR);
const leerEstado = (id: number) => env.ESTADO.get<EstadoProducto>(`${PREFIJO_PRODUCTO}${id}`, "json");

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
    expect(await leerCursor()).toBeNull();
  });

  test("el del inventario lo revisa y no pide el reporte", async () => {
    const red = simularRed();
    await correr(CRON_INVENTARIO);
    expect(red.otras).toEqual([]);
    expect(await leerCursor()).not.toBeNull();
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
  test("primera ejecución: el cursor arranca en la hora actual, sin consultar la base ni avisar (R2)", async () => {
    const red = simularRed();
    const abrir = vi.fn();
    await revisarInventario(env, { ahora: AHORA, abrir });
    expect(await leerCursor()).toBe(AHORA.toISOString());
    expect(abrir).not.toHaveBeenCalled();
    expect(red.enviados).toEqual([]);
    expect(eventos().map((e) => e.evento)).toEqual(["inventario_inicio"]);
  });

  test("si la base falla, Julio recibe el texto fijo y el cursor no avanza", async () => {
    const red = simularRed();
    await env.ESTADO.put(CLAVE_CURSOR, CURSOR);
    await revisarInventario(env, { ahora: AHORA, abrir: async () => { throw new ErrorBase("base_no_disponible"); } });
    expect(red.enviados).toEqual([{ chat_id: ADMIN, text: AVISO_FALLA }]);
    expect(await leerCursor()).toBe(CURSOR);
    expect(eventos()).toEqual([{ evento: "inventario_fallido", duracion_ms: expect.any(Number), codigo_error: "base_no_disponible" }]);
  });

  test("los textos fijos tratan de usted y no llevan comillas angulares", () => {
    for (const texto of [AVISO_FALLA, AVISO_INCOMPLETO]) {
      expect(texto).not.toMatch(TUTEO);
      expect(texto).not.toMatch(/[«»]/);
    }
  });
});

// ------------------------------------------------------------------ contra Postgres

describe.skipIf(base.PRUEBAS_CON_BASE !== "1")("por la conexión de producción (Hyperdrive, solo lectura)", () => {
  test("lee los lotes de los casos de referencia, deja las referencias y no avisa", async () => {
    const red = simularRed();
    await env.ESTADO.put(CLAVE_CURSOR, "2026-11-17T00:00:00-06:00");
    await revisarInventario(env, { ahora: AHORA });
    expect(eventos()).toEqual([{ evento: "inventario_revisado", duracion_ms: expect.any(Number), lotes: 2, productos: 2, avisos: 0 }]);
    expect(await leerEstado(1)).toMatchObject({ lote_id: 1, referencia: 100 });
    expect(await leerEstado(2)).toMatchObject({ lote_id: 2, referencia: 24 });
    expect(red.enviados).toEqual([]);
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
    await env.ESTADO.put(CLAVE_CURSOR, CURSOR);
  });
  afterEach(async () => {
    await cliente.query("ROLLBACK");
    await cliente.end();
  });

  let siguiente = 900_000;
  /** Una hora del 3/12/2026 en Guatemala, con los decimales que se escriban. */
  const hora = (h: string) => `2026-12-03T${h}-06:00`;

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

  /** Una revisión que lee por la conexión de la prueba, como `reportes_lector`. Devuelve los lotes que vio. */
  async function revisar(entorno: Env = env): Promise<number[]> {
    const vistos: number[] = [];
    await revisarInventario(entorno, {
      ahora: AHORA,
      abrir: async () => ({
        async consulta<F extends Fila>(nombre: NombreConsulta, valores: Valores = {}) {
          const consulta = cargar(nombre);
          await cliente.query("SET LOCAL ROLE reportes_lector");
          const { rows } = await cliente.query(consulta.sql, argumentos(consulta, valores));
          await cliente.query("RESET ROLE");
          if (nombre === "compras_desde") vistos.push(...rows.map((f) => f.lote_id as number));
          return rows as F[];
        },
        async cerrar() {},
      }),
    });
    return vistos;
  }

  const BAJO_16 = "⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 16 de 100 (16 %).\nRecomiendo comprar más mercancía.";
  const AGOTADO = "⛔ AGOTADO\nCerveza Uno: ya no quedan unidades (se cargaron 100 hoy).\nRecomiendo comprar más mercancía.";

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
  });

  test("CA-2: quedaban 10 y se cargan 100: avisa con 22, no con 23", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 10, "09:00:00"); // antes del cursor
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 87, "12:00:00");
    await revisar();
    expect(red.nuevos()).toEqual([]);
    await venta(PRODUCTO, 1, "13:00:00");
    await revisar();
    expect(red.nuevos()).toEqual(["⚠️ INVENTARIO BAJO\nCerveza Uno: quedan 22 de 110 (20 %).\nRecomiendo comprar más mercancía."]);
  });

  test("R2: una carga anterior al cursor no arma ningún aviso", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "09:00:00");
    await venta(PRODUCTO, 100, "12:00:00");
    await revisar();
    expect(red.enviados).toEqual([]);
  });

  test("CA-6: lo que se vende en una presentación descuenta de su base", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(CUBETAZO, 14, "12:00:00"); // 14 × 6 = 84
    await revisar();
    expect(red.nuevos()).toEqual([BAJO_16]);
  });

  test("CA-7: la revisión solo necesita leer, y el registro no lleva cifras ni nombres", async () => {
    simularRed();
    await carga(PRODUCTO, 137, "11:00:00");
    await venta(PRODUCTO, 118, "12:00:00");
    await revisar();
    expect(eventos()).toEqual([{ evento: "inventario_revisado", duracion_ms: expect.any(Number), lotes: 1, productos: 1, avisos: 1 }]);
    // El rol con que se leyó todo no puede escribir.
    await cliente.query("SAVEPOINT s; SET LOCAL ROLE reportes_lector");
    await expect(cliente.query("UPDATE public.inventario_producto SET activo = false")).rejects.toMatchObject({ code: "42501" });
    await cliente.query("ROLLBACK TO s");
  });

  test("cursor con microsegundos: el mismo lote no sale dos veces", async () => {
    simularRed();
    const lote = await carga(PRODUCTO, 100, "11:00:00.123456");
    expect(await revisar()).toEqual([lote]);
    expect(await leerCursor()).toContain(".123456");
    expect(await revisar()).toEqual([]);
    // Uno que llega un microsegundo después sí sale, y solo él.
    const otro = await carga(PRODUCTO, 5, "11:00:00.123457");
    expect(await revisar()).toEqual([otro]);
  });

  test("dos lotes en la misma revisión: la referencia es lo que había después del último", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 40, "11:00:00");
    await venta(PRODUCTO, 10, "11:30:00");
    const ultimo = await carga(PRODUCTO, 70, "12:00:00");
    await revisar();
    expect(await leerEstado(PRODUCTO)).toMatchObject({ lote_id: ultimo, referencia: 100 });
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
      expect(await leerEstado(PRODUCTO)).toMatchObject({ lote_id: lote, referencia: 110, avisado20: true });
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
      expect(await leerEstado(PRODUCTO)).toMatchObject({ lote_id: lote, referencia: 150, avisado20: false, avisado0: false });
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
      expect(await leerEstado(PRODUCTO)).toMatchObject({ lote_id: reciente, referencia: 110 });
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

  test("R5: un producto inactivo no avisa", async () => {
    const red = simularRed();
    await carga(PRODUCTO, 100, "11:00:00");
    await venta(PRODUCTO, 100, "12:00:00");
    await cliente.query("UPDATE public.inventario_producto SET activo = false WHERE id = $1", [PRODUCTO]);
    await revisar();
    expect(red.enviados).toEqual([]);
  });

  describe("destinos", () => {
    beforeEach(async () => {
      await carga(PRODUCTO, 100, "11:00:00");
      await venta(PRODUCTO, 84, "12:00:00");
    });
    const chats = (red: ReturnType<typeof simularRed>) => red.enviados.map((e) => e.chat_id).sort();

    test("A4b-01: solo los chats de TELEGRAM_CHAT_IDS; el administrador no recibe copia", async () => {
      const red = simularRed();
      await revisar();
      expect(chats(red)).toEqual([DUENO, DUENO_2]);
    });

    test("A4b-01: una variable de copia que quedara configurada ya no hace nada", async () => {
      const red = simularRed();
      await revisar({ ...env, ALERTAS_COPIA_ADMIN: "true" } as Env);
      expect(chats(red)).toEqual([DUENO, DUENO_2]);
    });

    test("si Julio también está en TELEGRAM_CHAT_IDS, lo recibe una vez, como dueño", async () => {
      const red = simularRed();
      await revisar({ ...env, TELEGRAM_CHAT_IDS: `${DUENO},${ADMIN}, ${ADMIN}` });
      expect(chats(red)).toEqual([DUENO, ADMIN]);
    });

    test("si no le llega a ningún dueño: falla, el cursor no avanza y la próxima revisión lo manda", async () => {
      let red = simularRed([DUENO, DUENO_2]);
      await revisar();
      expect(red.nuevos(ADMIN)).toEqual([AVISO_FALLA]);
      expect(await leerCursor()).toBe(CURSOR);
      expect(await leerEstado(PRODUCTO)).toBeNull();

      vi.mocked(fetch).mockRestore();
      red = simularRed();
      await revisar();
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(await leerCursor()).not.toBe(CURSOR);
    });

    test("si falta un dueño: no se repite a los demás, Julio lo sabe y los lotes no se suman dos veces", async () => {
      const red = simularRed([DUENO_2]);
      await revisar();
      expect(red.nuevos()).toEqual([BAJO_16]);
      expect(red.nuevos(ADMIN)).toEqual([AVISO_INCOMPLETO]);
      expect(await leerCursor()).toBe(CURSOR);

      // El cursor no avanzó: el lote vuelve a salir, junto con uno atrasado que sí es nuevo.
      await carga(PRODUCTO, 2, "10:30:00", "14:00:00"); // quedan 18 de 102: sigue bajo
      expect(await revisar()).toHaveLength(2);
      expect(await leerEstado(PRODUCTO)).toMatchObject({ referencia: 102, avisado20: true });
      expect(red.nuevos()).toEqual([]);
      expect(await leerCursor()).not.toBe(CURSOR);
    });
  });
});
