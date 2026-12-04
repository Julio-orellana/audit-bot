/**
 * Las 6 herramientas (003-T6) sin base de datos: los esquemas contra CONTRATO.md §4,
 * la validación del servidor (§4.4), `periodo` y los errores con código cerrado.
 * Los valores contra Postgres están en `base.test.ts`.
 */
import { describe, expect, test } from "vitest";
import contrato from "../../db/consultas/CONTRATO.md";
import { ErrorBase, type Consultor, type Fila, type NombreConsulta, type Valores } from "../src/consultas";
import { periodoAnterior, resolverPeriodo } from "../src/fechas";
import {
  CODIGOS_ERROR, crearContexto, ejecutarHerramienta, HERRAMIENTAS,
} from "../src/herramientas";
import { esCoincidenciaDirecta, nombreCoincide, soloDirectas } from "../src/herramientas/busqueda";
import { resolverCategorias } from "../src/herramientas/categorias";
import type { ErrorHerramienta } from "../src/herramientas/errores";
import { errorDeEsquema, horaGuatemala } from "../src/herramientas/comun";
import { ESQUEMA_PERIODO, type PeriodoModelo } from "../src/herramientas/periodo";
import { normalizar, sinPlural } from "../src/normalizar";

// 19/11/2026 a las 12:00 en Guatemala (D + 1 de los casos de referencia).
const AHORA = new Date("2026-11-19T12:00:00-06:00");

