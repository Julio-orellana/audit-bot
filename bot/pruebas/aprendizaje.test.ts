/**
 * Modo aprendizaje (008). Preguntas inventadas; Telegram y el modelo son simulados: cualquier otra
 * dirección hace fallar la prueba. Lo guardado se lee como lo lee Julio: en el archivo de la copia.
 */
import { reset, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  casoDe, CASOS, conAviso, conOtrasPalabras, copiaAlTerminar, textoCopia, textoEncendido, TEXTOS_APRENDIZAJE as T, type Caso,
} from "../src/aprendizaje";
import type { Env } from "../src/env";
import { estadoDelChat, estadoGlobal, MAX_PREGUNTAS } from "../src/estado";
import { ahoraEnGuatemala } from "../src/formato";
import { procesar, procesarBoton } from "../src/index";
import { hashChat } from "../src/registro";
import { preguntaEntreProductos, quisoDecir, TEXTOS } from "../src/textos";
import { ADMIN, clavesKv, cuerpoDelProveedor, DUENO, env, envCon, filasGlobales, periodo, SECRETO, TOKEN, TUTEO, URL_OPENAI, type Paso } from "./utiles";

const CON_BASE = (env as unknown as { PRUEBAS_CON_BASE: string }).PRUEBAS_CON_BASE === "1";
const DIA = 86_400_000;
const AHORA = new Date();
const mas = (ms: number) => new Date(AHORA.getTime() + ms);
const HASTA = ahoraEnGuatemala(mas(20 * DIA)).dia;
const CLAVE = "secreto-inventado-de-cuarenta-caracteres";
const con = (extra: Partial<Env> = {}) =>
  envCon("openai", { TELEGRAM_CHAT_IDS: `${DUENO}, ${ADMIN}`, APRENDIZAJE_HASTA: HASTA, APRENDIZAJE_SECRETO: CLAVE, ...extra });
const entorno = con();

interface Enviado { chat_id: number; text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } }
let enviados: Enviado[];
let archivos: FormData[];
let lineas: string[];
let guion: Paso[];
let telegramCaido: boolean;

beforeEach(async () => {
  await reset();
  [enviados, archivos, lineas, guion, telegramCaido] = [[], [], [], [], false];
  for (const metodo of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => void lineas.push(args.map(String).join(" ")));
  }
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url === URL_OPENAI) {
      const paso = guion.shift() ?? { texto: "GRACIAS" };
      return paso.http ? Response.json({}, { status: paso.http }) : Response.json(cuerpoDelProveedor("openai", paso));
    }
    if (!url.startsWith(`https://api.telegram.org/bot${TOKEN}/`)) throw new Error("dirección no simulada");
    if (url.endsWith("/sendDocument")) {
      if (telegramCaido) return Response.json({ ok: false }, { status: 500 });
      archivos.push(init!.body as FormData);
    } else if (url.endsWith("/sendMessage")) enviados.push(JSON.parse(String(init!.body)));
    return Response.json({ ok: true, result: {} });
  });
});
afterEach(() => void vi.restoreAllMocks());

let siguiente = 700_000;
async function preguntar(texto: string, pasos: Paso[] = [], { ahora = AHORA, chat = DUENO, e = entorno } = {}) {
  guion = pasos;
  await procesar(e, siguiente++, { message_id: 1, chat: { id: chat, type: "private" }, text: texto }, ahora);
  return enviados.at(-1)?.text;
}
const tocar = (data: string, chat = DUENO, e = entorno) =>
  procesarBoton(e, siguiente++, { id: "toque", data, message: { message_id: 5, chat: { id: chat, type: "private" } } }, AHORA);
const filas = () => filasGlobales("SELECT * FROM aprendizaje ORDER BY id");
const casos = () => filasGlobales("SELECT * FROM aprendizaje WHERE caso = 1 ORDER BY id");
/** El archivo que recibe Julio, o `null` si no hay nada guardado. */
async function copia(ahora = AHORA): Promise<string | null> {
  archivos = [];
  await preguntar("/aprendizaje", [], { chat: ADMIN, ahora });
  return archivos.length === 0 ? null : (archivos[0]!.get("document") as File).text();
}
const entrada = async (caso: Caso, ...renglones: string[]) => [
  `=== ${CASOS[caso]} (1) ===`, "",
  `${ahoraEnGuatemala(AHORA).texto} | dueño ${(await hashChat(DUENO, SECRETO)).slice(0, 6)}`, ...renglones,
].join("\n");

