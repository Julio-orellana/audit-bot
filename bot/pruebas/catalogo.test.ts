/**
 * 004-b · Propuesta de apodos: reglas fijas (T4), propuesta y preguntas de prueba (T5), endpoint
 * interno (T6) y palabras no encontradas (T8). El catálogo es inventado y `fetch` está simulado.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { textoPalabra, textoPropuesta, TEXTOS_APODOS } from "../src/catalogo/aprobar";
import { atenderProponer, ADMIN_SIN_DATOS, textoSinPropuesta } from "../src/catalogo/interno";
import { anotarNoEncontrados, terminosNoEncontrados, terminosRepetidos } from "../src/catalogo/no_encontrados";
import { ESQUEMA, proponer, TOPE_MICRO, type Datos } from "../src/catalogo/proponer";
import { diceElApodo, estaEnElBanco, motivoDeRechazo, type Producto } from "../src/catalogo/validar";
import type { Env } from "../src/env";
import { estadoDelChat } from "../src/estado";
import { crearContexto } from "../src/herramientas";
import { hashChat } from "../src/registro";
import { gastoDelDia, sumarGasto } from "../src/topes";
import { ADMIN, DUENO, clavesKv, env, envCon, filasDelChat, interceptarRed, llamar, periodo, SECRETO, solicitud, update, type Paso } from "./utiles";

const CON_BASE = (env as unknown as { PRUEBAS_CON_BASE: string }).PRUEBAS_CON_BASE === "1";
const AHORA = new Date("2026-12-03T13:00:00Z");
const conAdmin = (extra: Partial<Env> = {}) => envCon("openai", { TELEGRAM_CHAT_IDS: `${DUENO}, ${ADMIN}`, ...extra });

const p = (id: number, nombre: string, categoria: string, resto: Partial<Producto> = {}): Producto =>
  ({ id, nombre, categoria, activo: true, base: null, factor: 1, ...resto });
const CATALOGO = [
  p(1, "Zarpazo", "Cervezas"), p(2, "Zarpazo litro", "Cervezas"), p(3, "Marinero", "Preparadas"),
  p(4, "Brumosa Light", "Cervezas"), p(5, "Trueno Azul", "Licores"),
];
const NUEVO = CATALOGO[4]!;

beforeEach(async () => {
  for (const clave of await clavesKv()) await env.ESTADO.delete(clave);
  await filasDelChat(await hashChat(ADMIN, SECRETO), "DELETE FROM propuestas");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("T4 · reglas fijas (R5)", () => {
  const motivo = (apodo: string, producto: Producto | null = NUEVO, aprobados = {}) => motivoDeRechazo(apodo, producto, CATALOGO, aprobados);

  test.each([
    ["litro", "generico"], ["light", "generico"], ["LIGHT", "generico"], ["la grande", "generico"], ["pequeños", "generico"],
    ["ofertas", "generico"], ["agua", "generico"], ["cajas", "generico"], ["litro 750", "generico"],
    ["marinero grande", "diccionario"], ["zarpazo grande", "producto"], ["zarpazo", "producto"], ["Brumosa", "producto"],
    ["az", "corto"], ["a 1", "corto"], ["¡!", "corto"], ["x".repeat(41), "largo"],
    ["Preparada", "categoria"], ["preparadas grandes", "categoria"], ["trueno azul", "producto"],
  ])("CA-4: \"%s\" no se propone (%s)", (apodo, esperado) => {
    expect(motivo(apodo)).toBe(esperado);
  });

  test("uno natural y propio sí pasa; si ya está aprobado para alguien, no", () => {
    expect(motivo("truenito")).toBeNull();
    expect(motivo("trueno")).toBeNull();
    expect(motivo("truenito", NUEVO, { truenitos: 2 })).toBe("diccionario");
    expect(motivo("trueno", null), "una palabra suelta que ya se encuentra por su nombre").toBe("producto");
  });

  test("diceElApodo mira palabras completas", () => {
    expect(diceElApodo("¿Cuántos TRUENITOS hay?", "truenito")).toBe(true);
    expect(diceElApodo("¿cuántos truenitosos hay?", "truenito")).toBe(false);
    expect(estaEnElBanco("truenito")).toBe(false);
  });
});

/** Lo que contesta el modelo de propuesta. */
const idea = (apodos: string[], preguntas = apodos.map((apodo) => ({ apodo, texto: `¿cuántos ${apodo} se vendieron ayer?` }))): Paso =>
  ({ texto: JSON.stringify({ apodos, preguntas }), uso: { entrada: 2_000, salida: 400 } });
