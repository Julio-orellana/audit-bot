/**
 * Una pregunta completa (003 plan §2): webhook → modelo simulado → herramientas →
 * guarda de cifras → respuesta, con el seguimiento, el gasto y los registros.
 *
 * El proveedor del modelo siempre está simulado (pruebas/utiles.ts). Las pruebas que
 * ejecutan herramientas van contra el Postgres de prueba como `reportes_lector`, con los
 * casos de referencia de 001 §6 (ver base.test.ts): en la CI son obligatorias.
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { guardarAclaracion, type Opcion } from "../src/aclaracion";
import type { Env } from "../src/env";
import { estadoDelChat } from "../src/estado";
import { procesar } from "../src/index";
import { hashChat } from "../src/registro";
import { claveUltima, consultasParaRecordar, guardarUltima, leerUltima, TTL_ULTIMA_S } from "../src/seguimiento";
import { NOTA_GANANCIA_DE_LO_ANTERIOR, PREVIA_HECHA, TEXTOS } from "../src/textos";
import { gastoDelDia, gastoDelDiaMicro } from "../src/topes";
import {
  DUENO, PROVEEDORES, SECRETO, TOKEN, URL_OPENAI, env, envCon, interceptarRed, llamar, periodo, solicitud, update,
  type Paso, type Peticion,
  aclaracionGuardada,
} from "./utiles";

const CON_BASE = (env as unknown as { PRUEBAS_CON_BASE: string }).PRUEBAS_CON_BASE === "1";

// Jueves 19/11/2026 a las 12:00 en Guatemala: «ayer» es el día D de los casos de referencia.
const AHORA = new Date("2026-11-19T12:00:00-06:00");

const BUSCAR_GALLO = { nombre: "buscar_productos", argumentos: { texto: "gallos" } };
const VENTAS_GALLO = {
  nombre: "ventas",
  argumentos: { producto_ids: [1], categorias: null, periodo: periodo("ayer"), orden: null, limite: null },
};
const VENTAS_CERVEZAS = {
  nombre: "ventas",
  argumentos: { producto_ids: null, categorias: ["Cervezas", "Cubetazos"], periodo: periodo("ayer"), orden: null, limite: null },
};
const RESUMEN_AYER = { nombre: "resumen", argumentos: { periodo: periodo("ayer") } };
const EXISTENCIAS_GALLO = { nombre: "existencias", argumentos: { producto_ids: [1], categorias: null, orden: null, limite: null } };

const RESPUESTA_VENTAS =
  "El miércoles 18 de noviembre de 2026 se vendieron 22 Gallos (Q500): 10 sueltos (Q200) y 2 cubetazos, " +
  "que equivalen a 12 (Q300). Datos hasta las 11:48 p. m.";

// Las dos opciones de «¿cuántos gallos?»: sin período, el servidor usa ayer (son las 12:00).
const OPCION_VENTAS: Opcion = { herramienta: "ventas", parametros: { ...VENTAS_GALLO.argumentos, periodo: null } };
const OPCION_EXISTENCIAS: Opcion = { herramienta: "existencias", parametros: EXISTENCIAS_GALLO.argumentos };
const OPCIONES = [OPCION_VENTAS, OPCION_EXISTENCIAS];
/** Lo que escribe el modelo; al dueño le llega la pregunta del servidor (`TEXTOS.aclararVendidoOQueda`, A2-16). */
const ACLARACION = "¿Cuántos Gallos se vendieron o cuántos quedan?";
const CON_BLOQUE = `${ACLARACION}\n<opciones>${JSON.stringify(OPCIONES)}</opciones>`;
/** Una llamada que falla sin tocar la base. Si es la única, el texto lo pone el servidor (A2-16). */
const MUY_LARGO = { nombre: "resumen", argumentos: { periodo: periodo("ultimos_n_dias", { n: 900 }) } };

const METODOS = ["log", "info", "warn", "error", "debug"] as const;

function capturarConsola() {
  const lineas: string[] = [];
  for (const metodo of METODOS) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
      lineas.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  return lineas;
}

let siguiente = 10_000;

/** Los registros sin la línea de «escribiendo…», que tiene sus pruebas en escribiendo.test.ts. */
const deLaPregunta = (lineas: readonly string[]) =>
  lineas.map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r.evento !== "escribiendo");

/** Una pregunta por `procesar`, con la hora fija en AHORA. */
async function preguntar(
  texto: string,
  guion: readonly Paso[],
  opciones: { entorno?: Env; ahora?: Date; limites?: Record<string, number>; chat?: number; busquedaPrevia?: boolean; respuestaDirecta?: boolean } = {},
) {
  const red = interceptarRed(guion);
  const lineas = capturarConsola();
  const chat = opciones.chat ?? DUENO;
  await procesar(
    opciones.entorno ?? env, siguiente++,
    { message_id: 1, chat: { id: chat, type: "private" }, text: texto },
    opciones.ahora ?? AHORA,
    // Estas pruebas siguen el camino en que el modelo busca el producto; la búsqueda
    // previa del servidor tiene las suyas (`busquedaPrevia: true`).
    // Y siguen el camino en que el modelo redacta; la respuesta directa también tiene las suyas.
    {
      ...(opciones.limites ? { limites: opciones.limites } : {}),
      busquedaPrevia: opciones.busquedaPrevia ?? false, respuestaDirecta: opciones.respuestaDirecta ?? false,
    },
  );
  const registros = deLaPregunta(lineas);
  return { ...red, lineas, registros, textos: red.enviados.map((e) => e.text) };
}

/** El mensaje de usuario que recibió el proveedor en una petición. */
function mensajeRecibido(peticion: Peticion): string {
  const cuerpo = peticion.cuerpo as { input?: { content?: unknown }[]; messages?: { content?: unknown }[] };
  return String((peticion.url === URL_OPENAI ? cuerpo.input : cuerpo.messages)![0]!.content);
}

function herramientasAbiertas(peticion: Peticion): boolean {
  const eleccion = peticion.cuerpo.tool_choice;
  return peticion.url === URL_OPENAI ? eleccion === "auto" : (eleccion as { type: string }).type === "auto";
}

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ------------------------------------------------------------------ sin base de datos