const NO_ENTENDI: Paso = { texto: "ACLARAR" };
const buscar = (texto: string): Paso => ({ llamadas: [{ nombre: "buscar_productos", argumentos: { texto } }] });

describe("qué caso es", () => {
  const responde = (texto: string, extra: object = {}) => casoDe({ texto, registro: { evento: "mensaje" }, ...extra });
  test("cada texto del servidor, con su caso", () => {
    for (const texto of [TEXTOS.repetir, TEXTOS.pdfRepetir, TEXTOS.pdfDeQue]) expect(responde(texto), texto).toBe("no_entendida");
    expect(responde(quisoDecir(["Gallo"], true), { aclaracion: [] })).toBe("sugerencia");
    expect(responde(quisoDecir(["Gallo"], false))).toBe("sugerencia");
    expect(responde(preguntaEntreProductos(["Gallo", "Gallo lata"]), { aclaracion: [] })).toBe("aclaracion");
    expect(casoDe({ texto: TEXTOS.falla, registro: { evento: "error" } })).toBe("error");
    // "No tengo ese dato" y su equivalente: el bot entendió y no tiene con qué contestar.
    for (const texto of [TEXTOS.sinDato, TEXTOS.noRegistrado]) expect(responde(texto), texto).toBe("sin_dato");
    for (const texto of [TEXTOS.saludo, TEXTOS.soloConsulta, TEXTOS.soloDatos, TEXTOS.topeDia, TEXTOS.pdfNinguno, "Ayer vendió Q500."]) {
      expect(responde(texto), texto).toBeNull();
    }
  });

  const otra = (a: string, b: string, ids: number[][] = []) => {
    const escrita = (texto: string, producto_ids?: number[]) =>
      ({ texto, caso: null, consultas: producto_ids ? [{ funcion: "existencias", parametros: { producto_ids } }] : [] });
    return conOtrasPalabras(escrita(a, ids[0]), escrita(b, ids[1]));
  };
  test.each([
    ["¿cuántos gallos se vendieron ayer?", "ventas de gallo de ayer"],
    ["¿cuántos gallos?", "¿cuántos gallos quedan?"],
    ["¿cuánto colibrí queda?", "¿cuánto queda de colibrí en total?"],
  ])("«%s» y «%s» son la misma", (a, b) => expect(otra(a, b)).toBe(true));
  test.each([
    ["¿cuántos gallos hay?", "¿Cuántos gallos hay?"],
    ["¿cuántos gallos hay?", "¿cuántas coronas hay?"],
    ["¿cuánto se vendió ayer?", "¿cuánto se vendió hoy?"],
    ["¿cuántos gallos quedan?", "¿cuántos gallos se vendieron?"],
    ["¿cuántos gallos hay?", "¿hay algo para revisar?"],
    ["¿cuántos gallos se vendieron?", "¿y la semana pasada?"],
  ])("«%s» y «%s», no", (a, b) => expect(otra(a, b)).toBe(false));
  test("dos productos que el diccionario no conoce se distinguen por lo que consultó el bot", () => {
    expect(otra("¿cuántos colibrís hay?", "¿cuántos truenos hay?", [[1], [2]])).toBe(false);
  });
});