/** El bot pide las ventas de estos productos. */
const ventas = (...ids: number[]): Paso => ({
  llamadas: [{ nombre: "ventas", argumentos: { producto_ids: ids, categorias: null, periodo: periodo("ayer"), orden: null, limite: null } }],
});

describe("T5 · propuesta (R4)", () => {
  const datos = (): Datos => ({
    catalogo: CATALOGO, aprobados: {}, terminos: ["truenito"], ahora: AHORA,
    contexto: crearContexto({ consulta: async () => [] } as never, AHORA),
  });

  test("salida estructurada, store: false, el modelo de la propuesta y solo datos del producto", async () => {
    const { peticiones } = interceptarRed([idea(["truenito"]), ventas(5)]);
    expect(await proponer(conAdmin(), NUEVO, datos())).toEqual([{ apodo: "truenito", advertencias: [] }]);
    const [propuesta, prueba] = peticiones.map((x) => x.cuerpo);
    expect(propuesta).toMatchObject({
      model: "gpt-6.1-terra", store: false,
      text: { format: { type: "json_schema", strict: true, schema: ESQUEMA } },
    });
    expect(JSON.parse(String(propuesta!.input))).toMatchObject({
      producto: { nombre: "Trueno Azul", categoria: "Licores", producto_base: null, factor: 1 }, palabras_no_encontradas: ["truenito"],
    });
    expect(prueba).toMatchObject({ model: "gpt-6-luna", store: false });
  });

  test("MODELO_PROPUESTA cambia el modelo", async () => {
    const { peticiones } = interceptarRed([idea([])]);
    expect(await proponer(conAdmin({ MODELO_PROPUESTA: "gpt-6.2-sol" }), NUEVO, datos())).toEqual({ motivo: "sin_apodos", pendiente: false });
    expect(peticiones[0]!.cuerpo.model).toBe("gpt-6.2-sol");
  });

  test("las reglas filtran lo que diga el modelo y quedan 5 como máximo", async () => {
    interceptarRed([idea(["litro", "marinero grande", "Truenito", "truenito", "truenazo", "truenin", "truenon", "truenote", "truenucho"], [])]);
    const apodos = await proponer(conAdmin(), NUEVO, datos());
    expect(Array.isArray(apodos) && apodos.map((a) => a.apodo)).toEqual(["truenito", "truenazo", "truenin", "truenon", "truenote"]);
    expect(Array.isArray(apodos) && apodos.every((a) => a.advertencias.includes("sin_probar"))).toBe(true);
  });

  test("si el bot llega a otro producto, a varios o a ninguno, el apodo lleva advertencia", async () => {
    interceptarRed([idea(["truenito", "truenazo", "truenin", "truenon"]), ventas(5), ventas(1), ventas(5, 1), { texto: "No encontré eso." }]);
    expect(await proponer(conAdmin(), NUEVO, datos())).toEqual([
      { apodo: "truenito", advertencias: [] }, ...["truenazo", "truenin", "truenon"].map((apodo) => ({ apodo, advertencias: ["prueba_fallida"] })),
    ]);
  });

  test("CA-10: el costo entra al gasto del día y no pasa del tope del producto", async () => {
    const antes = await gastoDelDia(env, AHORA);
    interceptarRed([idea(["truenito"]), ventas(5)]);
    await proponer(conAdmin(), NUEVO, datos());
    const costo = await gastoDelDia(env, AHORA) - antes;
    // 2,000 × US$1 + 400 × US$5 por millón, más 100 × 0.1 + 20 × 0.5 de la pregunta de prueba.
    expect(costo).toBeCloseTo(0.00402, 6);

    const { peticiones } = interceptarRed([idea(["truenito"])]);
    await proponer(conAdmin(), NUEVO, datos());
    const cuerpo = peticiones[0]!.cuerpo;
    const cota = new TextEncoder().encode(JSON.stringify(cuerpo)).length + Number(cuerpo.max_output_tokens) * 5;
    expect(cota).toBeLessThanOrEqual(TOPE_MICRO);
  });

  test("con la mitad del presupuesto del día gastada no se llama al modelo", async () => {
    const otroDia = new Date("2026-01-10T13:00:00Z");
    await sumarGasto(env, otroDia, 0.25);
    const { peticiones } = interceptarRed([idea(["truenito"])]);
    expect(await proponer(conAdmin(), NUEVO, { ...datos(), ahora: otroDia })).toEqual({ motivo: "presupuesto", pendiente: true });
    expect(peticiones).toHaveLength(0);
  });

  test.each<[string, Paso, boolean]>([
    ["un error del servidor del modelo, que queda pendiente (A5-12)", { http: 500 }, true],
    ["demasiadas peticiones, que queda pendiente (A5-12)", { http: 429 }, true],
    ["una clave que el modelo no acepta", { http: 401 }, false],
    ["texto que no es JSON", { texto: "Claro, aquí van" }, false],
    ["otra forma", { texto: '{"apodos":"truenito"}' }, false],
    ["un rechazo", { cuerpo: { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }], usage: { input_tokens: 9, output_tokens: 9 } } }, false],
  ])("%s: sin propuesta, sin lanzar", async (_caso, paso, pendiente) => {
    interceptarRed([paso]);
    expect(await proponer(conAdmin(), NUEVO, datos())).toEqual({ motivo: "falla", pendiente });
  });
});

