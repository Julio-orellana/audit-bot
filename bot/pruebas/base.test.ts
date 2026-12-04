/**
 * consultas.ts y las 6 herramientas contra Postgres, como `reportes_lector`.
 *
 * Base: db/fixtures/esquema_audit_app.sql, db/reportes.sql, db/rol-solo-lectura.sql y
 * db/fixtures/casos_referencia.sql (los 9 casos de 001 §6). Valores esperados del día D
 * (miércoles 18/11/2026): vendió Q575 · costo Q309 · pérdida Q120 · ganancia Q146 ·
 * existencias Gallo 70, Cubetazo gallo alcanza para 11, Gallo lata 19 · 4 para revisar.
 *
 * La base se arma con bot/pruebas/preparar_base.sh. Se activan con
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (ver
 * vitest.config.ts). En la CI son obligatorias.
 */
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { abrirLector, ErrorBase, type Lector } from "../src/consultas";
import { crearContexto, ejecutarHerramienta } from "../src/herramientas";
import { normalizar } from "../src/normalizar";
import { busquedaPrevia } from "../src/pregunta";
import { env } from "./utiles";

const base = env as unknown as { HYPERDRIVE: Hyperdrive; PRUEBAS_CON_BASE: string; PRUEBAS_BASE_ADMIN: string };
const CON_BASE = base.PRUEBAS_CON_BASE === "1";

// Jueves 19/11/2026 a las 12:00 en Guatemala: «ayer» es el día D.
const AHORA = new Date("2026-11-19T12:00:00-06:00");
const D = "2026-11-18";

const periodo = (tipo: string, resto: Record<string, unknown> = {}) => ({
  tipo, n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null, ...resto,
});