describe("qué se guarda (CA-1)", () => {
  test("no la entendió", async () => {
    expect(await preguntar("¿cómo va el colibrí?", [NO_ENTENDI])).toBe(TEXTOS.repetir);
    expect(await copia()).toBe(await entrada("no_entendida", 'Preguntó: "¿cómo va el colibrí?"'));
    expect(archivos[0]!.get("caption")).toBe(textoCopia(1));
    expect(archivos[0]!.get("chat_id")).toBe(String(ADMIN));
  });

  test.each([["SIN_DATO", TEXTOS.sinDato], ["NO_REGISTRADO", TEXTOS.noRegistrado]])(
    "terminó en \"No tengo ese dato\" o su equivalente (%s): se guarda con su tipo de caso", async (clave, texto) => {
      expect(await preguntar("¿quién atendió al colibrí?", [{ texto: clave }])).toBe(texto);
      expect(await copia()).toBe(await entrada("sin_dato", 'Preguntó: "¿quién atendió al colibrí?"'));
      // R5: la respuesta del bot no se guarda.
      expect(await copia()).not.toContain("No tengo");
    },
  );

  test("la guarda de cifras bloqueó la respuesta y no hubo con qué armar otra: también es \"No tengo ese dato\"", () => {
    expect(casoDe({ texto: TEXTOS.sinDato, registro: { evento: "mensaje", funcion: "ventas" } })).toBe("sin_dato");
  });

  test("terminó en error", async () => {
    expect(await preguntar("¿cómo va el colibrí?", Array(4).fill({ http: 500 }))).toBe(TEXTOS.falla);
    expect(await copia()).toBe(await entrada("error", 'Preguntó: "¿cómo va el colibrí?"'));
  });

  test("bien contestada: nada, y lo que se recuerda de ella se borra al minuto", async () => {
    await preguntar("muchas gracias, colibrí");
    const [fila, ...mas] = await filas();
    expect([fila!.caso, fila!.vence, mas]).toEqual([0, AHORA.getTime() + 60_000, []]);
    expect(await copia()).toBeNull();
    await filasGlobales("UPDATE aprendizaje SET vence = vence - 120000");
    await runDurableObjectAlarm(estadoGlobal(env));
    expect(await filas()).toEqual([]);
  });

  test("la pregunta que solo se recuerda 60 s no sale en la copia, aunque haya otras entradas", async () => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    await preguntar("muchas gracias por el trueno");
    expect((await filas()).map((f) => f.caso)).toEqual([1, 0]);
    const archivo = await copia();
    expect(archivo).toBe(await entrada("no_entendida", 'Preguntó: "¿cómo va el colibrí?"'));
    expect(archivo).not.toContain("trueno");
    expect(archivos[0]!.get("caption")).toBe(textoCopia(1));
  });

  test("repetida con otras palabras en menos de 60 s: las dos, en una entrada", async () => {
    await preguntar("gracias por el colibrí verde");
    await preguntar("mil gracias por el colibrí", [], { ahora: mas(59_000) });
    expect(await copia()).toBe(await entrada("repetida", 'Preguntó: "gracias por el colibrí verde"', 'Después escribió: "mil gracias por el colibrí"'));
  });

  test("a los 60 s ya no es una repetida", async () => {
    await preguntar("gracias por el colibrí verde");
    await preguntar("mil gracias por el colibrí", [], { ahora: mas(60_000) });
    expect(await casos()).toEqual([]);
  });

  test("nota de voz corregida: lo transcrito y la siguiente pregunta", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    await estadoDelChat(env, chat).guardarVoz("0123456789abcdef", "grasias colibrí", AHORA.getTime());
    await tocar(`voz:no:0123456789abcdef:${chat}`);
    await preguntar("muchas gracias", [], { ahora: mas(5 * 60_000) });
    expect(await copia()).toBe(await entrada("voz", 'Transcribí: "grasias colibrí"', 'Después escribió: "muchas gracias"'));
  });

  describe.skipIf(!CON_BASE)("con la base", () => {
    const argumentos = { producto_ids: [1], categorias: null, orden: null, limite: null };
    const opciones = [
      { herramienta: "ventas", parametros: { ...argumentos, periodo: null } }, { herramienta: "existencias", parametros: argumentos },
    ];
    const aclara: Paso = { texto: `¿Vendidos o los que quedan? <opciones>${JSON.stringify(opciones)}</opciones>` };
    const BUSCO = '  El bot eligió: buscar_productos {"texto":"galos"}';

    test("una aclaración que no contestó, con lo que eligió el bot y sin su respuesta", async () => {
      expect(await preguntar("¿cuántos galos?", [buscar("gallo"), aclara])).toBe(TEXTOS.aclararVendidoOQueda);
      await preguntar("muchas gracias");
      expect(await copia()).toBe(await entrada("aclaracion", 'Preguntó: "¿cuántos galos?"', '  El bot eligió: buscar_productos {"texto":"gallo"}'));
    });

    test("CA-2: si la contestó, no queda", async () => {
      await preguntar("¿cuántos galos?", [buscar("gallo"), aclara]);
      expect(await casos()).toHaveLength(1);
      await preguntar("los que quedan");
      expect(await filas()).toEqual([]);
    });

    test("una sugerencia que no eligió, sin los nombres sugeridos", async () => {
      expect(await preguntar("¿cuántos galos hay?", [buscar("galos"), { texto: "No la encontré." }])).toContain("¿Quiso decir Gallo");
      await preguntar("muchas gracias");
      expect(await copia()).toBe(await entrada("sugerencia", 'Preguntó: "¿cuántos galos hay?"', BUSCO));
    });

    test.each(["gallo normal", "¿cuántos gallos hay?"])("CA-2: si contestó «%s», no queda", async (respuesta) => {
      await preguntar("¿cuántos galos hay?", [buscar("galos"), { texto: "No la encontré." }]);
      expect(await casos()).toHaveLength(1);
      await preguntar(respuesta, [{ llamadas: [{ nombre: "existencias", argumentos }] }, { texto: "Hay 70." }]);
      expect(await casos()).toEqual([]);
    });

    test("contestada con datos: ni los parámetros ni las cifras quedan", async () => {
      const ventas = { ...argumentos, periodo: periodo("ayer") };
      await preguntar("¿cuántos gallos se vendieron ayer?", [{ llamadas: [{ nombre: "ventas", argumentos: ventas }] }]);
      expect(await copia()).toBeNull();
    });
  });
});

