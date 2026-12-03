/**
 * La tabla de tipos de campo (`src/campos.ts`) contra el contrato y contra lo que de
 * verdad devuelven las seis herramientas (CONTRATO §4.3).
 *
 * Estas pruebas FALLAN si una columna nueva queda sin tipo: la guarda de cifras no
 * respalda nada con un campo sin tipo, así que cada columna debe clasificarse a propósito.
 */
import { describe, expect, test } from "vitest";
import contrato from "../../db/consultas/CONTRATO.md";
import { TIPOS_DE_CAMPO, tipoDeCampo, type TipoCampo } from "../src/campos";
import type { Consultor, Fila, NombreConsulta } from "../src/consultas";
import { camposSinTipo } from "../src/guarda_cifras";
import { crearContexto, ejecutarHerramienta, HERRAMIENTAS } from "../src/herramientas";
import { conFechasEscritas } from "../src/pregunta";
import { periodo } from "./utiles";

const AHORA = new Date("2026-11-19T12:00:00-06:00");

// ------------------------------------------------------------------ las columnas del contrato

interface Columna {
  nombre: string;
  /** Tipo SQL de CONTRATO §1.2; `null` si la tabla remite a otra («como en §3.3», «ídem»). */
  sql: string | null;
  /** Título de la sección: «3.9 `perdidas.sql`». */
  seccion: string;
}

const TIPOS_SQL = ["numeric", "date", "timestamptz", "integer", "bigint", "text", "boolean", "jsonb"];

/** Todas las filas de las tablas «| Columna | Tipo |» de §2 y §3. */
function columnasDelContrato(): Columna[] {
  const texto = contrato.slice(contrato.indexOf("## 2. Funciones"), contrato.indexOf("## 4. Herramientas"));
  const columnas: Columna[] = [];
  let seccion = "";
  let enTabla = false;
  for (const linea of texto.split("\n")) {
    if (linea.startsWith("### ")) seccion = linea.slice(4).trim();
    if (!linea.startsWith("|")) {
      enTabla = false;
      continue;
    }
    const celdas = linea.split("|").slice(1, -1).map((c) => c.trim());
    if (celdas[0] === "Columna") {
      enTabla = true;
      continue;
    }
    if (!enTabla || /^-+$/.test(celdas[0]!.replace(/[\s:]/g, ""))) continue;
    const sql = /`([a-z]+)`/.exec(celdas[1] ?? "")?.[1] ?? null;
    for (const [, nombre] of celdas[0]!.matchAll(/`([a-z_]+)`/g)) columnas.push({ nombre: nombre!, sql, seccion });
  }
  return columnas;
}

/** `m`, `m_ant`, `m_dif` y `m_pct` de §3.4 son plantillas: valen para cada medida. */
const PLANTILLAS = new Set(["m", "m_ant", "m_dif", "m_pct"]);
const MEDIDAS = ["vendio", "productos_vendidos", "costo", "perdida", "ganancia"] as const;

const COLUMNAS = columnasDelContrato().filter((c) => !PLANTILLAS.has(c.nombre));

/** Qué tipos de campo admite cada tipo SQL. */
const ADMITIDOS: Record<string, readonly TipoCampo[]> = {
  numeric: ["dinero"],
  date: ["fecha"],
  timestamptz: ["fecha"],
  integer: ["cantidad", "porcentaje", "interno"],
  bigint: ["cantidad", "interno"],
  text: ["texto", "otro", "interno"],
  boolean: ["otro"],
  jsonb: ["grupo"],
};

