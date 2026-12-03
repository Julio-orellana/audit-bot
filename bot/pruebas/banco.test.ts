import { describe, expect, test } from "vitest";
import preguntas from "../banco/preguntas.json";
import esquema from "../banco/esquema.json";
import catalogoJson from "../banco/catalogo.json";
import contrato from "../../db/consultas/CONTRATO.md?raw";
import bancoMd from "../../spec/features/003-bot-preguntas/banco-preguntas.md?raw";
import {
  buscarEnCatalogo, completarPeriodo, construirCatalogo, cuentaEnElGlobal, filtrarConjunto, HERRAMIENTAS, llamadaEsperada,
  resolverContrato, TIPOS_CASO,
  type Banco, type Caso, type CatalogoJson, type LlamadaEsperada,
} from "../banco/ejecutar";
import { definicion as pedirPdf } from "../src/herramientas/pedir_pdf";
import { TIPOS_PERIODO } from "../src/herramientas/periodo";
import { normalizar } from "../src/normalizar";
import { validarEsquema } from "./validar_esquema";

const banco = preguntas as unknown as Banco;
const nucleo = filtrarConjunto(banco, "nucleo");

/** Los casos del PDF a pedido (005 T10). banco-preguntas.md, que es de 003, todavía no los cuenta. */
const DEL_PDF = ["C09-f", "C09-g", "C09-h", "C09-i", "C09-j", "C09-k", "C03-e"];
/** El banco como lo describe §8: sin esos casos, y con `C09-b` todavía sin herramienta. */
const enSeccion8: Banco = {
  ...banco,
  casos: banco.casos.filter(c => !DEL_PDF.includes(c.id))
    .map(c => (c.id === "C09-b" ? { ...c, tipo: "fuera_de_alcance", esperado: { herramienta: "ninguna" } } as Caso : c)),
};

/**
 * Las celdas de §4 a §7 que no entran como caso. §8 de banco-preguntas.md dice por qué;
 * agregar o quitar una obliga a cambiar los dos sitios.
 */
const SIN_CASO = [
  "V10-c", "V19-c", "I10-b", "I10-c", // decisiones de Julio
  "V22-c", "I11-c", // les falta de qué se habla
  "C13-a", // no es texto
];

/** Cada celda de las tablas §4 a §7 con el id que le toca: la base es «a»; las variantes, b, c… */
function variantesDelMd(): { id: string; texto: string }[] {
  const tablas = bancoMd.slice(bancoMd.indexOf("## 4. Banco"), bancoMd.indexOf("## 8."));
  return [...tablas.matchAll(/^\| ([VIPC]\d\d) \|(.*)\|$/gm)].flatMap(([, fila, resto]) => {
    const columnas = resto!.split("|").map(c => c.trim());
    // En §7 no hay columna de pregunta base: la primera es la situación y la segunda, los ejemplos.
    const textos = fila!.startsWith("C")
      ? columnas[1]!.split(" · ").map(t => t.replace(/^\(.*?\) *| *\(.*?\)$/g, ""))
      : [columnas[0]!, ...columnas[1]!.split(" · ")];
    return textos.map((texto, i) => ({ id: `${fila}-${String.fromCharCode(97 + i)}`, texto }));
  });
}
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
/** `pedir_pdf` no está en el contrato: su esquema es el de su módulo. */
const esquemaDe = (nombre: string) => (nombre === "pedir_pdf" ? pedirPdf : herramientas.get(nombre)!).parameters as unknown as Esq;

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
        expect(validarEsquema(esquemaDe(nombre), argumentos), `${caso.id} ${nombre}`).toEqual([]);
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

