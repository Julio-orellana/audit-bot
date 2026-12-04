/**
 * 005 · PDF a pedido (T7 a T9): la firma contra los vectores de Python, lo que se resuelve,
 * los topes y el disparo. `fetch` está simulado: nada llama a GitHub, a Telegram ni al modelo.
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Consultor, Fila } from "../src/consultas";
import { URL_DESPACHO_PDF } from "../src/despachar";
import type { Env } from "../src/env";
import { estadoGlobal } from "../src/estado";
import { escribirEmitido, firmar, identidadDelPedido, referencia, secretoDeFirma, type Entradas } from "../src/firma";
import { crearContexto, ejecutarHerramienta, HERRAMIENTAS, herramientasPara } from "../src/herramientas";
import type { Resultado } from "../src/herramientas/pedir_pdf";
import { procesar } from "../src/index";
import { AVISO_PDF, pedirPdf } from "../src/pdf";
import {
  pdfDeLoAnterior, pideLoAnteriorEnPdf, pideTodo, preguntaPorSuPdf, respondeDeQue, respondeFecha, respondeTodo,
} from "../src/pedido_pdf";
import { hashChat } from "../src/registro";
import { claveUltima } from "../src/seguimiento";
import { pidePdf } from "../src/sinonimos";
import { confirmacionPdf, estadoPdf, mensajeParaModelo, TEXTOS } from "../src/textos";
import { ADMIN, clavesKv, cuerpoDelProveedor, DUENO, env, filasDelChat, filasGlobales, periodo, SECRETO, TUTEO, URL_OPENAI, type Paso } from "./utiles";

const CON_BASE = (env as unknown as { PRUEBAS_CON_BASE: string }).PRUEBAS_CON_BASE === "1";
/** El secreto de los vectores de plan §1.1 (`reporte/firma.py` da los mismos valores). */
const FIRMA_SECRETO = "secreto-de-prueba-0123456789abcdef";
const TOKEN_GITHUB = "github_pat_inventado";
const entorno: Env = { ...env, GITHUB_DISPATCH_TOKEN: TOKEN_GITHUB, PDF_FIRMA_SECRETO: FIRMA_SECRETO };
// Jueves 19/11/2026 a las 12:00 en Guatemala.
const AHORA = new Date("2026-11-19T12:00:00-06:00");

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------ firma

describe("la firma es la de reporte/firma.py (plan §1.1)", () => {
  /** Nombre, chat, entradas, `destino_ref`, firma y el mensaje (update) del que sale `pedido_id`. */
  const VECTORES: [string, number, Omit<Entradas, "destino_ref">, string, string, number][] = [
    ["vector 1", 123456789,
      { categorias: "", desde: "2026-12-01", emitido: "2026-12-02T15:04:05Z", hasta: "2026-12-01", pedido_id: "MndWi0nRp-XSxsibyT3vpk", productos: "12,34" },
      "FdL4GEfE_VWdFFYjvuYHxx", "P0ofRZF3TQBo3WjLmQfvSoYMnMNBKx11SEOYapToy9Y", 1001],
    ["vector 2", -1001234567890,
      { categorias: "7", desde: "2026-11-30", emitido: "2026-12-03T03:59:58Z", hasta: "2026-12-02", pedido_id: "iF_4MPGs9_vj8PB3M5ra5i", productos: "" },
      "fnkwuHDOtWWVfGevgH36Sn", "wYO4h8H9-tmrNuwlUXssHkjgw4WY2m1dmyK-Ja0XaxM", 1002],
  ];

  test.each(VECTORES)("%s", async (_nombre, chat, entradas, ref, firma, mensaje) => {
    expect(await referencia(FIRMA_SECRETO, chat)).toBe(ref);
    expect(await identidadDelPedido(FIRMA_SECRETO, chat, mensaje)).toBe(entradas.pedido_id);
    expect(await firmar(FIRMA_SECRETO, { ...entradas, destino_ref: ref })).toBe(firma);
  });

  test("`emitido` va en UTC, al segundo y con Z", () => {
    expect(escribirEmitido(new Date("2026-12-02T09:04:05.678-06:00"))).toBe("2026-12-02T15:04:05Z");
  });

  test("el secreto se usa sin espacios en los extremos y con 32 caracteres o más", () => {
    expect(secretoDeFirma(` ${FIRMA_SECRETO}\n`)).toBe(FIRMA_SECRETO);
    for (const malo of [undefined, "", "corto", ` ${"x".repeat(31)} `]) expect(secretoDeFirma(malo)).toBeNull();
  });
});

// ------------------------------------------------------------------ la herramienta

const CATEGORIAS = ["Cervezas", "Cubetazos", "Gaseosas", "Licores"]
  .map((categoria, i) => ({ categoria_id: i + 1, categoria, categoria_busqueda: categoria.toLowerCase() }));
/** Gallo (1) con su cubetazo (2), y Corona (3). */
const PRODUCTOS: Fila[] = [
  { producto_id: 1, producto_base_id: 1, producto_base: "Gallo" },
  { producto_id: 2, producto_base_id: 1, producto_base: "Gallo" },
  { producto_id: 3, producto_base_id: 3, producto_base: "Corona" },
];
const consultor: Consultor = {
  async consulta(nombre, valores) {
    if (nombre === "categorias") return CATEGORIAS as never;
    if (nombre !== "existencias") throw new Error(`no se esperaba ${nombre}`);
    return PRODUCTOS.filter((p) => (valores!.producto_ids as number[]).includes(p.producto_id as number)) as never;
  },
};
const resolver = (argumentos: Record<string, unknown>, pregunta = "") => ejecutarHerramienta(
  "pedir_pdf", { producto_ids: null, categorias: null, periodo: null, ...argumentos }, crearContexto(consultor, AHORA, pregunta),
);

