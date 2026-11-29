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
    ["existencias", { ...EXISTENCIAS, limite: 5 }, { codigo: "limite_no_aplica", campo: "limite" }],
    ["existencias", { ...EXISTENCIAS, categorias: ["Licores", "cervezas"] },
      { codigo: "categoria_desconocida", desconocidas: ["licores"], validas: ["Cervezas", "Cubetazos"] }],
    ["ventas", { ...VENTAS, producto_ids: [1], categorias: ["Cervezas"] }, { codigo: "productos_y_categorias" }],
    ["ventas", { ...VENTAS, producto_ids: [1], orden: "mas" }, { codigo: "orden_no_aplica", campo: "orden" }],
    ["ventas", { ...VENTAS, categorias: ["Cervezas"], orden: "menos" }, { codigo: "orden_no_aplica", campo: "orden" }],
    ["ventas", { ...VENTAS, producto_ids: [1], limite: 5 }, { codigo: "limite_no_aplica", campo: "limite" }],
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
    ["pendientes_revision", { dias: 30 }, { codigo: "argumentos_invalidos", campo: "$.dias" }],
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
      modo: "ranking", productos: [], total_productos: 0, total_importe: "0.00",
      periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18" },
      datos_hasta: "2026-11-18T23:48:00-06:00",
    });
  });

  test("pendientes_revision pide de hoy − 6 a hoy", async () => {
    const { llamadas, contexto } = baseFalsa();
    await ejecutarHerramienta("pendientes_revision", {}, contexto);
    expect(llamadas.find((l) => l.nombre === "para_revisar")?.valores).toEqual({ desde: "2026-11-13", hasta: "2026-11-19" });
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
