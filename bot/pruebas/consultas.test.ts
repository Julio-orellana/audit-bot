/**
 * Traductor de parámetros y cargador de `db/consultas/` (003-T5), sin base de datos.
 * Son los casos de `reporte/pruebas/test_consultas.py` llevados a `$n`. Lo que se
 * ejecuta contra Postgres está en `base.test.ts`.
 */
import { describe, expect, test } from "vitest";
import {
  argumentos, cargar, ErrorConsulta, ErrorParametros, nombres, PARAMETRO, prepararConsulta, TEXTOS_SQL,
  TIPOS, traducir, type NombreConsulta,
} from "../src/consultas";

// Los parámetros de cada consulta según db/consultas/CONTRATO.md §3, con los del recorte del bot (§3.19).
const PARAMETROS_DEL_CONTRATO: Record<NombreConsulta, string[]> = {
  info: [],
  corte: [],
  resumen: ["desde", "hasta"],
  resumen_comparado: ["desde", "hasta", "desde_ant", "hasta_ant"],
  resumen_por_dia: ["desde", "hasta"],
  ventas_por_producto: ["desde", "hasta", "orden", "limite"],
  ventas_unidades_base: ["desde", "hasta", "producto_base_ids", "producto_ids", "filas"],
  ventas_por_categoria: ["desde", "hasta", "categoria_ids", "limite", "filas"],
  perdidas: ["desde", "hasta", "filas"],
  confirmadas_despues: ["desde_evento", "hasta_evento"],
  existencias: ["producto_ids", "categoria_ids", "orden", "limite"],
  para_revisar: ["desde", "hasta", "filas"],
  buscar_productos: ["texto"],
  categorias: [],
  compras_desde: ["desde"],
  inventario_bajo: ["inicio", "cursor", "completa", "estado", "vistos"],
  registros_tardios: ["antes_de", "desde_registro", "hasta_registro"],
};

// Las funciones del esquema `reportes` (CONTRATO §2).
const FUNCIONES = new Set([
  "info", "normalizar", "productos", "ventas", "perdidas",
  "resumen_diario", "existencias", "para_revisar", "corte_datos", "compras",
]);

const ordenados = (lista: readonly string[]) => [...lista].sort();

// ------------------------------------------------------------------ traductor

describe("traductor", () => {
  test("traduce un parámetro con su conversión", () => {
    expect(traducir("SELECT :desde::date")).toEqual({ sql: "SELECT $1::date", parametros: ["desde"] });
  });

  test("doble dos puntos no es parámetro", () => {
    const texto = "SELECT x::date, y::bigint[], '1'::numeric(14,2)";
    expect(traducir(texto)).toEqual({ sql: texto, parametros: [] });
  });

  test("un parámetro seguido de su conversión no confunde la conversión", () => {
    expect(traducir("f(:producto_ids::bigint[], :limite::integer)")).toEqual({
      sql: "f($1::bigint[], $2::integer)",
      parametros: ["producto_ids", "limite"],
    });
  });

  test.each([
    ["a:b", "lo precede una letra"],
    ["1:b", "lo precede un dígito"],
    ["_:b", "lo precede un guion bajo"],
    ["x::b", "lo precede otro «:»"],
    ["'10:30'", "una hora dentro de un texto"],
    [": b", "no hay nombre pegado al «:»"],
    [":B", "el nombre empieza con mayúscula"],
    [":1", "el nombre empieza con un dígito"],
  ])("no es parámetro: %s (%s)", (texto) => {
    expect(traducir(texto)).toEqual({ sql: texto, parametros: [] });
  });

  test("un nombre repetido va siempre al mismo $n", () => {
    expect(traducir(":desde::date <= x AND x <= :hasta::date OR y = :desde::date")).toEqual({
      sql: "$1::date <= x AND x <= $2::date OR y = $1::date",
      parametros: ["desde", "hasta"],
    });
  });

  test("nombres que empiezan igual son distintos", () => {
    expect(traducir(":desde, :desde_ant, :desde_evento")).toEqual({
      sql: "$1, $2, $3",
      parametros: ["desde", "desde_ant", "desde_evento"],
    });
  });

  test("los «%» quedan como están (pg no los interpreta; Python sí los duplica)", () => {
    expect(traducir("SELECT '5%' || :texto::text, 10 % 3")).toEqual({
      sql: "SELECT '5%' || $1::text, 10 % 3",
      parametros: ["texto"],
    });
  });

  test("al principio del texto y tras un paréntesis", () => {
    expect(traducir(":a,(:b),[:c]").sql).toBe("$1,($2),[$3]");
  });

  test("diez o más parámetros no se pisan ($1 y $10)", () => {
    const texto = Array.from({ length: 11 }, (_, i) => `:p${i}`).join(" ");
    expect(traducir(texto).sql).toBe(Array.from({ length: 11 }, (_, i) => `$${i + 1}`).join(" "));
  });

  test("usa la expresión del contrato, con \\w en ASCII como Python", () => {
    // CONTRATO §1.1. Sin la bandera `u`, `\w` de JavaScript es [A-Za-z0-9_].
    expect(PARAMETRO.source).toBe(String.raw`(?<![:\w]):([a-z_][a-z0-9_]*)`);
    expect(PARAMETRO.flags).toBe("g");
    // Una letra con tilde no es `\w`: igual que con re.ASCII.
    expect(traducir("é:b").parametros).toEqual(["b"]);
  });
});