describe("toda columna del contrato tiene tipo (CONTRATO §2 y §3)", () => {
  test("el contrato se leyó entero", () => {
    // Si cambia el formato de las tablas, esta prueba avisa antes de que las demás pasen en vacío.
    expect(COLUMNAS.length).toBeGreaterThan(200);
    for (const esperada of ["precio_venta_actual", "total_importe", "ultimo_conteo_fecha", "prioridad", "coincidencia", "monto"]) {
      expect(COLUMNAS.map((c) => c.nombre), esperada).toContain(esperada);
    }
    for (const { sql, seccion, nombre } of COLUMNAS) {
      if (sql !== null) expect(TIPOS_SQL, `${seccion}: ${nombre}`).toContain(sql);
    }
  });

  test("ninguna columna queda sin tipo", () => {
    const sinTipo = [...new Set(COLUMNAS.filter((c) => tipoDeCampo(c.nombre) === undefined).map((c) => c.nombre))];
    expect(sinTipo, "columnas del contrato sin tipo en src/campos.ts").toEqual([]);
  });

  test("el tipo de cada columna cuadra con su tipo SQL: `numeric` es dinero; `date` y `timestamptz`, fecha", () => {
    const malas: string[] = [];
    for (const { nombre, sql, seccion } of COLUMNAS) {
      if (sql === null) continue;
      // §3.14: `productos` es un conteo de `categorias.sql` que ninguna herramienta devuelve;
      // en los resultados, `productos` es la lista de filas.
      if (nombre === "productos" && seccion.includes("categorias.sql")) continue;
      const tipo = tipoDeCampo(nombre);
      if (tipo !== undefined && !ADMITIDOS[sql]!.includes(tipo)) malas.push(`${seccion}: ${nombre} es ${sql} y está como ${tipo}`);
    }
    expect(malas).toEqual([]);
  });

  test("las columnas que el contrato describe en lista (§2.9, §3.16 y §3.17) también tienen tipo", () => {
    const tipos = (columnas: string[]) => Object.fromEntries(columnas.map((c) => [c, tipoDeCampo(c)]));
    // ventas_por_dia.sql
    expect(tipos(["fecha", "cantidad", "unidades_base", "importe", "total_cantidad", "total_unidades_base", "total_importe"])).toEqual({
      fecha: "fecha", cantidad: "cantidad", unidades_base: "cantidad", importe: "dinero",
      total_cantidad: "cantidad", total_unidades_base: "cantidad", total_importe: "dinero",
    });
    // compras_desde.sql
    expect(tipos([
      "lote_id", "producto_id", "producto_base_id", "producto_base", "cantidad_base", "ocurrido_en", "creado_en",
      "existencias_despues", "siguiente_desde",
    ])).toEqual({
      lote_id: "interno", producto_id: "interno", producto_base_id: "interno", producto_base: "texto",
      cantidad_base: "cantidad", ocurrido_en: "fecha", creado_en: "fecha",
      existencias_despues: "cantidad", siguiente_desde: "interno",
    });
  });

  test("y al revés: ningún campo de dinero o de fecha es de otro tipo SQL", () => {
    const porNombre = new Map<string, Set<string>>();
    for (const { nombre, sql } of COLUMNAS) {
      if (sql !== null) porNombre.set(nombre, (porNombre.get(nombre) ?? new Set()).add(sql));
    }
    for (const [nombre, tipo] of Object.entries(TIPOS_DE_CAMPO)) {
      const sql = [...(porNombre.get(nombre) ?? [])];
      if (tipo === "dinero") expect(sql.every((t) => t === "numeric"), nombre).toBe(true);
      if (tipo === "fecha") expect(sql.every((t) => t === "date" || t === "timestamptz"), nombre).toBe(true);
    }
  });
});

// ------------------------------------------------------------------ los resultados de las herramientas

/** El `detalle` de «Para revisar» con todas las claves de §2.7. */
const DETALLE = {
  registro: "venta",
  antes: {
    tipo: "venta", fecha: "2026-11-18", cantidad: 2, precio_venta_unitario: "25.00", costo_unitario_snapshot: "12.00",
    producto_nombre: "Gallo", registrado_por_username: "ana",
  },
  despues: {
    tipo: "venta", fecha: "2026-11-18", cantidad: 3, precio_venta_unitario: "25.00", costo_unitario_snapshot: "12.00",
    producto_nombre: "Gallo", registrado_por_username: "ana",
  },
  cambios: ["cantidad"],
  fecha_conteo: "2026-11-18", contado: 67, diferencia: -3, costo_unitario: "12.00", diferencia_original: -4,
  cantidad_confirmada: 1, ocurrido_en: "2026-11-19T05:48:00+00:00", creado_en: "2026-11-19T05:48:00+00:00",
};