describe("cuándo", () => {
  const fin = Date.parse(`${HASTA}T24:00:00-06:00`);
  test.each<[string, Partial<Env>, Date]>([
    ["sin fecha", { APRENDIZAJE_HASTA: "" }, AHORA],
    ["con una fecha que no se entiende", { APRENDIZAJE_HASTA: "18/12/2026" }, AHORA],
    ["con una fecha que no existe", { APRENDIZAJE_HASTA: `${AHORA.getUTCFullYear() + 1}-02-30` }, AHORA],
    ["con un mes que no existe", { APRENDIZAJE_HASTA: `${AHORA.getUTCFullYear() + 1}-13-01` }, AHORA],
    ["sin secreto", { APRENDIZAJE_SECRETO: undefined }, AHORA],
    ["con un secreto corto", { APRENDIZAJE_SECRETO: "corto" }, AHORA],
    ["después de la fecha", {}, new Date(fin)],
  ])("CA-3 y CA-11: %s no guarda ni avisa", async (_caso, extra, ahora) => {
    const e = con(extra);
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI], { e, ahora });
    expect(await filas()).toEqual([]);
    expect(await preguntar("/start", [], { e, ahora })).toBe(TEXTOS.saludo);
  });

  test("CA-4: vence a los 7 días y, como máximo, al terminar el segundo día después de la fecha", async () => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    await preguntar("¿y el trueno?", [NO_ENTENDI], { ahora: new Date(fin - 1) });
    expect((await casos()).map((f) => f.vence)).toEqual([AHORA.getTime() + 7 * DIA, fin + 2 * DIA]);
    // Aunque la alarma se atrase, lo vencido ya no sale.
    expect(await copia(mas(7 * DIA - 1))).toContain("colibrí");
    expect(await copia(mas(7 * DIA))).not.toContain("colibrí");
    await filasGlobales("UPDATE aprendizaje SET vence = ? WHERE id = 1", Date.now());
    expect(await runDurableObjectAlarm(estadoGlobal(env))).toBe(true);
    expect(await casos()).toHaveLength(1);
  });

  test("lo vencido se borra también al guardar otra cosa, aunque la alarma no haya sonado", async () => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    await filasGlobales("UPDATE aprendizaje SET vence = ?", Date.now() - 1);
    await preguntar("¿cómo va el trueno?", [NO_ENTENDI], { chat: ADMIN });
    expect(await copia()).toBe((await entrada("no_entendida", 'Preguntó: "¿cómo va el trueno?"')).replace(
      (await hashChat(DUENO, SECRETO)).slice(0, 6), (await hashChat(ADMIN, SECRETO)).slice(0, 6),
    ));
    expect(await casos()).toHaveLength(1);
  });

  test("CA-11: encendido, el saludo y la ayuda terminan con el aviso", async () => {
    expect(await preguntar("/start")).toBe(`${TEXTOS.saludo}\n\n${T.aviso}`);
    expect(await preguntar("/ayuda")).toBe(`${TEXTOS.ayuda}\n\n${T.aviso}`);
    expect(conAviso(entorno, TEXTOS.repetir, AHORA)).toBe(TEXTOS.repetir);
  });
});

