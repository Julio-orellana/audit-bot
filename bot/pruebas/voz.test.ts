/**
 * Notas de voz (007): la nota, la confirmación y los botones. Telegram, la transcripción y el
 * modelo son simulados: cualquier otra dirección hace fallar la prueba.
 */
import { reset, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import { estadoDelChat, VIGENCIA_VOZ_MS } from "../src/estado";
import { procesar, procesarBoton } from "../src/index";
import { hashChat } from "../src/registro";
import { esUpdate, type Boton, type Mensaje } from "../src/telegram";
import { entendi, noDisponible, TEXTOS } from "../src/textos";
import { gastoDelDiaMicro } from "../src/topes";
import { nombreDeAudio, palabrasClave, URL_TRANSCRIPCION } from "../src/transcripcion";
import { CLAVE_CATALOGO, MAX_AUDIO_BYTES, MAX_COPIAR } from "../src/voz";
import { cuerpoDelProveedor, DUENO, env, EXTRANO, filasDelChat, llamar, SECRETO, solicitud, TOKEN, URL_OPENAI } from "./utiles";

const OTRO_DUENO = 5550002222;
const AHORA = new Date();
const MINUTO_MICRO = 4500;
const PREGUNTA = "muchas gracias, colibrí-9090";
const FILE_ID = "archivo-secreto-77";
const entorno = env as Env & { PRUEBAS_CON_BASE?: string };

interface Boton1 { text: string; callback_data?: string; copy_text?: { text: string } }
interface Enviado { chat_id: number; text: string; reply_markup?: { inline_keyboard: Boton1[][] }; entities?: unknown[] }

/** Lo que contesta cada servicio. `transcripcion`: una respuesta por petición; la última se repite. */
interface Red {
  transcripcion?: (() => Response | Promise<Response>)[];
  archivo?: () => Response;
  ruta?: string;
}

const dice = (text: string, extra: object = {}) => () => Response.json({ text, languages: [{ code: "es" }], ...extra });

function red({ transcripcion = [dice(PREGUNTA)], archivo = () => new Response("audio-inventado"), ruta = "voice/file_1.oga" }: Red = {}) {
  const enviados: Enviado[] = [];
  const telegram: { metodo: string; cuerpo: Record<string, unknown> }[] = [];
  const formularios: FormData[] = [];
  const modelo: Record<string, unknown>[] = [];
  const urls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    urls.push(url);
    if (url === URL_TRANSCRIPCION) {
      formularios.push(init!.body as FormData);
      return transcripcion[Math.min(formularios.length, transcripcion.length) - 1]!();
    }
    if (url.startsWith(`https://api.telegram.org/file/bot${TOKEN}/`)) return archivo();
    const cuerpo = JSON.parse(String(init!.body)) as Record<string, unknown>;
    if (url === URL_OPENAI) {
      modelo.push(cuerpo);
      return Response.json(cuerpoDelProveedor("openai", { texto: "GRACIAS" }));
    }
    const metodo = url.replace(`https://api.telegram.org/bot${TOKEN}/`, "");
    if (metodo === "sendMessage") enviados.push(cuerpo as unknown as Enviado);
    else telegram.push({ metodo, cuerpo });
    return Response.json({ ok: true, result: metodo === "getFile" ? { file_path: ruta } : {} });
  });
  return { enviados, telegram, formularios, modelo, urls };
}

let siguiente = 1000;
const nota = (duration = 20, chat = DUENO): Mensaje =>
  ({ message_id: 1, chat: { id: chat, type: "private" }, voice: { file_id: FILE_ID, duration } });
const enviarNota = (mensaje = nota(), ahora = AHORA, e: Env = env) => procesar(e, siguiente++, mensaje, ahora);
const boton = (data: string, chat = DUENO): Boton => ({ id: "toque-1", data, message: { message_id: 50, chat: { id: chat, type: "private" } } });
const tocar = (data: string, ahora = AHORA, chat = DUENO) => procesarBoton(env, siguiente++, boton(data, chat), ahora);

/** Los dos botones del último mensaje. */
function botones(enviados: Enviado[]): { ok: string; no: string } {
  const [fila] = enviados.at(-1)!.reply_markup!.inline_keyboard;
  return { ok: fila![0]!.callback_data!, no: fila![1]!.callback_data! };
}
const pendientes = async () => filasDelChat(await hashChat(DUENO, SECRETO), "SELECT * FROM voz WHERE texto <> ''");
const gasto = () => gastoDelDiaMicro(env, AHORA);