describe.each(PROVEEDORES)("sin herramientas · %s", (proveedor) => {
  const entorno = envCon(proveedor);

  test("pedido de escritura: la respuesta fija, letra por letra, y ninguna herramienta (CA-6)", async () => {
    for (const delModelo of [TEXTOS.soloConsulta, `${TEXTOS.soloConsulta}.`, "Solo puedo consultar. Para registrar algo, use Audit App."]) {
      const { textos, peticiones, registros } = await preguntar("anotá 2 chelas", [{ texto: delModelo }], { entorno });
      expect(textos).toEqual([TEXTOS.soloConsulta]);
      expect(peticiones).toHaveLength(1);
      expect(registros.filter((r) => r.evento === "herramienta")).toEqual([]);
      expect(registros.at(-1)).toMatchObject({ evento: "mensaje", funcion: "solo_consulta", rondas: 0, peticiones: 1 });
      vi.restoreAllMocks();
    }
  });

  test("las instrucciones llevan la fecha de Guatemala y el mensaje va marcado, con las pistas del diccionario", async () => {
    const { peticiones } = await preguntar("¿cuántas chelas hay?", [{ texto: "¿En bodega?" }], { entorno });
    const cuerpo = peticiones[0]!.cuerpo;
    const instrucciones = String(proveedor === "openai" ? cuerpo.instructions : cuerpo.system);
    expect(instrucciones).toContain("calculadas por el servidor: jueves 19 de noviembre de 2026, 12:00 p. m.");
    expect(instrucciones).toContain("CIFRAS: LA REGLA MÁS IMPORTANTE");
    const mensaje = mensajeRecibido(peticiones[0]!);
    expect(mensaje).toContain("<mensaje_del_dueno>\n¿cuántas chelas hay?\n</mensaje_del_dueno>");
    expect(mensaje).toContain('"chelas": categorías Cervezas');
    expect(mensaje).not.toContain("Consulta anterior");
  });

  test("sin ninguna herramienta, lo que redacte el modelo no se envía: se pide la pregunta completa (A2-16)", async () => {
    for (const delModelo of ["**¿Cuántos se vendieron o cuántos quedan?**", "Ayer se vendieron 40 cervezas.", "Las existencias están agotadas."]) {
      const { textos, registros } = await preguntar("¿cuántas cervezas?", [{ texto: delModelo }], { entorno });
      expect(textos, delModelo).toEqual([TEXTOS.repetir]);
      expect(registros.map((r) => [r.evento, r.funcion])).toEqual([["respuesta_sin_consulta", "sin_herramienta"], ["mensaje", "sin_herramienta"]]);
      vi.restoreAllMocks();
    }
  });

  test.each([
    ["SALUDO", "saludo", "saludo"], ["GRACIAS", "cortesia", "cortesia"], ["AYUDA", "ayuda", "ayuda"],
    ["NO_REGISTRADO", "noRegistrado", "no_registrado"], ["SIN_DATO", "sinDato", "sin_dato"],
    ["SOLO_DATOS", "soloDatos", "solo_datos"], ["ACLARAR", "repetir", "aclarar"],
  ] as const)("intención cerrada %s: el texto es del servidor (A2-16)", async (clave, deTextos, funcion) => {
    const { textos, registros } = await preguntar("hola", [{ texto: clave }], { entorno });
    expect(textos).toEqual([TEXTOS[deTextos]]);
    expect(registros.map((r) => [r.evento, r.funcion])).toEqual([["mensaje", funcion]]);
  });

  test.skipIf(!CON_BASE)("guarda: con datos consultados, una cifra que el dueño escribió en la pregunta pasa", async () => {
    const { textos, registros } = await preguntar("¿y los últimos 900 días?", [
      { llamadas: [MUY_LARGO, RESUMEN_AYER] }, { texto: "No puedo consultar los últimos 900 días: es demasiado tiempo." },
    ], { entorno });
    expect(textos).toEqual(["No puedo consultar los últimos 900 días: es demasiado tiempo."]);
    expect(registros.map((r) => r.evento)).not.toContain("cifra_sin_respaldo");
  });

  test("con una herramienta que solo dio error, lo que redacte el modelo no sale: el texto es del servidor (A2-16)", async () => {
    const { textos, registros } = await preguntar("¿y los últimos 900 días?", [
      { llamadas: [MUY_LARGO] }, { texto: "En los últimos 900 días se vendieron 40 cervezas." },
    ], { entorno });
    expect(textos).toEqual(["Son demasiados días para consultarlos de una vez. Pregunte por menos días."]);
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje", funcion: "resumen" });
  });

  test("el costo sale de usage × precios y se suma al gasto del día", async () => {
    const guion = [{ texto: "Con gusto.", uso: { entrada: 2_000, salida: 300 } }];
    const { registros } = await preguntar("hola", guion, { entorno });
    // 2000 × 0.10 + 300 × 0.50 = 350 millonésimas de USD.
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje", tokens_entrada: 2_000, tokens_salida: 300, costo_usd: 0.00035 });
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(350);
    vi.restoreAllMocks();
    await preguntar("gracias", guion, { entorno });
    expect(await gastoDelDia(env, AHORA)).toBeCloseTo(0.0007, 10);
  });

  test("CA-9 con el costo real: pasado el presupuesto no se llama más al modelo ese día, y al siguiente sí", async () => {
    const caro = envCon(proveedor, { PRESUPUESTO_DIARIO_USD: "0.01" });
    // 40 000 de entrada y 2 000 de salida = 5 000 millonésimas: caben dos preguntas en 10 000.
    const guion = [{ texto: "GRACIAS", uso: { entrada: 40_000, salida: 2_000 } }];
    const primera = await preguntar("hola", guion, { entorno: caro });
    vi.restoreAllMocks();
    const segunda = await preguntar("hola", guion, { entorno: caro });
    vi.restoreAllMocks();
    const tercera = await preguntar("hola", guion, { entorno: caro });
    vi.restoreAllMocks();
    expect([primera.textos, segunda.textos, tercera.textos]).toEqual([[TEXTOS.cortesia], [TEXTOS.cortesia], [TEXTOS.topeDia]]);
    expect(tercera.peticiones).toEqual([]);
    expect(tercera.acciones).toEqual([]);
    expect(tercera.registros.at(-1)).toMatchObject({ evento: "tope_gasto" });
    const manana = await preguntar("hola", guion, { entorno: caro, ahora: new Date(AHORA.getTime() + 86_400_000) });
    expect(manana.textos).toEqual([TEXTOS.cortesia]);
  });

  test.each([401, 500])("si el proveedor falla (HTTP %i): la respuesta fija y el código en el registro", async (http) => {
    const { textos, registros, peticiones } = await preguntar("¿cuánto se vendió ayer?", [{ http }], { entorno });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(peticiones).toHaveLength(1);
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "modelo_http", http, peticiones: 1 });
  });

  test("sin la clave del proveedor: la respuesta fija, sin ninguna petición", async () => {
    const sinClave = envCon(proveedor, proveedor === "openai" ? { OPENAI_API_KEY: "" } : { ANTHROPIC_API_KEY: "" });
    const { textos, registros, peticiones } = await preguntar("hola", [], { entorno: sinClave });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(peticiones).toEqual([]);
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "modelo_config" });
  });

  test("tiempo límite por petición: la respuesta fija de falla", async () => {
    const { textos, registros } = await preguntar("hola", [{ texto: "tarde", demoraMs: 3_000 }], {
      entorno, limites: { porLlamadaMs: 50, totalMs: 5_000 },
    });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "modelo_tiempo" });
  });

  test("presupuesto total (R3): si el proceso no termina a tiempo, la respuesta fija de falla", async () => {
    const inicio = Date.now();
    const { textos, registros } = await preguntar("hola", [{ texto: "tarde", demoraMs: 3_000 }], {
      entorno, limites: { porLlamadaMs: 2_000, totalMs: 100 },
    });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "tiempo_total" });
    expect(Date.now() - inicio).toBeLessThan(1_500);
  });

  test("aclaración: el bloque <opciones> no le llega al dueño y queda en KV solo como llamadas", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const { textos, registros, lineas } = await preguntar("¿cuántos gallos?", [{ texto: CON_BLOQUE }], { entorno });
    // La pregunta es la del servidor, no la que redactó el modelo (A2-16).
    expect(textos).toEqual([TEXTOS.aclararVendidoOQueda]);
    const guardado = (await aclaracionGuardada(chat))!;
    expect(JSON.parse(guardado)).toEqual({ en: AHORA.getTime(), opciones: OPCIONES });
    // Ni la pregunta del dueño ni el texto de la respuesta: solo herramienta y parámetros.
    for (const texto of ["gallo", "Gallo", "vendieron", "quedan", "¿"]) expect(guardado, texto).not.toContain(texto);
    expect(registros.map((r) => r.evento)).toEqual(["aclaracion_guardada", "mensaje"]);
    expect(lineas.join("\n")).not.toMatch(/gallo|vendieron|opciones>/i);
  });

  test.each([
    ["no es JSON", `${ACLARACION} <opciones>ventas o existencias</opciones>`],
    ["una sola opción", `${ACLARACION} <opciones>${JSON.stringify([OPCION_VENTAS])}</opciones>`],
    ["sin cerrar", `${ACLARACION} <opciones>${JSON.stringify(OPCIONES)}`],
    ["parámetros con texto", `${ACLARACION} <opciones>${JSON.stringify([OPCION_VENTAS, { herramienta: "existencias", parametros: { nota: "¿cuántos gallos quedan?" } }])}</opciones>`],
  ])("aclaración con un bloque inválido (%s): no se guarda nada y, sin consulta, se pide la pregunta completa", async (_caso, delModelo) => {
    const chat = await hashChat(DUENO, SECRETO);
    const { textos, registros } = await preguntar("¿cuántos gallos?", [{ texto: delModelo }], { entorno });
    expect(textos).toEqual([TEXTOS.repetir]);
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(registros.map((r) => r.evento)).toEqual(["aclaracion_invalida", "respuesta_sin_consulta", "mensaje"]);
  });

  test("aclaración: lo que redacte el modelo junto al bloque no llega al dueño, ni una cifra inventada", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    for (const delModelo of ["¿De los 40 Gallos, los vendidos o los que quedan?", "ACLARAR", ""]) {
      const conBloque = `${delModelo}\n<opciones>${JSON.stringify(OPCIONES)}</opciones>`;
      const { textos, registros } = await preguntar("¿cuántos gallos?", [{ texto: conBloque }], { entorno });
      expect(textos, delModelo).toEqual([TEXTOS.aclararVendidoOQueda]);
      // Lo que se guarda y lo que se le preguntó salen de las mismas opciones.
      expect(JSON.parse((await aclaracionGuardada(chat))!).opciones).toEqual(OPCIONES);
      expect(registros.map((r) => [r.evento, r.funcion])).toEqual([["aclaracion_guardada", "aclarar"], ["mensaje", "aclarar"]]);
      vi.restoreAllMocks();
      await estadoDelChat(env, chat).tomarAclaracion();
    }
  });

  test("aclaración: si el mensaje siguiente no coincide con una opción, se borra y va como pregunta nueva", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    const despues = new Date(AHORA.getTime() + 60_000);
    const otra = await preguntar("vendidos ayer", [{ texto: "ACLARAR" }], { entorno, ahora: despues });
    expect(otra.textos).toEqual([TEXTOS.repetir]);
    expect(mensajeRecibido(otra.peticiones[0]!)).toContain("<mensaje_del_dueno>\nvendidos ayer\n</mensaje_del_dueno>");
    expect(herramientasAbiertas(otra.peticiones[0]!)).toBe(true);
    expect(otra.registros.map((r) => r.evento)).toEqual(["mensaje"]);
    expect(await aclaracionGuardada(chat)).toBeNull();
    vi.restoreAllMocks();

    // Ya no hay aclaración: «vendidos» a secas también es una pregunta nueva.
    const tarde = await preguntar("vendidos", [{ texto: "ACLARAR" }], { entorno, ahora: new Date(despues.getTime() + 1_000) });
    expect(mensajeRecibido(tarde.peticiones[0]!)).toContain("<mensaje_del_dueno>\nvendidos\n</mensaje_del_dueno>");
    expect(tarde.registros.map((r) => r.evento)).toEqual(["mensaje"]);
  });

  test("aclaración: a los 10 minutos ya venció y «vendidos» va como pregunta nueva", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    const { peticiones, registros, textos } = await preguntar("vendidos", [{ texto: "ACLARAR" }], {
      entorno, ahora: new Date(AHORA.getTime() + 10 * 60_000),
    });
    expect(textos).toEqual([TEXTOS.repetir]);
    expect(mensajeRecibido(peticiones[0]!)).toContain("<mensaje_del_dueno>\nvendidos\n</mensaje_del_dueno>");
    expect(registros.map((r) => r.evento)).toEqual(["mensaje"]);
    expect(await aclaracionGuardada(chat)).toBeNull();
  });

  test("aclaración: la de un chat no vale para otro", async () => {
    await guardarAclaracion(env, await hashChat(DUENO, SECRETO), OPCIONES, AHORA);
    const { peticiones, registros } = await preguntar("vendidos", [{ texto: "ACLARAR" }], { entorno, chat: 5550002222 });
    expect(mensajeRecibido(peticiones[0]!)).toContain("<mensaje_del_dueno>\nvendidos\n</mensaje_del_dueno>");
    expect(registros.map((r) => r.evento)).toEqual(["mensaje"]);
  });

  test("la base no responde: respuesta fija, sin otra petición al modelo", async () => {
    const sinBase = { ...entorno, HYPERDRIVE: { connectionString: "postgres://nadie:nada@127.0.0.1:1/no_existe" } as Hyperdrive };
    const { textos, registros, peticiones } = await preguntar("¿cuánto se vendió ayer?", [{ llamadas: [RESUMEN_AYER] }, { texto: "no debería" }], { entorno: sinBase });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(peticiones).toHaveLength(1);
    expect(registros).toContainEqual(expect.objectContaining({ evento: "herramienta", funcion: "resumen", error_herramienta: "base_no_disponible" }));
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "herramienta", error_herramienta: "base_no_disponible", funcion: "resumen" });
    // Los tokens de la petición que sí se hizo se cobran igual.
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(20);
  });

  test.skipIf(!CON_BASE)("una respuesta de más de 4096 caracteres se parte y llega entera (CA-14)", async () => {
    const largo = Array.from({ length: 700 }, (_, i) => `palabra${"abcdefghij"[i % 10]}`).join(" ");
    expect(largo.length).toBeGreaterThan(4096);
    const { textos } = await preguntar("¿y los últimos 900 días?", [{ llamadas: [RESUMEN_AYER] }, { texto: largo }], { entorno });
    expect(textos.length).toBe(2);
    for (const trozo of textos) expect(trozo.length).toBeLessThanOrEqual(4096);
    expect(textos.join(" ")).toBe(largo);
  });
});