// ------------------------------------------------------------------ parámetros que faltan o sobran

describe("argumentos", () => {
  test("rechaza parámetros que faltan", () => {
    expect(() => argumentos(cargar("resumen"), { desde: "2026-11-18" })).toThrow(
      new ErrorParametros("resumen.sql: faltan hasta (espera: desde, hasta)."),
    );
  });

  test("rechaza parámetros que sobran", () => {
    expect(() => argumentos(cargar("resumen"), { desde: "2026-11-18", hasta: "2026-11-18", dia: 1 })).toThrow(/sobran dia/);
  });

  test("dice a la vez lo que falta y lo que sobra", () => {
    expect(() => argumentos(cargar("resumen"), { dia: "2026-11-18" })).toThrow(/faltan desde, hasta; sobran dia/);
  });

  test("una consulta sin parámetros no acepta ninguno", () => {
    expect(argumentos(cargar("info"), {})).toEqual([]);
    expect(argumentos(cargar("info"), null)).toEqual([]);
    expect(argumentos(cargar("info"))).toEqual([]);
    expect(() => argumentos(cargar("info"), { desde: null })).toThrow(/sobran desde \(espera: ninguno\)/);
  });

  test("null cuenta como valor dado; undefined, como que falta", () => {
    const valores = { producto_ids: null, categoria_ids: null, orden: null, limite: null };
    expect(argumentos(cargar("existencias"), valores)).toEqual([null, null, null, null]);
    expect(() => argumentos(cargar("existencias"), { ...valores, limite: undefined })).toThrow(/faltan limite/);
  });

  test("los valores van en el orden de sus $n", () => {
    const consulta = cargar("resumen_comparado");
    const valores = { hasta_ant: "d", desde_ant: "c", hasta: "b", desde: "a" };
    const lista = argumentos(consulta, valores);
    consulta.parametros.forEach((nombre, i) => expect(lista[i]).toBe(valores[nombre as keyof typeof valores]));
  });
});

// ------------------------------------------------------------------ los archivos de db/consultas