describe("pedir_pdf", () => {
  test("productos: van los base, sin repetidos", async () => {
    expect(await resolver({ producto_ids: [2, 1, 3], periodo: periodo("ayer") })).toMatchObject({
      periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18" },
      productos: [{ producto_id: 1, producto: "Gallo" }, { producto_id: 3, producto: "Corona" }],
      categoria_ids: [],
    });
  });

  test("categorías: los ids y los nombres del catálogo", async () => {
    expect(await resolver({ categorias: ["cerveza", "Cubetazos"], periodo: periodo("semana_pasada") })).toMatchObject({
      categoria_ids: [1, 2], categorias: ["Cervezas", "Cubetazos"], productos: [],
    });
  });

  test("«PDF de cervezas» lleva los Cubetazos aunque el modelo los deje fuera (C09-g)", async () => {
    expect(await resolver({ categorias: ["Cervezas"] }, "mandame un PDF de cervezas de esta semana"))
      .toMatchObject({ categoria_ids: [1, 2], categorias: ["Cervezas", "Cubetazos"] });
  });

  test("sin producto: un día es el reporte diario; varios días, el general. No falta nada", async () => {
    const vacio = { productos: [], categoria_ids: [], categorias: [] };
    expect(await resolver({})).toMatchObject({ ...vacio, periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18" } });
    expect(await resolver({ periodo: periodo("semana_pasada") }))
      .toMatchObject({ ...vacio, periodo_resuelto: { desde: "2026-11-09", hasta: "2026-11-15" } });
  });

  test.each([
    ["productos y categorías a la vez", { producto_ids: [1], categorias: ["Cervezas"] }, "argumentos_invalidos"],
    ["6 productos", { producto_ids: [1, 2, 3, 4, 5, 6] }, "demasiados_productos"],
    ["4 categorías", { categorias: CATEGORIAS.map((c) => c.categoria) }, "demasiadas_categorias"],
    ["una categoría que no existe", { categorias: ["Zapatos"] }, "categoria_desconocida"],
    ["un producto que no existe", { producto_ids: [99] }, "ids_invalidos"],
    ["93 días", { producto_ids: [1], periodo: periodo("ultimos_n_dias", { n: 93 }) }, "periodo_demasiado_largo"],
    ["un día futuro", { producto_ids: [1], periodo: periodo("dia", { desde: { dia: 30, mes: 11, anio: 2026 } }) }, "fecha_futura"],
  ])("rechaza %s", async (_caso, argumentos, codigo) => {
    expect(await resolver(argumentos)).toMatchObject({ error: { codigo } });
  });

  test("92 días sí se puede", async () => {
    expect(await resolver({ producto_ids: [1], periodo: periodo("ultimos_n_dias", { n: 92 }) })).not.toHaveProperty("error");
  });

  test("solo se le ofrece al modelo si el dueño pide un PDF, o si contesta de qué lo quiere", () => {
    const ofrecida = (texto: string, anterior?: string) =>
      herramientasPara(texto, anterior ? [{ funcion: anterior }] : []).some((h) => h.name === "pedir_pdf");
    for (const t of ["PDF de gallos de ayer", "pasame el PDF", "un archivo pdf de cervezas", "no me llegó el pdf, mándeme otro"]) {
      expect(ofrecida(t), t).toBe(true);
    }
    for (const t of ["¿a qué hora llega el PDF?", "no me llegó el pdf hoy", "¿cuántos gallos hay?", "mandame el reporte de ayer"]) {
      expect(pidePdf(t), t).toBe(false);
      expect(ofrecida(t), t).toBe(false);
    }
    expect(ofrecida("de gallos", "pedir_pdf")).toBe(true);
    expect(ofrecida("de gallos", "ventas")).toBe(false);
    expect(HERRAMIENTAS.map((h) => h.name)).not.toContain("pedir_pdf");
    // A4b-10: una pregunta por un PDF no es un pedido, tampoco con uno pendiente.
    for (const t of ["¿Cuál es el estado de mi PDF?", "¿cuántos PDF puedo pedir?", "¿cómo pido un pdf?", "¿y el pdf?", "¿ya me lo mandó, el pdf?"]) {
      expect([ofrecida(t), ofrecida(t, "pedir_pdf")], t).toEqual([false, false]);
    }
    expect(ofrecida("¿cuántos gallos se vendieron ayer?", "pedir_pdf")).toBe(false);
    for (const t of ["¿cuánto se vendió ayer? en pdf", "¿me puede pasar en PDF las ventas de corona?", "quiero que me haga un pdf de ayer", "lo que se vendió ayer en un pdf"]) {
      expect(ofrecida(t), t).toBe(true);
    }
  });
});

// ------------------------------------------------------------------ lo que entiende el servidor

describe("«todo» es sin producto ni categoría (R8)", () => {
  test.each([
    "todo", "Todo.", "Todos los productos", "de todo", "general", "completo", "el reporte", "todas las categorías, por favor", "el reporte completo",
  ])("«%s» contesta de qué quiere el PDF", (t) => expect(respondeTodo(t)).toBe(true));

  test.each([
    "de gallos", "todas las cervezas", "¿cuánto se vendió de todo?", "todo lo de ayer", "gracias", "los productos", "",
  ])("«%s» no", (t) => expect(respondeTodo(t)).toBe(false));

  test.each([
    "Dame un pdf con el reporte de la semana pasada", "mandame el pdf de todo noviembre", "pdf general de ayer",
    "quiero el reporte completo de esta semana en pdf", "pdf de todos los productos del mes pasado",
  ])("«%s» es de todo el negocio", (t) => expect(pideTodo(t)).toBe(true));

  test.each([
    "pdf de todas las cervezas", "pdf con el reporte de gallos", "pdf de todo el Bacardí", "mandame todo eso en pdf", "pdf de ayer",
  ])("en «%s» decide el modelo", (t) => expect(pideTodo(t)).toBe(false));
});

describe("preguntar por un PDF ya pedido (R9)", () => {
  test.each([
    "En cuanto tiempo tienes el pdf", "¿en cuánto tiempo tienes el pdf?", "¿ya está mi pdf?", "¿qué pasó con el pdf?", "no me ha llegado",
    "no me ha llegado el pdf", "ya está?", "¿cuánto tarda el pdf?", "¿cuánto falta para el pdf?", "¿dónde está mi pdf?", "¿ya tiene el pdf?",
    "no me llegó el pdf hoy", "todavía no me llega", "¿Cuál es el estado de mi PDF?", "estado del pdf", "¿en qué estado va el pdf?",
    "¿ya se envió el pdf?", "¿está listo mi pdf?",
  ])("«%s»: siempre", (t) => expect(preguntaPorSuPdf(t)).toBe("siempre"));

  test.each(["¿a qué hora llega el PDF?", "¿y el pdf?", "¿cuánto falta?", "¿qué pasó?", "¿ya está el reporte?"])(
    "«%s»: solo si hay uno en preparación", (t) => expect(preguntaPorSuPdf(t)).toBe("en_curso"),
  );

  test.each([
    "no me llegó el pdf, mándeme otro", "mandame el pdf de ayer", "PDF de gallos de ayer", "¿cuánto falta de gallo?", "¿qué pasó ayer?",
    "¿cuánto se vendió?", "¿a qué hora llega el pdf de cada mañana?", "ya está bueno, gracias", "¿ya llegó la cerveza?", "todo",
    "Dame un pdf con el reporte de la semana pasada", "mandame un pdf con el estado del inventario", "pdf de ventas", "en pdf",
  ])("«%s»: no", (t) => expect(preguntaPorSuPdf(t)).toBeNull());
});

describe("«en pdf», después de una respuesta (R10)", () => {
  test.each([
    "en pdf", "mándamelo en pdf", "pásalo a pdf", "y en pdf?", "mándemelo en PDF por favor", "¿me lo puede pasar en pdf?", "eso en pdf",
    "mandame todo eso en pdf", "lo mismo en un pdf", "conviértalo a pdf", "hágalo pdf",
  ])("«%s» pide lo anterior", (t) => expect([pideLoAnteriorEnPdf(t), pidePdf(t)]).toEqual([true, true]));

  test.each([
    "pasame el PDF", "quiero un pdf", "en pdf lo de ayer", "las ventas en pdf", "gallos en pdf", "todo en pdf", "la semana pasada en pdf",
    "mándamelo", "¿ya está en pdf?", "no me llegó el pdf, mándemelo", "en excel", "",
  ])("«%s» no", (t) => expect(pideLoAnteriorEnPdf(t)).toBe(false));

  const ventas = (producto_ids: number[] | null, categorias: string[] | null, p: unknown) =>
    ({ funcion: "ventas", parametros: { producto_ids, categorias, periodo: p, orden: null, limite: null } });
  const existencias = { funcion: "existencias", parametros: { producto_ids: [1], categorias: null, orden: null, limite: null } };
  const resumen = { funcion: "resumen", parametros: { periodo: periodo("semana_pasada") } };
  const rango = (desde: number, hasta: number) =>
    periodo("rango", { desde: { dia: desde, mes: 11, anio: 2026 }, hasta: { dia: hasta, mes: 11, anio: 2026 } });

  test.each([
    ["un producto", [ventas([1], null, periodo("ayer"))], { producto_ids: [1], categorias: null, periodo: rango(18, 18) }],
    ["una categoría", [ventas(null, ["Cervezas"], periodo("esta_semana"))], { producto_ids: null, categorias: ["Cervezas"], periodo: rango(16, 19) }],
    ["todo el negocio", [resumen], { producto_ids: null, categorias: null, periodo: rango(9, 15) }],
    ["ventas y existencias", [ventas([1], null, periodo("ayer")), existencias], { producto_ids: [1], categorias: null, periodo: rango(18, 18) }],
    ["existencias: hoy", [existencias], { producto_ids: [1], categorias: null, periodo: rango(19, 19) }],
    ["para revisar: sus 7 días", [{ funcion: "pendientes_revision", parametros: {} }], { producto_ids: null, categorias: null, periodo: rango(13, 19) }],
    ["un precio: falta la fecha", [{ funcion: "buscar_productos", parametros: { producto_ids: [4] } }], { producto_ids: [4], categorias: null, periodo: null }],
    ["dos períodos: falta la fecha", [ventas([1], null, periodo("ayer")), ventas([1], null, periodo("hoy"))], { producto_ids: [1], categorias: null, periodo: null }],
    ["nada", [], { producto_ids: null, categorias: null, periodo: null }],
    ["un producto y una categoría", [ventas([1], null, periodo("ayer")), ventas(null, ["Cervezas"], periodo("ayer"))], null],
  ])("%s", (_caso, anteriores, esperado) => expect(pdfDeLoAnterior(anteriores, AHORA)).toEqual(esperado));

  test("los días son los de la consulta, aunque «en pdf» llegue después de las 6 p. m. o de medianoche", () => {
    expect(pdfDeLoAnterior([ventas([1], null, null)], new Date("2026-11-19T17:55:00-06:00"))!.periodo).toEqual(rango(18, 18));
    expect(pdfDeLoAnterior([ventas([1], null, periodo("hoy"))], new Date("2026-11-19T23:55:00-06:00"))!.periodo).toEqual(rango(19, 19));
  });

  test("la respuesta a «¿de qué fecha?»", () => {
    expect(respondeFecha("de ayer, por favor")).toEqual(periodo("ayer"));
    expect(respondeFecha("la semana pasada")).toEqual(periodo("semana_pasada"));
    expect(respondeFecha("en octubre")).toEqual(periodo("mes", { mes: 10 }));
    expect(respondeFecha("la semana antepasada")).toEqual(periodo("semana_antepasada"));
    for (const t of ["la otra semana", "¿cómo vamos?", "gallos de ayer", "del 3 al 9", "ayer no", "todo"]) expect(respondeFecha(t), t).toBeNull();
  });
});

// ------------------------------------------------------------------ textos

describe("textos (T9)", () => {
  test("la confirmación dice qué y de cuándo", () => {
    const fin = " Le llega en uno o dos minutos.";
    expect(confirmacionPdf(["Gallo"], "ayer")).toBe(`Listo, le preparo el PDF de Gallo de ayer.${fin}`);
    expect(confirmacionPdf(["Cervezas", "Cubetazos"], "esta semana")).toBe(`Listo, le preparo el PDF de Cervezas y Cubetazos de esta semana.${fin}`);
    expect(confirmacionPdf(["Gallo"], "el lunes 30")).toBe(`Listo, le preparo el PDF de Gallo del lunes 30.${fin}`);
    expect(confirmacionPdf(["Gallo"], "el fin de semana")).toBe(`Listo, le preparo el PDF de Gallo del fin de semana.${fin}`);
    expect(confirmacionPdf(["Gallo"], "en octubre")).toBe(`Listo, le preparo el PDF de Gallo de octubre.${fin}`);
    expect(confirmacionPdf(["Gallo"], "del lunes 16 al viernes 20")).toBe(`Listo, le preparo el PDF de Gallo del lunes 16 al viernes 20.${fin}`);
    expect(confirmacionPdf([], "ayer")).toBe(`Listo, le preparo el PDF de todo el negocio de ayer.${fin}`);
    expect(confirmacionPdf(["Gallo"], "ayer")).not.toMatch(TUTEO);
  });

  test("el general se llama reporte general", () => {
    const fin = " Le llega en uno o dos minutos.";
    expect(confirmacionPdf([], "la semana pasada", true)).toBe(`Listo, le preparo el reporte general de la semana pasada.${fin}`);
    expect(confirmacionPdf([], "del lunes 16 al viernes 20", true)).toBe(`Listo, le preparo el reporte general del lunes 16 al viernes 20.${fin}`);
    expect(confirmacionPdf(["Gallo"], "esta semana", true)).toBe(`Listo, le preparo el PDF de Gallo de esta semana.${fin}`);
  });

  test("el estado dice qué y a qué hora se pidió", () => {
    const fin = " Suele llegar en uno o dos minutos; si en 5 minutos no le llega, pídamelo de nuevo.";
    expect(estadoPdf("3:05 p. m.", ["Gallo"], "ayer")).toBe(`Su PDF de Gallo de ayer lo pedí a las 3:05 p. m.${fin}`);
    expect(estadoPdf("1:05 p. m.", [], "la semana pasada", true)).toBe(`Su PDF del reporte general de la semana pasada lo pedí a la 1:05 p. m.${fin}`);
    expect(estadoPdf("3:05 p. m.", [], "ayer")).toBe(`Su PDF de todo el negocio de ayer lo pedí a las 3:05 p. m.${fin}`);
    expect(estadoPdf("3:05 p. m.", [], "ayer") + TEXTOS.pdfNinguno + TEXTOS.pdfDeQue).not.toMatch(TUTEO);
  });

  test("los demás, letra por letra", () => {
    expect(TEXTOS.pdfTopeChat).toBe("Ya pidió 3 PDF hoy. Mañana puede pedir más.");
    expect(TEXTOS.pdfEnCurso).toBe("Ya le estoy preparando un PDF. Espere a que llegue para pedir otro.");
    expect(TEXTOS.pdfFalla).toBe("No pude pedir el PDF. Ya le avisé a Julio.");
    expect(TEXTOS.pdfDeQueFecha).toBe("¿De qué fecha quiere el PDF?");
    expect(TEXTOS.pdfIncierto).toBe("Si en 5 minutos no le llega, pídamelo de nuevo.");
    expect(TEXTOS.pdfDeQue).toBe('Dígame un producto, una categoría o "todo".');
    expect(TEXTOS.pdfNinguno).toBe("No tengo ningún PDF en preparación. Si quiere uno, dígame de qué y de cuándo.");
  });
});

// ------------------------------------------------------------------ red simulada

interface Disparo { ref: string; inputs: Record<string, string> }

/** GitHub contesta `github` en orden (204 después); el modelo, el guion; Telegram, `telegram`. */
function simular({ github = [], guion = [], telegram = 200 }: { github?: (number | "red")[]; guion?: Paso[]; telegram?: number } = {}) {
  const disparos: Disparo[] = [];
  const textos: { chat: number; texto: string }[] = [];
  const peticiones: Record<string, unknown>[] = [];
  const lineas: string[] = [];
  for (const metodo of ["log", "error"] as const) vi.spyOn(console, metodo).mockImplementation((l: string) => void lineas.push(l));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    const cuerpo = JSON.parse(String(init?.body));
    if (url === URL_DESPACHO_PDF) {
      disparos.push(cuerpo);
      const r = github.shift() ?? 204;
      if (r === "red") throw new TypeError("sin red");
      return new Response(null, { status: r });
    }
    if (url === URL_OPENAI) {
      peticiones.push(cuerpo);
      return Response.json(cuerpoDelProveedor("openai", guion[peticiones.length - 1] ?? { texto: "GRACIAS" }));
    }
    if (!url.startsWith("https://api.telegram.org/")) throw new Error("dirección sin simular");
    if (url.endsWith("/sendMessage")) textos.push({ chat: cuerpo.chat_id, texto: cuerpo.text });
    return Response.json({ ok: telegram === 200 }, { status: telegram });
  });
  return { disparos, textos, peticiones, lineas };
}