beforeEach(async () => {
  await reset();
  await env.ESTADO.put(CLAVE_CATALOGO, JSON.stringify(["Quetzalteca Rosa", "Licores <nuevos>\nde marca"]));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("la nota", () => {
  test("se transcribe con las pistas y pide confirmación, sin consultar nada", async () => {
    const { enviados, formularios, modelo, telegram } = red();
    await enviarNota();
    expect(enviados).toHaveLength(1);
    expect(enviados[0]!.text).toBe(`Entendí: "${PREGUNTA}"`);
    const [fila] = enviados[0]!.reply_markup!.inline_keyboard;
    expect(fila!.map((b) => b.text)).toEqual(["✅ Correcto", "✏️ Corregir"]);
    for (const b of fila!) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
    expect(modelo).toHaveLength(0);
    expect(telegram.map((t) => t.metodo)).toContain("sendChatAction");

    const formulario = formularios[0]!;
    expect(formulario.get("model")).toBe("gpt-transcribe");
    expect(formulario.getAll("languages[]")).toEqual(["es"]);
    expect(formulario.has("language")).toBe(false);
    expect((formulario.get("file") as unknown as File).name).toBe("nota.ogg");
    const palabras = formulario.getAll("keywords[]");
    expect(palabras).toEqual(expect.arrayContaining(["Quetzalteca Rosa", "Licores nuevos de marca", "chelas"]));
  });

  test("un audio corto vale igual", async () => {
    const { enviados } = red({ ruta: "music/file_2.mp3" });
    await enviarNota({ message_id: 1, chat: { id: DUENO, type: "private" }, audio: { file_id: FILE_ID, duration: 5 } });
    expect(enviados[0]!.text).toBe(entendi(PREGUNTA));
  });

  test("60 segundos pasan; 61 no, y ni se descarga", async () => {
    const { enviados, urls } = red();
    await enviarNota(nota(61));
    expect(enviados.map((e) => e.text)).toEqual(["La nota de voz es muy larga. Mándeme una de menos de un minuto."]);
    expect(urls).toHaveLength(1);
    expect(await gasto()).toBe(0);
    await enviarNota(nota(60));
    expect(enviados.at(-1)!.text).toBe(entendi(PREGUNTA));
  });

  test.each<[string, Red, number]>([
    ["vacía", { transcripcion: [dice("")] }, 1500],
    ["sin palabras", { transcripcion: [dice(" … ")] }, 1500],
    ["con un error del servidor de la API: se cuenta el minuto entero (A5-03)", { transcripcion: [() => Response.json({}, { status: 500 })] }, MINUTO_MICRO],
    ["con un rechazo de la API", { transcripcion: [() => Response.json({}, { status: 401 })] }, 0],
    ["sin red: se cuenta el minuto entero", { transcripcion: [() => Promise.reject(new Error("red"))] }, MINUTO_MICRO],
    ["con una respuesta ilegible: se cuenta el minuto entero", { transcripcion: [() => new Response("no es json")] }, MINUTO_MICRO],
    ["sin poder descargar el audio", { archivo: () => new Response("", { status: 404 }) }, 0],
    ["con un archivo demasiado grande", { archivo: () => new Response(new Uint8Array(MAX_AUDIO_BYTES + 1)) }, 0],
    ["con un formato que no se acepta", { ruta: "music/file_1.aiff" }, 0],
  ])("%s", async (_caso, respuestas, micro) => {
    const { enviados } = red(respuestas);
    await enviarNota();
    expect(enviados.map((e) => e.text)).toEqual(["No le entendí la nota de voz. ¿Me la manda otra vez o me lo escribe?"]);
    expect(enviados[0]!.reply_markup).toBeUndefined();
    expect(await pendientes()).toEqual([]);
    expect(await gasto()).toBe(micro);
  });

  test("si la API no acepta las palabras clave, se repite sin ellas", async () => {
    const { enviados, formularios } = red({ transcripcion: [() => Response.json({}, { status: 400 }), dice(PREGUNTA)] });
    await enviarNota();
    expect(formularios.map((f) => f.getAll("keywords[]").length > 0)).toEqual([true, false]);
    expect(enviados[0]!.text).toBe(entendi(PREGUNTA));
  });

  test("comillas rectas, y un texto demasiado largo no se confirma", async () => {
    const primera = red({ transcripcion: [dice("¿cuánto hay de «Gallo»?")] });
    await enviarNota();
    expect(primera.enviados[0]!.text).not.toMatch(/[«»]/);
    vi.restoreAllMocks();
    const segunda = red({ transcripcion: [dice("palabra ".repeat(130))] });
    await enviarNota();
    expect(segunda.enviados.map((e) => e.text)).toEqual([TEXTOS.muyLargo]);
  });
});

describe("topes", () => {
  test("se cobra lo que duró: 20 s son US$0.0015; si la API informa más segundos, esos", async () => {
    red({ transcripcion: [dice(PREGUNTA), dice(PREGUNTA, { usage: { type: "duration", seconds: 40 } })] });
    await enviarNota(nota(20));
    expect(await gasto()).toBe(1500);
    await enviarNota(nota(20));
    expect(await gasto()).toBe(1500 + 3000);
  });

  test("sin presupuesto para un minuto, no se descarga ni se transcribe", async () => {
    const { enviados, urls } = red();
    await enviarNota(nota(), AHORA, { ...env, PRESUPUESTO_DIARIO_USD: "0.004" });
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.topeDia]);
    expect(urls).toHaveLength(1);
    expect(await gasto()).toBe(0);
  });

  test("la nota gasta un mensaje del cupo; el botón, no", async () => {
    const { enviados, formularios } = red();
    const limitado = { ...env, LIMITE_MENSAJES_DIA: "1" };
    await enviarNota(nota(), AHORA, limitado);
    const { ok } = botones(enviados);
    await procesarBoton(limitado, siguiente++, boton(ok), AHORA);
    expect(enviados.at(-1)!.text).toBe(TEXTOS.cortesia);
    await enviarNota(nota(), AHORA, limitado);
    expect(enviados.at(-1)!.text).toBe(TEXTOS.topeDia);
    expect(formularios).toHaveLength(1);
  });
});