describe.skipIf(!CON_BASE)("contra Postgres", () => {
  let lector: Lector;
  const contexto = () => crearContexto(lector, AHORA);
  const herramienta = (nombre: string, argumentos: unknown) => ejecutarHerramienta(nombre, argumentos, contexto());

  beforeAll(async () => {
    lector = await abrirLector(base.HYPERDRIVE.connectionString);
  });
  afterAll(async () => {
    await lector?.cerrar();
  });

  // ---------------------------------------------------------------- consultas.ts

  describe("consultas.ts", () => {
    test("tipos de §1.2: date y numeric como texto, bigint como number, timestamptz como Date", async () => {
      const [fila] = await lector.consulta("resumen", { desde: D, hasta: D });
      expect(fila).toEqual({
        desde: D, hasta: D,
        vendio: "575.00", productos_vendidos: 17, costo: "309.00",
        perdida_mermas: "48.00", perdida_faltantes: "72.00", perdida: "120.00",
        ganancia: "146.00", lineas_venta: 3, dias_con_datos: 1,
      });
      const corte = await lector.una("corte");
      expect(corte.ultimo_en_servidor).toBeInstanceOf(Date);
      expect((corte.ultimo_en_servidor as Date).toISOString()).toBe("2026-11-19T05:48:00.000Z");
    });

    test("bigint[] se pasa como number[] y NULL como null", async () => {
      const filas = await lector.consulta("existencias", { producto_ids: [1, 3], categoria_ids: null, orden: null, limite: null });
      expect(filas.map((f) => f.producto_id).sort()).toEqual([1, 3]);
    });

    test("las consultas van en transacciones READ ONLY; las que esperan a la vez comparten una", async () => {
      const espia = vi.spyOn(Client.prototype, "query");
      const otro = await abrirLector(base.HYPERDRIVE.connectionString);
      try {
        await Promise.all([otro.consulta("corte"), otro.consulta("categorias")]);
        await otro.consulta("info");
        await otro.cerrar();
        const sql = espia.mock.calls.map(([texto]) => String(texto).trim().split(/\s+/).slice(0, 4).join(" "));
        expect(sql).toEqual([
          "BEGIN TRANSACTION READ ONLY",
          // verificación: rol y versión mayor, una vez por conexión y antes que cualquier dato
          "SELECT current_user::text AS usuario", "-- CONTRATO.md §3.1 ·",
          // corte y categorías
          "-- CONTRATO.md §3.2 ·", "-- CONTRATO.md §3.14 ·",
          "COMMIT",
          "BEGIN TRANSACTION READ ONLY", "-- CONTRATO.md §3.1 ·", "COMMIT",
        ]);
      } finally {
        espia.mockRestore();
        await otro.cerrar();
      }
    });

    test("una consulta que falla no arrastra a las que esperaban con ella", async () => {
      const original = Client.prototype.query;
      const espia = vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
        const texto = String(args[0]).includes("§3.2 ") ? "SELECT 1/0" : args[0];
        return (original as (...a: unknown[]) => Promise<unknown>).call(this, texto, ...args.slice(1));
      } as never);
      const otro = await abrirLector(base.HYPERDRIVE.connectionString);
      try {
        const [corte, categorias, info] = await Promise.allSettled([otro.consulta("corte"), otro.consulta("categorias"), otro.consulta("info")]);
        expect(corte).toEqual({ status: "rejected", reason: new ErrorBase("base_error", "22012") });
        expect([categorias.status, info.status]).toEqual(["fulfilled", "fulfilled"]);
      } finally {
        espia.mockRestore();
        await otro.cerrar();
      }
    });

    test("A2-11: con poco tiempo por delante, Postgres corta la consulta; con bastante, no se le pide nada", async () => {
      const original = Client.prototype.query;
      const vistos: unknown[] = [];
      const espia = vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
        if (String(args[0]).includes("set_config")) vistos.push(args[1]);
        const texto = String(args[0]).includes("§3.2 ") ? "SELECT pg_sleep(8)" : args[0];
        return (original as (...a: unknown[]) => Promise<unknown>).call(this, texto, ...args.slice(1));
      } as never);
      let ahora = 0;
      const otro = await abrirLector(base.HYPERDRIVE.connectionString, { plazo: { vence: 20_000, reloj: () => ahora } });
      try {
        await otro.consulta("categorias");
        expect(vistos).toEqual([]);
        ahora = 20_700; // ya venció: quedan 300 ms de gracia
        const inicio = Date.now();
        await expect(otro.consulta("corte")).rejects.toEqual(new ErrorBase("base_tiempo_agotado", "57014"));
        expect(Date.now() - inicio).toBeLessThan(5_000);
        expect(vistos).toEqual([["300"]]);
        ahora = 21_001; // sin gracia: no llega a la base
        await expect(otro.consulta("categorias")).rejects.toEqual(new ErrorBase("base_tiempo_agotado"));
        await expect(abrirLector(base.HYPERDRIVE.connectionString, { plazo: { vence: 0, reloj: () => 1 } })).rejects.toThrow("base_no_disponible");
      } finally {
        espia.mockRestore();
        await otro.cerrar();
      }
    });

    test("la transacción es de solo lectura y corre como reportes_lector", async () => {
      // Se observa lo que ve la propia conexión, entre el BEGIN y la consulta.
      const vistos: unknown[] = [];
      const original = Client.prototype.query;
      const espia = vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
        const resultado = await (original as (...a: unknown[]) => Promise<unknown>).apply(this, args);
        if (String(args[0]).startsWith("BEGIN")) {
          const consultar = original as unknown as (this: Client, sql: string) => Promise<{ rows: unknown[] }>;
          const { rows } = await consultar.call(this,
            "SELECT current_setting('transaction_read_only') AS ro, current_user::text AS quien");
          vistos.push(rows[0]);
        }
        return resultado;
      } as never);
      const otro = await abrirLector(base.HYPERDRIVE.connectionString);
      try {
        await otro.consulta("info");
      } finally {
        espia.mockRestore();
        await otro.cerrar();
      }
      expect(vistos.length).toBeGreaterThan(0);
      for (const visto of vistos) expect(visto).toEqual({ ro: "on", quien: "reportes_lector" });
    });

    test("rechaza la conexión si la versión mayor no es 1", async () => {
      const original = Client.prototype.query;
      const espia = vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
        const resultado = await (original as (...a: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>).apply(this, args);
        if (String(args[0]).includes("§3.1")) return { ...resultado, rows: [{ ...resultado.rows[0], version: "2.0.0" }] };
        return resultado;
      } as never);
      const otro = await abrirLector(base.HYPERDRIVE.connectionString);
      try {
        await expect(otro.consulta("corte")).rejects.toEqual(new ErrorBase("base_version_incompatible"));
        // Sigue rechazando en cada consulta de esa conexión.
        await expect(otro.consulta("categorias")).rejects.toEqual(new ErrorBase("base_version_incompatible"));
      } finally {
        espia.mockRestore();
        await otro.cerrar();
      }
    });

    test.each([
      ["1.1.0", "la base está en reportes 1.1.0; este código necesita 1.2.0"],
      ["1.0.9", "la base está en reportes 1.0.9; este código necesita 1.2.0"],
      ["1.2.0", null],
      ["1.10.0", null], // más nueva, aunque como texto sea «menor»
    ])("versión menor %s: rechaza solo la más vieja, y dice cuál es", async (version, mensaje) => {
      // (La línea del registro sale por registrar(): abajo se compara entera.)
      const original = Client.prototype.query;
      const espia = vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
        const resultado = await (original as (...a: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>).apply(this, args);
        if (String(args[0]).includes("§3.1 ")) return { ...resultado, rows: [{ ...resultado.rows[0], version }] };
        return resultado;
      } as never);
      const consola = vi.spyOn(console, "error").mockImplementation(() => {});
      const otro = await abrirLector(base.HYPERDRIVE.connectionString);
      try {
        const error = await otro.consulta("categorias").then(() => null, (e: unknown) => e as ErrorBase);
        expect(error?.message ?? null).toBe(mensaje);
        if (mensaje !== null) expect(error!.codigo).toBe("base_version_incompatible");
        // El diagnóstico sale por registrar(): el evento y las dos versiones, sin texto libre.
        expect(consola.mock.calls.map(([l]) => JSON.parse(String(l)))).toEqual(mensaje === null ? [] : [
          { evento: "base_version_vieja", version_base: version, version_necesaria: "1.2.0" },
        ]);
      } finally {
        espia.mockRestore();
        consola.mockRestore();
        await otro.cerrar();
      }
    });

    test.skipIf(!base.PRUEBAS_BASE_ADMIN)("rechaza una conexión que no es reportes_lector", async () => {
      const otro = await abrirLector(base.PRUEBAS_BASE_ADMIN);
      try {
        await expect(otro.consulta("info")).rejects.toEqual(new ErrorBase("base_rol_incorrecto"));
      } finally {
        await otro.cerrar();
      }
    });

    test("sin servidor: base_no_disponible, sin el mensaje de pg", async () => {
      const error = await abrirLector("postgres://reportes_lector:x@127.0.0.1:1/nada", { tiempoConexionMs: 1_000 })
        .catch((e: unknown) => e);
      expect(error).toEqual(new ErrorBase("base_no_disponible"));
      expect((error as Error).message).toBe("base_no_disponible");
    });

    test("después de cerrar no se puede consultar", async () => {
      const otro = await abrirLector(base.HYPERDRIVE.connectionString);
      await otro.cerrar();
      await expect(otro.consulta("info")).rejects.toEqual(new ErrorBase("base_no_disponible"));
    });

    test("normalizar de TypeScript es igual a reportes.normalizar", async () => {
      for (const fila of await lector.consulta("categorias")) {
        expect(normalizar(fila.categoria as string)).toBe(fila.categoria_busqueda);
      }
      if (!base.PRUEBAS_BASE_ADMIN) return;
      const textos = [
        "Ron zacapà edicion", "MARINERO PEQUEÑO", "TACO DE  PUYASO", "  Cerveza\t\nfría \r ",
        "ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç", "ŒÆ İ Σ ß ø", "Jäger 1/2 $ 100%", "",
      ];
      const admin = new Client({ connectionString: base.PRUEBAS_BASE_ADMIN });
      admin.on("error", () => {});
      await admin.connect();
      try {
        const { rows } = await admin.query("SELECT t, reportes.normalizar(t) AS n FROM unnest($1::text[]) AS t", [textos]);
        for (const { t, n } of rows) expect(normalizar(t)).toBe(n);
      } finally {
        await admin.end().catch(() => {});
      }
    });
  });

  // ---------------------------------------------------------------- herramientas (001 §6)

  describe("herramientas", () => {
    test("resumen de ayer: Q575 / Q309 / Q120 / Q146, contra el mismo día de la semana anterior", async () => {
      expect(await herramienta("resumen", { periodo: periodo("ayer") })).toEqual({
        periodo_resuelto: { desde: D, hasta: D, etiqueta: "miércoles 18 de noviembre de 2026" },
        periodo_anterior: { desde: "2026-11-11", hasta: "2026-11-11", etiqueta: "miércoles 11 de noviembre de 2026" },
        vendio: { actual: "575.00", anterior: "0.00", diferencia: "575.00", porcentaje: null },
        productos_vendidos: { actual: 17, anterior: 0, diferencia: 17, porcentaje: null },
        costo: { actual: "309.00", anterior: "0.00", diferencia: "309.00", porcentaje: null },
        perdida: { actual: "120.00", anterior: "0.00", diferencia: "120.00", porcentaje: null },
        perdida_mermas: "48.00",
        perdida_faltantes: "72.00",
        ganancia: { actual: "146.00", anterior: "0.00", diferencia: "146.00", porcentaje: null },
        lineas_venta: 3,
        dias_con_datos: 1,
        dias_con_datos_anterior: 0,
        datos_hasta: "2026-11-18T23:48:00-06:00",
      });
    });

    test("resumen sin período a mediodía es el de ayer (regla de las 6 p. m.)", async () => {
      const resultado = await herramienta("resumen", { periodo: null }) as Record<string, any>;
      expect(resultado.periodo_resuelto.desde).toBe(D);
      expect(resultado.vendio.actual).toBe("575.00");
      expect(resultado.ganancia.actual).toBe("146.00");
    });

    test("resumen de la semana pasada contra la anterior", async () => {
      const ahora = new Date("2026-11-23T09:00:00-06:00"); // lunes
      const resultado = await ejecutarHerramienta("resumen", { periodo: periodo("semana_pasada") }, crearContexto(lector, ahora)) as Record<string, any>;
      expect(resultado.periodo_resuelto).toMatchObject({ desde: "2026-11-16", hasta: "2026-11-22" });
      expect(resultado.periodo_anterior).toMatchObject({ desde: "2026-11-09", hasta: "2026-11-15" });
      expect(resultado.vendio).toEqual({ actual: "575.00", anterior: "0.00", diferencia: "575.00", porcentaje: null });
    });

    test("existencias: Gallo 70, Cubetazo gallo alcanza para 11, Gallo lata 19", async () => {
      const resultado = await herramienta("existencias", {
        producto_ids: [1, 3, 2], categorias: null, orden: null, limite: null,
      }) as Record<string, any>;
      const por = Object.fromEntries(resultado.productos.map((p: any) => [p.producto, p]));
      expect(por["Gallo"]).toMatchObject({ existencias: 70, alcanza_para: null, existencias_base: 70, es_derivado: false });
      expect(por["Cubetazo gallo"]).toMatchObject({ existencias: null, alcanza_para: 11, existencias_base: 70, factor: 6, producto_base: "Gallo" });
      expect(por["Gallo lata"]).toMatchObject({ existencias: 19, alcanza_para: null });
      // Último conteo del base, en hora de Guatemala.
      expect(por["Gallo"]).toMatchObject({ ultimo_conteo_fecha: D, ultimo_conteo_cantidad: 67, ultimo_conteo_ocurrido_en: "2026-11-18T23:30:00-06:00" });
      expect(resultado).toMatchObject({ total_filas: 3, total_existencias: 89, recortado: false, ids_no_encontrados: [] });
      expect(resultado.datos_hasta).toBe("2026-11-18T23:48:00-06:00");
    });

    test("existencias por categoría, con el nombre como lo escriba el modelo", async () => {
      const resultado = await herramienta("existencias", {
        producto_ids: null, categorias: ["cerveza"], orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.categorias).toEqual(["Cervezas"]);
      expect(resultado.productos.map((p: any) => [p.producto, p.existencias])).toEqual([["Gallo", 70], ["Gallo lata", 19]]);
      expect(resultado.total_existencias).toBe(89);
    });

    test("existencias de lo que se está acabando: solo productos base con inventario", async () => {
      const resultado = await herramienta("existencias", {
        producto_ids: null, categorias: null, orden: "menos", limite: 1,
      }) as Record<string, any>;
      expect(resultado.productos.map((p: any) => [p.producto, p.existencias])).toEqual([["Gallo lata", 19]]);
      expect(resultado).toMatchObject({ total_filas: 2, total_existencias: 89, recortado: true });
    });

    test("existencias de un id que no existe lo avisa", async () => {
      const resultado = await herramienta("existencias", {
        producto_ids: [1, 999], categorias: null, orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.ids_no_encontrados).toEqual([999]);
    });

    test("ventas de Gallo en unidades base: 22, con el desglose por presentación", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: [1], categorias: null, periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.modo).toBe("por_producto_base");
      expect(resultado.productos_base).toHaveLength(1);
      const [gallo] = resultado.productos_base;
      expect(gallo).toMatchObject({ producto_base_id: 1, producto_base: "Gallo", base_unidades: 22, base_importe: "500.00" });
      expect(gallo).toMatchObject({ base_costo: "264.00", base_ganancia: "236.00", con_perdidas: true });
      expect(gallo.presentaciones.map((p: any) => p.ganancia)).toEqual(["80.00", "156.00"]);
      expect(gallo.presentaciones.map((p: any) => [p.producto, p.cantidad, p.unidades_base, p.importe])).toEqual([
        ["Gallo", 10, 10, "200.00"],
        ["Cubetazo gallo", 2, 12, "300.00"],
      ]);
      expect(resultado).toMatchObject({ ids_no_encontrados: [], recortado: false });
    });

    test("ventas con el id de una presentación dan las de su base, y lo avisan en ajustes", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: [3], categorias: null, periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.productos_base).toHaveLength(1);
      expect(resultado.productos_base[0]).toMatchObject({ producto_base_id: 1, producto_base: "Gallo", base_unidades: 22, base_importe: "500.00" });
      expect(resultado.ajustes).toEqual([{ parametro: "producto_ids", motivo: "presentacion_cambiada_por_su_base" }]);
      expect(resultado.ids_no_encontrados).toEqual([]);
    });

    test("ventas con el base, su presentación y otro base: dos bases, sin duplicar", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: [3, 1, 2, 999], categorias: null, periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.productos_base.map((b: any) => [b.producto_base, b.base_unidades])).toEqual([["Gallo", 22], ["Gallo lata", 5]]);
      expect(resultado.ids_no_encontrados).toEqual([999]);
    });

    test("existencias con solo el id de una presentación: las de su base y para cuántas alcanza", async () => {
      const resultado = await herramienta("existencias", {
        producto_ids: [3], categorias: null, orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.productos).toHaveLength(1);
      expect(resultado.productos[0]).toMatchObject({
        producto: "Cubetazo gallo", producto_base: "Gallo", existencias_base: 70, alcanza_para: 11, ultimo_conteo_cantidad: 67,
      });
      expect(resultado).not.toHaveProperty("ajustes");
    });

    test("ventas por categoría: Cervezas y Cubetazos, con sus totales", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: null, categorias: ["Cervezas", "Cubetazos", "Preparadas"], periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.modo).toBe("por_categoria");
      expect(resultado.productos.map((p: any) => [p.producto, p.importe])).toEqual([
        ["Cubetazo gallo", "300.00"], ["Gallo", "200.00"], ["Gallo lata", "75.00"],
      ]);
      expect(resultado.categorias).toEqual(expect.arrayContaining([
        { categoria_id: 1, categoria: "Cervezas", categoria_cantidad: 15, categoria_unidades_base: 15, categoria_importe: "275.00", categoria_costo: "165.00", categoria_ganancia: "110.00" },
        { categoria_id: 2, categoria: "Cubetazos", categoria_cantidad: 2, categoria_unidades_base: 12, categoria_importe: "300.00", categoria_costo: "144.00", categoria_ganancia: "156.00" },
      ]));
      // La venta de Michelada se borró (caso 6): no queda nada vendido de Preparadas.
      expect(resultado.categorias_sin_ventas).toEqual(["Preparadas"]);
      expect(resultado).toMatchObject({ total_productos: 3, total_cantidad: 17, total_importe: "575.00", recortado: false });
      // El día tiene pérdidas de Gallo (Cervezas); los avisos que no aplican no van.
      expect(resultado).toMatchObject({ total_costo: "309.00", total_ganancia: "266.00", con_perdidas: true });
      expect(resultado).not.toHaveProperty("total_lineas_sin_costo");
      const cubetazos = await herramienta("ventas", {
        producto_ids: null, categorias: ["Cubetazos"], periodo: periodo("ayer"), orden: null, limite: null,
      });
      expect(cubetazos).toMatchObject({ total_ganancia: "156.00" });
      expect(cubetazos).not.toHaveProperty("con_perdidas");
    });

    test("ventas por categoría con límite: recorta los productos, no los totales", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: null, categorias: ["Cervezas", "Cubetazos"], periodo: periodo("ayer"), orden: null, limite: 1,
      }) as Record<string, any>;
      expect(resultado.productos).toHaveLength(1);
      expect(resultado.categorias).toHaveLength(2);
      expect(resultado).toMatchObject({ total_importe: "575.00", recortado: true });
    });

    test("lo más vendido y lo menos vendido", async () => {
      const mas = await herramienta("ventas", {
        producto_ids: null, categorias: null, periodo: periodo("ayer"), orden: null, limite: 2,
      }) as Record<string, any>;
      expect(mas.productos.map((p: any) => [p.puesto, p.producto, p.cantidad, p.importe])).toEqual([
        [1, "Cubetazo gallo", 2, "300.00"], [2, "Gallo", 10, "200.00"],
      ]);
      expect(mas).toMatchObject({ orden: "mas", limite: 2, total_productos: 3, total_cantidad: 17, total_importe: "575.00", recortado: true });

      const menos = await herramienta("ventas", {
        producto_ids: null, categorias: null, periodo: periodo("ayer"), orden: "menos", limite: null,
      }) as Record<string, any>;
      expect(menos.productos[0]).toMatchObject({ puesto: 1, producto: "Michelada", importe: "0.00" });
    });

    test("pérdidas de ayer: Q120 = mermas Q48 + faltantes Q72", async () => {
      const resultado = await herramienta("perdidas", { periodo: periodo("ayer") }) as Record<string, any>;
      expect(resultado).toMatchObject({
        total_perdida: "120.00", total_mermas: "48.00", total_faltantes: "72.00", total_filas: 2, recortado: false,
      });
      expect(resultado.detalle.map((d: any) => [d.origen, d.producto, d.cantidad, d.costo])).toEqual([
        ["faltante_confirmado", "Gallo", 6, "72.00"],
        ["merma", "Gallo", 4, "48.00"],
      ]);
    });

    test("pérdidas de un período sin pérdidas", async () => {
      const resultado = await herramienta("perdidas", { periodo: periodo("hoy") }) as Record<string, any>;
      expect(resultado).toMatchObject({ total_perdida: "0.00", total_filas: 0, detalle: [], recortado: false });
    });

    test("pendientes de revisión: 4 elementos", async () => {
      const resultado = await herramienta("pendientes_revision", {}) as Record<string, any>;
      expect(resultado.periodo_resuelto).toMatchObject({ desde: "2026-11-13", hasta: "2026-11-19" });
      expect(resultado).toMatchObject({ total_filas: 4, recortado: false });
      expect(resultado.elementos.map((e: any) => e.tipo).sort()).toEqual([
        "faltante_descartado", "faltante_sin_revisar", "reloj_mal_puesto", "venta_eliminada",
      ]);
      expect(resultado.elementos.map((e: any) => e.orden)).toEqual([1, 2, 3, 4]);
      const borrada = resultado.elementos.find((e: any) => e.tipo === "venta_eliminada");
      expect(borrada).toMatchObject({ dia: D, monto: "105.00", momento: "2026-11-18T23:48:00-06:00", abierto: false });
    });

    test("buscar productos: «gallos» encuentra Gallo primero, con su precio", async () => {
      const resultado = await herramienta("buscar_productos", { texto: "GALLOS" }) as Record<string, any>;
      expect(resultado.texto_buscado).toBe("gallo");
      expect(resultado.productos.map((p: any) => [p.nombre, p.coincidencia])).toEqual([
        ["Gallo", "exacta"], ["Gallo lata", "prefijo"], ["Cubetazo gallo", "palabra"],
      ]);
      expect(resultado.productos[0]).toMatchObject({ producto_id: 1, precio_venta_actual: "20.00", producto_base_id: 1 });
      expect(resultado.productos[2]).toMatchObject({ es_derivado: true, producto_base_id: 1, producto_base: "Gallo", factor: 6 });
    });

    // «la» empieza una palabra de «Gallo lata» y en «Michelada» solo está a media palabra.
    test("con una coincidencia directa, lo que la base encuentra a media palabra no sale (§4.6)", async () => {
      const deLaBase = await lector.consulta("buscar_productos", { texto: "la" });
      expect(deLaBase.map((f) => f.nombre)).toEqual(["Gallo lata", "Michelada"]);
      const resultado = await herramienta("buscar_productos", { texto: "la" }) as Record<string, any>;
      expect(resultado.productos.map((p: any) => p.nombre)).toEqual(["Gallo lata"]);
      expect(resultado).not.toHaveProperty("sinonimos");
    });

    test("sin ninguna coincidencia directa quedan las filas de la base", async () => {
      const resultado = await herramienta("buscar_productos", { texto: "al" }) as Record<string, any>;
      expect(resultado.productos.map((p: any) => p.nombre).sort()).toEqual(["Cubetazo gallo", "Gallo", "Gallo lata"]);
      expect(resultado.productos.every((p: any) => p.coincidencia === "contiene")).toBe(true);
      expect(resultado).not.toHaveProperty("sinonimos");
    });

    test("buscar un producto que no existe no da filas", async () => {
      expect(await herramienta("buscar_productos", { texto: "whisky" })).toMatchObject({ productos: [] });
    });

    test("buscar con el habla del bar: sin coincidencia directa usa el sinónimo y lo dice", async () => {
      const resultado = await herramienta("buscar_productos", { texto: "gallitos" }) as Record<string, any>;
      expect(resultado.productos.map((p: any) => p.nombre)).toEqual(["Gallo", "Gallo lata", "Cubetazo gallo"]);
      expect(resultado.sinonimos).toEqual([{ frase: "gallitos", busquedas: ["gallo"] }]);
    });

    test("«chelas» no es un producto: dice qué categorías son", async () => {
      expect(await herramienta("buscar_productos", { texto: "chelas" })).toMatchObject({
        productos: [], sinonimos: [{ categorias: ["Cervezas"], categorias_ventas: ["Cervezas", "Cubetazos"] }],
      });
    });

    test("una categoría que no existe devuelve los nombres válidos", async () => {
      expect(await herramienta("ventas", {
        producto_ids: null, categorias: ["licores"], periodo: null, orden: null, limite: null,
      })).toEqual({
        error: { codigo: "categoria_desconocida", desconocidas: ["licores"], validas: ["Cervezas", "Cubetazos", "Preparadas"] },
      });
    });
  });

  // ---------------------------------------------------------------- elegir ids, la cifra pedida y las categorías

  describe("lo que ayuda al modelo a elegir", () => {
    test("buscar_productos: nombre_coincide es exacto solo para lo que se nombró, también por un sinónimo", async () => {
      for (const texto of ["GALLOS", "gallitos"]) {
        const resultado = await herramienta("buscar_productos", { texto }) as Record<string, any>;
        expect(resultado.productos.map((p: any) => [p.nombre, p.nombre_coincide]), texto).toEqual([
          ["Gallo", "exacto"], ["Gallo lata", "parcial"], ["Cubetazo gallo", "parcial"],
        ]);
      }
      const lata = await herramienta("buscar_productos", { texto: "gallo lata" }) as Record<string, any>;
      expect(lata.productos.map((p: any) => [p.nombre, p.nombre_coincide])).toEqual([["Gallo lata", "exacto"]]);
    });

    test("ventas con el id del cubetazo: el Gallo entero (22) y la fila del cubetazo marcada como pedida", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: [3], categorias: null, periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      const [gallo] = resultado.productos_base;
      expect(gallo).toMatchObject({ producto_base: "Gallo", base_unidades: 22 });
      expect(gallo.presentaciones).toEqual([
        expect.not.objectContaining({ pedida: expect.anything() }),
        expect.objectContaining({ producto: "Cubetazo gallo", cantidad: 2, unidades_base: 12, importe: "300.00", pedida: true }),
      ]);
      // Con el id del base, nada se marca.
      const conBase = await herramienta("ventas", {
        producto_ids: [1], categorias: null, periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      expect(JSON.stringify(conBase)).not.toContain("pedida");
    });

    test("categorías con mayúsculas, tildes y plural; una que no existe trae las válidas de la base y las sugeridas", async () => {
      const resultado = await herramienta("ventas", {
        producto_ids: null, categorias: ["CERVEZA", "cubetazo"], periodo: periodo("ayer"), orden: null, limite: null,
      }) as Record<string, any>;
      expect(resultado.categorias.map((c: any) => c.categoria).sort()).toEqual(["Cervezas", "Cubetazos"]);
      expect(await herramienta("ventas", {
        producto_ids: null, categorias: ["chelas"], periodo: null, orden: null, limite: null,
      })).toEqual({
        error: {
          codigo: "categoria_desconocida", desconocidas: ["chelas"], validas: ["Cervezas", "Cubetazos", "Preparadas"],
          sugeridas: ["Cervezas", "Cubetazos"],
        },
      });
    });

    test("la búsqueda previa del servidor: la pista «gallitos» busca «gallo» antes de llamar al modelo", async () => {
      const previas = await busquedaPrevia("¿cuántos gallitos quedan?", (n, a) => herramienta(n, a) as Promise<Record<string, unknown>>, 5_000);
      expect(previas.map((e) => [e.ronda, e.nombre, e.argumentos])).toEqual([[0, "buscar_productos", { texto: "gallo" }]]);
      expect((previas[0]!.resultado.productos as any[]).map((p) => p.nombre)).toEqual(["Gallo", "Gallo lata", "Cubetazo gallo"]);
      expect(await busquedaPrevia("¿cuántas Pilsener hay?", (n, a) => herramienta(n, a) as Promise<Record<string, unknown>>, 5_000)).toEqual([]);
    });
  });
});

test.runIf(!CON_BASE)("las pruebas contra Postgres se saltaron (falta la base local)", () => {
  // Ver bot/pruebas/preparar_base.sh y vitest.config.ts. En la CI no se pueden saltar.
  expect(CON_BASE).toBe(false);
});