const PEDIDO: Resultado = {
  periodo_resuelto: { desde: "2026-11-18", hasta: "2026-11-18", etiqueta: "miércoles 18 de noviembre de 2026" },
  productos: [{ producto_id: 12, producto: "Gallo" }, { producto_id: 34, producto: "Corona" }],
  categoria_ids: [], categorias: [],
};
let siguiente = 1;
async function pedir(opciones: { chatId?: number; pedido?: Resultado; entorno?: Env; ahora?: Date; mensaje?: number } = {}) {
  const chatId = opciones.chatId ?? DUENO;
  return pedirPdf(opciones.entorno ?? entorno, {
    chatId, chat: await hashChat(chatId, SECRETO), id: String(siguiente), mensaje: opciones.mensaje ?? siguiente++, pedido: opciones.pedido ?? PEDIDO,
    ahora: opciones.ahora ?? AHORA, plazo: { vence: Date.now() + 29_000 }, esperar: async () => undefined,
  });
}
const CONFIRMACION = "Listo, le preparo el PDF de Gallo y Corona de ayer. Le llega en uno o dos minutos.";
/** Como si el PDF ya hubiera llegado o hubieran pasado los 5 minutos. */
const liberar = async (chatId = DUENO) => filasGlobales("UPDATE pdf SET en = 0 WHERE chat = ?", await hashChat(chatId, SECRETO));

