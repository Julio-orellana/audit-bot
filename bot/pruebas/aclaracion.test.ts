/**
 * Aclaraciones estructuradas (`src/aclaracion.ts`, plan §6): el bloque `<opciones>` del
 * modelo, lo que queda en KV y cómo se reconoce la respuesta corta del dueño. Sin base y
 * sin modelo; el flujo completo está en `pregunta.test.ts`.
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  claveAclaracion, FRASES_DE_TODAS, guardarAclaracion, leerOpciones, MAX_PALABRAS, opcionesElegidas, opcionesParaGuardar,
  PALABRAS_CLAVE, separarOpciones, tomarAclaracion, TTL_ACLARACION_S, type Opcion,
} from "../src/aclaracion";
import type { Consultor, Fila } from "../src/consultas";
import { crearContexto, HERRAMIENTAS } from "../src/herramientas";
import { hashChat } from "../src/registro";
import { DUENO, SECRETO, env, periodo } from "./utiles";

const AHORA = new Date("2026-11-19T12:00:00-06:00");

const VENTAS: Opcion = {
  herramienta: "ventas",
  parametros: { producto_ids: [1], categorias: null, periodo: null, orden: null, limite: null },
};
const EXISTENCIAS: Opcion = {
  herramienta: "existencias",
  parametros: { producto_ids: [1], categorias: null, orden: null, limite: null },
};
const OPCIONES = [VENTAS, EXISTENCIAS];
const BLOQUE = JSON.stringify(OPCIONES);

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------ el bloque del modelo

describe("el bloque <opciones> del modelo", () => {
  test("se separa del texto: al dueño solo le llega la pregunta", () => {
    const delModelo = `¿Cuántos gallos se vendieron o cuántos quedan?\n<opciones>${BLOQUE}</opciones>`;
    expect(separarOpciones(delModelo)).toEqual({ texto: "¿Cuántos gallos se vendieron o cuántos quedan?", bloque: BLOQUE });
    expect(separarOpciones("¿Cuántos se vendieron o cuántos quedan?")).toEqual({ texto: "¿Cuántos se vendieron o cuántos quedan?", bloque: null });
  });

  test("con cercas de código, en mayúsculas o sin cerrar, tampoco llega nada del bloque al dueño", () => {
    expect(separarOpciones(`¿Vendidos o los que quedan?\n<OPCIONES>\n\`\`\`json\n${BLOQUE}\n\`\`\`\n</OPCIONES>`))
      .toEqual({ texto: "¿Vendidos o los que quedan?", bloque: BLOQUE });
    const sinCerrar = separarOpciones(`¿Vendidos o los que quedan? <opciones>${BLOQUE}`);
    expect(sinCerrar.texto).toBe("¿Vendidos o los que quedan?");
    expect(leerOpciones(sinCerrar.bloque!)).toBeNull();
    expect(separarOpciones(`<opciones>${BLOQUE}</opciones>`).texto).toBe("");
  });

  test("un bloque bien formado se lee como dos llamadas", () => {
    expect(leerOpciones(BLOQUE)).toEqual(OPCIONES);
    const conTodo = [
      { herramienta: "existencias", parametros: { producto_ids: null, categorias: ["Cervezas"], orden: null, limite: null } },
      { herramienta: "ventas", parametros: { producto_ids: null, categorias: ["Cervezas", "Cubetazos"], periodo: periodo("ayer"), orden: null, limite: null } },
    ];
    expect(leerOpciones(JSON.stringify(conTodo))).toEqual(conTodo);
  });

  test.each([
    ["no es JSON", "ventas o existencias"],
    ["no es una lista", JSON.stringify({ opciones: OPCIONES })],
    ["una sola opción", JSON.stringify([VENTAS])],
    ["tres opciones", JSON.stringify([VENTAS, EXISTENCIAS, VENTAS])],
    ["dos veces la misma herramienta", JSON.stringify([VENTAS, VENTAS])],
    ["una herramienta sin palabras clave", JSON.stringify([VENTAS, { herramienta: "resumen", parametros: { periodo: null } }])],
    ["una herramienta que no existe", JSON.stringify([VENTAS, { herramienta: "borrar_ventas", parametros: {} }])],
    ["falta un parámetro", JSON.stringify([VENTAS, { herramienta: "existencias", parametros: { producto_ids: [1] } }])],
    ["un parámetro de más", JSON.stringify([VENTAS, { ...EXISTENCIAS, parametros: { ...EXISTENCIAS.parametros, nota: "texto" } }])],
    ["un tipo que no es", JSON.stringify([VENTAS, { ...EXISTENCIAS, parametros: { ...EXISTENCIAS.parametros, producto_ids: ["gallo"] } }])],
    ["una clave de más en la opción", JSON.stringify([VENTAS, { ...EXISTENCIAS, texto: "¿Cuántos quedan?" }])],
    ["texto en lugar de parámetros", JSON.stringify([VENTAS, { herramienta: "existencias", parametros: "¿cuántos gallos quedan?" }])],
    ["un período con otro campo", JSON.stringify([{ ...VENTAS, parametros: { ...VENTAS.parametros, periodo: { ...periodo("ayer"), nota: "x" } } }, EXISTENCIAS])],
  ])("no se acepta: %s", (_caso, bloque) => {
    expect(leerOpciones(bloque)).toBeNull();
  });

  test("las herramientas con palabras clave existen", () => {
    const nombres = HERRAMIENTAS.map((h) => h.name);
    for (const herramienta of Object.keys(PALABRAS_CLAVE)) expect(nombres).toContain(herramienta);
  });
});

// ------------------------------------------------------------------ lo que se guarda

function contextoConCategorias() {
  const consultas: string[] = [];
  const consultor: Consultor = {
    async consulta<F extends Fila>(nombre: string) {
      consultas.push(nombre);
      return [
        { categoria_id: 1, categoria: "Cervezas", categoria_busqueda: "cervezas" },
        { categoria_id: 2, categoria: "Cubetazos", categoria_busqueda: "cubetazos" },
      ] as unknown as F[];
    },
  };
  return { consultas, contexto: crearContexto(consultor, AHORA) };
}

describe("lo que queda en KV: aclaracion:<hash>", () => {
  test("solo la herramienta y los parámetros de cada opción, con TTL de 10 minutos", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const espia = vi.spyOn(env.ESTADO, "put");
    expect(await guardarAclaracion(env, chat, OPCIONES, AHORA)).toBe(true);
    expect(TTL_ACLARACION_S).toBe(600);
    expect(espia).toHaveBeenCalledWith(claveAclaracion(chat), expect.any(String), { expirationTtl: 600 });
    expect(claveAclaracion(chat)).toBe(`aclaracion:${chat}`);
    expect(JSON.parse((await env.ESTADO.get(claveAclaracion(chat)))!)).toEqual({ en: AHORA.getTime(), opciones: OPCIONES });
  });

  test("las categorías se guardan con el nombre del catálogo; sin categorías no se toca la base", async () => {
    const { consultas, contexto } = contextoConCategorias();
    expect(await opcionesParaGuardar(OPCIONES, contexto)).toEqual(OPCIONES);
    expect(consultas).toEqual([]);

    const delModelo: Opcion[] = [
      { herramienta: "ventas", parametros: { ...VENTAS.parametros, producto_ids: null, categorias: ["CERVEZA", "cubetazos"] } },
      { herramienta: "existencias", parametros: { ...EXISTENCIAS.parametros, producto_ids: null, categorias: [] } },
    ];
    const limpias = await opcionesParaGuardar(delModelo, contexto);
    expect(limpias![0]!.parametros.categorias).toEqual(["Cervezas", "Cubetazos"]);
    expect(limpias![1]!.parametros.categorias).toBeNull();
    expect(consultas).toEqual(["categorias"]);
  });

  test("una categoría que no está en el catálogo (un texto cualquiera) no se guarda", async () => {
    const { contexto } = contextoConCategorias();
    const conTexto: Opcion[] = [
      { herramienta: "ventas", parametros: { ...VENTAS.parametros, producto_ids: null, categorias: ["los gallos que pidió don Julio"] } },
      EXISTENCIAS,
    ];
    expect(await opcionesParaGuardar(conTexto, contexto)).toBeNull();
  });

  test("leerla la gasta: vale para un solo mensaje", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    expect(await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 60_000))).toEqual(OPCIONES);
    expect(await env.ESTADO.get(claveAclaracion(chat))).toBeNull();
    expect(await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 61_000))).toBeNull();
  });

  test("vence a los 10 minutos, aunque KV todavía tenga la clave", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    expect(await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 9 * 60_000 + 59_000))).toEqual(OPCIONES);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    expect(await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 10 * 60_000))).toBeNull();
    // Vencida también se borra.
    expect(await env.ESTADO.get(claveAclaracion(chat))).toBeNull();
  });

  test("cada chat tiene la suya, y algo mal guardado cuenta como nada", async () => {
    const [uno, otro] = await Promise.all([hashChat(DUENO, SECRETO), hashChat(5550002222, SECRETO)]);
    await guardarAclaracion(env, uno, OPCIONES, AHORA);
    expect(await tomarAclaracion(env, otro, AHORA)).toBeNull();
    for (const valor of [
      "no es json", "{}", JSON.stringify({ en: AHORA.getTime() }), JSON.stringify({ en: "x", opciones: OPCIONES }),
      JSON.stringify({ en: AHORA.getTime(), opciones: [VENTAS, { herramienta: "existencias", parametros: { texto: "¿cuántos quedan?" } }] }),
    ]) {
      await env.ESTADO.put(claveAclaracion(otro), valor);
      expect(await tomarAclaracion(env, otro, AHORA), valor).toBeNull();
    }
  });
});

// ------------------------------------------------------------------ la respuesta del dueño

describe("la respuesta corta del dueño", () => {
  test.each([
    "vendidos", "Vendidos.", "los vendidos", "¿cuántos se vendieron?", "lo que se vendió", "las ventas", "los que salieron",
    "VENDIDAS", "se vendieron",
  ])("coincide con ventas: «%s»", (mensaje) => {
    expect(opcionesElegidas(mensaje, OPCIONES)).toEqual([VENTAS]);
  });

  test.each([
    "quedan", "los que quedan", "¿cuántos quedan?", "lo que hay", "en bodega", "¿y los que quedan?", "existencias", "el inventario",
    "Cuántas quedaron",
  ])("coincide con existencias: «%s»", (mensaje) => {
    expect(opcionesElegidas(mensaje, OPCIONES)).toEqual([EXISTENCIAS]);
  });

  test.each(["los dos", "Los dos.", "ambos", "las dos cosas", "ambas por favor", "quiero ver los dos"])(
    "«%s» → las dos opciones, en el orden guardado", (mensaje) => {
      expect(opcionesElegidas(mensaje, OPCIONES)).toEqual([VENTAS, EXISTENCIAS]);
      expect(opcionesElegidas(mensaje, [EXISTENCIAS, VENTAS])).toEqual([EXISTENCIAS, VENTAS]);
    },
  );

  test.each([
    ["no nombra ninguna opción", "gracias"],
    ["no nombra ninguna opción", "sí"],
    ["nombra las dos sin decir «los dos»", "vendidos y quedan"],
    ["nombra las dos", "¿hay ventas?"],
    ["«los dos» y además una opción", "los dos vendidos"],
    ["dice algo más: un período", "vendidos ayer"],
    ["dice algo más: otro producto", "los de corona"],
    ["dice algo más: otro producto", "quedan coronas"],
    ["dice algo más: lo niega", "no los vendidos"],
    ["dice algo más: un número", "vendidos 3"],
    ["más de 4 palabras", "los que se vendieron ayer"],
    ["más de 4 palabras", "quiero ver los que quedan"],
    ["otra pregunta", "¿cómo nos fue ayer?"],
    ["vacío", "¿?"],
  ])("no coincide (%s): «%s»", (_caso, mensaje) => {
    expect(opcionesElegidas(mensaje, OPCIONES)).toBeNull();
  });

  test("el límite son 4 palabras", () => {
    expect(MAX_PALABRAS).toBe(4);
    expect(opcionesElegidas("y los que quedan", OPCIONES)).toEqual([EXISTENCIAS]);
    expect(opcionesElegidas("y de los que quedan", OPCIONES)).toBeNull();
  });

  test("las palabras clave son fijas, sin tildes y en minúsculas, y ninguna sirve para dos opciones", () => {
    const todas = Object.values(PALABRAS_CLAVE).flat();
    for (const palabra of [...todas, ...FRASES_DE_TODAS]) expect(palabra).toMatch(/^[a-z ]+$/);
    expect(new Set(todas).size).toBe(todas.length);
    for (const [herramienta, claves] of Object.entries(PALABRAS_CLAVE)) {
      for (const clave of claves) {
        const otras = Object.entries(PALABRAS_CLAVE).filter(([h]) => h !== herramienta).flatMap(([, c]) => c as readonly string[]);
        expect(otras.some((o) => o.startsWith(clave) || clave.startsWith(o)), clave).toBe(false);
      }
    }
  });
});
