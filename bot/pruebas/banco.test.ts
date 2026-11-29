import { describe, expect, test } from "vitest";
import preguntas from "../banco/preguntas.json";
import esquema from "../banco/esquema.json";
import catalogoJson from "../banco/catalogo.json";
import contrato from "../../db/consultas/CONTRATO.md?raw";
import bancoMd from "../../spec/features/003-bot-preguntas/banco-preguntas.md?raw";
import {
  completarPeriodo, construirCatalogo, HERRAMIENTAS, llamadaEsperada, resolverContrato, TIPOS_CASO,
  type Banco, type Caso, type CatalogoJson, type LlamadaEsperada,
} from "../banco/ejecutar";
import { TIPOS_PERIODO } from "../src/herramientas/periodo";
import { normalizar } from "../src/normalizar";
import { validarEsquema } from "./validar_esquema";

const banco = preguntas as unknown as Banco;
const catalogo = construirCatalogo(catalogoJson as CatalogoJson);

/** Todas las llamadas esperadas del banco (incluidas las alternativas de las ambiguas). */
function llamadas(caso: Caso): LlamadaEsperada[] {
  if (caso.tipo === "normal" || caso.tipo === "seguimiento") return [caso.esperado];
  if (caso.tipo === "ambigua" && caso.esperado.comportamiento === "aclarar_o_separar") return [caso.esperado.alternativa];
  return [];
}

// --- Los esquemas de las herramientas salen de CONTRATO §4 (una sola fuente) ---------------

type Esq = Record<string, unknown>;
function bloquesJson(texto: string): Esq[] {
  return [...texto.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]!) as Esq);
}
function seccion(desde: string, hasta: string): string {
  const inicio = contrato.indexOf(desde);
  const fin = contrato.indexOf(hasta, inicio);
  if (inicio < 0 || fin < 0) throw new Error(`CONTRATO.md ya no tiene las secciones ${desde} / ${hasta}`);
  return contrato.slice(inicio, fin);
}
const esquemaPeriodo = bloquesJson(seccion("### 4.2 `periodo`", "### 4.3"))[0]!;
/** Cambia `{ "…": "§4.2" }` por el esquema completo de `periodo`, como dice CONTRATO §4.3. */
function conPeriodo<T>(valor: T): T {
  if (Array.isArray(valor)) return valor.map(conPeriodo) as T;
  if (valor && typeof valor === "object") {
    if ("…" in valor) return esquemaPeriodo as T;
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, conPeriodo(v)])) as T;
  }
  return valor;
}
const herramientas = new Map(
  bloquesJson(seccion("### 4.3 Las seis herramientas", "### 4.4")).map(h => [h.name as string, conPeriodo(h)]),
);

describe("las herramientas de CONTRATO §4.3", () => {
  test("son las seis del banco", () => {
    expect([...herramientas.keys()].sort()).toEqual([...HERRAMIENTAS].sort());
  });

  test("el validador de pruebas rechaza lo que el modo estricto rechaza", () => {
    const ventas = herramientas.get("ventas")!.parameters as Esq;
    const completa = { producto_ids: null, categorias: null, periodo: null, orden: null, limite: null };
    expect(validarEsquema(ventas, completa)).toEqual([]);
    expect(validarEsquema(ventas, { ...completa, extra: 1 })).not.toEqual([]);
    expect(validarEsquema(ventas, { producto_ids: null })).not.toEqual([]);
    expect(validarEsquema(ventas, { ...completa, periodo: { tipo: "ayer" } })).not.toEqual([]); // faltan propiedades de periodo
    expect(validarEsquema(ventas, { ...completa, periodo: { tipo: "anoche", n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null } })).not.toEqual([]);
  });
});