function valorDeEjemplo(columna: Columna): unknown {
  switch (columna.sql) {
    case "numeric": return "12.50";
    case "date": return "2026-11-18";
    case "timestamptz": return new Date("2026-11-19T05:48:00Z");
    case "integer": case "bigint": return 3;
    case "boolean": return true;
    case "jsonb": return DETALLE;
    default: return "texto";
  }
}

/** Una fila con TODAS las columnas que el contrato da para una consulta. */
function filaDe(...secciones: string[]): Fila {
  const fila: Record<string, unknown> = {};
  for (const columna of COLUMNAS) {
    if (secciones.some((s) => columna.seccion.includes(s))) fila[columna.nombre] = valorDeEjemplo(columna);
  }
  expect(Object.keys(fila).length, secciones.join()).toBeGreaterThan(2);
  return fila as Fila;
}

const FILAS: Partial<Record<NombreConsulta, Fila[]>> = {
  corte: [filaDe("`corte.sql`")],
  categorias: [{ ...filaDe("`categorias.sql`"), categoria_id: 1, categoria: "Cervezas", categoria_busqueda: "cervezas" }],
  buscar_productos: [{ ...filaDe("`buscar_productos.sql`"), nombre: "Gallo" }],
  existencias: [filaDe("`existencias.sql`")],
  ventas_unidades_base: [{ ...filaDe("`ventas_unidades_base.sql`"), producto_base_id: 1 }],
  ventas_por_categoria: [{ ...filaDe("`ventas_por_categoria.sql`"), categoria_id: 1, categoria: "Cervezas" }],
  ventas_por_producto: [filaDe("`ventas_por_producto.sql`")],
  perdidas: [filaDe("`perdidas.sql`")],
  // Las 11 columnas de §2.7 más las de §3.12.
  para_revisar: [filaDe("`para_revisar(desde, hasta, incluir_abiertos)`", "`para_revisar.sql`")],
  resumen_comparado: [{
    ...Object.fromEntries(MEDIDAS.flatMap((m) => [
      [m, m === "productos_vendidos" ? 17 : "575.00"], [`${m}_ant`, m === "productos_vendidos" ? 20 : "500.00"],
      [`${m}_dif`, m === "productos_vendidos" ? -3 : "75.00"], [`${m}_pct`, 15],
    ])),
    perdida_mermas: "48.00", perdida_faltantes: "72.00", lineas_venta: 3, dias_con_datos: 1, dias_con_datos_ant: 1,
  } as Fila],
};

function contextoFalso() {
  const consultor: Consultor = {
    async consulta<F extends Fila>(nombre: NombreConsulta) {
      return (FILAS[nombre] ?? []) as F[];
    },
  };
  return crearContexto(consultor, AHORA);
}

const EXISTENCIAS = { producto_ids: null, categorias: null, orden: null, limite: null };
const VENTAS = { producto_ids: null, categorias: null, periodo: periodo("ayer"), orden: null, limite: null };

/** Cada herramienta en todos sus modos, y los errores que llevan datos. */
const LLAMADAS: [string, string, unknown][] = [
  ["buscar_productos", "coincidencia directa", { texto: "gallo" }],
  ["buscar_productos", "con sinónimos", { texto: "chelas" }],
  ["existencias", "todo", EXISTENCIAS],
  ["existencias", "por producto", { ...EXISTENCIAS, producto_ids: [3, 99] }],
  ["existencias", "por categoría, con orden", { ...EXISTENCIAS, categorias: ["Cervezas"], orden: "menos", limite: 5 }],
  ["existencias", "con un ajuste", { ...EXISTENCIAS, limite: 5 }],
  ["existencias", "categoría desconocida", { ...EXISTENCIAS, categorias: ["Postres"] }],
  ["existencias", "límite fuera de rango", { ...EXISTENCIAS, orden: "mas", limite: 500 }],
  ["ventas", "por producto base", { ...VENTAS, producto_ids: [1, 99] }],
  ["ventas", "por categoría", { ...VENTAS, categorias: ["Cervezas"] }],
  ["ventas", "lo más vendido", VENTAS],
  ["ventas", "fecha futura", { ...VENTAS, periodo: periodo("dia", { desde: { dia: 25, mes: 12, anio: 2026 } }) }],
  ["ventas", "período demasiado largo", { ...VENTAS, periodo: periodo("ultimos_n_dias", { n: 900 }) }],
  ["perdidas", "ayer", { periodo: periodo("ayer") }],
  ["resumen", "semana pasada", { periodo: periodo("semana_pasada") }],
  ["pendientes_revision", "siempre igual", {}],
  ["buscar_productos", "texto muy corto", { texto: "a" }],
];