describe("T8 · palabras no encontradas (R9, CA-9)", () => {
  const busqueda = (texto_buscado: string, resto: Record<string, unknown> = {}, ronda = 1) =>
    ({ ronda, nombre: "buscar_productos", argumentos: { texto: texto_buscado }, resultado: { texto_buscado, productos: [], ...resto }, duracionMs: 1 });

  test("solo términos sueltos que de verdad no dieron nada", () => {
    expect(terminosNoEncontrados([
      busqueda("Truenitó"), busqueda("truenito"), busqueda("con producto", { productos: [{}] }), busqueda("con frase", { sinonimos: [{}] }),
      busqueda("del servidor", {}, 0), busqueda("una frase larga del dueño"), busqueda("llame al 55501111"), busqueda("ab"),
    ])).toEqual(["truenito"]);
  });

  test("se cuenta por pregunta y con 2 entra a la propuesta", async () => {
    await anotarNoEncontrados(env, ["truenito", "rayito"], AHORA);
    expect(await terminosRepetidos(env)).toEqual([]);
    await anotarNoEncontrados(env, ["truenito"], AHORA);
    expect(await terminosRepetidos(env)).toEqual(["truenito"]);
    expect(await env.ESTADO.get("no_encontrado:truenito", "json")).toEqual({ veces: 2, ultima: "2026-12-03" });
  });

  test.skipIf(!CON_BASE)("de punta a punta: queda el término, sin el mensaje ni el chat", async () => {
    const { enviados } = interceptarRed([{ llamadas: [{ nombre: "buscar_productos", argumentos: { texto: "Zumbador" } }] }, { texto: "No encontré ese producto." }]);
    await llamar(solicitud(update({ texto: "dígame cuántos zumbador le vendimos a don Beto" })), envCon("openai"));
    expect(enviados).toHaveLength(1);
    const claves = (await clavesKv()).filter((k) => k.startsWith("no_encontrado:"));
    expect(claves).toEqual(["no_encontrado:zumbador"]);
    expect(Object.keys(JSON.parse((await env.ESTADO.get(claves[0]!))!)).sort()).toEqual(["ultima", "veces"]);
  });
});