function bloquesJson(desde: string, hasta: string): unknown[] {
  const inicio = contrato.indexOf(desde);
  const fin = contrato.indexOf(hasta, inicio);
  expect(inicio).toBeGreaterThan(0);
  const seccion = contrato.slice(inicio, fin);
  return [...seccion.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
}

/** Sustituye `{ "…": "§4.2" }` por el objeto completo de §4.2, como dice §4.3. */
function conPeriodo(valor: unknown, periodo: unknown): unknown {
  if (Array.isArray(valor)) return valor.map((v) => conPeriodo(v, periodo));
  if (valor && typeof valor === "object") {
    const objeto = valor as Record<string, unknown>;
    if (Object.keys(objeto).length === 1 && objeto["…"] === "§4.2") return periodo;
    return Object.fromEntries(Object.entries(objeto).map(([k, v]) => [k, conPeriodo(v, periodo)]));
  }
  return valor;
}

/** Una copia JSON pura (quita `readonly`, `as const` y el orden de las claves no importa a toEqual). */
const json = (valor: unknown) => JSON.parse(JSON.stringify(valor));

// ------------------------------------------------------------------ esquemas = contrato

describe("esquemas del contrato", () => {
  const [periodo] = bloquesJson("### 4.2", "### 4.3");
  const herramientas = bloquesJson("### 4.3", "### 4.4").map((b) => conPeriodo(b, periodo));

  test("periodo es el de §4.2", () => {
    expect(json(ESQUEMA_PERIODO)).toEqual(periodo);
  });

  test("son las 6 herramientas de §4.3, en ese orden", () => {
    expect(HERRAMIENTAS.map((h) => h.name)).toEqual([
      "buscar_productos", "existencias", "ventas", "perdidas", "resumen", "pendientes_revision",
    ]);
    expect(herramientas.map((h) => (h as { name: string }).name)).toEqual(HERRAMIENTAS.map((h) => h.name));
  });

  test.each(HERRAMIENTAS.map((h, i) => [h.name, i] as const))("%s es exactamente la de §4.3", (_nombre, i) => {
    expect(json(HERRAMIENTAS[i])).toEqual(herramientas[i]);
  });

  test("solo usan lo que admiten los dos proveedores en modo estricto (§4.1)", () => {
    const permitidas = new Set([
      "type", "description", "enum", "anyOf", "properties", "required", "additionalProperties", "items",
    ]);
    function revisar(esquema: Record<string, unknown>, ruta: string) {
      for (const clave of Object.keys(esquema)) expect(permitidas.has(clave), `${ruta}.${clave}`).toBe(true);
      if (esquema.type === "object") {
        expect(esquema.additionalProperties, ruta).toBe(false);
        expect([...(esquema.required as string[])].sort(), ruta).toEqual(Object.keys(esquema.properties as object).sort());
      }
      for (const [clave, sub] of Object.entries((esquema.properties ?? {}) as Record<string, Record<string, unknown>>)) {
        revisar(sub, `${ruta}.${clave}`);
      }
      for (const [i, sub] of ((esquema.anyOf ?? []) as Record<string, unknown>[]).entries()) revisar(sub, `${ruta}|${i}`);
      if (esquema.items) revisar(esquema.items as Record<string, unknown>, `${ruta}[]`);
    }
    for (const h of HERRAMIENTAS) {
      expect(h.strict).toBe(true);
      revisar(h.parameters as unknown as Record<string, unknown>, h.name);
    }
  });
});

// ------------------------------------------------------------------ validación del esquema

describe("validación de argumentos contra el esquema", () => {
  const ventas = HERRAMIENTAS.find((h) => h.name === "ventas")!.parameters;
  const valido = { producto_ids: null, categorias: null, periodo: null, orden: null, limite: null };

  test("acepta lo que el modo estricto produce", () => {
    expect(errorDeEsquema(ventas, valido)).toBeNull();
    expect(errorDeEsquema(ventas, { ...valido, producto_ids: [1, 2], periodo: {
      tipo: "rango", n: null, dia_semana: null, mes: null, anio: null,
      desde: { dia: 1, mes: null, anio: null }, hasta: { dia: 15, mes: 11, anio: 2026 },
    } })).toBeNull();
  });

  test.each([
    ["falta una propiedad", { producto_ids: null, categorias: null, periodo: null, orden: null }, "$.limite"],
    ["sobra una propiedad", { ...valido, sql: "x" }, "$.sql"],
    ["un entero que no es entero", { ...valido, limite: 2.5 }, "$.limite"],
    ["un texto donde va entero", { ...valido, limite: "5" }, "$.limite"],
    ["un valor fuera del enum", { ...valido, orden: "todo" }, "$.orden"],
    ["un id que no es entero", { ...valido, producto_ids: [1, "2"] }, "$.producto_ids"],
    ["periodo sin campos", { ...valido, periodo: { tipo: "hoy" } }, "$.periodo"],
    ["no es un objeto", [], "$"],
    ["nulo", null, "$"],
  ])("rechaza %s", (_caso, argumentos, ruta) => {
    expect(errorDeEsquema(ventas, argumentos)).toBe(ruta);
  });
});

// ------------------------------------------------------------------ normalizar (§1.3)

describe("normalizar", () => {
  test.each([
    ["Ron zacapà edicion", "ron zacapa edicion"],
    ["MARINERO PEQUEÑO", "marinero pequeno"],
    ["TACO DE  PUYASO", "taco de puyaso"],
    ["  Cerveza\t\nfría \r ", "cerveza fria"],
    ["ÄÖÜ ñ Ç", "aou n c"],
    // Solo de la A a la Z: otras mayúsculas quedan igual.
    ["ŒÆ İ Σ", "ŒÆ İ Σ"],
    ["", ""],
  ])("%j → %j", (texto, esperado) => {
    expect(normalizar(texto)).toBe(esperado);
    expect(normalizar(normalizar(texto))).toBe(esperado);
  });

  test("sin plural: solo la «s» final de palabras de 4 letras o más", () => {
    expect(sinPlural("gallos")).toBe("gallo");
    expect(sinPlural("micheladas coronas")).toBe("michelada corona");
    expect(sinPlural("gas tres")).toBe("gas tre");
    expect(sinPlural("express")).toBe("express");
    expect(sinPlural("gallo")).toBe("gallo");
  });
});

// ------------------------------------------------------------------ periodo

function periodo(tipo: NonNullable<PeriodoModelo>["tipo"], resto: Partial<NonNullable<PeriodoModelo>> = {}): PeriodoModelo {
  return { tipo, n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null, ...resto };
}

describe("periodo anterior equivalente", () => {
  test.each([
    // [desde, hasta, forma, desde_ant, hasta_ant]
    ["2026-11-18", "2026-11-18", "semana", "2026-11-11", "2026-11-11"],
    ["2026-11-16", "2026-11-22", "semana", "2026-11-09", "2026-11-15"],
    ["2026-11-01", "2026-11-19", "mes", "2026-10-01", "2026-10-19"],
    ["2026-10-01", "2026-10-31", "mes", "2026-09-01", "2026-09-30"],
    ["2026-03-01", "2026-03-31", "mes", "2026-02-01", "2026-02-28"],
    ["2026-03-01", "2026-03-30", "mes", "2026-02-01", "2026-02-28"],
    ["2026-01-01", "2026-01-31", "mes", "2025-12-01", "2025-12-31"],
    ["2028-03-01", "2028-03-31", "mes", "2028-02-01", "2028-02-29"],
    ["2026-11-16", "2026-11-19", "quincena", "2026-11-01", "2026-11-04"],
    ["2026-11-01", "2026-11-15", "quincena", "2026-10-16", "2026-10-31"],
    ["2026-11-16", "2026-11-30", "quincena", "2026-11-01", "2026-11-15"],
    ["2026-03-16", "2026-03-30", "quincena", "2026-03-01", "2026-03-15"],
    ["2026-03-01", "2026-03-14", "quincena", "2026-02-16", "2026-02-28"],
    ["2026-11-13", "2026-11-19", "contiguo", "2026-11-06", "2026-11-12"],
    ["2026-01-01", "2026-01-01", "contiguo", "2025-12-31", "2025-12-31"],
  ] as const)("%s a %s (%s) → %s a %s", (desde, hasta, forma, desdeAnt, hastaAnt) => {
    expect(periodoAnterior(desde, hasta, forma)).toMatchObject({ desde: desdeAnt, hasta: hastaAnt });
  });

  test("una fecha mal escrita da error, no excepción", () => {
    expect(periodoAnterior("18/11/2026", "2026-11-18", "semana")).toEqual({ error: "fecha_invalida" });
  });

  test("resumen de ayer se compara con el mismo día de la semana anterior, como el PDF", async () => {
    const consultas: { nombre: string; valores?: Valores }[] = [];
    const consultor: Consultor = {
      async consulta<F extends Fila>(nombre: NombreConsulta, valores?: Valores) {
        consultas.push({ nombre, valores });
        return (nombre === "corte" ? [{ ultimo_en_servidor: null }] : [{}]) as F[];
      },
    };
    const resultado = await ejecutarHerramienta("resumen", { periodo: periodo("ayer") }, crearContexto(consultor, AHORA));
    expect(resultado).toMatchObject({
      periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18", etiqueta: "miércoles 18 de noviembre de 2026" },
      periodo_anterior: { desde: "2026-11-11", hasta: "2026-11-11" },
    });
    expect(consultas.find((c) => c.nombre === "resumen_comparado")?.valores).toEqual({
      desde: "2026-11-18", hasta: "2026-11-18", desde_ant: "2026-11-11", hasta_ant: "2026-11-11",
    });
  });
});

// ------------------------------------------------------------------ validación del servidor con una base falsa

/** Una base falsa: responde lo que se le diga y anota cada consulta. */
function baseFalsa(respuestas: Partial<Record<NombreConsulta, Fila[] | Error>> = {}) {
  const llamadas: { nombre: NombreConsulta; valores: Valores | undefined }[] = [];
  const consultor: Consultor = {
    async consulta<F extends Fila>(nombre: NombreConsulta, valores?: Valores) {
      llamadas.push({ nombre, valores });
      const respuesta = respuestas[nombre];
      if (respuesta instanceof Error) throw respuesta;
      if (respuesta) return respuesta as F[];
      if (nombre === "corte") return [{ ultimo_en_servidor: new Date("2026-11-19T05:48:00Z") }] as unknown as F[];
      if (nombre === "categorias") {
        return [
          { categoria_id: 1, categoria: "Cervezas", categoria_busqueda: "cervezas" },
          { categoria_id: 2, categoria: "Cubetazos", categoria_busqueda: "cubetazos" },
        ] as unknown as F[];
      }
      return [] as F[];
    },
  };
  return { llamadas, contexto: crearContexto(consultor, AHORA) };
}

const VENTAS = { producto_ids: null, categorias: null, periodo: null, orden: null, limite: null };
const EXISTENCIAS = { producto_ids: null, categorias: null, orden: null, limite: null };

describe("validación del servidor (§4.4)", () => {
  test.each([
    ["buscar_productos", { texto: "a" }, { codigo: "texto_muy_corto", minimo: 2 }],
    ["buscar_productos", { texto: "  É  " }, { codigo: "texto_muy_corto", minimo: 2 }],
    ["buscar_productos", { texto: "x".repeat(61) }, { codigo: "texto_muy_largo", maximo: 60 }],
    ["existencias", { ...EXISTENCIAS, producto_ids: Array.from({ length: 21 }, (_, i) => i + 1) },
      { codigo: "demasiados_productos", maximo: 20 }],
    ["existencias", { ...EXISTENCIAS, producto_ids: [0] }, { codigo: "ids_invalidos" }],
    ["existencias", { ...EXISTENCIAS, categorias: Array.from({ length: 11 }, (_, i) => `c${i}`) },
      { codigo: "demasiadas_categorias", maximo: 10 }],
    ["existencias", { ...EXISTENCIAS, orden: "menos", limite: 0 }, { codigo: "limite_fuera_de_rango", minimo: 1, maximo: 20 }],
    ["existencias", { ...EXISTENCIAS, orden: "menos", limite: 21 }, { codigo: "limite_fuera_de_rango", minimo: 1, maximo: 20 }],
    ["existencias", { ...EXISTENCIAS, categorias: ["Licores", "cervezas"] },
      { codigo: "categoria_desconocida", desconocidas: ["licores"], validas: ["Cervezas", "Cubetazos"] }],
    ["ventas", { ...VENTAS, limite: 25 }, { codigo: "limite_fuera_de_rango", minimo: 1, maximo: 20 }],
    ["ventas", { ...VENTAS, producto_ids: Array.from({ length: 21 }, (_, i) => i + 1) },
      { codigo: "demasiados_productos", maximo: 20 }],
    ["ventas", { ...VENTAS, periodo: periodo("ultimos_n_dias", { n: 367 }) }, { codigo: "periodo_demasiado_largo", maximo: 366 }],
    ["ventas", { ...VENTAS, periodo: periodo("ultimos_n_dias", { n: 0 }) }, { codigo: "periodo_invalido" }],
    ["ventas", { ...VENTAS, periodo: periodo("ultimos_n_dias") }, { codigo: "periodo_invalido" }],
    ["ventas", { ...VENTAS, periodo: periodo("hace_n_dias", { n: 0 }) }, { codigo: "periodo_invalido" }],
    ["perdidas", { periodo: periodo("dia_semana") }, { codigo: "periodo_invalido" }],
    ["perdidas", { periodo: periodo("dia") }, { codigo: "periodo_invalido" }],
    ["perdidas", { periodo: periodo("mes", { mes: 13 }) }, { codigo: "fecha_invalida" }],
    ["perdidas", { periodo: periodo("mes", { mes: 12 }) }, { codigo: "fecha_futura" }],
    ["perdidas", { periodo: periodo("dia", { desde: { dia: 31, mes: 11, anio: null } }) }, { codigo: "fecha_invalida" }],
    ["perdidas", { periodo: periodo("dia", { desde: { dia: 20, mes: null, anio: null } }) }, { codigo: "fecha_futura" }],
    ["resumen", { periodo: periodo("rango", { desde: { dia: 15, mes: null, anio: null }, hasta: { dia: 1, mes: null, anio: null } }) },
      { codigo: "rango_invertido" }],
    ["resumen", { periodo: periodo("rango", { desde: { dia: 1, mes: 1, anio: 2025 }, hasta: { dia: 1, mes: 11, anio: 2026 } }) },
      { codigo: "periodo_demasiado_largo" }],
    ["resumen", { periodo: periodo("rango", { desde: { dia: 1, mes: null, anio: null } }) }, { codigo: "periodo_invalido" }],
    ["resumen", { periodo: { tipo: "hoy" } }, { codigo: "argumentos_invalidos", campo: "$.periodo" }],
    ["buscar_productos", { consulta: "gallo" }, { codigo: "argumentos_invalidos", campo: "$.texto" }],
    ["ventas", { ...VENTAS, periodo: { ...periodo("ayer"), hora: 3 } }, { codigo: "argumentos_invalidos", campo: "$.periodo" }],
    ["borrar_venta", {}, { codigo: "herramienta_desconocida" }],
  ] as const)("%s %j → %j", async (nombre, argumentos, error) => {
    const { llamadas, contexto } = baseFalsa();
    expect(await ejecutarHerramienta(nombre, argumentos, contexto)).toEqual({ error });
    // Ninguna validación necesita más que el catálogo de categorías.
    expect(llamadas.every((l) => l.nombre === "categorias")).toBe(true);
  });

  test("cada código de error es uno de los cerrados", () => {
    expect(new Set(CODIGOS_ERROR).size).toBe(CODIGOS_ERROR.length);
  });

  test("buscar_productos manda el texto normalizado y sin plural", async () => {
    const { llamadas, contexto } = baseFalsa();
    const resultado = await ejecutarHerramienta("buscar_productos", { texto: "  GALLOS  Pequeñas " }, contexto);
    expect(resultado).toMatchObject({ texto_buscado: "gallo pequena", productos: [] });
    expect(llamadas.find((l) => l.nombre === "buscar_productos")?.valores).toEqual({ texto: "gallo pequena" });
  });

  test("una categoría se encuentra sin tildes, mayúsculas ni la «s» final", async () => {
    const { llamadas, contexto } = baseFalsa();
    await ejecutarHerramienta("existencias", { ...EXISTENCIAS, categorias: ["CERVEZA", "cubetazos", "Cervezas"] }, contexto);
    expect(llamadas.find((l) => l.nombre === "existencias")?.valores).toEqual({
      producto_ids: null, categoria_ids: [1, 2], orden: null, limite: 20,
    });
  });

  test("una lista vacía cuenta como null", async () => {
    const { llamadas, contexto } = baseFalsa();
    await ejecutarHerramienta("existencias", { producto_ids: [], categorias: [], orden: "menos", limite: null }, contexto);
    expect(llamadas.find((l) => l.nombre === "existencias")?.valores).toEqual({
      producto_ids: null, categoria_ids: null, orden: "menos", limite: 10,
    });
  });

  test("ventas sin producto ni categoría: lo más vendido, 5 por defecto", async () => {
    const { llamadas, contexto } = baseFalsa();
    const resultado = await ejecutarHerramienta("ventas", VENTAS, contexto);
    expect(llamadas.find((l) => l.nombre === "ventas_por_producto")?.valores).toEqual({
      desde: "2026-11-18", hasta: "2026-11-18", orden: "mas", limite: 5,
    });
    // Sin filas no se vendió nada: los totales son cero y el período por defecto (antes de las 6 p. m.) es ayer.
    expect(resultado).toMatchObject({
      modo: "ranking", limite: 5, productos: [], total_productos: 0, total_importe: "0.00",
      periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18" },
      datos_hasta: "2026-11-18T23:48:00-06:00",
    });
  });

  test("pendientes_revision pide de hoy − 6 a hoy", async () => {
    const { llamadas, contexto } = baseFalsa();
    await ejecutarHerramienta("pendientes_revision", {}, contexto);
    expect(llamadas.find((l) => l.nombre === "para_revisar")?.valores).toEqual({ desde: "2026-11-13", hasta: "2026-11-19", filas: 20 });
  });

  test("corte y categorías se piden una sola vez por contexto", async () => {
    const { llamadas, contexto } = baseFalsa();
    await Promise.all([
      ejecutarHerramienta("existencias", { ...EXISTENCIAS, categorias: ["Cervezas"] }, contexto),
      ejecutarHerramienta("ventas", { ...VENTAS, categorias: ["Cubetazos"] }, contexto),
      ejecutarHerramienta("perdidas", { periodo: null }, contexto),
    ]);
    expect(llamadas.filter((l) => l.nombre === "corte")).toHaveLength(1);
    expect(llamadas.filter((l) => l.nombre === "categorias")).toHaveLength(1);
  });

  test("el límite de 20 filas no pierde los totales", async () => {
    const filas = Array.from({ length: 30 }, (_, i) => ({
      orden: i + 1, tipo: "reloj_mal_puesto", total_filas: 30, abierto: false,
    }));
    const { contexto } = baseFalsa({ para_revisar: filas });
    const resultado = await ejecutarHerramienta("pendientes_revision", {}, contexto) as Record<string, unknown>;
    expect(resultado.elementos).toHaveLength(20);
    expect(resultado).toMatchObject({ total_filas: 30, recortado: true });
  });
});

// ------------------------------------------------------------------ cualquier id de buscar_productos (§4.4)

describe("ventas acepta el id de una presentación o el de su producto base", () => {
  // 1 Gallo (base) · 3 Cubetazo gallo (presentación activa de 1) · 4 Michelada gallo
  // (presentación inactiva y sin ventas: ventas_unidades_base.sql no la trae) · 2 Gallo lata.
  const CATALOGO = [
    { producto_id: 1, producto_base_id: 1, es_derivado: false, activo: true },
    { producto_id: 2, producto_base_id: 2, es_derivado: false, activo: true },
    { producto_id: 3, producto_base_id: 1, es_derivado: true, activo: true },
    { producto_id: 4, producto_base_id: 1, es_derivado: true, activo: false },
  ];
  /** Una base falsa que responde como las dos consultas: solo con los ids que se le piden. */
  const ventas = async (producto_ids: number[], extra: Record<string, unknown> = {}) => {
    const llamadas: { nombre: NombreConsulta; valores: Valores | undefined }[] = [];
    const { contexto } = baseFalsa();
    const corte = contexto.consultor;
    contexto.consultor = {
      async consulta<F extends Fila>(nombre: NombreConsulta, valores?: Valores) {
        llamadas.push({ nombre, valores });
        if (nombre === "ventas_unidades_base") {
          const bases = valores?.producto_base_ids as number[];
          // Como §3.7: el id de una presentación no trae nada; un base trae sus presentaciones activas.
          return CATALOGO.filter((f) => bases.includes(f.producto_base_id) && (!f.es_derivado || f.activo))
            .map((f) => ({ ...f, base_unidades: 10, base_importe: "100.00" })) as unknown as F[];
        }
        if (nombre === "existencias") {
          const ids = valores?.producto_ids as number[];
          return CATALOGO.filter((f) => ids.includes(f.producto_id)) as unknown as F[];
        }
        return corte.consulta<F>(nombre, valores);
      },
    };
    const resultado = await ejecutarHerramienta("ventas", { ...VENTAS, producto_ids, ...extra }, contexto) as Record<string, unknown>;
    const de = (consulta: NombreConsulta) => llamadas.filter((l) => l.nombre === consulta).map((l) => l.valores);
    return { resultado, de };
  };
  const bases = (resultado: Record<string, unknown>) =>
    (resultado.productos_base as { producto_base_id: number }[]).map((b) => b.producto_base_id);

  test("el id de un base: una sola consulta y sin ajustes", async () => {
    const { resultado, de } = await ventas([1]);
    expect(de("ventas_unidades_base")).toEqual([{ desde: "2026-11-18", hasta: "2026-11-18", producto_base_ids: [1], producto_ids: [1], filas: 20 }]);
    expect(de("existencias")).toEqual([]);
    expect(bases(resultado)).toEqual([1]);
    expect(resultado).not.toHaveProperty("ajustes");
    expect(resultado.ids_no_encontrados).toEqual([]);
  });

  test("el base con sus presentaciones: una sola consulta, un solo base y el aviso", async () => {
    const { resultado, de } = await ventas([3, 1, 4, 3]);
    // 4 no sale en ventas_unidades_base (inactiva sin ventas): se ubica con existencias, y su base ya estaba.
    expect(de("ventas_unidades_base")).toHaveLength(1);
    expect(de("existencias")).toEqual([{ producto_ids: [4], categoria_ids: null, orden: null, limite: 20 }]);
    expect(bases(resultado)).toEqual([1]);
    expect(resultado.ajustes).toEqual([{ parametro: "producto_ids", motivo: "presentacion_cambiada_por_su_base" }]);
  });

  test("solo una presentación: se busca su base y se piden las ventas del base", async () => {
    const { resultado, de } = await ventas([3]);
    expect(de("ventas_unidades_base").map((v) => v?.producto_base_ids)).toEqual([[3], [1]]);
    expect(bases(resultado)).toEqual([1]);
    expect(resultado.ajustes).toEqual([{ parametro: "producto_ids", motivo: "presentacion_cambiada_por_su_base" }]);
    expect(resultado.ids_no_encontrados).toEqual([]);
  });

  test("una presentación y otro base: los dos bases, en el orden pedido", async () => {
    const { resultado, de } = await ventas([3, 2]);
    expect(de("ventas_unidades_base").at(-1)?.producto_base_ids).toEqual([1, 2]);
    expect(new Set(bases(resultado))).toEqual(new Set([1, 2]));
  });

  test("un id que no existe se avisa y no cambia nada más", async () => {
    const conUno = await ventas([1, 999]);
    expect(conUno.de("ventas_unidades_base")).toHaveLength(1);
    expect(conUno.resultado.ids_no_encontrados).toEqual([999]);
    expect(conUno.resultado).not.toHaveProperty("ajustes");
    const ninguno = await ventas([999]);
    expect(ninguno.de("ventas_unidades_base")).toHaveLength(1);
    expect(ninguno.resultado).toMatchObject({ productos_base: [], ids_no_encontrados: [999], recortado: false });
  });

  test("los demás ajustes y el de producto_ids salen juntos", async () => {
    const { resultado } = await ventas([3], { orden: "mas", periodo: periodo("ayer", { n: 4 }) });
    expect(resultado.ajustes).toEqual([
      { parametro: "orden", motivo: "no_aplica_con_producto_ids" },
      { parametro: "periodo.n", motivo: "no_aplica_al_tipo_de_periodo" },
      { parametro: "producto_ids", motivo: "presentacion_cambiada_por_su_base" },
    ]);
  });
});

// ------------------------------------------------------------------ lo que no aplica se ignora

describe("un parámetro que no aplica se ignora y se informa en `ajustes`", () => {
  const ejecutar = async (nombre: string, argumentos: unknown, respuestas: Parameters<typeof baseFalsa>[0] = {}) => {
    const { llamadas, contexto } = baseFalsa(respuestas);
    const resultado = await ejecutarHerramienta(nombre, argumentos, contexto) as Record<string, unknown>;
    expect(resultado).not.toHaveProperty("error");
    const valores = (consulta: NombreConsulta) => llamadas.find((l) => l.nombre === consulta)?.valores;
    return { resultado, llamadas, valores };
  };

  const MINIMOS: Record<string, Record<string, unknown>> = {
    buscar_productos: { texto: "gallo" },
    existencias: EXISTENCIAS,
    ventas: VENTAS,
    perdidas: { periodo: null },
    resumen: { periodo: null },
    pendientes_revision: {},
  };

  test.each(HERRAMIENTAS.map((h) => h.name))("%s: sin nada que ignorar no hay `ajustes`", async (nombre) => {
    const { resultado } = await ejecutar(nombre, MINIMOS[nombre]);
    expect(resultado).not.toHaveProperty("ajustes");
  });

  test.each(HERRAMIENTAS.map((h) => h.name))("%s: ignora un parámetro que no tiene", async (nombre) => {
    const limpio = await ejecutar(nombre, MINIMOS[nombre]);
    const conSobra = await ejecutar(nombre, { ...MINIMOS[nombre], dias: 30 });
    expect(conSobra.resultado).toEqual({
      ...limpio.resultado, ajustes: [{ parametro: "dias", motivo: "parametro_desconocido" }],
    });
    expect(conSobra.llamadas).toEqual(limpio.llamadas);
  });

  test("un nombre desconocido con cifras o muy largo no se repite, y se nombran 5 como máximo", async () => {
    const { resultado } = await ejecutar("pendientes_revision", JSON.parse(
      `{"total_9999": 1, "otro 2": 1, "${"x".repeat(41)}": 1, "__proto__": 1, "a": 1, "b": 1, "c": 1, "d": 1, "e": 1}`,
    ));
    const nombres = (resultado.ajustes as { parametro: string }[]).map((a) => a.parametro);
    expect(nombres).toEqual(["(otro)", "__proto__", "a", "b", "c"]);
  });

  test("ventas con producto_ids: ignora categorias, orden y limite sin validarlos", async () => {
    const { resultado, llamadas, valores } = await ejecutar(
      "ventas", { ...VENTAS, producto_ids: [1], categorias: ["no existe"], orden: "menos", limite: 999 },
      { ventas_unidades_base: [{ producto_id: 1, producto_base_id: 1, es_derivado: false }] },
    );
    expect(resultado.modo).toBe("por_producto_base");
    expect(resultado.ajustes).toEqual([
      { parametro: "categorias", motivo: "no_aplica_con_producto_ids" },
      { parametro: "orden", motivo: "no_aplica_con_producto_ids" },
      { parametro: "limite", motivo: "no_aplica_con_producto_ids" },
    ]);
    expect(valores("ventas_unidades_base")).toEqual({ desde: "2026-11-18", hasta: "2026-11-18", producto_base_ids: [1], producto_ids: [1], filas: 20 });
    expect(llamadas.map((l) => l.nombre).sort()).toEqual(["corte", "ventas_unidades_base"]);
    // El valor ignorado no vuelve: no debe parecer un dato de la base.
    expect(JSON.stringify(resultado)).not.toContain("999");
    expect(JSON.stringify(resultado)).not.toContain("no existe");
  });

  test("ventas con categorías: ignora orden y respeta limite", async () => {
    const { resultado, valores } = await ejecutar("ventas", { ...VENTAS, categorias: ["Cervezas"], orden: "menos", limite: 3 });
    expect(resultado.modo).toBe("por_categoria");
    expect(resultado.ajustes).toEqual([{ parametro: "orden", motivo: "no_aplica_con_categorias" }]);
    expect(valores("ventas_por_categoria")).toMatchObject({ categoria_ids: [1] });
    expect(valores("ventas_por_producto")).toBeUndefined();
  });

  test("las listas vacías cuentan como null: no son un ajuste ni anulan el ranking", async () => {
    const { resultado, valores } = await ejecutar(
      "ventas", { ...VENTAS, producto_ids: [], categorias: [], orden: "menos", limite: 3 },
    );
    expect(resultado).not.toHaveProperty("ajustes");
    expect(valores("ventas_por_producto")).toMatchObject({ orden: "menos", limite: 3 });
    const conIds = await ejecutar("ventas", { ...VENTAS, producto_ids: [1], categorias: [] });
    expect(conIds.resultado).not.toHaveProperty("ajustes");
  });

  test("existencias sin orden: ignora limite sin validarlo", async () => {
    for (const limite of [5, 0, 999]) {
      const { resultado, valores } = await ejecutar("existencias", { ...EXISTENCIAS, limite });
      expect(resultado.ajustes).toEqual([{ parametro: "limite", motivo: "no_aplica_sin_orden" }]);
      expect(valores("existencias")).toMatchObject({ orden: null, limite: 20 });
    }
  });

  const LLENO = {
    n: 3, dia_semana: "lunes", mes: 10, anio: 2026,
    desde: { dia: 1, mes: 11, anio: 2026 }, hasta: { dia: 15, mes: 11, anio: 2026 },
  } as const;

  test.each([
    ["hoy", []], ["ayer", []], ["esta_semana", []], ["semana_pasada", []], ["semana_antepasada", []], ["fin_de_semana", []],
    ["quincena", []], ["este_mes", []], ["mes_pasado", []],
    ["hace_n_dias", ["n"]], ["ultimos_n_dias", ["n"]], ["dia_semana", ["dia_semana"]],
    ["mes", ["mes", "anio"]], ["dia", ["desde"]], ["rango", ["desde", "hasta"]],
  ] as const)("periodo %s solo usa %j; lo demás se informa y no cambia las fechas", async (tipo, usados) => {
    const propios = Object.fromEntries(usados.map((campo) => [campo, LLENO[campo]]));
    const limpio = await ejecutar("perdidas", { periodo: periodo(tipo, propios) });
    const lleno = await ejecutar("perdidas", { periodo: periodo(tipo, LLENO) });
    expect(limpio.resultado).not.toHaveProperty("ajustes");
    expect(lleno.resultado.periodo_resuelto).toEqual(limpio.resultado.periodo_resuelto);
    expect(lleno.resultado.ajustes).toEqual(
      Object.keys(LLENO).filter((campo) => !(usados as readonly string[]).includes(campo))
        .map((campo) => ({ parametro: `periodo.${campo}`, motivo: "no_aplica_al_tipo_de_periodo" })),
    );
  });

  test.each(["ventas", "perdidas", "resumen"])("%s informa los campos de periodo que no usa", async (nombre) => {
    const { resultado } = await ejecutar(nombre, { ...MINIMOS[nombre], periodo: periodo("ayer", { n: 7 }) });
    expect(resultado.ajustes).toEqual([{ parametro: "periodo.n", motivo: "no_aplica_al_tipo_de_periodo" }]);
    expect(resultado.periodo_resuelto).toMatchObject({ desde: "2026-11-18", hasta: "2026-11-18" });
  });

  test("se juntan los ajustes de varias clases en una sola lista", async () => {
    const { resultado } = await ejecutar(
      "ventas", { ...VENTAS, producto_ids: [1], limite: 5, periodo: periodo("hoy", { mes: 3 }), formato: "tabla" },
    );
    expect((resultado.ajustes as { parametro: string }[]).map((a) => a.parametro))
      .toEqual(["formato", "limite", "periodo.mes"]);
  });
});

// ------------------------------------------------------------------ limite por categoría

describe("ventas por categoría: `limite` nulo = 20", () => {
  const filas = Array.from({ length: 30 }, (_, i) => ({
    categoria_id: 1, categoria: "Cervezas", producto_id: i + 1, producto: `p${i + 1}`,
    total_productos: 30, total_cantidad: 300, total_unidades_base: 300, total_importe: "900.00",
  }));

  test.each([[null, 20], [20, 20], [7, 7]])("limite %j → %i productos, con los totales completos", async (limite, cuantos) => {
    const { contexto } = baseFalsa({ ventas_por_categoria: filas });
    const resultado = await ejecutarHerramienta(
      "ventas", { ...VENTAS, categorias: ["Cervezas"], limite }, contexto,
    ) as Record<string, unknown>;
    expect(resultado.productos).toHaveLength(cuantos);
    expect(resultado).toMatchObject({ total_productos: 30, total_importe: "900.00", recortado: true });
    expect(resultado).not.toHaveProperty("ajustes");
  });

  test("CONTRATO.md §4.3 lo dice", () => {
    const seccion = contrato.slice(contrato.indexOf("### 4.3"), contrato.indexOf("### 4.4"));
    expect(seccion).toContain("`null` vale **20** con `categorias`");
    expect(seccion).toContain("null = 20 con `categorias` y 5 sin productos ni categorías.");
  });
});

// ------------------------------------------------------------------ sinónimos en buscar_productos

describe("buscar_productos y los sinónimos", () => {
  const fila = (producto_id: number, nombre: string) => ({ producto_id, nombre }) as Fila;

  test.each([
    ["gallo", "cubetazo gallo", true],
    ["gall", "Gallo litro", true],
    ["gallo li", "Gallo litro", true],
    ["litro gallo", "Gallo litro", true],
    ["zacapa", "Ron zacapà edicion", true],
    ["chela", "Michelada gallo", false],
    ["chelada", "michelada corona", false],
    ["allo", "gallo", false],
    ["gallo ada", "Michelada gallo", false],
  ])("%j en %j: ¿directa? %s", (buscado, nombre, directa) => {
    expect(esCoincidenciaDirecta(buscado, nombre)).toBe(directa);
  });

  test("«chela» dentro de «michelada» no es directa: gana el sinónimo", async () => {
    const { resultado, nombres } = await buscar("chelas", { chela: [fila(4, "Michelada gallo")] });
    expect(nombres).toEqual([]);
    expect(resultado.sinonimos).toMatchObject([{ categorias: ["Cervezas"] }]);
  });

  test("«cheladas» llega a las micheladas por su sinónimo y lo dice", async () => {
    const { resultado, nombres } = await buscar("cheladas", {
      chelada: [fila(4, "Michelada gallo")], michelada: [fila(4, "Michelada gallo"), fila(8, "michelada corona")],
    });
    expect(nombres).toEqual(["Michelada gallo", "michelada corona"]);
    expect(resultado.sinonimos).toEqual([{ frase: "chelada", busquedas: ["michelada"], ambiguo: true }]);
  });

  test("a media palabra y sin sinónimo, quedan las filas de la base", async () => {
    const { resultado, nombres, buscados } = await buscar("chelad", { chelad: [fila(4, "Michelada gallo")] });
    expect(nombres).toEqual(["Michelada gallo"]);
    expect(buscados).toEqual(["chelad"]);
    expect(resultado).not.toHaveProperty("sinonimos");
  });

  /** Una base que encuentra solo lo que esté en `encuentra`. */
  async function buscar(texto: string, encuentra: Record<string, Fila[] | Error> = {}) {
    const buscados: string[] = [];
    const consultor: Consultor = {
      async consulta<F extends Fila>(nombre: NombreConsulta, valores?: Valores) {
        if (nombre === "corte") return [{ ultimo_en_servidor: null }] as unknown as F[];
        expect(nombre).toBe("buscar_productos");
        const pedido = String((valores as { texto: string }).texto);
        buscados.push(pedido);
        const respuesta = encuentra[pedido] ?? [];
        if (respuesta instanceof Error) throw respuesta;
        return respuesta as F[];
      },
    };
    const resultado = await ejecutarHerramienta("buscar_productos", { texto }, crearContexto(consultor, AHORA)) as
      Record<string, any>;
    return { resultado, buscados, nombres: (resultado.productos ?? []).map((p: any) => p.nombre) };
  }

  test("con coincidencia directa no usa sinónimos, aunque el texto sea uno", async () => {
    const { resultado, buscados, nombres } = await buscar("Gallitos", {
      gallito: [fila(9, "gallito especial")], gallo: [fila(1, "gallo")],
    });
    expect(nombres).toEqual(["gallito especial"]);
    expect(buscados).toEqual(["gallito"]);
    expect(resultado).not.toHaveProperty("sinonimos");
  });

  test("soloDirectas conserva el orden y sale vacía si no hay ninguna", () => {
    const nombres = ["Ron zacapa", "corona", "cubetazo ron", "michelada marron"];
    expect(soloDirectas("ron", nombres, (n) => n)).toEqual(["Ron zacapa", "cubetazo ron"]);
    expect(soloDirectas("on", nombres, (n) => n)).toEqual([]);
  });

  test("con coincidencias directas devuelve solo esas, en el orden de la base: «ron» no trae «corona»", async () => {
    const { resultado, buscados, nombres } = await buscar("ron", {
      ron: [fila(18, "Ron zacapa"), fila(6, "corona"), fila(19, "Ron zacapà edicion"), fila(8, "cubetazo corona")],
    });
    expect(nombres).toEqual(["Ron zacapa", "Ron zacapà edicion"]);
    expect(buscados).toEqual(["ron"]);
    expect(resultado).not.toHaveProperty("sinonimos");
  });

  test("una sola directa basta para quitar todo lo demás, aunque vaya al final", async () => {
    const { nombres } = await buscar("ron", { ron: [fila(6, "corona"), fila(8, "cubetazo corona"), fila(30, "mixto ronero")] });
    expect(nombres).toEqual(["mixto ronero"]);
  });

  test("con varias palabras, todas tienen que empezar una palabra del nombre", async () => {
    const { nombres } = await buscar("gallo li", {
      "gallo li": [fila(2, "Gallo litro"), fila(7, "gallo michelada especial"), fila(9, "Gallo lima")],
    });
    expect(nombres).toEqual(["Gallo litro", "Gallo lima"]);
  });

  test("sin ninguna directa quedan todas las filas de la base, en su orden", async () => {
    const { resultado, nombres } = await buscar("on", { on: [fila(6, "corona"), fila(18, "limon")] });
    expect(nombres).toEqual(["corona", "limon"]);
    expect(resultado).not.toHaveProperty("sinonimos");
  });

  test("lo que trae la búsqueda de un sinónimo no se filtra (§4.6)", async () => {
    const { nombres } = await buscar("cheladas", {
      michelada: [fila(4, "Michelada gallo"), fila(40, "supermichelada")],
    });
    expect(nombres).toEqual(["Michelada gallo", "supermichelada"]);
  });

  test("CONTRATO.md §4.6 dice que solo salen las directas", () => {
    const seccion = contrato.slice(contrato.indexOf("### 4.6"), contrato.indexOf("## 5."));
    expect(seccion).toContain("**Si hay al menos una fila directa, `productos` son solo las directas**");
    expect(seccion).not.toContain("también las que no son directas");
  });

  test("sin coincidencia directa busca el destino y dice qué sinónimo usó", async () => {
    const { resultado, buscados, nombres } = await buscar("¿La Quetza?", { quetzalteca: [fila(5, "QUETZALTECA")] });
    expect(buscados).toEqual(["¿la quetza?", "quetzalteca"]);
    expect(nombres).toEqual(["QUETZALTECA"]);
    expect(resultado.sinonimos).toEqual([{ frase: "la quetza", busquedas: ["quetzalteca"] }]);
    expect(resultado.texto_buscado).toBe("¿la quetza?");
  });

  test("una frase que es categoría la nombra, también la de ventas, sin buscar de nuevo", async () => {
    const { resultado, buscados } = await buscar("chelas");
    expect(buscados).toEqual(["chela"]);
    expect(resultado.productos).toEqual([]);
    expect(resultado.sinonimos).toEqual([
      { frase: "chelas", busquedas: [], categorias: ["Cervezas"], categorias_ventas: ["Cervezas", "Cubetazos"] },
    ]);
  });

  test("un sinónimo ambiguo da los productos por turnos y lo marca", async () => {
    const { resultado, nombres } = await buscar("burger", {
      "hamburguesa especial": [fila(1, "H especial"), fila(2, "H especial doble")],
      "hamburguesa tradicional": [fila(3, "H tradicional"), fila(1, "H especial")],
    });
    expect(nombres).toEqual(["H especial", "H tradicional", "H especial doble"]);
    expect(resultado.sinonimos).toEqual([
      { frase: "burger", busquedas: ["hamburguesa especial", "hamburguesa tradicional"], ambiguo: true },
    ]);
  });

  test("varios sinónimos: 10 productos como máximo y ninguno acapara", async () => {
    const muchos = (desde: number) => Array.from({ length: 10 }, (_, i) => fila(desde + i, `p${desde + i}`));
    const { resultado } = await buscar("birritas gallito coronita", { gallo: muchos(100), corona: muchos(200) });
    expect(resultado.productos.map((p: any) => p.producto_id))
      .toEqual([100, 200, 101, 201, 102, 202, 103, 203, 104, 204]);
    expect(resultado.sinonimos.map((s: any) => s.frase)).toEqual(["gallitos", "coronitas"]);
  });

  test("no hace más de 6 búsquedas adicionales", async () => {
    const { buscados } = await buscar("burger papas cabro marinero gallito");
    expect(buscados).toHaveLength(1 + 6);
  });

  test("no repite la misma búsqueda ni anuncia un sinónimo que no aporta nada", async () => {
    const { resultado, buscados } = await buscar("gallo");
    expect(buscados).toEqual(["gallo"]);
    expect(resultado).not.toHaveProperty("sinonimos");
  });

  test("lo que no está en el diccionario no da nada", async () => {
    const { resultado, buscados } = await buscar("pilsener");
    expect(buscados).toEqual(["pilsener"]);
    expect(resultado).toMatchObject({ productos: [] });
    expect(resultado).not.toHaveProperty("sinonimos");
  });

  test("si falla la búsqueda del sinónimo, sale solo el código", async () => {
    const { resultado } = await buscar("gallitos", { gallo: new ErrorBase("base_tiempo_agotado", "57014") });
    expect(resultado).toEqual({ error: { codigo: "base_tiempo_agotado" } });
  });
});

// ------------------------------------------------------------------ errores sin el mensaje de la base

describe("errores", () => {
  test("una falla de la base sale solo con su código", async () => {
    const { contexto } = baseFalsa({ perdidas: new ErrorBase("base_tiempo_agotado", "57014") });
    expect(await ejecutarHerramienta("perdidas", { periodo: null }, contexto)).toEqual({
      error: { codigo: "base_tiempo_agotado" },
    });
  });

  test("cualquier otra falla no deja ver su mensaje", async () => {
    const secreto = 'relation "inventario_secreto" does not exist; password=hunter2';
    const { contexto } = baseFalsa({ resumen_comparado: new Error(secreto) });
    const resultado = await ejecutarHerramienta("resumen", { periodo: null }, contexto);
    expect(resultado).toEqual({ error: { codigo: "error_interno" } });
    expect(JSON.stringify(resultado)).not.toContain("hunter2");
  });
});

// ------------------------------------------------------------------ horas

describe("horas en Guatemala", () => {
  test("un instante sale con la hora de Guatemala y su desfase", () => {
    expect(horaGuatemala(new Date("2026-11-19T05:48:00Z"))).toBe("2026-11-18T23:48:00-06:00");
    expect(horaGuatemala(new Date("2027-01-01T05:59:59Z"))).toBe("2026-12-31T23:59:59-06:00");
    expect(horaGuatemala(null)).toBeNull();
    expect(horaGuatemala("2026-11-18")).toBeNull();
  });

  test("la regla por defecto cambia a las 6 p. m.", () => {
    expect(resolverPeriodo(null, new Date("2026-11-19T17:59:00-06:00"))).toMatchObject({ desde: "2026-11-18" });
    expect(resolverPeriodo(null, new Date("2026-11-19T18:00:00-06:00"))).toMatchObject({ desde: "2026-11-19" });
  });
});

// ------------------------------------------------------------------ elegir los ids y la cifra pedida

describe("buscar_productos: nombre_coincide dice qué fila es lo que se nombró", () => {
  const fila = (producto_id: number, nombre: string) => ({ producto_id, nombre }) as Fila;
  async function buscarCon(texto: string, encuentra: Record<string, Fila[]>) {
    const consultor: Consultor = {
      async consulta<F extends Fila>(nombre: NombreConsulta, valores?: Valores) {
        if (nombre === "corte") return [{ ultimo_en_servidor: null }] as unknown as F[];
        return (encuentra[String((valores as { texto: string }).texto)] ?? []) as F[];
      },
    };
    const resultado = await ejecutarHerramienta("buscar_productos", { texto }, crearContexto(consultor, AHORA)) as Record<string, any>;
    return resultado.productos.map((p: any) => [p.nombre, p.nombre_coincide]);
  }

  test.each([
    ["MODELO", ["modelo"], "exacto"],
    ["michelada modelo", ["modelo"], "parcial"],
    ["Coronas", ["corona"], "exacto"],
    ["Ron zacapà edicion", ["zacapa", "ron zacapa edicion"], "exacto"],
    ["Gallo litro", ["gallo"], "parcial"],
  ] as const)("%j buscando %j: %s", (nombre, buscados, esperado) => {
    expect(nombreCoincide(nombre, buscados)).toBe(esperado);
  });

  test("«las Modelo»: MODELO es exacto y la michelada modelo, de otro base, parcial", async () => {
    expect(await buscarCon("las Modelo", { "las modelo": [] })).toEqual([]);
    expect(await buscarCon("Modelo", { modelo: [fila(110, "MODELO"), fila(112, "michelada modelo")] })).toEqual([
      ["MODELO", "exacto"], ["michelada modelo", "parcial"],
    ]);
  });

  test("con un sinónimo, lo exacto es el destino que buscó el diccionario", async () => {
    expect(await buscarCon("gallitos", { gallo: [fila(1, "Gallo"), fila(2, "Gallo lata"), fila(4, "Michelada gallo")] })).toEqual([
      ["Gallo", "exacto"], ["Gallo lata", "parcial"], ["Michelada gallo", "parcial"],
    ]);
  });
});

describe("ventas marca la presentación pedida (pedida: true)", () => {
  // 1 Gallo (base) con 3 Cubetazo gallo y 4 Michelada gallo; 2 Gallo lata.
  const FILAS = [
    { producto_id: 1, producto_base_id: 1, es_derivado: false },
    { producto_id: 3, producto_base_id: 1, es_derivado: true },
    { producto_id: 4, producto_base_id: 1, es_derivado: true },
    { producto_id: 2, producto_base_id: 2, es_derivado: false },
  ];
  async function ventasDe(producto_ids: number[], filas = FILAS) {
    const { contexto } = baseFalsa();
    const corte = contexto.consultor;
    contexto.consultor = {
      async consulta<F extends Fila>(nombre: NombreConsulta, valores?: Valores) {
        if (nombre === "ventas_unidades_base") {
          const bases = valores?.producto_base_ids as number[];
          const suyas = filas.filter((f) => bases.includes(f.producto_base_id));
          return suyas.map((f) => ({ ...f, base_unidades: 10, base_importe: "100.00", total_filas: suyas.length })) as unknown as F[];
        }
        // Como en la base: la presentación sola no trae ventas y su base se ubica con existencias.
        if (nombre === "existencias") return filas.filter((f) => (valores?.producto_ids as number[]).includes(f.producto_id)) as unknown as F[];
        return corte.consulta<F>(nombre, valores);
      },
    };
    return await ejecutarHerramienta("ventas", { ...VENTAS, producto_ids }, contexto) as Record<string, any>;
  }
  const marcadas = (resultado: Record<string, any>) =>
    resultado.productos_base.flatMap((b: any) => b.presentaciones.filter((p: any) => p.pedida === true).map((p: any) => p.producto_id));

  test("el id de una presentación: el base entero, con esa fila marcada", async () => {
    const resultado = await ventasDe([4]);
    expect(marcadas(resultado)).toEqual([4]);
    expect(resultado.ajustes).toEqual([{ parametro: "producto_ids", motivo: "presentacion_cambiada_por_su_base" }]);
  });

  test("el base o un producto sin presentaciones: nada marcado", async () => {
    expect(marcadas(await ventasDe([1]))).toEqual([]);
    expect(marcadas(await ventasDe([2]))).toEqual([]);
  });

  test("dos presentaciones del mismo base, y una presentación con otro base", async () => {
    expect(marcadas(await ventasDe([3, 4]))).toEqual([3, 4]);
    expect(marcadas(await ventasDe([4, 2]))).toEqual([4]);
  });

  test("la presentación pedida no se pierde aunque el desglose se recorte", async () => {
    const muchas = [
      { producto_id: 1, producto_base_id: 1, es_derivado: false },
      ...Array.from({ length: 25 }, (_, i) => ({ producto_id: 100 + i, producto_base_id: 1, es_derivado: true })),
    ];
    const resultado = await ventasDe([124], muchas);
    expect(marcadas(resultado)).toEqual([124]);
    expect(resultado.recortado).toBe(true);
  });
});

describe("categorías: se normalizan contra el catálogo y, si no existen, el error dice cuáles valen", () => {
  const CATALOGO = [
    { categoria_id: 1, categoria: "Cervezas", categoria_busqueda: "cervezas" },
    { categoria_id: 2, categoria: "Cubetazos", categoria_busqueda: "cubetazos" },
    { categoria_id: 3, categoria: "Gaseosas", categoria_busqueda: "gaseosas" },
    { categoria_id: 4, categoria: "MARISCOS", categoria_busqueda: "mariscos" },
  ];

  test("mayúsculas, tildes y plural", () => {
    expect(resolverCategorias(["CERVEZA", "gaseósa", "Mariscos", "cubetazos"], CATALOGO)).toEqual({
      ids: [1, 3, 4, 2], nombres: ["Cervezas", "Gaseosas", "MARISCOS", "Cubetazos"],
    });
    expect(resolverCategorias([], CATALOGO)).toBeNull();
  });

  test("una que no existe: las válidas salen del catálogo y, si el diccionario la reconoce, las sugeridas", () => {
    const error = (valor: string[], ventas = false) => {
      try {
        resolverCategorias(valor, CATALOGO, { ventas });
      } catch (e) {
        return { codigo: (e as ErrorHerramienta).codigo, ...(e as ErrorHerramienta).detalle };
      }
      throw new Error("no dio error");
    };
    expect(error(["aguas"])).toEqual({
      codigo: "categoria_desconocida", desconocidas: ["aguas"], validas: ["Cervezas", "Cubetazos", "Gaseosas", "MARISCOS"], sugeridas: ["Gaseosas"],
    });
    // En ventas, las de ventas: «chelas» son Cervezas y Cubetazos.
    expect(error(["chelas"], true)).toMatchObject({ sugeridas: ["Cervezas", "Cubetazos"] });
    expect(error(["chelas"])).toMatchObject({ sugeridas: ["Cervezas"] });
    // Lo que el diccionario no conoce, o que no está en este catálogo, no se sugiere.
    expect(error(["Licores"])).not.toHaveProperty("sugeridas");
    expect(error(["tragos"])).not.toHaveProperty("sugeridas");
  });

  test.each<[string, boolean, string[], string[]]>([
    ["¿cuántas cervezas se vendieron?", true, ["Cervezas"], ["Cervezas", "Cubetazos"]],
    ["¿cuántas chelas se vendieron?", true, ["Cubetazos"], ["Cubetazos", "Cervezas"]],
    // En existencias, el grupo de «cerveza» es solo Cervezas.
    ["¿cuántas cervezas hay?", false, ["Cervezas"], ["Cervezas"]],
    // Lo que el dueño nombró aparte lo decide el modelo.
    ["cervezas vendidas, sin los cubetazos", true, ["Cervezas"], ["Cervezas"]],
    ["¿cuántos cubetazos se vendieron?", true, ["Cubetazos"], ["Cubetazos"]],
    ["¿cuántas gaseosas se vendieron?", true, ["Cervezas"], ["Cervezas"]],
    ["", true, ["Cervezas"], ["Cervezas"]],
    // Los Tragos del grupo no están en este catálogo: no se agregan ni dan error.
    ["¿cuánta bebida hay?", false, ["Gaseosas"], ["Gaseosas", "Cervezas", "Cubetazos"]],
  ])("el grupo que nombró el dueño se completa: %s", (pregunta, ventas, pedidas, nombres) => {
    expect(resolverCategorias(pedidas, CATALOGO, { ventas, pregunta })!.nombres).toEqual(nombres);
  });

  test("ventas y existencias consultan el grupo completo", async () => {
    const pedidas = async (nombre: string, argumentos: object, pregunta: string, consulta: NombreConsulta) => {
      const { llamadas, contexto } = baseFalsa();
      await ejecutarHerramienta(nombre, { ...argumentos, categorias: ["Cervezas"] }, { ...contexto, pregunta });
      return llamadas.find((l) => l.nombre === consulta)!.valores!.categoria_ids;
    };
    expect(await pedidas("ventas", VENTAS, "¿cuántas chelas salieron?", "ventas_por_categoria")).toEqual([1, 2]);
    expect(await pedidas("existencias", EXISTENCIAS, "¿cuánta bebida hay?", "existencias")).toEqual([1, 2]);
    expect(await pedidas("existencias", EXISTENCIAS, "¿cuántas chelas hay?", "existencias")).toEqual([1]);
  });

  test("la lista de válidas no está escrita en el código: sale de categorias.sql", async () => {
    const { contexto } = baseFalsa({ categorias: [{ categoria_id: 9, categoria: "Inventada", categoria_busqueda: "inventada" }] as Fila[] });
    expect(await ejecutarHerramienta("ventas", { ...VENTAS, categorias: ["aguas"] }, contexto)).toEqual({
      error: { codigo: "categoria_desconocida", desconocidas: ["aguas"], validas: ["Inventada"] },
    });
  });
});