// ------------------------------------------------------------------ seguimiento (KV)

describe("seguimiento: ultima:<hash> (T12)", () => {
  const ejecucion = (ronda: number, nombre: string, argumentos: unknown, resultado: Record<string, unknown> = { ok: 1 }) =>
    ({ ronda, nombre, argumentos, resultado, duracionMs: 1 });

  test("se guarda solo la función y los parámetros de la última consulta con datos, con TTL de 15 minutos", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const espia = vi.spyOn(env.ESTADO, "put");
    await guardarUltima(env, chat, [
      ejecucion(1, "buscar_productos", { texto: "gallos se vendieron ayer por favor" }, { texto_buscado: "gallo", productos: [{ nombre: "Gallo" }] }),
      ejecucion(2, "ventas", VENTAS_GALLO.argumentos, { productos_base: [{ producto_base: "Gallo", base_importe: "500.00" }] }),
    ], AHORA);
    expect(espia).toHaveBeenCalledWith(claveUltima(chat), expect.any(String), { expirationTtl: TTL_ULTIMA_S });
    expect(TTL_ULTIMA_S).toBe(900);
    const guardado = await env.ESTADO.get(claveUltima(chat));
    expect(JSON.parse(guardado!)).toEqual({
      v: 2,
      en: AHORA.getTime(),
      consultas: [{ funcion: "ventas", parametros: VENTAS_GALLO.argumentos }],
    });
    // Ni el texto buscado ni nada de los resultados.
    for (const texto of ["gallo", "Gallo", "500", "por favor"]) expect(guardado).not.toContain(texto);
    expect(await leerUltima(env, chat, new Date(AHORA.getTime() + 60_000))).toEqual([{ funcion: "ventas", parametros: VENTAS_GALLO.argumentos }]);
  });

  test("a los 15 minutos ya no vale, aunque KV todavía tenga la clave", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarUltima(env, chat, [ejecucion(1, "resumen", { periodo: null })], AHORA);
    expect(await leerUltima(env, chat, new Date(AHORA.getTime() + 14 * 60_000 + 59_000))).toHaveLength(1);
    expect(await leerUltima(env, chat, new Date(AHORA.getTime() + 15 * 60_000))).toEqual([]);
    expect(await leerUltima(env, chat, new Date(AHORA.getTime() - 1))).toEqual([]);
  });

  test("cada chat tiene la suya", async () => {
    const [uno, otro] = await Promise.all([hashChat(DUENO, SECRETO), hashChat(5550002222, SECRETO)]);
    await guardarUltima(env, uno, [ejecucion(1, "resumen", { periodo: null })], AHORA);
    expect(await leerUltima(env, otro, AHORA)).toEqual([]);
  });

  test("qué se recuerda", () => {
    const resumen = (tipo: string) => ({ periodo: periodo(tipo) });
    const existencias = { producto_ids: [3], categorias: null, orden: null, limite: null };
    // Las consultas en paralelo de la última ronda con datos.
    expect(consultasParaRecordar([
      ejecucion(1, "resumen", resumen("ayer")), ejecucion(2, "resumen", resumen("hoy")), ejecucion(2, "existencias", existencias),
    ])).toEqual([{ funcion: "resumen", parametros: resumen("hoy") }, { funcion: "existencias", parametros: existencias }]);
    // Una consulta que falló no se recuerda; tampoco una función que no existe o con parámetros fuera del esquema.
    expect(consultasParaRecordar([ejecucion(1, "resumen", resumen("ayer"), { error: { codigo: "fecha_futura" } })])).toEqual([]);
    expect(consultasParaRecordar([ejecucion(1, "otra_funcion", resumen("ayer"))])).toEqual([]);
    expect(consultasParaRecordar([ejecucion(1, "resumen", { periodo: "ayer" })])).toEqual([]);
    // Solo búsqueda (pregunta de precio): los ids que encontró, nunca el texto, y solo si encontró algo (A2-03).
    expect(consultasParaRecordar([
      ejecucion(1, "buscar_productos", { texto: "¿A cómo está la Michelada, pues?" }, { texto_buscado: "michelada", productos: [{ producto_id: 7, nombre: "Michelada" }] }),
    ])).toEqual([{ funcion: "buscar_productos", parametros: { producto_ids: [7] } }]);
    expect(consultasParaRecordar([
      ejecucion(1, "buscar_productos", { texto: "una frase cualquiera del dueño" }, { texto_buscado: "una frase cualquiera del dueño", productos: [] }),
    ])).toEqual([]);
    expect(consultasParaRecordar([])).toEqual([]);
  });

  test("algo mal guardado cuenta como nada", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    for (const valor of ["no es json", "{}", '{"v":2,"en":"x","consultas":[]}', JSON.stringify({ v: 2, en: AHORA.getTime(), consultas: [{ funcion: "DROP TABLE", parametros: {} }, 5, null] })]) {
      await env.ESTADO.put(claveUltima(chat), valor);
      expect(await leerUltima(env, chat, AHORA)).toEqual([]);
    }
  });
});

// ------------------------------------------------------------------ contra Postgres