describe("los botones", () => {
  test("Correcto: quita los botones y el modelo recibe lo mismo que con la pregunta escrita", async () => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    const { ok } = botones(enviados);
    telegram.length = 0;
    await tocar(ok);
    expect(telegram.map((t) => t.metodo).sort()).toEqual(["answerCallbackQuery", "editMessageReplyMarkup", "sendChatAction"]);
    expect(telegram.find((t) => t.metodo === "answerCallbackQuery")!.cuerpo).toEqual({ callback_query_id: "toque-1" });
    expect(telegram.find((t) => t.metodo === "editMessageReplyMarkup")!.cuerpo)
      .toEqual({ chat_id: DUENO, message_id: 50, reply_markup: { inline_keyboard: [] } });
    expect(enviados.at(-1)!.text).toBe(TEXTOS.cortesia);
    expect(await pendientes()).toEqual([]);

    await procesar(env, siguiente++, { message_id: 2, chat: { id: DUENO, type: "private" }, text: PREGUNTA }, AHORA);
    expect(modelo).toHaveLength(2);
    expect(modelo[0]).toEqual(modelo[1]);
  });

  test("Correcto también da las respuestas fijas", async () => {
    const { enviados, modelo } = red({ transcripcion: [dice("mándeme un excel de ayer")] });
    await enviarNota();
    await tocar(botones(enviados).ok);
    expect(enviados.at(-1)!.text).toBe(noDisponible("Excel"));
    expect(modelo).toHaveLength(0);
  });

  test("Corregir: quita los botones y manda el texto para copiarlo, sin consultar nada", async () => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    await tocar(botones(enviados).no);
    expect(enviados.at(-1)!.text).toBe(`${PREGUNTA}\n\nCópielo, corríjalo y envíemelo.`);
    expect(enviados.at(-1)!.reply_markup!.inline_keyboard).toEqual([[{ text: TEXTOS.botonCopiar, copy_text: { text: PREGUNTA } }]]);
    expect(telegram.map((t) => t.metodo)).toContain("editMessageReplyMarkup");
    expect(modelo).toHaveLength(0);
    expect(await pendientes()).toEqual([]);

    // Lo que escribe después es una pregunta normal.
    await procesar(env, siguiente++, { message_id: 2, chat: { id: DUENO, type: "private" }, text: "muchas gracias" }, AHORA);
    expect(enviados.at(-1)!.text).toBe(TEXTOS.cortesia);
  });

  test("un texto que no cabe en el botón de copiar va en letra de código", async () => {
    const largo = "a".repeat(MAX_COPIAR + 1);
    const { enviados } = red({ transcripcion: [dice(largo)] });
    await enviarNota();
    await tocar(botones(enviados).no);
    expect(enviados.at(-1)!.reply_markup).toBeUndefined();
    expect(enviados.at(-1)!.entities).toEqual([{ type: "code", offset: 0, length: largo.length }]);
  });

  test("a los 10 minutos vence", async () => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    const { ok } = botones(enviados);
    telegram.length = 0;
    await tocar(ok, new Date(AHORA.getTime() + VIGENCIA_VOZ_MS));
    expect(telegram.find((t) => t.metodo === "answerCallbackQuery")!.cuerpo.text).toBe("Esa nota ya venció. Mándemela otra vez.");
    expect(telegram.map((t) => t.metodo)).toContain("editMessageReplyMarkup");
    expect(enviados).toHaveLength(1);
    expect(modelo).toHaveLength(0);
  });

  test("un segundo antes de los 10 minutos todavía vale", async () => {
    const { enviados, modelo } = red();
    await enviarNota();
    await tocar(botones(enviados).ok, new Date(AHORA.getTime() + VIGENCIA_VOZ_MS - 1000));
    expect(modelo).toHaveLength(1);
  });

  test.each([["ok", "ok"], ["ok", "no"], ["no", "no"]] as const)("dos toques casi simultáneos (%s y %s): una sola acción", async (a, b) => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    const datos = botones(enviados);
    await Promise.all([tocar(datos[a]), tocar(datos[b])]);
    expect(enviados).toHaveLength(2);
    expect(modelo.length).toBeLessThanOrEqual(1);
    const avisos = telegram.flatMap((t) => (t.cuerpo.text === undefined ? [] : [t.cuerpo.text]));
    // El aviso es el del botón que ganó.
    expect(avisos).toEqual([modelo.length === 1 ? "Ya la estoy respondiendo." : "Cópielo, corríjalo y envíemelo."]);
  });

  test.each(["ok", "no"] as const)("ya usada con Corregir, el segundo toque (%s) repite la indicación y no hace nada más", async (segundo) => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    const datos = botones(enviados);
    await tocar(datos.no);
    telegram.length = 0;
    // También al tercero: cuenta el botón que se usó, no el último que se tocó.
    for (let i = 0; i < 2; i++) await tocar(datos[segundo]);
    expect(telegram.filter((t) => t.metodo === "answerCallbackQuery").map((t) => t.cuerpo.text))
      .toEqual(Array(2).fill("Cópielo, corríjalo y envíemelo."));
    expect(enviados).toHaveLength(2);
    expect(modelo).toHaveLength(0);
  });

  test("una nota ya usada lo dice hasta los 10 minutos; después, que venció", async () => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    const { ok } = botones(enviados);
    await tocar(ok);
    const aviso = async (ms: number) => {
      telegram.length = 0;
      await tocar(ok, new Date(AHORA.getTime() + ms));
      return telegram.find((t) => t.metodo === "answerCallbackQuery")!.cuerpo.text;
    };
    expect(await aviso(VIGENCIA_VOZ_MS - 1000)).toBe("Ya la estoy respondiendo.");
    expect(await aviso(VIGENCIA_VOZ_MS)).toBe("Esa nota ya venció. Mándemela otra vez.");
    expect(modelo).toHaveLength(1);
    // Al sonar la alarma se borra también el id de la nota usada.
    const chat = await hashChat(DUENO, SECRETO);
    await filasDelChat(chat, "UPDATE voz SET en = 0");
    await runDurableObjectAlarm(estadoDelChat(env, chat));
    expect(await filasDelChat(chat, "SELECT id FROM voz")).toEqual([]);
  });

  test("el mismo toque entregado dos veces por Telegram se atiende una vez, sin aviso", async () => {
    const { enviados, modelo, telegram } = red();
    await enviarNota();
    const { ok } = botones(enviados);
    for (let i = 0; i < 2; i++) await procesarBoton(env, 777_777, boton(ok), AHORA);
    expect(modelo).toHaveLength(1);
    expect(telegram.filter((t) => t.metodo === "answerCallbackQuery")).toHaveLength(1);
  });

  test("la alarma borra el texto que nadie confirmó", async () => {
    const { enviados } = red();
    await enviarNota(nota(), new Date(Date.now() - VIGENCIA_VOZ_MS + 60_000));
    expect(enviados).toHaveLength(1);
    expect(await pendientes()).toHaveLength(1);
    const objeto = estadoDelChat(env, await hashChat(DUENO, SECRETO));
    // Todavía vigente: la alarma no lo toca y se vuelve a programar.
    expect(await runDurableObjectAlarm(objeto)).toBe(true);
    expect(await pendientes()).toHaveLength(1);
    await filasDelChat(await hashChat(DUENO, SECRETO), "UPDATE voz SET en = en - 120000");
    expect(await runDurableObjectAlarm(objeto)).toBe(true);
    expect(await pendientes()).toEqual([]);
    expect(await runDurableObjectAlarm(objeto)).toBe(false);
  });
});