// ------------------------------------------------------------------ el disparo

describe("el disparo (T8)", () => {
  test("CA-3: GitHub solo recibe ids, fechas, la hora, la referencia y la firma, y la firma es válida", async () => {
    const red = simular();
    expect(await pedir()).toEqual({ texto: CONFIRMACION, funcion: "pedir_pdf" });
    expect(red.disparos).toHaveLength(1);
    const { ref, inputs } = red.disparos[0]!;
    expect(ref).toBe("main");
    const { firma, ...entradas } = inputs;
    expect(entradas).toEqual({
      productos: "12,34", categorias: "", desde: "2026-11-18", hasta: "2026-11-18",
      emitido: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/), destino_ref: await referencia(FIRMA_SECRETO, DUENO),
      pedido_id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
    });
    expect(firma).toBe(await firmar(FIRMA_SECRETO, entradas as Entradas));
    const visible = JSON.stringify(red.disparos) + red.lineas.join() + (await clavesKv()).join();
    for (const secreto of ["Gallo", "Corona", String(DUENO), FIRMA_SECRETO, TOKEN_GITHUB]) expect(visible).not.toContain(secreto);
  });

  test("uno en preparación por chat: el segundo espera; otro chat sí puede", async () => {
    const red = simular();
    await pedir();
    expect((await pedir()).texto).toBe(TEXTOS.pdfEnCurso);
    expect((await pedir({ chatId: ADMIN })).texto).toBe(CONFIRMACION);
    expect(red.disparos).toHaveLength(2);
    await liberar();
    expect((await pedir()).texto).toBe(CONFIRMACION);
  });

  test("«en preparación» vence a los 5 minutos exactos; de lo pedido quedan los nombres y las fechas", async () => {
    simular();
    await pedir();
    expect(await filasGlobales("SELECT en, nombres, desde, hasta FROM pdf")).toEqual([
      { en: AHORA.getTime(), nombres: '["Gallo","Corona"]', desde: "2026-11-18", hasta: "2026-11-18" },
    ]);
    expect((await pedir({ ahora: new Date(AHORA.getTime() + 299_999) })).texto).toBe(TEXTOS.pdfEnCurso);
    expect((await pedir({ ahora: new Date(AHORA.getTime() + 300_000) })).texto).toBe(CONFIRMACION);
  });

  test("A2-04: pedidos simultáneos no pasan de ningún tope", async () => {
    const red = simular();
    const textos = async (pedidos: ReturnType<typeof pedir>[]) => (await Promise.all(pedidos)).map((r) => r.texto);
    // Dos del mismo chat: uno sale y el otro espera.
    expect((await textos([pedir(), pedir()])).sort()).toEqual([CONFIRMACION, TEXTOS.pdfEnCurso].sort());
    // Doce chats a la vez, con 9 plazas libres.
    const doce = await textos(Array.from({ length: 12 }, (_, i) => pedir({ chatId: 8000 + i })));
    expect(doce.filter((t) => t === CONFIRMACION)).toHaveLength(9);
    expect(doce.filter((t) => t === TEXTOS.pdfTopeTodos)).toHaveLength(3);
    expect(red.disparos).toHaveLength(10);
  });

  test("A4b-07: dos observadores con el último cupo, solo uno pasa", async () => {
    const global = estadoGlobal(env);
    const topes = { porChat: 3, entreTodos: 10, enCursoMs: 300_000 };
    const anotar = (id: string, chat: string, en = AHORA.getTime()) =>
      global.anotarPdf({ id, chat, dia: "2026-11-19", en, nombres: [], desde: "2026-11-18", hasta: "2026-11-18" }, topes);
    // El último del chat: ya pidió dos y ninguno sigue en preparación.
    await anotar("1", "a", 0);
    await anotar("2", "a", 1_000_000);
    expect((await Promise.all([anotar("3", "a", 2_000_000), anotar("4", "a", 9_000_000)])).sort()).toEqual(["chat", null].sort());
    // El último entre todos, dos chats a la vez: ya van 9.
    for (let i = 0; i < 6; i++) await anotar(`b${i}`, `b${i}`);
    expect((await Promise.all([anotar("x", "x"), anotar("y", "y")])).sort()).toEqual([null, "todos"].sort());
    expect(await filasGlobales("SELECT COUNT(*) AS n FROM pdf")).toEqual([{ n: 10 }]);
  });

  test("A4b-08: si GitHub rechaza el pedido, se suelta solo ese", async () => {
    simular();
    await pedir();
    await liberar();
    await pedir({ chatId: ADMIN });
    const antes = await filasGlobales("SELECT id, chat FROM pdf ORDER BY id");
    vi.restoreAllMocks();
    simular({ github: [500, 500] });
    expect((await pedir()).funcion).toBe("pdf_fallido");
    expect(await filasGlobales("SELECT id, chat FROM pdf ORDER BY id")).toEqual(antes);
    expect(antes).toHaveLength(2);
  });

  test("A4b-08: un mensaje retomado no suelta el pedido que sí salió la primera vez", async () => {
    const entregar = () => procesar(entorno, 777_001, { message_id: 1, chat: { id: DUENO, type: "private" }, text: "pasame el PDF" }, AHORA, { busquedaPrevia: false });
    const chat = await hashChat(DUENO, SECRETO);
    const primero = simular({ guion: [llamada({})] });
    await entregar();
    expect(primero.disparos).toHaveLength(1);
    // El Worker se cortó sin terminar el mensaje, y pasaron los 5 minutos.
    await liberar();
    await filasDelChat(chat, "UPDATE mensajes SET terminado = 0, en = 0");
    vi.restoreAllMocks();
    const segundo = simular({ guion: [llamada({})], github: [500, 500] });
    await entregar();
    expect(segundo.disparos).toHaveLength(2);
    expect(await filasGlobales("SELECT id FROM pdf")).toEqual([{ id: "777001" }]);
  });

  test.each(["red", 502, 504] as const)("A4b-09: sin la respuesta de GitHub (%s) no se repite, y el pedido sigue contando", async (falla) => {
    const red = simular({ github: [falla] });
    expect(await pedir()).toEqual({ texto: TEXTOS.pdfIncierto, funcion: "pdf_incierto" });
    expect(red.disparos).toHaveLength(1);
    expect(red.textos).toEqual([]);
    expect((await pedir()).texto).toBe(TEXTOS.pdfEnCurso);
    await liberar();
    expect((await pedir()).texto).toBe(CONFIRMACION);
  });

  test("CA-5: el cuarto del día recibe el tope y no dispara; al otro día puede", async () => {
    const red = simular();
    for (let i = 0; i < 3; i++) {
      expect((await pedir()).texto).toBe(CONFIRMACION);
      await liberar();
    }
    expect(await pedir()).toEqual({ texto: TEXTOS.pdfTopeChat, funcion: "pdf_tope_chat" });
    expect(red.disparos).toHaveLength(3);
    await pedir({ ahora: new Date("2026-11-20T00:01:00-06:00") });
    expect(red.disparos).toHaveLength(4);
  });

  test("10 al día entre todos", async () => {
    const red = simular();
    for (let i = 0; i < 10; i++) await pedir({ chatId: 7000 + i });
    expect((await pedir()).texto).toBe(TEXTOS.pdfTopeTodos);
    expect(red.disparos).toHaveLength(10);
  });

  test("un error de GitHub se reintenta una vez, firmado otra vez", async () => {
    const red = simular({ github: [500] });
    vi.useFakeTimers({ toFake: ["Date"], now: AHORA });
    try {
      const chat = await hashChat(DUENO, SECRETO);
      await pedirPdf(entorno, {
        chatId: DUENO, chat, id: "1", mensaje: 1, pedido: PEDIDO, ahora: AHORA, plazo: { vence: Date.now() + 29_000 },
        esperar: async () => void vi.setSystemTime(Date.now() + 2_000),
      });
    } finally {
      vi.useRealTimers();
    }
    expect(red.disparos.map((d) => d.inputs.emitido)).toEqual(["2026-11-19T18:00:00Z", "2026-11-19T18:00:02Z"]);
    // A5-13: los dos intentos son el mismo pedido.
    expect(red.disparos[0]!.inputs.pedido_id).toBe(red.disparos[1]!.inputs.pedido_id);
    for (const { inputs: { firma, ...entradas } } of red.disparos) expect(firma).toBe(await firmar(FIRMA_SECRETO, entradas as Entradas));
    expect(red.textos).toEqual([]);
  });

  test("si GitHub falla, Julio recibe el aviso, el chat lo sabe y el intento no cuenta", async () => {
    const red = simular({ github: [500, 503] });
    expect(await pedir()).toEqual({ texto: TEXTOS.pdfFalla, funcion: "pdf_fallido" });
    expect(red.disparos).toHaveLength(2);
    expect(red.textos).toEqual([{ chat: ADMIN, texto: AVISO_PDF }]);
    expect(await filasGlobales("SELECT id FROM pdf")).toEqual([]);
    expect((await pedir()).texto).toBe(CONFIRMACION);
  });

  test("si el aviso a Julio tampoco sale, no se promete", async () => {
    simular({ github: [500, 500], telegram: 500 });
    expect((await pedir()).texto).toBe(TEXTOS.pdfFallaSinAviso);
  });

  test.each([
    ["sin PDF_FIRMA_SECRETO", { ...entorno, PDF_FIRMA_SECRETO: undefined }, PEDIDO],
    ["con un secreto corto", { ...entorno, PDF_FIRMA_SECRETO: "corto" }, PEDIDO],
    ["sin GITHUB_DISPATCH_TOKEN", { ...entorno, GITHUB_DISPATCH_TOKEN: undefined }, PEDIDO],
    ["con una entrada que el flujo no acepta", entorno, { ...PEDIDO, productos: [{ producto_id: 0, producto: "x" }] }],
  ])("%s no se llama a GitHub y Julio se entera", async (_caso, conEntorno, pedido) => {
    const red = simular();
    expect((await pedir({ entorno: conEntorno as Env, pedido })).texto).toBe(TEXTOS.pdfFalla);
    expect(red.disparos).toEqual([]);
    expect(red.textos).toHaveLength(1);
  });

  test("sin tiempo para pedirlo, no se anota ni se dispara", async () => {
    const red = simular();
    await expect(pedirPdf(entorno, {
      chatId: DUENO, chat: await hashChat(DUENO, SECRETO), id: "1", mensaje: 1, pedido: PEDIDO, ahora: AHORA, plazo: { vence: Date.now() + 3_900 },
    })).rejects.toThrow("estado_tiempo");
    expect(red.disparos).toEqual([]);
    expect(await filasGlobales("SELECT id FROM pdf")).toEqual([]);
  });
});