describe.skipIf(!CON_BASE).each(PROVEEDORES)("con herramientas contra Postgres · %s", (proveedor) => {
  const entorno = envCon(proveedor);

  test("guarda: una cifra respaldada pasa y se envía la respuesta del modelo", async () => {
    const { textos, registros, peticiones } = await preguntar("¿cuántos gallos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] }, { llamadas: [VENTAS_GALLO] }, { texto: RESPUESTA_VENTAS },
    ], { entorno });
    expect(textos).toEqual([RESPUESTA_VENTAS]);
    expect(peticiones).toHaveLength(3);
    expect(registros.map((r) => r.evento)).toEqual(["herramienta", "herramienta", "mensaje"]);
    expect(registros.at(-1)).toMatchObject({
      evento: "mensaje", funcion: "ventas", rondas: 2, peticiones: 3, tokens_entrada: 300, tokens_salida: 60, costo_usd: 0.00006,
    });
  });

  test("guarda: una cifra inventada se bloquea y sale la plantilla con las cifras de la base", async () => {
    const inventada = RESPUESTA_VENTAS.replace("22 Gallos", "23 Gallos");
    const { textos, registros, lineas } = await preguntar("¿cuántos gallos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] }, { llamadas: [VENTAS_GALLO] }, { texto: inventada },
    ], { entorno });
    expect(textos).toEqual([[
      "Ayer se vendieron 22 Gallo:",
      "• 10 normales",
      "• 12 en cubetazo (2 vendidos)",
    ].join("\n")]);
    expect(textos[0]).not.toContain("23");
    // Se registra el bloqueo, sin el texto: ni la respuesta, ni la cifra, ni los resultados.
    expect(registros).toContainEqual({ evento: "cifra_sin_respaldo", chat: await hashChat(DUENO, SECRETO), funcion: "ventas" });
    const todo = lineas.join("\n");
    for (const texto of ["Gallos", "sueltos", "23 ", "Q500", "Cubetazo", "noviembre"]) expect(todo).not.toContain(texto);
  });

  test("guarda: también bloquea una suma que el modelo hizo por su cuenta", async () => {
    // 575 + 120 no está en ningún resultado.
    const { textos, registros } = await preguntar("¿cómo nos fue ayer?", [
      { llamadas: [RESUMEN_AYER] }, { texto: "Ayer vendió Q575 y perdió Q120: en total movió Q695." },
    ], { entorno });
    expect(registros.map((r) => r.evento)).toContain("cifra_sin_respaldo");
    expect(textos[0]).toBe("Ayer vendió Q575 y ganó Q146 (antes de gastos fijos).\nCosto: Q309 | Pérdidas: Q120");
    expect(textos[0]).not.toContain("695");
  });

  test("el resumen de «ayer» redactado con las cifras de la base pasa la guarda", async () => {
    const respuesta = "El miércoles 18 de noviembre de 2026 vendió Q575 en 17 productos. Le costó Q309, se perdió Q120 " +
      "y la ganancia fue Q146 (no incluye sueldos, alquiler, luz ni otros gastos). Datos hasta las 11:48 p. m. del miércoles 18 de noviembre.";
    const { textos, peticiones } = await preguntar("¿cómo nos fue ayer?", [{ llamadas: [RESUMEN_AYER] }, { texto: respuesta }], { entorno });
    expect(textos).toEqual([respuesta]);
    // El modelo recibió la fecha ya escrita como se dice, para copiarla; la hora no, porque ayer ya cerró.
    expect(JSON.stringify(peticiones[1]!.cuerpo)).toContain('\\"periodo_corto\\":\\"ayer\\"');
    expect(JSON.stringify(peticiones[1]!.cuerpo)).not.toContain('\\"datos_hasta_texto\\"');
  });

  test("regla del proyecto: si el modelo redacta con comillas angulares, al dueño le llegan rectas", async () => {
    const respuesta = "El miércoles 18 de noviembre de 2026 «vendió» Q575 en 17 productos. Le costó Q309, se perdió Q120 " +
      "y la ganancia fue Q146 «antes de gastos fijos».";
    const { textos } = await preguntar("¿cómo nos fue ayer?", [{ llamadas: [RESUMEN_AYER] }, { texto: respuesta }], { entorno });
    expect(textos).toEqual([
      'El miércoles 18 de noviembre de 2026 "vendió" Q575 en 17 productos. Le costó Q309, se perdió Q120 ' +
      'y la ganancia fue Q146 "antes de gastos fijos".',
    ]);
  });

  test("las palabras prohibidas que vengan de la base no llegan al dueño", async () => {
    const { textos } = await preguntar("¿qué se perdió ayer?", [
      { llamadas: [{ nombre: "perdidas", argumentos: { periodo: periodo("ayer") } }] }, { texto: "Hubo mermas por Q999." },
    ], { entorno });
    expect(textos[0]).toBe('Ayer se perdieron Q120:\n• 6 Gallo | Q72 | faltó en el conteo\n• 4 Gallo | Q48 | "quebradas"');
    expect(textos[0]).not.toMatch(/merma|discrepancia|ajuste/i);
  });

  test("si el modelo no escribe nada, la plantilla con los resultados", async () => {
    const { textos, registros } = await preguntar("¿cuántos gallos hay?", [{ llamadas: [EXISTENCIAS_GALLO] }, { texto: "" }], { entorno });
    expect(textos[0]).toBe("Quedan 70 Gallo.");
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje", funcion: "existencias", codigo_error: "modelo_respuesta" });
  });

  test("llamadas en paralelo contra la misma conexión, y tope de 3 rondas", async () => {
    const { textos, peticiones, registros } = await preguntar("¿cuántos gallos hay y cuántos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] },
      { llamadas: [VENTAS_GALLO, EXISTENCIAS_GALLO] },
      { llamadas: [RESUMEN_AYER] },
      { texto: "Ayer se vendieron 22 Gallos y quedan 70." },
      { texto: "no debería llegar aquí" },
    ], { entorno });
    expect(textos).toEqual(["Ayer se vendieron 22 Gallos y quedan 70."]);
    expect(peticiones).toHaveLength(4);
    expect(registros.filter((r) => r.evento === "herramienta").map((r) => r.funcion)).toEqual(["buscar_productos", "ventas", "existencias", "resumen"]);
    expect(registros.at(-1)).toMatchObject({ rondas: 3, peticiones: 4 });
  });

  test("un error que se puede explicar no es una falla: lo explica el servidor (A2-16)", async () => {
    const futuro = { nombre: "resumen", argumentos: { periodo: periodo("dia", { desde: { dia: 25, mes: 12, anio: 2026 } }) } };
    const { textos, registros } = await preguntar("¿cuánto se vendió el 25 de diciembre?", [
      { llamadas: [futuro] }, { texto: "El 25 de diciembre no se vendió nada." },
    ], { entorno });
    expect(textos).toEqual(["Solo tengo datos hasta hoy."]);
    expect(registros).toContainEqual(expect.objectContaining({ evento: "herramienta", funcion: "resumen", error_herramienta: "fecha_futura" }));
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje" });
  });

  test("seguimiento: la consulta anterior llega al modelo como función y parámetros (CA-15)", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await preguntar("¿cuántos gallos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] }, { llamadas: [VENTAS_GALLO] }, { texto: RESPUESTA_VENTAS },
    ], { entorno });
    vi.restoreAllMocks();

    // En KV queda solo la función con sus parámetros: nada de la pregunta, la respuesta ni los resultados.
    const guardado = (await env.ESTADO.get(claveUltima(chat)))!;
    expect(JSON.parse(guardado).consultas).toEqual([{ funcion: "ventas", parametros: VENTAS_GALLO.argumentos }]);
    for (const texto of ["gallo", "Gallo", "vendieron", "500", "miércoles"]) expect(guardado).not.toContain(texto);

    // Cinco minutos después: «¿y antier?» lleva la consulta anterior como contexto.
    const antier = { ...VENTAS_GALLO, argumentos: { ...VENTAS_GALLO.argumentos, periodo: periodo("hace_n_dias", { n: 2 }) } };
    const despues = new Date(AHORA.getTime() + 5 * 60_000);
    const segunda = await preguntar("¿y antier?", [{ llamadas: [antier] }, { texto: "El martes 17 de noviembre de 2026 no hay ventas de Gallo." }], { entorno, ahora: despues });
    const mensaje = mensajeRecibido(segunda.peticiones[0]!);
    expect(mensaje).toContain("Consulta anterior de este chat (hace menos de 15 minutos):\n- ventas " + JSON.stringify(VENTAS_GALLO.argumentos));
    expect(mensaje).toContain('"antier": periodo {"tipo":"hace_n_dias","n":2}.');
    expect(mensaje).toContain("<mensaje_del_dueno>\n¿y antier?\n</mensaje_del_dueno>");
    expect(segunda.textos).toEqual(["El martes 17 de noviembre de 2026 no hay ventas de Gallo."]);
    // La nueva consulta reemplaza a la anterior.
    expect(JSON.parse((await env.ESTADO.get(claveUltima(chat)))!).consultas).toEqual([{ funcion: "ventas", parametros: antier.argumentos }]);
    vi.restoreAllMocks();

    // Otro chat no ve la consulta de este; y a los 15 minutos ya no se pasa.
    const otro = await preguntar("¿y ayer?", [{ texto: "¿Qué quiere consultar de ayer?" }], { entorno, ahora: despues, chat: 5550002222 });
    expect(mensajeRecibido(otro.peticiones[0]!)).not.toContain("Consulta anterior");
    vi.restoreAllMocks();
    const tarde = await preguntar("¿y ayer?", [{ texto: "¿Qué quiere consultar de ayer?" }], { entorno, ahora: new Date(despues.getTime() + 15 * 60_000) });
    expect(mensajeRecibido(tarde.peticiones[0]!)).not.toContain("Consulta anterior");
  });

  test("un saludo no borra la consulta anterior", async () => {
    await preguntar("¿cómo nos fue ayer?", [{ llamadas: [RESUMEN_AYER] }, { texto: "Vendió Q575." }], { entorno });
    vi.restoreAllMocks();
    await preguntar("gracias", [{ texto: "Con gusto." }], { entorno, ahora: new Date(AHORA.getTime() + 60_000) });
    vi.restoreAllMocks();
    const tercera = await preguntar("¿y antier?", [{ texto: "¿De qué?" }], { entorno, ahora: new Date(AHORA.getTime() + 120_000) });
    expect(mensajeRecibido(tercera.peticiones[0]!)).toContain("- resumen " + JSON.stringify(RESUMEN_AYER.argumentos));
  });

  test("aclaración que coincide: «vendidos» ejecuta la opción guardada sin pasarle el texto al modelo", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    // 1. El dueño pregunta algo ambiguo; el modelo busca el producto y pregunta, con el bloque.
    const primera = await preguntar("¿cuántos gallos?", [{ llamadas: [BUSCAR_GALLO] }, { texto: CON_BLOQUE }], { entorno });
    expect(primera.textos).toEqual([TEXTOS.aclararVendidoOQueda]);
    expect(primera.registros.map((r) => r.evento)).toEqual(["herramienta", "aclaracion_guardada", "mensaje"]);
    expect(JSON.parse((await aclaracionGuardada(chat))!).opciones).toEqual(OPCIONES);
    vi.restoreAllMocks();

    // 2. Un minuto después contesta «vendidos»: el servidor ejecuta `ventas` y el modelo solo redacta.
    const segunda = await preguntar("Vendidos.", [{ texto: RESPUESTA_VENTAS }, { texto: "no debería" }], {
      entorno, ahora: new Date(AHORA.getTime() + 60_000),
    });
    expect(segunda.textos).toEqual([RESPUESTA_VENTAS]);
    expect(segunda.peticiones).toHaveLength(1);
    expect(herramientasAbiertas(segunda.peticiones[0]!)).toBe(false);
    const mensaje = mensajeRecibido(segunda.peticiones[0]!);
    expect(mensaje).toContain("El dueño contestó la aclaración");
    expect(mensaje).toContain(`- ventas ${JSON.stringify(OPCION_VENTAS.parametros)}`);
    // Los resultados reales de la base, y nada de lo que escribió el dueño ni de la consulta anterior.
    for (const dato of ["Cubetazo gallo", "base_unidades", "500.00", "miércoles 18 de noviembre de 2026", '"periodo_corto":"ayer"']) {
      expect(mensaje, dato).toContain(dato);
    }
    expect(mensaje).not.toMatch(/vendidos|mensaje_del_dueno|Consulta anterior/i);
    expect(segunda.registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["aclaracion_elegida", "ventas"], ["herramienta", "ventas"], ["mensaje", "ventas"],
    ]);
    expect(segunda.registros.at(-1)).toMatchObject({ rondas: 1, peticiones: 1 });
    expect(segunda.lineas.join("\n")).not.toMatch(/vendidos|Gallos|Q500/i);
    // La aclaración se gastó y la consulta queda como «última», para un «¿y antier?».
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(JSON.parse((await env.ESTADO.get(claveUltima(chat)))!).consultas).toEqual([{ funcion: "ventas", parametros: OPCION_VENTAS.parametros }]);
  });

  test("un bloque de opciones junto a una respuesta con datos no la convierte en pregunta", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const { textos, registros } = await preguntar("¿cuántos gallos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] }, { llamadas: [VENTAS_GALLO] },
      { texto: `${RESPUESTA_VENTAS}\n<opciones>${JSON.stringify(OPCIONES)}</opciones>` },
    ], { entorno });
    expect(textos).toEqual([RESPUESTA_VENTAS]);
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(registros.map((r) => r.evento)).toEqual(["herramienta", "herramienta", "aclaracion_invalida", "mensaje"]);
  });

  test("aclaración: «los dos» ejecuta las dos opciones", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    const respuesta = "El miércoles 18 de noviembre de 2026 se vendieron 22 Gallos (Q500) y quedan 70. Datos hasta las 11:48 p. m.";
    const { textos, peticiones, registros } = await preguntar("los dos", [{ texto: respuesta }], { entorno, ahora: new Date(AHORA.getTime() + 30_000) });
    expect(textos).toEqual([respuesta]);
    expect(peticiones).toHaveLength(1);
    const mensaje = mensajeRecibido(peticiones[0]!);
    expect(mensaje).toContain("eligió estas consultas");
    expect(mensaje).toContain(`- ventas ${JSON.stringify(OPCION_VENTAS.parametros)}`);
    expect(mensaje).toContain(`- existencias ${JSON.stringify(OPCION_EXISTENCIAS.parametros)}`);
    expect(mensaje).toContain("ultimo_conteo_fecha");
    expect(registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["aclaracion_elegida", "las_dos"], ["herramienta", "ventas"], ["herramienta", "existencias"], ["mensaje", "existencias"],
    ]);
    expect(await aclaracionGuardada(chat)).toBeNull();
  });

  test("aclaración: «los que quedan» ejecuta existencias, y la guarda revisa igual la respuesta", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await guardarAclaracion(env, chat, OPCIONES, AHORA);
    const { textos, registros } = await preguntar("los que quedan", [{ texto: "Quedan 71 Gallos." }], { entorno });
    expect(textos[0]).toBe("Quedan 70 Gallo.");
    expect(registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["aclaracion_elegida", "existencias"], ["herramienta", "existencias"], ["cifra_sin_respaldo", "existencias"], ["mensaje", "existencias"],
    ]);
  });

  test("aclaración con categorías: se guardan con el nombre del catálogo; una que no existe no se guarda", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const porCategoria = (categorias: string[]) => `¿Las vendidas o las que quedan?\n<opciones>${JSON.stringify([
      { herramienta: "ventas", parametros: { ...OPCION_VENTAS.parametros, producto_ids: null, categorias } },
      { herramienta: "existencias", parametros: { ...OPCION_EXISTENCIAS.parametros, producto_ids: null, categorias } },
    ])}</opciones>`;
    const buena = await preguntar("¿cuántas chelas?", [{ texto: porCategoria(["cerveza"]) }], { entorno });
    expect(buena.textos).toEqual([TEXTOS.aclararVendidoOQueda]);
    expect(buena.registros.map((r) => r.evento)).toEqual(["aclaracion_guardada", "mensaje"]);
    const guardado = JSON.parse((await aclaracionGuardada(chat))!);
    expect(guardado.opciones.map((o: Opcion) => o.parametros.categorias)).toEqual([["Cervezas", "Cubetazos"], ["Cervezas"]]);
    vi.restoreAllMocks();
    await estadoDelChat(env, chat).tomarAclaracion();

    const mala = await preguntar("¿cuántas chelas?", [{ texto: porCategoria(["las chelas que pidió el dueño"]) }], { entorno });
    expect(mala.textos).toEqual([TEXTOS.repetir]);
    expect(mala.registros.map((r) => r.evento)).toEqual(["aclaracion_invalida", "respuesta_sin_consulta", "mensaje"]);
    expect(await aclaracionGuardada(chat)).toBeNull();
  });

  test("aclaración entre productos: «la lata» ejecuta la de Gallo lata; en KV solo ids y nombres del catálogo", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const opcion = (id: number) => ({
      herramienta: "existencias", parametros: { producto_ids: [id], categorias: null, orden: null, limite: null }, producto_id: id,
    });
    const pregunta = "¿Gallo o Gallo lata?";
    // 1. buscar_productos trae Gallo (1), Gallo lata (2) y Cubetazo gallo (3); el modelo pregunta cuál.
    const primera = await preguntar("¿cuántos gallos quedan?", [
      { llamadas: [BUSCAR_GALLO] }, { texto: `${pregunta}\n<opciones>${JSON.stringify([opcion(1), opcion(2)])}</opciones>` },
    ], { entorno });
    // La pregunta la escribe el servidor con los nombres del catálogo de las opciones (A2-16).
    expect(primera.textos).toEqual(['¿De cuál: Gallo o Gallo lata? Puede contestar con el nombre o "los dos".']);
    expect(primera.registros.map((r) => r.evento)).toEqual(["herramienta", "aclaracion_guardada", "mensaje"]);
    const crudo = (await aclaracionGuardada(chat))!;
    expect(JSON.parse(crudo).opciones).toEqual([{ ...opcion(1), nombre: "gallo" }, { ...opcion(2), nombre: "gallo lata" }]);
    expect(crudo).not.toMatch(/quedan|\?/);
    vi.restoreAllMocks();

    // 2. «la lata»: el servidor ejecuta existencias de Gallo lata y el modelo solo redacta.
    const respuesta = "Quedan 19 Gallo lata. Datos hasta las 11:48 p. m. del miércoles 18 de noviembre.";
    const segunda = await preguntar("la lata", [{ texto: respuesta }], { entorno, ahora: new Date(AHORA.getTime() + 60_000) });
    expect(segunda.textos).toEqual([respuesta]);
    expect(segunda.peticiones).toHaveLength(1);
    expect(herramientasAbiertas(segunda.peticiones[0]!)).toBe(false);
    const mensaje = mensajeRecibido(segunda.peticiones[0]!);
    expect(mensaje).toContain(`- existencias ${JSON.stringify(opcion(2).parametros)}`);
    expect(mensaje).not.toMatch(/la lata|mensaje_del_dueno/);
    expect(segunda.registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["aclaracion_elegida", "existencias"], ["herramienta", "existencias"], ["mensaje", "existencias"],
    ]);
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(JSON.stringify(await env.ESTADO.get(claveUltima(chat)))).not.toMatch(/la lata/);
  });

  test("aclaración entre productos con un producto_id que no salió en la conversación: no se guarda", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const opcion = (id: number) => ({
      herramienta: "existencias", parametros: { producto_ids: [id], categorias: null, orden: null, limite: null }, producto_id: id,
    });
    const bloque = `¿Gallo o Gallo lata?\n<opciones>${JSON.stringify([opcion(1), opcion(99)])}</opciones>`;
    const conBusqueda = await preguntar("¿cuántos gallos quedan?", [{ llamadas: [BUSCAR_GALLO] }, { texto: bloque }], { entorno });
    expect(conBusqueda.textos).toEqual(["¿Gallo o Gallo lata?"]);
    expect(conBusqueda.registros.map((r) => r.evento)).toEqual(["herramienta", "aclaracion_invalida", "mensaje"]);
    expect(await aclaracionGuardada(chat)).toBeNull();
    vi.restoreAllMocks();
    // Sin buscar_productos en esa conversación, ni siquiera los ids buenos valen.
    const sinBusqueda = await preguntar("¿cuántos gallos quedan?", [{ texto: bloque.replaceAll("99", "2") }], { entorno });
    expect(sinBusqueda.textos).toEqual([TEXTOS.repetir]);
    expect(sinBusqueda.registros.map((r) => r.evento)).toEqual(["aclaracion_invalida", "respuesta_sin_consulta", "mensaje"]);
    expect(await aclaracionGuardada(chat)).toBeNull();
  });

  test.each([
    ["15 s de una petición", { porLlamadaMs: 300, totalMs: 10_000 }, "modelo_tiempo"],
    ["25 s en total", { porLlamadaMs: 5_000, totalMs: 2_500 }, "tiempo_total"],
  ])("fuera de tiempo (%s) con resultados en mano: la plantilla con el período (R3)", async (_caso, limites, codigo) => {
    const chat = await hashChat(DUENO, SECRETO);
    const { textos, registros, lineas } = await preguntar("¿cómo nos fue ayer?", [
      { llamadas: [RESUMEN_AYER] }, { texto: "tarde", demoraMs: 8_000 },
    ], { entorno, limites });
    expect(textos).toEqual([[
      "Ayer vendió Q575 y ganó Q146 (antes de gastos fijos).",
      "Costo: Q309 | Pérdidas: Q120",
      "Esto es lo que alcancé a consultar; puede faltar información.",
    ].join("\n")]);
    expect(registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["herramienta", "resumen"], ["fuera_de_tiempo_plantilla", "resumen"], ["mensaje", "resumen"],
    ]);
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje", codigo_error: codigo, rondas: 1, peticiones: 2 });
    expect(lineas.join("\n")).not.toMatch(/Q575|Resumen|miércoles/);
    // Lo consultado queda como «última consulta», igual que en una respuesta normal.
    expect(JSON.parse((await env.ESTADO.get(claveUltima(chat)))!).consultas).toEqual([{ funcion: "resumen", parametros: RESUMEN_AYER.argumentos }]);
  });

  test("fuera de tiempo: con un período viejo y con una opción elegida también hay plantilla", async () => {
    const viejo = { nombre: "resumen", argumentos: { periodo: periodo("dia", { desde: { dia: 11, mes: 11, anio: null } }) } };
    const { textos } = await preguntar("¿cómo nos fue el 11?", [{ llamadas: [viejo] }, { texto: "tarde", demoraMs: 8_000 }], {
      entorno, limites: { porLlamadaMs: 300, totalMs: 10_000 },
    });
    expect(textos[0]).toMatch(/^No hay movimientos registrados el miércoles 11\./);
    expect(textos[0]!.endsWith(`\n${TEXTOS.fueraDeTiempo}`)).toBe(true);
    vi.restoreAllMocks();

    await guardarAclaracion(env, await hashChat(DUENO, SECRETO), OPCIONES, AHORA);
    const elegida = await preguntar("quedan", [{ texto: "tarde", demoraMs: 8_000 }], { entorno, limites: { porLlamadaMs: 300, totalMs: 10_000 } });
    expect(elegida.textos[0]).toMatch(/^Quedan 70 Gallo\./);
    expect(elegida.registros.map((r) => r.evento)).toEqual(["aclaracion_elegida", "herramienta", "fuera_de_tiempo_plantilla", "mensaje"]);
  });

  test("un día sin movimientos lo dice el servidor, aunque el modelo redacte ceros", async () => {
    const redactado = { texto: "Vendió Q0 y la ganancia fue Q0. Pérdidas: Q0." };
    const resumen = (p: unknown) => ({ llamadas: [{ nombre: "resumen", argumentos: { periodo: p } }] });
    for (const [pregunta, p, esperado] of [
      ["¿cómo nos fue el 11?", periodo("dia", { desde: { dia: 11, mes: 11, anio: null } }), /^No hay movimientos registrados el miércoles 11\.$/],
      ["¿cuánto se ganó hoy?", periodo("hoy"), /^Todavía no hay ventas de hoy registradas en Audit App\. Lo último llegó a las? \d{1,2}:\d\d [ap]\. m\./],
    ] as const) {
      for (const respuestaDirecta of [false, true]) {
        const { textos } = await preguntar(pregunta, [resumen(p), redactado], { entorno, respuestaDirecta });
        expect(textos).toEqual([expect.stringMatching(esperado)]);
        vi.restoreAllMocks();
      }
    }
  });

  test("fuera de tiempo con solo resultados de buscar_productos: la falla fija (R3)", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const { textos, registros } = await preguntar("¿cuántos gallos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] }, { texto: "tarde", demoraMs: 8_000 },
    ], { entorno, limites: { porLlamadaMs: 300, totalMs: 10_000 } });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(registros.map((r) => r.evento)).toEqual(["herramienta", "error"]);
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "modelo_tiempo", funcion: "buscar_productos" });
    // Como en cualquier falla fija, no queda como «última consulta».
    expect(await env.ESTADO.get(claveUltima(chat))).toBeNull();
  });

  test("fuera de tiempo con una búsqueda y además ventas: la plantilla de ventas, con el aviso al final (R3)", async () => {
    const { textos, registros } = await preguntar("¿cuántos gallos se vendieron ayer?", [
      { llamadas: [BUSCAR_GALLO] }, { llamadas: [VENTAS_GALLO] }, { texto: "tarde", demoraMs: 8_000 },
    ], { entorno, limites: { porLlamadaMs: 300, totalMs: 10_000 } });
    expect(textos[0]).toMatch(/^Ayer se vendieron 22 Gallo:/);
    expect(textos[0]).not.toContain("Encontré estos productos");
    expect(textos[0]!.endsWith(`\n${TEXTOS.fueraDeTiempo}`)).toBe(true);
    expect(registros.map((r) => r.evento)).toEqual(["herramienta", "herramienta", "fuera_de_tiempo_plantilla", "mensaje"]);
  });

  test("el ranking real dice el límite aplicado, y con él se respalda «los N más vendidos»", async () => {
    // Límite 8: ninguna fila ni total del día D vale 8 ni 9, así que solo lo respalda `limite`.
    const ranking = { nombre: "ventas", argumentos: { producto_ids: null, categorias: null, periodo: periodo("ayer"), orden: null, limite: 8 } };
    const bien = "Estos son los 8 más vendidos del miércoles 18 de noviembre de 2026: Cubetazo gallo, Gallo y Gallo lata.";
    const primera = await preguntar("¿qué se vendió más ayer?", [{ llamadas: [ranking] }, { texto: bien }], { entorno });
    expect(primera.textos).toEqual([bien]);
    vi.restoreAllMocks();
    const segunda = await preguntar("¿qué se vendió más ayer?", [{ llamadas: [ranking] }, { texto: bien.replace("los 8", "los 9") }], { entorno });
    expect(segunda.registros.map((r) => r.evento)).toContain("cifra_sin_respaldo");
    expect(segunda.textos[0]).toMatch(/^Lo más vendido ayer:/);
  });

  test("fuera de tiempo sin ningún resultado con datos: la falla fija de siempre", async () => {
    const futuro = { nombre: "resumen", argumentos: { periodo: periodo("dia", { desde: { dia: 25, mes: 12, anio: 2026 } }) } };
    const { textos, registros } = await preguntar("¿cuánto se vendió el 25 de diciembre?", [
      { llamadas: [futuro] }, { texto: "tarde", demoraMs: 8_000 },
    ], { entorno, limites: { porLlamadaMs: 300, totalMs: 10_000 } });
    expect(textos).toEqual([TEXTOS.falla]);
    expect(registros.map((r) => r.evento)).toEqual(["herramienta", "error"]);
    expect(registros.at(-1)).toMatchObject({ evento: "error", codigo_error: "modelo_tiempo" });
  });

  test("de punta a punta: webhook → modelo simulado → herramientas contra Postgres → respuesta en Telegram", async () => {
    // El webhook usa la hora real: se fija el reloj en AHORA para que «ayer» sea el día D.
    vi.useFakeTimers({ toFake: ["Date"], now: AHORA });
    const lineas = capturarConsola();
    // La pista dice «busque «gallo»»: el servidor ya buscó y el modelo va directo a ventas y existencias.
    const red = interceptarRed([
      { llamadas: [VENTAS_GALLO, EXISTENCIAS_GALLO], uso: { entrada: 4_500, salida: 130 } },
      { texto: `${RESPUESTA_VENTAS} En bodega quedan 70.`, uso: { entrada: 3_000, salida: 110 } },
    ]);
    const pregunta = "¿cuántos gallitos se vendieron anoche y cuántos quedan?";

    const respuesta = await llamar(solicitud(update({ texto: pregunta })), entorno);

    expect(respuesta.status).toBe(200);
    expect(red.desconocidas).toEqual([]);
    // Telegram: primero «escribiendo…», después un solo mensaje con la respuesta.
    expect(red.acciones).toEqual([{ chat_id: DUENO, action: "typing" }]);
    expect(red.enviados).toEqual([{
      url: `https://api.telegram.org/bot${TOKEN}/sendMessage`, chat_id: DUENO, text: `${RESPUESTA_VENTAS} En bodega quedan 70.`,
    }]);

    // El modelo: 2 peticiones; recibió la pregunta, las pistas, la búsqueda previa y los resultados reales de la base.
    expect(red.peticiones).toHaveLength(2);
    const primera = mensajeRecibido(red.peticiones[0]!);
    expect(primera).toContain(pregunta);
    expect(primera).toContain('"gallitos": busque "gallo".');
    expect(primera).toContain(PREVIA_HECHA + '\n- buscar_productos {"texto":"gallo"}\n  Resultado: {"texto_buscado":"gallo","productos":[{"producto_id":1,"nombre":"Gallo"');
    expect(primera).toContain('"nombre_coincide":"exacto"');
    const ultima = JSON.stringify(red.peticiones[1]!.cuerpo);
    for (const dato of ["Cubetazo gallo", "base_unidades", "500.00", "existencias", "2026-11-18T23:48:00-06:00", "miércoles 18 de noviembre de 2026"]) {
      expect(ultima, dato).toContain(dato);
    }

    // Registros: una línea por herramienta y la del mensaje, con tokens y costo; nada de texto.
    const registros = deLaPregunta(lineas);
    const chat = await hashChat(DUENO, SECRETO);
    expect(registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["herramienta", "buscar_productos"], ["herramienta", "ventas"], ["herramienta", "existencias"], ["mensaje", "existencias"],
    ]);
    // 7500 × 0.10 + 240 × 0.50 = 870 millonésimas de USD. La búsqueda previa no gasta una ronda del modelo.
    expect(registros.at(-1)).toEqual({
      evento: "mensaje", chat, funcion: "existencias", duracion_ms: 0,
      tokens_entrada: 7_500, tokens_salida: 240, costo_usd: 0.00087, rondas: 1, peticiones: 2,
      // Los tiempos por fase: uno por petición al modelo y uno por herramienta. Con el reloj fijo, cero.
      ms_admision: 0, ms_busqueda_previa: 0, ms_modelo: [0, 0], ms_herramientas: [0, 0, 0], ms_guarda: 0, ms_envio: 0,
    });
    const todo = lineas.join("\n");
    for (const prohibido of [
      pregunta, "gallitos", RESPUESTA_VENTAS, "Gallos", "Q500", "Cubetazo", "miércoles", "70.",
      TOKEN, SECRETO, String(DUENO), "clave-inventada", "api.openai.com", "api.anthropic.com",
    ]) {
      expect(todo, prohibido).not.toContain(prohibido);
    }

    // Estado: el gasto del día y la última consulta (las dos de la última ronda).
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(870);
    expect(JSON.parse((await env.ESTADO.get(claveUltima(chat)))!).consultas).toEqual([
      { funcion: "ventas", parametros: VENTAS_GALLO.argumentos },
      { funcion: "existencias", parametros: EXISTENCIAS_GALLO.argumentos },
    ]);
  });
});