describe("cómo se guarda", () => {
  test("CA-5: con 501 quedan 500, sin la más vieja", async () => {
    const una = (n: number) => ({ valor: new Uint8Array([n % 256]).buffer, vence: AHORA.getTime() + DIA, caso: true });
    for (let i = 0; i <= MAX_PREGUNTAS; i++) await estadoGlobal(env).anotarPregunta("chat", una(i), null);
    const ids = (await filas()).map((f) => f.id);
    expect([ids.length, ids[0], ids.at(-1)]).toEqual([500, 2, 501]);
  });

  test("CA-6 y CA-9: ni lo guardado, ni KV, ni los registros contienen el texto", async () => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    await preguntar("¿cómo va ese colibrí verde?", [NO_ENTENDI]);
    expect(await copia()).toContain("colibrí");
    const claro = new TextDecoder("latin1");
    const guardado = (await filas()).map((f) => claro.decode(f.valor as ArrayBuffer) + JSON.stringify({ ...f, valor: "" })).join("\n");
    const kv = (await Promise.all((await clavesKv()).map(async (k) => k + (await env.ESTADO.get(k))))).join("\n");
    expect(lineas.length).toBeGreaterThan(0);
    for (const texto of [guardado, kv, lineas.join("\n")]) expect(texto).not.toMatch(/colibr|verde|no_entendida|5550001111/);
  });

  test("CA-6: con otro secreto no se lee", async () => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    const otro = con({ APRENDIZAJE_SECRETO: "otro-secreto-inventado-de-cuarenta-letras" });
    expect(await preguntar("/aprendizaje", [], { chat: ADMIN, e: otro })).toBe(`${T.vacia}\n${textoEncendido(HASTA)}`);
  });

  test("si el objeto falla, el dueño recibe su respuesta igual", async () => {
    const roto = { getByName: () => new Proxy(estadoGlobal(env), {
      get: (o, k) => (k === "ultimaPregunta" ? () => Promise.reject(new Error("colibrí")) : Reflect.get(o, k)),
    }) } as unknown as Env["GLOBAL"];
    expect(await preguntar("¿cómo va el colibrí?", [NO_ENTENDI], { e: con({ GLOBAL: roto }) })).toBe(TEXTOS.repetir);
    expect(lineas.join("\n")).toContain('"codigo_error":"estado"');
    expect(lineas.join("\n")).not.toContain("colibrí");
  });
});