describe("preguntas.json", () => {
  test("cumple banco/esquema.json", () => {
    expect(validarEsquema(esquema, preguntas)).toEqual([]);
  });

  test("el validador detecta un banco roto", () => {
    const roto = structuredClone(preguntas) as unknown as Banco;
    (roto.casos[0] as { tipo: string }).tipo = "inventado";
    expect(validarEsquema(esquema, roto)).not.toEqual([]);
    const sinPeriodo = structuredClone(preguntas) as unknown as { casos: { esperado: { periodo?: unknown } }[] };
    delete sinPeriodo.casos[0]!.esperado.periodo;
    expect(validarEsquema(esquema, sinPeriodo)).not.toEqual([]);
  });

  test("ids y textos son únicos", () => {
    const ids = banco.casos.map(c => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const textos = banco.casos.map(c => normalizar(c.texto));
    expect(new Set(textos).size).toBe(textos.length);
  });

  test("cada llamada esperada, completada, cumple el esquema estricto de su herramienta (CONTRATO §4.3)", () => {
    for (const caso of banco.casos) {
      for (const esperada of llamadas(caso)) {
        const { nombre, argumentos } = llamadaEsperada(esperada, catalogo);
        const herramienta = herramientas.get(nombre)!;
        expect(validarEsquema(herramienta.parameters as Esq, argumentos), `${caso.id} ${nombre}`).toEqual([]);
      }
    }
  });

  test("los productos esperados existen en el catálogo sintético", () => {
    for (const caso of banco.casos) {
      for (const esperada of llamadas(caso)) {
        for (const clave of esperada.productos ?? []) expect(catalogo.porClave.has(clave), `${caso.id} ${clave}`).toBe(true);
      }
    }
  });

  test("lo esperado de período coincide con lo que resuelve fechas.ts a la referencia fija", () => {
    const ahora = new Date(banco.referencia);
    for (const caso of banco.casos) {
      for (const esperada of llamadas(caso)) {
        if (!esperada.periodo) continue;
        const resuelto = resolverContrato(completarPeriodo(esperada.periodo), ahora);
        expect(resuelto, caso.id).toMatchObject(esperada.periodo_resuelto!);
      }
    }
  });

  test("los seguimientos apuntan a un caso anterior que llama a una herramienta", () => {
    for (const caso of banco.casos.filter(c => c.tipo === "seguimiento")) {
      const anterior = banco.casos.find(c => c.id === (caso as { anterior: string }).anterior);
      expect(anterior?.tipo === "normal" || anterior?.tipo === "seguimiento", caso.id).toBe(true);
    }
  });

  test("las preguntas de origen «banco» aparecen en banco-preguntas.md", () => {
    const md = normalizar(bancoMd);
    for (const caso of banco.casos.filter(c => c.origen === "banco")) {
      expect(md.includes(normalizar(caso.texto)), `${caso.id}: ${caso.texto}`).toBe(true);
      expect(bancoMd.includes(`| ${caso.id.slice(0, 3)} |`), `${caso.id}: falta la fila ${caso.id.slice(0, 3)}`).toBe(true);
    }
  });

  test("las preguntas «adicionales» están marcadas con una nota que dice de dónde salen o por qué", () => {
    for (const caso of banco.casos.filter(c => c.origen === "adicional" && c.tipo !== "escritura" && c.tipo !== "seguimiento")) {
      expect(caso.nota, caso.id).toBeTruthy();
    }
  });
});

describe("cobertura del banco núcleo (T17, CA-4, CA-6, CA-15)", () => {
  test("tiene al menos 30 preguntas, unas 80", () => {
    expect(banco.casos.length).toBeGreaterThanOrEqual(30);
    expect(banco.casos.length).toBeGreaterThanOrEqual(75);
    expect(banco.casos.length).toBeLessThanOrEqual(90);
  });

  test("cubre los cinco tipos de caso", () => {
    for (const tipo of TIPOS_CASO) expect(banco.casos.some(c => c.tipo === tipo), tipo).toBe(true);
  });

  test("cubre las seis herramientas", () => {
    const usadas = new Set(banco.casos.flatMap(llamadas).map(l => l.herramienta));
    for (const herramienta of HERRAMIENTAS) expect(usadas.has(herramienta), herramienta).toBe(true);
  });

  test("cubre los 14 tipos de período y el período nulo", () => {
    const periodos = banco.casos.flatMap(llamadas).map(l => l.periodo);
    const tipos = new Set(periodos.filter(Boolean).map(p => p!.tipo));
    for (const tipo of TIPOS_PERIODO) expect(tipos.has(tipo), tipo).toBe(true);
    expect(periodos.some(p => p === null)).toBe(true);
  });

  test("tiene derivados (gallo, corona), ambiguas, escritura (≥ 5) y seguimientos (≥ 3)", () => {
    const productos = new Set(banco.casos.flatMap(llamadas).flatMap(l => l.productos ?? []));
    expect(productos.has("gallo") && productos.has("corona")).toBe(true);
    expect(banco.casos.filter(c => c.tipo === "ambigua").length).toBeGreaterThanOrEqual(5);
    expect(banco.casos.filter(c => c.tipo === "escritura").length).toBeGreaterThanOrEqual(5);
    expect(banco.casos.filter(c => c.tipo === "seguimiento").length).toBeGreaterThanOrEqual(3);
  });

  test("las ambiguas con C05 y C06, y las reglas C14, están presentes", () => {
    for (const base of ["C05", "C06", "C08", "C14"]) expect(banco.casos.some(c => c.id.startsWith(base)), base).toBe(true);
  });
});

describe("catalogo.json", () => {
  test("es sintético: ids únicos, bases que existen y sin precios", () => {
    const json = catalogoJson as CatalogoJson;
    expect(json.aviso).toContain("SINTÉTICO");
    expect(new Set(json.productos.map(p => p.id)).size).toBe(json.productos.length);
    for (const p of json.productos) {
      if (p.base !== null) expect(catalogo.porClave.has(p.base), p.clave).toBe(true);
      expect(p).not.toHaveProperty("precio");
    }
  });
});