// ------------------------------------------------------------------ respuesta armada por el servidor

describe.skipIf(!CON_BASE).each(PROVEEDORES)("respuesta directa, sin segunda petición al modelo · %s", (proveedor) => {
  const entorno = envCon(proveedor);
  const NO = { texto: "no debería llegar aquí" };
  const directa = (texto: string, guion: readonly Paso[], extra = {}) =>
    preguntar(texto, [...guion, NO], { entorno, busquedaPrevia: true, respuestaDirecta: true, ...extra });
  const llamada = (nombre: string, argumentos: Record<string, unknown>) => ({ llamadas: [{ nombre, argumentos }] });

  test.each([
    ["¿cuántos gallos se vendieron ayer?", VENTAS_GALLO, "Ayer se vendieron 22 Gallo:\n• 10 normales\n• 12 en cubetazo (2 vendidos)"],
    ["¿cuánto se vendió de gallo ayer?", VENTAS_GALLO, "Ayer se vendieron 22 Gallo por Q500:\n• 10 normales\n• 12 en cubetazo (2 vendidos)"],
    ["¿cuántos gallos quedan?", EXISTENCIAS_GALLO, "Quedan 70 Gallo."],
    ["¿cuánto ganamos con la gallo ayer?", VENTAS_GALLO,
      "Ayer, Gallo vendió Q500 y dejó Q236 de ganancia (antes de gastos fijos).\nNo resta las pérdidas de ese producto."],
    ["¿Cuánto se ha ganado por la venta de esas cervezas?", VENTAS_CERVEZAS,
      "Ayer, los cubetazos y las cervezas vendieron Q575 y dejaron Q266 de ganancia (antes de gastos fijos).\nNo resta las pérdidas de esos productos."],
    ["hola, ¿cómo nos fue ayer?", RESUMEN_AYER, "Ayer vendió Q575 y ganó Q146 (antes de gastos fijos).\nCosto: Q309 | Pérdidas: Q120"],
    ["mandame el reporte de ayer", RESUMEN_AYER,
      "Ayer vendió Q575 y ganó Q146 (antes de gastos fijos).\nCosto: Q309 | Pérdidas: Q120\nEl reporte en PDF llega cada mañana a las 6:47."],
    ["¿qué se perdió ayer?", { nombre: "perdidas", argumentos: { periodo: periodo("ayer") } },
      'Ayer se perdieron Q120:\n• 6 Gallo | Q72 | faltó en el conteo\n• 4 Gallo | Q48 | "quebradas"'],
    ["¿qué se vendió más ayer?", { nombre: "ventas", argumentos: { producto_ids: null, categorias: null, periodo: periodo("ayer"), orden: "mas", limite: null } },
      "Lo más vendido ayer:\n1. Cubetazo gallo: 2 | Q300\n2. Gallo: 10 | Q200\n3. Gallo lata: 5 | Q75"],
  ])("%s", async (pregunta, consulta, respuesta) => {
    const { textos, peticiones, registros } = await directa(pregunta, [{ llamadas: [consulta] }]);
    expect(textos).toEqual([respuesta]);
    expect(peticiones).toHaveLength(1);
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje", funcion: consulta.nombre, peticiones: 1 });
    // Una sola petición al modelo, y una línea de tiempo por cada herramienta.
    expect(registros.at(-1)!.ms_modelo).toHaveLength(1);
    expect(registros.at(-1)!.ms_herramientas).toHaveLength(registros.filter((r) => r.evento === "herramienta").length);
  });

  test("queda como última consulta, para un «¿y antier?», y ese también se contesta directo", async () => {
    await directa("¿cuántos gallos se vendieron ayer?", [{ llamadas: [VENTAS_GALLO] }]);
    vi.restoreAllMocks();
    const antier = { ...VENTAS_GALLO.argumentos, periodo: periodo("hace_n_dias", { n: 2 }) };
    const { textos, peticiones } = await directa("¿y antier?", [llamada("ventas", antier)], { ahora: new Date(AHORA.getTime() + 60_000) });
    expect(mensajeRecibido(peticiones[0]!)).toContain("Consulta anterior");
    expect(textos).toEqual(["El martes 17 no se vendió Gallo."]);
  });

  test("«¿cuánto se ganó con esas?» sigue la consulta anterior y se contesta directo (CA-15, uso real del 4/12)", async () => {
    await directa("¿cuántas cervezas se vendieron ayer?", [{ llamadas: [VENTAS_CERVEZAS] }]);
    vi.restoreAllMocks();
    const { textos, peticiones } = await directa("¿cuánto se ganó con esas?", [{ llamadas: [VENTAS_CERVEZAS] }], { ahora: new Date(AHORA.getTime() + 60_000) });
    const mensaje = mensajeRecibido(peticiones[0]!);
    expect(mensaje).toContain('- ventas {"producto_ids":null,"categorias":["Cubetazos","Cervezas"]');
    expect(mensaje).toContain(NOTA_GANANCIA_DE_LO_ANTERIOR);
    expect(mensaje).not.toContain("→ resumen");
    expect(textos[0]).toMatch(/^Ayer, .* dejaron Q266 de ganancia \(antes de gastos fijos\)\./);
  });

  test("la opción elegida en una aclaración se contesta sin llamar al modelo", async () => {
    await guardarAclaracion(env, await hashChat(DUENO, SECRETO), OPCIONES, AHORA);
    const { textos, peticiones } = await directa("los que quedan", []);
    expect(textos).toEqual(["Quedan 70 Gallo."]);
    expect(peticiones).toEqual([]);
  });

  test.each([
    ["dos preguntas", "¿cuántos gallos se vendieron ayer y cuántos quedan?", VENTAS_GALLO],
    ["una comparación", "¿vendimos más que la semana pasada?", RESUMEN_AYER],
    ["una comparación de existencias", "¿quedan más gallos que antes?", EXISTENCIAS_GALLO],
    ["una condición", "¿cuántos gallos se vendieron ayer sin los cubetazos?", VENTAS_GALLO],
    ["otro dato", "¿cuándo fue el último conteo de gallo?", EXISTENCIAS_GALLO],
    ["un promedio", "¿cuál es el promedio de gallos por día?", VENTAS_GALLO],
    ["la ganancia de lo anterior, con el resumen de todo", "¿cuánto se ganó con esas?", RESUMEN_AYER],
    ["la ganancia en una lista por ventas", "¿cuánta ganancia dejó lo más vendido ayer?", { nombre: "ventas", argumentos: { producto_ids: null, categorias: null, periodo: periodo("ayer"), orden: "mas", limite: null } }],
    ["un nombre que no es el consultado", "¿cuántas gallo negra se vendieron ayer?", VENTAS_GALLO],
    ["pérdidas de un producto", "¿cuántos gallos se quebraron ayer?", { nombre: "perdidas", argumentos: { periodo: periodo("ayer") } }],
    ["la consulta no es la que entiende el diccionario", "¿cuántos gallos quedan?", VENTAS_GALLO],
  ])("redacta el modelo: %s", async (_caso, pregunta, consulta) => {
    const { textos, peticiones } = await preguntar(pregunta, [{ llamadas: [consulta] }, { texto: "Eso es de Gallo." }], {
      entorno, busquedaPrevia: true, respuestaDirecta: true,
    });
    expect(textos).toEqual(["Eso es de Gallo."]);
    expect(peticiones).toHaveLength(2);
  });

  test("con dos consultas en la misma ronda redacta el modelo; con un error, el servidor", async () => {
    const varias = await preguntar("¿cuántos gallos?", [{ llamadas: [VENTAS_GALLO, EXISTENCIAS_GALLO] }, { texto: "De Gallo quedan 70." }], {
      entorno, respuestaDirecta: true,
    });
    expect(varias.textos).toEqual(["De Gallo quedan 70."]);
    vi.restoreAllMocks();
    const error = await preguntar("¿cómo nos fue?", [{ llamadas: [MUY_LARGO] }, { texto: "Son demasiados días." }], { entorno, respuestaDirecta: true });
    expect(error.textos).toEqual(["Son demasiados días para consultarlos de una vez. Pregunte por menos días."]);
  });
});