describe("la copia y el borrado", () => {
  const boton = (texto: string) => enviados.at(-1)!.reply_markup!.inline_keyboard.flat().find((b) => b.text === texto)!.callback_data;

  test.each<[string, number, Env]>([
    ["otro dueño", DUENO, entorno],
    ["el administrador fuera de TELEGRAM_CHAT_IDS", ADMIN, con({ TELEGRAM_CHAT_IDS: String(DUENO) })],
  ])("CA-7: %s no recibe la copia ni borra", async (_caso, chat, e) => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    await preguntar("/aprendizaje", [], { chat, e });
    expect(await preguntar("/aprendizaje borrar", [], { chat, e })).toBe(TEXTOS.cortesia);
    await tocar("aprendizaje:borrar", chat, e);
    expect([archivos, (await casos())[0]!.id]).toEqual([[], 1]);
  });

  test("CA-8: borrar pide confirmación; Cancelar no borra nada", async () => {
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    expect(await preguntar("/aprendizaje borrar", [], { chat: ADMIN })).toBe(T.confirmar);
    const borrar = boton(T.borrar);
    await tocar(boton(T.cancelar), ADMIN);
    expect([enviados.at(-1)!.text, (await casos()).length]).toEqual([T.cancelado, 1]);
    await tocar(borrar, ADMIN);
    expect([enviados.at(-1)!.text, await filas()]).toEqual([T.borrado, []]);
    expect(await runDurableObjectAlarm(estadoGlobal(env))).toBe(false);
  });

  test("CA-10: sale sola a las 6:47 del día después de la fecha, con el último día completo, y ningún otro día", async () => {
    const fin = Date.parse(`${HASTA}T24:00:00-06:00`);
    /** Las 6:47 de Guatemala, `dias` después del último día. */
    const cron = (dias: number) => new Date(Date.parse(`${HASTA}T06:47:00-06:00`) + dias * DIA);
    // La última pregunta del último día, a las 23:59:59.
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI], { ahora: new Date(fin - 1_000) });
    enviados = [];
    // Ni el día anterior, ni el último día (como salía antes), ni dos días después.
    for (const dias of [-1, 0, 2]) await copiaAlTerminar(entorno, cron(dias));
    await copiaAlTerminar(con({ APRENDIZAJE_HASTA: "" }), cron(1));
    await copiaAlTerminar(con({ APRENDIZAJE_SECRETO: undefined }), cron(1));
    await copiaAlTerminar(con({ TELEGRAM_CHAT_IDS: String(DUENO) }), cron(1));
    expect([archivos, enviados]).toEqual([[], []]);
    await copiaAlTerminar(entorno, cron(1));
    expect(archivos.map((a) => a.get("chat_id"))).toEqual([String(ADMIN)]);
    expect(await (archivos[0]!.get("document") as File).text()).toContain('Preguntó: "¿cómo va el colibrí?"');
    // Desde las 00:00 y hasta las 23:59:59 de ese día.
    archivos = [];
    await copiaAlTerminar(entorno, new Date(fin - 1));
    await copiaAlTerminar(entorno, new Date(fin + DIA));
    expect(archivos).toEqual([]);
    for (const ahora of [new Date(fin), new Date(fin + DIA - 1)]) await copiaAlTerminar(entorno, ahora);
    expect(archivos).toHaveLength(2);
  });

  test("/aprendizaje sigue disponible hasta el final del segundo día después de la fecha, aunque ya no se guarde nada", async () => {
    const fin = Date.parse(`${HASTA}T24:00:00-06:00`);
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI], { ahora: new Date(fin - 1_000) });
    // Ya terminó: lo que se pregunte ahora no se guarda, y el aviso a los dueños ya no sale.
    await preguntar("¿cómo va el trueno?", [NO_ENTENDI], { ahora: new Date(fin + 1_000) });
    expect(await preguntar("/start", [], { ahora: new Date(fin + 1_000) })).toBe(TEXTOS.saludo);
    expect(await copia(new Date(fin + 2 * DIA - 1))).toBe((await entrada("no_entendida", 'Preguntó: "¿cómo va el colibrí?"'))
      .replace(ahoraEnGuatemala(AHORA).texto, ahoraEnGuatemala(new Date(fin - 1_000)).texto));
    expect(await preguntar("/aprendizaje", [], { chat: ADMIN, ahora: new Date(fin + 2 * DIA) })).toBe(`${T.vacia}\n${T.apagado}`);
  });

  test("sin entradas, o si el archivo no sale, un texto corto", async () => {
    expect(await preguntar("/aprendizaje", [], { chat: ADMIN })).toBe(`${T.vacia}\n${textoEncendido(HASTA)}`);
    expect(await preguntar("/aprendizaje", [], { chat: ADMIN, e: con({ APRENDIZAJE_HASTA: "" }) })).toBe(`${T.vacia}\n${T.apagado}`);
    await preguntar("¿cómo va el colibrí?", [NO_ENTENDI]);
    telegramCaido = true;
    expect(await preguntar("/aprendizaje", [], { chat: ADMIN })).toBe(T.noEnviado);
  });

  test("los textos: de usted y sin comillas angulares, también en el archivo", async () => {
    for (const texto of [...Object.values(T), ...Object.values(CASOS), textoCopia(2), textoEncendido(HASTA)]) expect(texto).not.toMatch(new RegExp(`[«»]|${TUTEO.source}`, "iu"));
    await preguntar("¿cómo va el «colibrí»?", [NO_ENTENDI]);
    expect(await copia()).toContain('Preguntó: "¿cómo va el "colibrí"?"');
  });
});