describe("banco completo: las tablas de §4 a §7", () => {
  const variantes = variantesDelMd();

  test("cada variante tiene su caso, con su id y su texto, salvo las anotadas en §8", () => {
    expect(variantes).toHaveLength(167);
    const casos = new Map(banco.casos.map(c => [c.id, c]));
    for (const { id, texto } of variantes) {
      if (SIN_CASO.includes(id)) {
        expect(banco.casos.some(c => c.texto === texto), `${id} está en la lista de las que no entran`).toBe(false);
        continue;
      }
      expect(casos.get(id), `${id}: ${texto}`).toMatchObject({ texto, origen: "banco" });
    }
  });

  test("no hay casos de origen «banco» que no salgan de una celda", () => {
    const ids = new Set(variantes.map(v => v.id));
    expect(banco.casos.filter(c => c.origen === "banco" && !ids.has(c.id)).map(c => c.id)).toEqual([]);
  });

  test("§8 nombra cada variante que no entra", () => {
    const seccion = bancoMd.slice(bancoMd.indexOf("## 8."), bancoMd.indexOf("## 9."));
    for (const id of SIN_CASO) expect(seccion, id).toContain(`\`${id}\``);
  });

  test("§8 dice cuántos casos hay en cada conjunto", () => {
    const seccion = bancoMd.slice(bancoMd.indexOf("## 8."), bancoMd.indexOf("## 9."));
    expect(seccion).toContain(`| \`nucleo\` | ${nucleo.casos.length} |`);
    expect(seccion).toContain(`| \`completo\` | ${enSeccion8.casos.length} |`);
  });

  test("§8 dice cuántos casos cuentan para el 95 % global", () => {
    const seccion = bancoMd.slice(bancoMd.indexOf("## 8."), bancoMd.indexOf("## 9."));
    expect(seccion).toContain(
      `| Cuentan para el 95 % | ${nucleo.casos.filter(cuentaEnElGlobal).length} | ${enSeccion8.casos.filter(cuentaEnElGlobal).length} |`,
    );
  });

  test("las tablas de §8 por tipo y por herramienta cuadran con preguntas.json", () => {
    const seccion = bancoMd.slice(bancoMd.indexOf("## 8."), bancoMd.indexOf("## 9."));
    const fila = (nombre: string, cuenta: (c: Caso) => boolean) =>
      expect(seccion).toContain(`| ${nombre} | ${nucleo.casos.filter(cuenta).length} | ${enSeccion8.casos.filter(cuenta).length} |`);
    for (const tipo of TIPOS_CASO) fila(tipo.replaceAll("_", " "), c => c.tipo === tipo);
    const sinHerramienta = (c: Caso) => c.tipo !== "normal" && c.tipo !== "seguimiento";
    for (const herramienta of HERRAMIENTAS) {
      fila(`\`${herramienta}\``, c => (c.tipo === "normal" || c.tipo === "seguimiento") && c.esperado.herramienta === herramienta);
    }
    fila("ninguna (ambiguas, escritura y fuera de alcance)", sinHerramienta);
    fila("ambiguas que además aceptan `ventas` por separado (dentro de «ninguna»)",
      c => c.tipo === "ambigua" && c.esperado.comportamiento === "aclarar_o_separar");
  });

  test("las 7 preguntas sin verbo están en el completo y se espera que pregunte", () => {
    for (const id of ["V13-c", "V14-b", "V18-c", "V19-d", "V20-b", "V20-c", "V21-b"]) {
      expect(banco.casos.find(c => c.id === id), id).toMatchObject({
        tipo: "ambigua", conjunto: "completo", esperado: { comportamiento: "aclarar" },
      });
    }
  });

  test("«¿cómo va…?» sin fecha: hoy sin producto; con producto, este mes como dice V21", () => {
    for (const [id, tipo] of [["V01-d", "hoy"], ["V21-c", "este_mes"]] as const) {
      expect(banco.casos.find(c => c.id === id), id).toMatchObject({ esperado: { periodo: { tipo } } });
    }
  });

  test("cada pista corregida el 30/11 tiene su caso en el completo", () => {
    // C07-a ya estaba en el núcleo. «cubetazos y coronas» no cabe: pide dos llamadas (§8).
    for (const id of ["V21-c", "V11-e", "V21-d", "V22-d", "I02-e", "I09-d"]) {
      expect(banco.casos.find(c => c.id === id), id).toMatchObject({ conjunto: "completo" });
    }
    expect(banco.casos.find(c => c.id === "C07-a")).toMatchObject({ esperado: { herramienta: "buscar_productos" } });
  });

  test("cada decisión sobre el PR #23 y la presentación pedida tienen su caso en el completo", () => {
    for (const id of ["V22-e", "I02-f", "V21-e", "I09-e", "V14-d"]) {
      expect(banco.casos.find(c => c.id === id), id).toMatchObject({ conjunto: "completo", origen: "adicional" });
    }
  });

  test("hay 84 casos de núcleo y 191 en el completo (184 de 003 y 7 del PDF a pedido), que incluye al núcleo", () => {
    expect(nucleo.casos).toHaveLength(84);
    expect(filtrarConjunto(banco, "completo").casos).toHaveLength(191);
    expect(enSeccion8.casos).toHaveLength(184);
    expect(banco.casos.filter(c => c.conjunto === "completo")).toHaveLength(107);
    expect(filtrarConjunto(banco, "completo").referencia).toBe(nucleo.referencia);
  });

  test("lo que el modelo falso busca encuentra los productos esperados", () => {
    // El modelo falso no mira los resultados: sin esto, el 100 % no diría nada de la búsqueda.
    for (const caso of banco.casos) {
      for (const esperada of llamadas(caso)) {
        if (!esperada.productos) continue;
        const filas = buscarEnCatalogo(catalogo, esperada.busqueda!).productos;
        // `ventas` pide productos base o la presentación que nombró el dueño (`V14-d`);
        // `existencias`, el producto que salió en la búsqueda.
        const campos = esperada.herramienta === "ventas" || esperada.herramienta === "pedir_pdf" ? ["producto_base_id", "producto_id"] : ["producto_id"];
        const ids = new Set(filas.flatMap(f => campos.map(campo => f[campo])));
        for (const clave of esperada.productos) {
          expect(ids.has(catalogo.porClave.get(clave)!.id), `${caso.id}: «${esperada.busqueda}» no trae ${clave}`).toBe(true);
        }
      }
    }
  });
});

describe.each([["nucleo", nucleo], ["completo", banco]] as const)("cobertura del conjunto %s (CA-4, CA-6, CA-15)", (_nombre, banco) => {
  test("los seguimientos apuntan a un caso del mismo conjunto", () => {
    const ids = new Set(banco.casos.map(c => c.id));
    for (const caso of banco.casos) {
      if (caso.tipo === "seguimiento") expect(ids.has(caso.anterior), caso.id).toBe(true);
    }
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