// ------------------------------------------------------------------ búsqueda previa del servidor

describe.skipIf(!CON_BASE).each(PROVEEDORES)("búsqueda previa del servidor contra Postgres · %s", (proveedor) => {
  const entorno = envCon(proveedor);
  const conPrevia = (texto: string, guion: readonly Paso[]) => preguntar(texto, guion, { entorno, busquedaPrevia: true });
  const BUSQUEDA = PREVIA_HECHA;

  test("la pista «busque «gallo»» se ejecuta antes del modelo y va en <contexto_del_servidor>, con nombre_coincide", async () => {
    const { peticiones, registros } = await conPrevia("¿cuántos gallitos quedan?", [{ llamadas: [EXISTENCIAS_GALLO] }, { texto: "Quedan 70 Gallos." }]);
    const mensaje = mensajeRecibido(peticiones[0]!);
    const contexto = mensaje.slice(mensaje.indexOf("<contexto_del_servidor>"), mensaje.indexOf("</contexto_del_servidor>"));
    expect(contexto).toContain(`${BUSQUEDA}\n- buscar_productos {"texto":"gallo"}`);
    const resultado = JSON.parse(contexto.slice(contexto.indexOf("Resultado: ") + 11).split("\n")[0]!);
    expect(resultado.productos.map((p: any) => [p.nombre, p.nombre_coincide])).toEqual([
      ["Gallo", "exacto"], ["Gallo lata", "parcial"], ["Cubetazo gallo", "parcial"],
    ]);
    // Una línea de registro por la búsqueda previa y otra por la del modelo; la ronda es solo la del modelo.
    expect(registros.map((r) => [r.evento, r.funcion])).toEqual([
      ["herramienta", "buscar_productos"], ["herramienta", "existencias"], ["mensaje", "existencias"],
    ]);
    expect(registros.at(-1)).toMatchObject({ rondas: 1, peticiones: 2 });
  });

  test("cuenta como resultado de herramienta para la guarda: un precio sale sin que el modelo llame a nada", async () => {
    const { textos, registros } = await conPrevia("¿a cómo está el gallo?", [{ texto: "El Gallo está a Q20." }]);
    expect(textos).toEqual(["El Gallo está a Q20."]);
    expect(registros.at(-1)).toMatchObject({ evento: "mensaje", funcion: "buscar_productos", rondas: 0, peticiones: 1 });
    // Y se recuerda para un seguimiento («¿y cuántos quedan?»).
    const chat = await hashChat(DUENO, SECRETO);
    expect(JSON.parse((await entorno.ESTADO.get(claveUltima(chat)))!).consultas).toEqual([
      { funcion: "buscar_productos", parametros: { producto_ids: [1, 2, 3] } },
    ]);
  });

  test("con solo la búsqueda previa, un precio inventado no pasa la guarda", async () => {
    const { textos, registros } = await conPrevia("¿a cómo está el gallo?", [{ texto: "El Gallo está a Q25." }]);
    expect(textos).toEqual([TEXTOS.repetir]);
    expect(registros.map((r) => r.evento)).toContain("respuesta_sin_consulta");
  });

  test("A2-16 sigue valiendo: un pedido de escritura no se contesta con texto del modelo aunque el servidor haya buscado", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await entorno.ESTADO.put(claveUltima(chat), JSON.stringify({ v: 2, en: AHORA.getTime(), consultas: [RESUMEN_AYER].map((c) => ({ funcion: c.nombre, parametros: c.argumentos })) }));
    for (const delModelo of ["Listo, anoté 2 gallos.", "Listo, ya quedó anotado."]) {
      const { textos, registros } = await conPrevia("anotá 2 gallos", [{ texto: delModelo }]);
      expect(textos, delModelo).toEqual([TEXTOS.repetir]);
      expect(registros.map((r) => r.evento), delModelo).toContain("respuesta_sin_consulta");
    }
    const { textos } = await conPrevia("anotá 2 gallos", [{ texto: "SOLO_CONSULTA" }]);
    expect(textos).toEqual([TEXTOS.soloConsulta]);
    // La consulta anterior del chat no se reemplaza con la búsqueda que hizo el servidor.
    expect(JSON.parse((await entorno.ESTADO.get(claveUltima(chat)))!).consultas).toEqual([
      { funcion: "resumen", parametros: RESUMEN_AYER.argumentos },
    ]);
  });

  test("lo que el diccionario no conoce, o lo ambiguo, no se busca antes: lo busca el modelo", async () => {
    for (const texto of ["¿cuántas Pilsener hay?", "¿cuántos cabros quedan?", "¿cuántas micheladas se vendieron?", "¿cuántas chelas quedan?"]) {
      const { peticiones, registros } = await conPrevia(texto, [{ texto: "SIN_DATO" }]);
      expect(mensajeRecibido(peticiones[0]!), texto).not.toContain(BUSQUEDA);
      expect(registros.filter((r) => r.evento === "herramienta"), texto).toEqual([]);
    }
  });

  test("una aclaración entre productos puede usar los ids de la búsqueda previa", async () => {
    const opcion = (id: number) => ({ herramienta: "existencias", parametros: { ...EXISTENCIAS_GALLO.argumentos, producto_ids: [id] }, producto_id: id });
    const bloque = `ACLARAR\n<opciones>${JSON.stringify([opcion(1), opcion(2)])}</opciones>`;
    const { textos, peticiones } = await conPrevia("¿cuántos gallos quedan?", [{ texto: bloque }]);
    expect(peticiones).toHaveLength(1);
    expect(textos).toEqual(['¿De cuál: Gallo o Gallo lata? Puede contestar con el nombre o "los dos".']);
  });
});
