/**
 * Aclaraciones estructuradas (`src/aclaracion.ts`, plan §6): el bloque `<opciones>` del
 * modelo, lo que queda en KV y cómo se reconoce la respuesta corta del dueño. Sin base y
 * sin modelo; el flujo completo está en `pregunta.test.ts`.
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  claveAclaracion, FRASES_DE_TODAS, guardarAclaracion, leerOpciones, MAX_OPCIONES_PRODUCTO, MAX_PALABRAS, opcionesElegidas,
  opcionesParaGuardar, PALABRAS_CLAVE, PALABRAS_NORMAL, separarOpciones, tomarAclaracion, TTL_ACLARACION_S, type Opcion,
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
      { herramienta: "existencias", parametros: { ...EXISTENCIAS.parametros, producto_ids: null, categorias: ["cervezas"] } },
    ];
    const limpias = await opcionesParaGuardar(delModelo, contexto);
    expect(limpias![0]!.parametros.categorias).toEqual(["Cervezas", "Cubetazos"]);
    expect(limpias![1]!.parametros.categorias).toEqual(["Cervezas"]);
    expect(consultas).toEqual(["categorias"]);

    // Una lista vacía es «sin categorías»: ventas de unas categorías y existencias de todo no
    // hablan de lo mismo, y la aclaración no se guarda (A2-07).
    const sinCategorias = { herramienta: "existencias", parametros: { ...EXISTENCIAS.parametros, producto_ids: null, categorias: [] } } as Opcion;
    expect(await opcionesParaGuardar([delModelo[0]!, sinCategorias], contexto)).toBeNull();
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

// ------------------------------------------------------------------ entre productos

describe("aclaración entre productos («¿Gallo o Gallo lata?»)", () => {
  const existencias = (id: number): Opcion => ({
    herramienta: "existencias",
    parametros: { producto_ids: [id], categorias: null, orden: null, limite: null },
    producto_id: id,
  });
  const ventas = (id: number): Opcion => ({
    herramienta: "ventas",
    parametros: { producto_ids: [id], categorias: null, periodo: null, orden: null, limite: null },
    producto_id: id,
  });
  // Lo que devolvió buscar_productos en esa conversación: id → nombre del catálogo.
  const ENCONTRADOS = new Map([[1, "Gallo"], [2, "Gallo lata"], [5, "Gallo litro"], [7, "Cubetazo  GALLO!"]]);
  const DOS = [existencias(1), existencias(2)];
  const conNombres = (opciones: Opcion[]) => opcionesParaGuardar(opciones, contextoConCategorias().contexto, ENCONTRADOS);

  describe("el bloque", () => {
    test("de 2 a 4 opciones de la misma herramienta, cada una con su producto_id", () => {
      expect(leerOpciones(JSON.stringify(DOS))).toEqual(DOS);
      const cuatro = [ventas(1), ventas(2), ventas(5), ventas(7)];
      expect(leerOpciones(JSON.stringify(cuatro))).toEqual(cuatro);
      expect(MAX_OPCIONES_PRODUCTO).toBe(4);
    });

    test.each([
      ["una sola opción", [existencias(1)]],
      ["cinco opciones", [1, 2, 3, 4, 5].map(existencias)],
      ["herramientas distintas", [existencias(1), ventas(2)]],
      ["el mismo producto dos veces", [existencias(1), existencias(1)]],
      ["la llamada pide otro producto", [existencias(1), { ...existencias(2), parametros: { ...existencias(2).parametros, producto_ids: [3] } }]],
      ["la llamada pide dos productos", [existencias(1), { ...existencias(2), parametros: { ...existencias(2).parametros, producto_ids: [2, 3] } }]],
      ["con categorías", [existencias(1), { ...existencias(2), parametros: { ...existencias(2).parametros, categorias: ["Cervezas"] } }]],
      ["un producto_id que no es un id", [existencias(1), { ...existencias(2), producto_id: "gallo lata" }]],
      ["mezcla las dos clases", [existencias(1), { herramienta: "ventas", parametros: ventas(2).parametros }]],
      ["el modelo manda un nombre", [existencias(1), { ...existencias(2), nombre: "gallo lata" }]],
      ["una herramienta sin producto_ids", [existencias(1), { herramienta: "resumen", parametros: { periodo: null }, producto_id: 2 }]],
    ])("no se acepta: %s", (_caso, bloque) => {
      expect(leerOpciones(JSON.stringify(bloque))).toBeNull();
    });

    test("un producto_id que no salió en buscar_productos de esa conversación rechaza el bloque", async () => {
      expect(await conNombres([existencias(1), existencias(99)])).toBeNull();
      expect(await opcionesParaGuardar(DOS, contextoConCategorias().contexto)).toBeNull();
    });

    test("se guarda el nombre del catálogo, normalizado; sin tocar la base", async () => {
      const { consultas, contexto } = contextoConCategorias();
      expect(await opcionesParaGuardar([existencias(7), existencias(2)], contexto, ENCONTRADOS)).toEqual([
        { ...existencias(7), nombre: "cubetazo gallo" },
        { ...existencias(2), nombre: "gallo lata" },
      ]);
      expect(consultas).toEqual([]);
    });
  });

  describe("en KV", () => {
    test("solo llamadas, ids y nombres del catálogo; nunca el texto del dueño", async () => {
      const chat = await hashChat(DUENO, SECRETO);
      await guardarAclaracion(env, chat, (await conNombres(DOS))!, AHORA);
      const crudo = (await env.ESTADO.get(claveAclaracion(chat)))!;
      expect(JSON.parse(crudo)).toEqual({ en: AHORA.getTime(), opciones: [{ ...DOS[0], nombre: "gallo" }, { ...DOS[1], nombre: "gallo lata" }] });
      // El dueño contesta; lo guardado no cambia y su texto no queda en ningún lado.
      const opciones = await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 30_000));
      expect(opcionesElegidas("¿la latita, porfa?", opciones!)).toBeNull();
      expect(crudo).not.toMatch(/latita|porfa/);
      expect(await env.ESTADO.get(claveAclaracion(chat))).toBeNull();
    });

    test("vence a los 10 minutos, igual que la otra clase", async () => {
      const chat = await hashChat(DUENO, SECRETO);
      const guardadas = (await conNombres(DOS))!;
      await guardarAclaracion(env, chat, guardadas, AHORA);
      expect(await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 9 * 60_000))).toEqual(guardadas);
      await guardarAclaracion(env, chat, guardadas, AHORA);
      expect(await tomarAclaracion(env, chat, new Date(AHORA.getTime() + 10 * 60_000))).toBeNull();
    });

    test("algo mal guardado cuenta como nada: sin nombre, con un nombre que no está normalizado o un nombre en la otra clase", async () => {
      const chat = await hashChat(DUENO, SECRETO);
      for (const opciones of [
        DOS,
        [{ ...DOS[0], nombre: "gallo" }, { ...DOS[1], nombre: "Gallo Lata" }],
        [{ ...DOS[0], nombre: "gallo" }, { ...DOS[1], nombre: "la lata, que dijo el dueño" }],
        [{ ...VENTAS, nombre: "gallo" }, EXISTENCIAS],
      ]) {
        await env.ESTADO.put(claveAclaracion(chat), JSON.stringify({ en: AHORA.getTime(), opciones }));
        expect(await tomarAclaracion(env, chat, AHORA), JSON.stringify(opciones)).toBeNull();
      }
    });
  });

  describe("la respuesta corta", () => {
    let dos: Opcion[];
    let tres: Opcion[];
    beforeEach(async () => {
      dos = (await conNombres(DOS))!;
      tres = (await conNombres([existencias(1), existencias(2), existencias(5)]))!;
    });

    test.each(["la lata", "lata", "Latas.", "la de lata", "gallo lata", "una lata", "la lata que queda"])(
      "«%s» → Gallo lata", (mensaje) => {
        expect(opcionesElegidas(mensaje, dos)).toEqual([dos[1]]);
      },
    );

    test.each(["normal", "el normal", "gallo normal", "la sola", "solo", "el sencillo"])("«%s» → Gallo, el que no tiene más palabras", (mensaje) => {
      expect(opcionesElegidas(mensaje, dos)).toEqual([dos[0]]);
      expect(opcionesElegidas(mensaje, tres)).toEqual([tres[0]]);
    });

    // Pedido de Julio sobre el PR #21: «solo» junto a una palabra que nombra una opción es relleno.
    test.each(["solo la lata", "la lata nomás", "solo lata", "la lata sola", "solamente la lata", "solo las latas", "nomás la lata"])(
      "«%s» → Gallo lata: «solo» y «nomás» son relleno junto al nombre", (mensaje) => {
        expect(opcionesElegidas(mensaje, dos)).toEqual([dos[1]]);
        expect(opcionesElegidas(mensaje, tres)).toEqual([tres[1]]);
      },
    );

    test.each(["solo", "la sola", "sola", "solos", "solo el gallo", "gallo solo", "el gallo nomás solo"])(
      "«%s» → Gallo: por sí solas, o junto a un nombre que no distingue, siguen eligiendo la normal", (mensaje) => {
        expect(opcionesElegidas(mensaje, dos)).toEqual([dos[0]]);
        expect(opcionesElegidas(mensaje, tres)).toEqual([tres[0]]);
      },
    );

    test("«solo» es relleno solo junto a un nombre: con «normal» de por medio no hay atajo", () => {
      expect(opcionesElegidas("solo la lata normal", dos)).toBeNull();
      expect(opcionesElegidas("solo la de litro", tres)).toEqual([tres[2]]);
      expect(opcionesElegidas("solo corona", dos)).toBeNull();
      expect(opcionesElegidas("nomás", dos)).toBeNull();
    });

    test("«los dos», «ambos» y «todos» eligen todas; «los dos» con tres productos no", () => {
      expect(opcionesElegidas("los dos", dos)).toEqual(dos);
      expect(opcionesElegidas("ambos por favor", dos)).toEqual(dos);
      expect(opcionesElegidas("todos", tres)).toEqual(tres);
      expect(opcionesElegidas("los tres", tres)).toEqual(tres);
      expect(opcionesElegidas("los dos", tres)).toBeNull();
      expect(opcionesElegidas("los tres", dos)).toBeNull();
      expect(opcionesElegidas("los dos de lata", dos)).toBeNull();
    });

    test.each([
      ["coincide con las dos", "gallo"],
      ["coincide con las dos", "el gallo"],
      ["no coincide con ninguna", "corona"],
      ["no coincide con ninguna", "la de litro"],
      ["dice algo más", "la lata de ayer"],
      ["dice algo más", "lata vendidos"],
      ["contradice: la lata no es la normal", "la lata normal"],
      ["más de 4 palabras", "quiero ver la de lata"],
      ["solo relleno", "la de"],
    ])("va como pregunta nueva (%s): «%s»", (_caso, mensaje) => {
      expect(opcionesElegidas(mensaje, dos)).toBeNull();
    });

    test("«normal» sin un nombre que esté dentro de todos los demás va como nueva", async () => {
      const latas = (await conNombres([existencias(2), existencias(5)]))!; // Gallo lata y Gallo litro
      expect(opcionesElegidas("normal", latas)).toBeNull();
      expect(opcionesElegidas("litro", latas)).toEqual([latas[1]]);
    });

    test("si «normal» es parte de un nombre, cuenta como nombre", async () => {
      const conNormal = (await opcionesParaGuardar([existencias(1), existencias(2)], contextoConCategorias().contexto,
        new Map([[1, "Gallo normal"], [2, "Gallo lata"]])))!;
      expect(opcionesElegidas("normal", conNormal)).toEqual([conNormal[0]]);
    });

    test("las palabras de «normal» y las frases de «todas» van sin tildes y en minúsculas", () => {
      for (const palabra of [...PALABRAS_NORMAL, ...FRASES_DE_TODAS]) expect(palabra).toMatch(/^[a-z ]+$/);
    });
  });
});