/** Todas las claves de un valor, a cualquier profundidad. */
function claves(valor: unknown, encontradas = new Set<string>()): Set<string> {
  if (Array.isArray(valor)) for (const elemento of valor) claves(elemento, encontradas);
  else if (typeof valor === "object" && valor !== null) {
    for (const [clave, hijo] of Object.entries(valor)) {
      encontradas.add(clave);
      claves(hijo, encontradas);
    }
  }
  return encontradas;
}

describe("toda clave de los resultados de las herramientas tiene tipo (CONTRATO §4.3)", () => {
  test("se prueban las seis herramientas", () => {
    expect(new Set(LLAMADAS.map(([nombre]) => nombre))).toEqual(new Set(HERRAMIENTAS.map((h) => h.name)));
  });

  test.each(LLAMADAS)("%s · %s", async (nombre, _caso, argumentos) => {
    const resultado = conFechasEscritas(await ejecutarHerramienta(nombre, argumentos, contextoFalso()) as Record<string, unknown>, "2026-11-19");
    // Lo que ve la guarda: un campo sin tipo no respalda nada.
    expect(camposSinTipo(resultado), "claves sin tipo en src/campos.ts").toEqual([]);
    expect(Object.keys(resultado).length).toBeGreaterThan(0);
  });

  test("los resultados de prueba traen de verdad las columnas del contrato", async () => {
    const todas = new Set<string>();
    for (const [nombre, , argumentos] of LLAMADAS) {
      claves(await ejecutarHerramienta(nombre, argumentos, contextoFalso()), todas);
    }
    for (const esperada of [
      "precio_venta_actual", "base_importe", "categoria_importe", "total_importe", "ultimo_conteo_fecha", "alcanza_para",
      "costo_unitario", "total_perdida", "monto", "momento", "porcentaje", "diferencia", "sinonimos", "ajustes",
      "validas", "maximo", "datos_hasta", "etiqueta", "puesto", "limite", "presentaciones", "precio_venta_unitario",
    ]) {
      expect([...todas], esperada).toContain(esperada);
    }
  });

  test("una clave nueva sin tipo se detecta, esté donde esté", () => {
    expect(camposSinTipo({ productos: [{ producto: "Gallo", columna_nueva: 5 }], otra_nueva: 1 })).toEqual(["columna_nueva", "otra_nueva"]);
    expect(camposSinTipo({ vendio: { actual: "1.00", inventada: "2.00" } })).toEqual(["inventada"]);
    expect(camposSinTipo({ elementos: [{ detalle: { antes: { clave_nueva: 1 } } }] })).toEqual(["clave_nueva"]);
  });

  test("el puesto es interno; el límite del ranking es una cantidad", () => {
    expect(tipoDeCampo("puesto")).toBe("interno");
    expect(tipoDeCampo("limite")).toBe("cantidad");
  });

  test("dentro de una medida, `actual`, `anterior` y `diferencia` toman su tipo", () => {
    expect(tipoDeCampo("actual", "dinero")).toBe("dinero");
    expect(tipoDeCampo("diferencia", "cantidad")).toBe("cantidad");
    expect(tipoDeCampo("porcentaje", "dinero")).toBe("porcentaje");
    // Sueltas no respaldan dinero: `actual` no tiene tipo propio y `diferencia` es la de un conteo.
    expect(tipoDeCampo("actual")).toBe("medida");
    expect(tipoDeCampo("diferencia")).toBe("cantidad");
    expect(tipoDeCampo("no_existe")).toBeUndefined();
    expect(tipoDeCampo("constructor")).toBeUndefined();
  });
});