describe("db/consultas incrustadas", () => {
  test("hay una consulta por cada una del contrato", () => {
    expect(nombres()).toEqual(Object.keys(PARAMETROS_DEL_CONTRATO).sort());
  });

  test.each(Object.keys(PARAMETROS_DEL_CONTRATO) as NombreConsulta[])("%s tiene los parámetros del contrato", (nombre) => {
    expect(ordenados(cargar(nombre).parametros)).toEqual(ordenados(PARAMETROS_DEL_CONTRATO[nombre]));
  });

  test.each(Object.keys(PARAMETROS_DEL_CONTRATO) as NombreConsulta[])("%s cumple las reglas del contrato", (nombre) => {
    const texto = cargar(nombre).texto;
    expect(texto).toBe(TEXTOS_SQL[nombre]);
    const codigo = texto.replace(/--[^\n]*/g, "");
    const comentarios = (texto.match(/--[^\n]*/g) ?? []).join("\n");
    // Una sola sentencia, sin «;» ni «%» (§1.1).
    expect(texto).not.toContain(";");
    expect(texto).not.toContain("%");
    // Ningún «:palabra» dentro de los comentarios.
    expect(comentarios.match(PARAMETRO)).toBeNull();
    // Cada parámetro lleva su conversión explícita (§1.1).
    for (const uso of codigo.matchAll(PARAMETRO)) {
      expect(codigo.slice(uso.index! + uso[0].length, uso.index! + uso[0].length + 2), `${nombre}: «${uso[0]}»`).toBe("::");
    }
    // Solo lee funciones de `reportes` (§1.1) y nunca con SELECT * (§5).
    const llamadas = [...codigo.matchAll(/\breportes\.([a-z_]+)\s*\(/g)];
    expect(llamadas.length).toBeGreaterThan(0);
    for (const [, funcion] of codigo.matchAll(/\breportes\.([a-z_]+)/g)) expect(FUNCIONES.has(funcion!)).toBe(true);
    expect(codigo).not.toMatch(/\b(public|pg_catalog|information_schema)\s*\./);
    expect(codigo).not.toMatch(/\b(inventario_|auth_)\w*/);
    // El recorte del bot sí toma todas las columnas de la consulta compartida, que ya las nombra (§3.19).
    expect(codigo.replace(/SELECT c\.\*(?=[\s\S]*FROM consulta AS c\b)/, "SELECT")).not.toMatch(/(SELECT|,)\s*([a-z_]+\.)?\*/i);
    // El $n más alto es el número de parámetros distintos.
    const marcadores = [...cargar(nombre).sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    expect(Math.max(0, ...marcadores)).toBe(PARAMETROS_DEL_CONTRATO[nombre].length);
  });

  test("el cargador rechaza un punto y coma", () => {
    expect(() => prepararConsulta("dos", "SELECT 1; SELECT 2")).toThrow(new ErrorConsulta(
      "dos.sql tiene un «;»: cada archivo es una sola sentencia, sin «;».",
    ));
  });

  test("el cargador rechaza lo que no es un SELECT", () => {
    expect(() => prepararConsulta("borra", "-- comentario\nDELETE FROM x")).toThrow(/SELECT/);
    expect(() => prepararConsulta("vacia", "-- solo un comentario\n")).toThrow(/SELECT/);
    expect(prepararConsulta("con", "-- comentario\n  with x AS (SELECT 1) SELECT * FROM x").parametros).toEqual([]);
  });

  test.each(["no_existe", "../reportes", "Resumen", "", "toString", "__proto__"])(
    "el cargador rechaza nombres desconocidos o raros: %j",
    (nombre) => {
      expect(() => cargar(nombre as NombreConsulta)).toThrow(ErrorConsulta);
    },
  );
});

// ------------------------------------------------------------------ tipos de pg (CONTRATO §1.2)

describe("tipos", () => {
  const parser = (oid: number) => TIPOS.getTypeParser(oid as never, "text") as (texto: string) => unknown;

  test("date queda como texto AAAA-MM-DD", () => {
    expect(parser(1082)("2026-11-18")).toBe("2026-11-18");
  });

  test("numeric queda como texto, sin pasar por number", () => {
    expect(parser(1700)("575.00")).toBe("575.00");
    expect(parser(1700)("0.10")).toBe("0.10");
  });

  test("bigint pasa a number con Number()", () => {
    expect(parser(20)("22")).toBe(22);
    expect(parser(20)("-3")).toBe(-3);
    expect(() => parser(20)("9007199254740993")).toThrow();
  });

  test("bigint[] pasa a number[]", () => {
    expect(parser(1016)("{1,2,NULL,30}")).toEqual([1, 2, null, 30]);
  });

  test("integer, boolean y timestamptz quedan con los conversores de pg", () => {
    expect(parser(23)("17")).toBe(17);
    expect(parser(16)("t")).toBe(true);
    const instante = parser(1184)("2026-11-18 23:48:00-06") as Date;
    expect(instante).toBeInstanceOf(Date);
    expect(instante.toISOString()).toBe("2026-11-19T05:48:00.000Z");
  });
});