describe("botones que no son del chat", () => {
  const toque = (data: string, chat: number, tipo = "private") =>
    solicitud({ update_id: siguiente++, callback_query: { id: "toque-1", data, from: { id: chat }, message: { message_id: 50, date: 0, chat: { id: chat, type: tipo } } } });

  test("chat no autorizado, grupo, otro dueño o datos raros: ninguna petición y la nota sigue en pie", async () => {
    const { enviados, urls } = red();
    await enviarNota();
    const { ok } = botones(enviados);
    urls.length = 0;
    for (const peticion of [toque(ok, EXTRANO), toque(ok, DUENO, "group"), toque(ok, OTRO_DUENO), toque("otra-cosa", DUENO)]) {
      expect((await llamar(peticion)).status).toBe(200);
    }
    expect(urls).toEqual([]);
    expect(await pendientes()).toHaveLength(1);
    // El mismo botón, en su chat y por el webhook, sí funciona.
    await llamar(toque(ok, DUENO));
    expect(enviados.at(-1)!.text).toBe(TEXTOS.cortesia);
  });

  test("una nota de un chat no autorizado no se descarga", async () => {
    const { urls } = red();
    await llamar(solicitud({ update_id: siguiente++, message: nota(5, EXTRANO) }));
    expect(urls).toEqual([]);
  });

  test("esUpdate exige la forma de la nota y del botón", () => {
    expect(esUpdate({ update_id: 1, message: nota() })).toBe(true);
    expect(esUpdate({ update_id: 1, message: { ...nota(), voice: { duration: 5 } } })).toBe(false);
    expect(esUpdate({ update_id: 1, message: { ...nota(), voice: { file_id: "x", duration: "5" } } })).toBe(false);
    expect(esUpdate({ update_id: 1, callback_query: boton("x") })).toBe(true);
    expect(esUpdate({ update_id: 1, callback_query: { id: "x", data: "x" } })).toBe(false);
  });
});