// ------------------------------------------------------------------ de punta a punta

const llamada = (argumentos: Record<string, unknown>): Paso => ({
  llamadas: [{ nombre: "pedir_pdf", argumentos: { producto_ids: null, categorias: null, periodo: null, ...argumentos } }],
});

async function preguntar(texto: string, guion: Paso[], opciones: Parameters<typeof simular>[0] & { entorno?: Env } = {}) {
  const red = simular({ ...opciones, guion });
  await procesar(opciones.entorno ?? entorno, siguiente++, { message_id: 1, chat: { id: DUENO, type: "private" }, text: texto }, AHORA, { busquedaPrevia: false });
  return { ...red, respuesta: red.textos.filter((t) => t.chat === DUENO).map((t) => t.texto), registro: JSON.parse(red.lineas.at(-1)!) };
}

describe("de punta a punta, sin base", () => {
  test("«pasame el PDF»: el reporte de ayer de todo el negocio, con una sola petición al modelo", async () => {
    const r = await preguntar("pasame el PDF", [llamada({})]);
    expect(r.respuesta).toEqual(["Listo, le preparo el PDF de todo el negocio de ayer. Le llega en uno o dos minutos."]);
    expect(r.disparos[0]!.inputs).toMatchObject({ productos: "", categorias: "", desde: "2026-11-18", hasta: "2026-11-18" });
    expect(r.peticiones).toHaveLength(1);
    expect(r.registro).toMatchObject({ evento: "mensaje", funcion: "pedir_pdf" });
  });

  test("CA-12: varios días sin producto es el reporte general, sin preguntar de qué", async () => {
    const r = await preguntar("Dame un pdf con el reporte de la semana pasada", [llamada({ periodo: periodo("semana_pasada") })]);
    expect(r.respuesta).toEqual(["Listo, le preparo el reporte general de la semana pasada. Le llega en uno o dos minutos."]);
    expect(r.disparos[0]!.inputs).toMatchObject({ productos: "", categorias: "", desde: "2026-11-09", hasta: "2026-11-15" });
    // Uno ya pedido no se recuerda: «¿y ayer?» no pide otro.
    expect((await clavesKv()).some((k) => k.startsWith("ultima:"))).toBe(false);
  });

  test("CA-12: con «todo», el modelo no puede elegir productos ni categorías", async () => {
    const r = await preguntar("pdf de todos los productos de la semana pasada", [
      llamada({ categorias: ["Cervezas", "Cubetazos", "Gaseosas", "Licores"], periodo: periodo("semana_pasada") }),
    ]);
    expect(r.disparos[0]!.inputs).toMatchObject({ productos: "", categorias: "" });
  });

  /** Lo que dejaba la versión anterior al preguntar «¿de qué producto o categoría quiere el PDF?». */
  const dejarPendiente = async () => env.ESTADO.put(claveUltima(await hashChat(DUENO, SECRETO)), JSON.stringify({
    v: 2, en: AHORA.getTime(), consultas: [{ funcion: "pedir_pdf", parametros: { producto_ids: null, categorias: null, periodo: periodo("semana_pasada") } }],
  }));

  test.each(["Todos los productos", "todo"])("CA-13: «%s» resuelve el PDF pendiente con su período, sin el modelo", async (texto) => {
    await dejarPendiente();
    const r = await preguntar(texto, []);
    expect(r.respuesta).toEqual(["Listo, le preparo el reporte general de la semana pasada. Le llega en uno o dos minutos."]);
    expect(r.peticiones).toEqual([]);
    expect(r.disparos[0]!.inputs).toMatchObject({ productos: "", categorias: "", desde: "2026-11-09", hasta: "2026-11-15" });
    expect((await clavesKv()).some((k) => k.startsWith("ultima:"))).toBe(false);
  });

  test.each(["de cervezas", "cervezas", "de gallos", "las cervezas de ayer, por favor"])(
    "con un PDF pendiente, «%s» lleva las mismas pistas que si dijera PDF", (texto) => {
      const anteriores = [{ funcion: "pedir_pdf", parametros: { producto_ids: null, categorias: null, periodo: periodo("semana_pasada") } }];
      const previas = [{ funcion: "buscar_productos", parametros: { texto: "gallo" }, resultado: { productos: [] } }];
      const contexto = (t: string) => mensajeParaModelo(t, anteriores, previas).split("<mensaje_del_dueno>");
      expect(contexto(texto)[0]).toBe(contexto(`PDF ${texto}`)[0]);
      expect(contexto(texto)[0]).toContain("Use las categorías de ventas");
      expect(contexto(texto)[1]).toBe(`\n${texto}\n</mensaje_del_dueno>`); // lo que escribió el dueño no se toca
      expect(mensajeParaModelo(texto)).not.toContain("pedir_pdf"); // sin PDF pendiente, nada cambia
    });

  test.each(["¿cuántas cervezas hay?", "borrá las cervezas", "ventas de cerveza", "gracias", "pues eso"])(
    "con un PDF pendiente, «%s» no es un pedido de PDF", (texto) => expect(respondeDeQue(texto)).toBe(false));

  test("CA-13: una respuesta que no se entiende insiste una sola vez, y el pendiente sigue hasta entonces", async () => {
    await dejarPendiente();
    const turno = async (texto: string, guion: Paso[]) => {
      vi.restoreAllMocks();
      return preguntar(texto, guion);
    };
    expect((await turno("pues eso", [{ texto: "ACLARAR" }])).respuesta).toEqual([TEXTOS.pdfDeQue]);
    expect((await turno("lo de siempre", [{ texto: "¿De qué producto quiere el PDF?" }])).respuesta).toEqual([TEXTOS.pdfRepetir]);
    // Ya se olvidó: lo siguiente es una pregunta como cualquiera.
    expect((await turno("ajá", [{ texto: "ACLARAR" }])).respuesta).toEqual([TEXTOS.repetir]);

    await dejarPendiente();
    expect((await turno("pues eso", [{ texto: "SIN_DATO" }])).respuesta).toEqual([TEXTOS.pdfDeQue]);
    expect((await turno("todo", [])).disparos).toHaveLength(1);
  });

  test("A4b-11: si no se puede guardar que ya se insistió, se pide el pedido completo", async () => {
    await dejarPendiente();
    const sinEscribir = { ...entorno, ESTADO: { get: env.ESTADO.get.bind(env.ESTADO), put: async () => { throw new Error("kv"); } } } as unknown as Env;
    for (const texto of ["pues eso", "lo de siempre"]) {
      vi.restoreAllMocks();
      expect((await preguntar(texto, [{ texto: "ACLARAR" }], { entorno: sinEscribir })).respuesta).toEqual([TEXTOS.pdfRepetir]);
    }
  });

  /** Lo último que se consultó en el chat. */
  const dejarUltima = async (funcion: string, parametros: unknown) => env.ESTADO.put(claveUltima(await hashChat(DUENO, SECRETO)), JSON.stringify({
    v: 2, en: AHORA.getTime(), consultas: [{ funcion, parametros }],
  }));

  test("CA-15: «mándamelo en pdf» pide el PDF de la consulta anterior, sin el modelo", async () => {
    await dejarUltima("resumen", { periodo: periodo("semana_pasada") });
    const r = await preguntar("mándamelo en pdf", []);
    expect(r.respuesta).toEqual(["Listo, le preparo el reporte general de la semana pasada. Le llega en uno o dos minutos."]);
    expect(r.disparos[0]!.inputs).toMatchObject({ productos: "", categorias: "", desde: "2026-11-09", hasta: "2026-11-15" });
    expect(r.peticiones).toEqual([]);
    expect(await filasGlobales("SELECT * FROM cargos")).toEqual([]);
  });

  test("CA-15: sin consulta anterior pregunta la fecha, y la respuesta pide el PDF", async () => {
    const turno = async (texto: string, guion: Paso[] = []) => {
      vi.restoreAllMocks();
      return preguntar(texto, guion);
    };
    const pregunta = await turno("en pdf");
    expect(pregunta.respuesta).toEqual([TEXTOS.pdfDeQueFecha]);
    expect([...pregunta.peticiones, ...pregunta.disparos]).toEqual([]);
    const r = await turno("de ayer");
    expect(r.respuesta).toEqual(["Listo, le preparo el PDF de todo el negocio de ayer. Le llega en uno o dos minutos."]);
    expect([r.peticiones.length, r.disparos.length]).toEqual([0, 1]);

    // No se pregunta dos veces seguidas lo mismo.
    await liberar();
    expect((await turno("en pdf")).respuesta).toEqual([TEXTOS.pdfDeQueFecha]);
    expect((await turno("en pdf")).respuesta).toEqual([TEXTOS.pdfRepetir]);
    expect((await turno("en pdf")).respuesta).toEqual([TEXTOS.pdfDeQueFecha]);
    expect((await turno("pues eso", [{ texto: "ACLARAR" }])).respuesta).toEqual([TEXTOS.pdfRepetir]);
  });

  test("A4b-10: «¿Cuál es el estado de mi PDF?» no llega al modelo ni pide nada", async () => {
    const r = await preguntar("¿Cuál es el estado de mi PDF?", [llamada({})]);
    expect(r.respuesta).toEqual([TEXTOS.pdfNinguno]);
    expect([...r.peticiones, ...r.disparos]).toEqual([]);
  });

  test("CA-13: con un PDF pendiente, un «gracias» u otra pregunta siguen su camino", async () => {
    await dejarPendiente();
    expect((await preguntar("gracias", [{ texto: "GRACIAS" }])).respuesta).toEqual([TEXTOS.cortesia]);
  });

  test("CA-14: preguntar por el PDF en preparación da su estado, sin el modelo ni otro pedido", async () => {
    await preguntar("pdf de la semana pasada", [llamada({ periodo: periodo("semana_pasada") })]);
    for (const texto of ["En cuanto tiempo tienes el pdf", "ya está?", "no me ha llegado el pdf", "¿a qué hora llega el PDF?"]) {
      vi.restoreAllMocks();
      const r = await preguntar(texto, []);
      expect(r.respuesta, texto).toEqual([
        "Su PDF del reporte general de la semana pasada lo pedí a las 12:00 p. m. " +
        "Suele llegar en uno o dos minutos; si en 5 minutos no le llega, pídamelo de nuevo.",
      ]);
      expect([...r.peticiones, ...r.disparos]).toEqual([]);
      expect(r.registro).toMatchObject({ funcion: "pdf_estado" });
    }
  });

  test("CA-14: sin ninguno en preparación lo dice; «¿a qué hora llega el PDF?» es por el de cada mañana", async () => {
    for (const texto of ["en cuanto tiempo tienes el pdf", "ya está?", "no me ha llegado el pdf"]) {
      vi.restoreAllMocks();
      const r = await preguntar(texto, []);
      expect(r.respuesta, texto).toEqual([TEXTOS.pdfNinguno]);
      expect([...r.peticiones, ...r.disparos]).toEqual([]);
    }
    vi.restoreAllMocks();
    expect((await preguntar("¿a qué hora llega el PDF?", [{ texto: "AYUDA" }])).peticiones).toHaveLength(1);
  });

  test("dos pedir_pdf en el mismo mensaje disparan uno solo", async () => {
    const doble = { llamadas: [...llamada({}).llamadas!, ...llamada({ periodo: periodo("hoy") }).llamadas!] };
    expect((await preguntar("pdf de ayer y de hoy", [doble])).disparos).toHaveLength(1);
  });

  test("el modelo no puede prometer un PDF que no pidió, ni pedirlo si el dueño no dijo PDF", async () => {
    const r = await preguntar("mandame el pdf de gallos", [{ texto: "Con gusto, ya le preparo el PDF." }]);
    expect(r.respuesta).toEqual([TEXTOS.pdfRepetir]);
    vi.restoreAllMocks();
    const s = await preguntar("¿cómo nos fue ayer?", [llamada({}), { texto: "Ya le preparo el PDF." }]);
    expect(s.disparos).toEqual([]);
  });

  test("más de 92 días: el límite, sin disparar", async () => {
    const r = await preguntar("pdf de los últimos 120 días", [llamada({ periodo: periodo("ultimos_n_dias", { n: 120 }) })]);
    expect(r.respuesta).toEqual([TEXTOS.pdfMuyLargo]);
    expect(r.disparos).toEqual([]);
  });

  test("CA-6: el Excel sigue con la respuesta del plan, sin modelo", async () => {
    const r = await preguntar("mandame un Excel de las ventas", []);
    expect(r.respuesta).toEqual(["No tengo la capacidad de generar Excel con el plan mensual adquirido para este bot."]);
    expect([...r.peticiones, ...r.disparos]).toEqual([]);
  });
});

describe.skipIf(!CON_BASE)("de punta a punta, contra Postgres", () => {
  test("«PDF de gallos de ayer»: busca el producto y pide su PDF", async () => {
    const r = await preguntar("PDF de gallos de ayer", [
      { llamadas: [{ nombre: "buscar_productos", argumentos: { texto: "gallo" } }] },
      llamada({ producto_ids: [1], periodo: periodo("ayer") }),
    ]);
    expect(r.respuesta).toEqual(["Listo, le preparo el PDF de Gallo de ayer. Le llega en uno o dos minutos."]);
    expect(r.disparos[0]!.inputs).toMatchObject({ productos: "1", categorias: "", desde: "2026-11-18" });
  });

  test("«PDF de cervezas de la semana pasada»: los ids de la categoría", async () => {
    const r = await preguntar("PDF de cervezas de la semana pasada", [llamada({ categorias: ["Cervezas"], periodo: periodo("semana_pasada") })]);
    expect(r.respuesta).toEqual(["Listo, le preparo el PDF de Cervezas y Cubetazos de la semana pasada. Le llega en uno o dos minutos."]);
    expect(r.disparos[0]!.inputs.categorias).toMatch(/^[1-9]\d*,[1-9]\d*$/);
  });
});