describe("T6 · POST /interno/proponer", () => {
  const pedir = (cuerpo: unknown, secreto: string | null, entorno = conAdmin()) => {
    const req = solicitud(cuerpo, { ruta: "/interno/proponer", secreto: null });
    if (secreto !== null) req.headers.set("X-Interno-Secreto", secreto);
    return llamar(req, entorno);
  };
  const propuestas = async () => estadoDelChat(env, await hashChat(ADMIN, SECRETO)).propuestas();

  test.each([null, "", "otro", "secreto-de-prueba"])("con el secreto %j contesta 401 y no hace nada", async (secreto) => {
    const { espia } = interceptarRed();
    expect((await pedir({ ids: [1] }, secreto)).status).toBe(401);
    expect((await pedir({ ids: [1] }, "", conAdmin({ INTERNO_SECRETO: "" }))).status).toBe(401);
    expect(espia).not.toHaveBeenCalled();
  });

  test.each([undefined, null, [], {}, { ids: "1" }, { ids: [0] }, { ids: [1.5] }, { ids: ["1"] }, { ids: [1], nombre: "x" }])("solo acepta ids: %j → 400", async (cuerpo) => {
    const { espia } = interceptarRed();
    expect((await atenderProponer(conAdmin(), cuerpo, AHORA)).status).toBe(400);
    expect(espia).not.toHaveBeenCalled();
  });

  test("si el chat de administrador no recibe datos del negocio, no se propone nada", async () => {
    const { enviados, peticiones } = interceptarRed();
    expect((await pedir({ ids: [1] }, "interno-de-prueba", envCon("openai"))).status).toBe(200);
    expect(enviados.map((e) => [e.chat_id, e.text])).toEqual([[ADMIN, ADMIN_SIN_DATOS]]);
    expect([peticiones.length, await propuestas()]).toEqual([0, []]);
  });

  test.skipIf(!CON_BASE)("guarda la propuesta como pendiente, se la manda solo a Julio y no la repite", async () => {
    const registro = [vi.spyOn(console, "log"), vi.spyOn(console, "error")].map((e) => e.mockImplementation(() => undefined));
    const { enviados } = interceptarRed([idea(["michelín"]), ventas(4)]);
    const respuesta = await pedir({ ids: [4, 999] }, "interno-de-prueba");
    expect([respuesta.status, await respuesta.json()]).toEqual([200, { faltan: [], pendientes: [] }]);
    expect(enviados.map((e) => e.chat_id)).toEqual([ADMIN]);
    expect(enviados[0]!.text).toBe(`Producto nuevo: "Michelada" (Preparadas)\nApodos propuestos:\n• michelin\n\n${TEXTOS_APODOS.ayuda}`);
    const [guardada] = await propuestas();
    expect(guardada!.codigo).toMatch(/^[0-9a-f]{32}$/);
    expect(guardada).toMatchObject({ abierta: true, producto: { id: 4 }, apodos: [{ apodo: "michelin", advertencias: [] }] });
    expect(await env.ESTADO.get("sinonimos:aprobados"), "nada se aprueba solo").toBeNull();
    // El registro no lleva nombres ni apodos.
    expect(JSON.stringify(registro.map((e) => e.mock.calls))).not.toMatch(/michel/i);

    await pedir({ ids: [4] }, "interno-de-prueba");
    expect([enviados.length, (await propuestas()).length]).toEqual([1, 1]);
  });

  test("sin productos nuevos ni palabras repetidas no escribe, no gasta ni abre la base", async () => {
    await anotarNoEncontrados(env, ["zumbador"], AHORA); // solo una vez
    const { espia } = interceptarRed();
    const gasto = await gastoDelDia(env, new Date());
    for (const entorno of [conAdmin({ HYPERDRIVE: undefined as never }), envCon("openai")]) {
      const respuesta = await pedir({ ids: [] }, "interno-de-prueba", entorno);
      expect([respuesta.status, await respuesta.json()]).toEqual([200, { faltan: [], pendientes: [] }]);
    }
    expect(espia).not.toHaveBeenCalled();
    expect([await gastoDelDia(env, new Date()), await propuestas()]).toEqual([gasto, []]);
  });

  test("si falla, contesta 503 con los ids que no quedaron entregados", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const respuesta = await atenderProponer(conAdmin({ HYPERDRIVE: undefined as never }), { ids: [4, 1] }, AHORA);
    expect([respuesta.status, await respuesta.json()]).toEqual([503, { faltan: [4, 1], pendientes: [] }]);
  });

  test.skipIf(!CON_BASE)("un día sin productos nuevos: las palabras con 2 se proponen sin llamar al modelo, y una sola vez", async () => {
    const { enviados, peticiones } = interceptarRed();
    for (const _ of [1, 2]) {
      // La vuelven a buscar mientras la propuesta sigue pendiente: no se repite.
      for (const __ of [1, 2]) await anotarNoEncontrados(env, ["zumbador"], AHORA);
      await pedir({ ids: [] }, "interno-de-prueba");
    }
    expect(enviados.map((e) => [e.chat_id, e.text])).toEqual([[ADMIN, textoPalabra("zumbador")]]);
    expect([peticiones.length, (await propuestas()).length]).toEqual([0, 1]);
  });

  test.skipIf(!CON_BASE)("las palabras repetidas que nadie se llevó van en un mensaje aparte y se cuentan de nuevo", async () => {
    for (const _ of [1, 2]) await anotarNoEncontrados(env, ["zumbador", "gallo"], AHORA);
    const { enviados } = interceptarRed([{ http: 500 }]);
    await pedir({ ids: [4] }, "interno-de-prueba");
    expect(enviados.map((e) => e.text)).toEqual([
      textoSinPropuesta([{ nombre: "Michelada", motivo: "falla", pendiente: true }]), textoPalabra("zumbador"),
    ]);
    expect(await propuestas()).toMatchObject([{ producto: null, apodos: [{ apodo: "zumbador" }] }]);
    expect(await terminosRepetidos(env)).toEqual(["gallo"]);
  });

  test("los textos llevan comillas rectas y tratan de usted", () => {
    const textos = [
      ADMIN_SIN_DATOS, textoPalabra("x"),
      textoPropuesta(NUEVO, [{ apodo: "truenito", advertencias: ["prueba_fallida", "sin_probar", "en_banco"] }]),
      textoSinPropuesta((["presupuesto", "falla", "sin_apodos"] as const).flatMap((motivo) => [true, false].map((pendiente) => ({ nombre: "Trueno", motivo, pendiente })))),
    ];
    for (const texto of textos) expect(texto).not.toMatch(/[«»]/);
  });
});