test("ni el audio ni el texto quedan en los registros (R6)", async () => {
  const lineas: string[] = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => void lineas.push(args.map(String).join(" ")));
  }
  const { enviados } = red({ transcripcion: [dice(PREGUNTA), dice(PREGUNTA), () => Promise.reject(new Error(PREGUNTA)), () => Response.json({ error: { message: PREGUNTA } }, { status: 500 })] });
  await enviarNota();
  const primera = botones(enviados);
  await tocar(primera.ok);
  await tocar(primera.ok);
  await tocar(primera.ok, new Date(AHORA.getTime() + VIGENCIA_VOZ_MS));
  await enviarNota();
  await tocar(botones(enviados).no);
  await enviarNota();
  await enviarNota();
  const todo = lineas.join("\n");
  for (const funcion of ["voz_entendi", "voz_usada", "voz_vencida", "voz_corregir", "voz_no_entendida"]) expect(todo).toContain(funcion);
  for (const texto of ["colibrí", "gracias,", "audio-inventado", FILE_ID, "file_1", TOKEN, String(DUENO), "toque-1", "clave-inventada", primera.ok]) {
    expect(todo).not.toContain(texto);
  }
});

describe("palabras clave y formatos", () => {
  test("sin repetidas, vacías ni lo que rechaza la API", () => {
    const palabras = palabrasClave(["Gallo", "GALLO", " ", "Ron <1>\r\nlitro"]);
    expect(palabras.filter((p) => p.toLowerCase() === "gallo")).toEqual(["Gallo"]);
    expect(palabras).toContain("Ron 1 litro");
    for (const p of palabras) expect(p).toMatch(/^[^<>\r\n]+$/);
  });

  test("van los apodos y abreviaturas del diccionario y las palabras de los pedidos", () => {
    const palabras = palabrasClave([]);
    for (const p of ["quetza", "chelas", "cubetazos", "PDF", "ayer", "antier", "quincena"]) expect(palabras, p).toContain(p);
  });

  test("las notas de Telegram (.oga) van como .ogg", () => {
    expect(["voice/file_1.oga", "a.OPUS", "a.m4a", "a.aiff", "sin_extension"].map(nombreDeAudio))
      .toEqual(["nota.ogg", "nota.ogg", "nota.m4a", null, null]);
  });

  test.skipIf(!entorno.PRUEBAS_CON_BASE)("el catálogo sale de la base y queda guardado un día", async () => {
    await env.ESTADO.delete(CLAVE_CATALOGO);
    const { formularios } = red();
    await enviarNota();
    const guardado = await env.ESTADO.get<string[]>(CLAVE_CATALOGO, "json");
    expect(guardado!.length).toBeGreaterThan(1);
    expect(formularios[0]!.getAll("keywords[]").length).toBeGreaterThan(palabrasClave([]).length);
  });
});
