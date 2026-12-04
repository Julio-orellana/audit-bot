import { createExecutionContext, reset, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import worker, { chatsAutorizados, secretoValido } from "../src/index";
import { TEXTOS } from "../src/textos";
import { sumarGasto } from "../src/topes";
import { ADMIN, DUENO, EXTRANO, TOKEN, clavesKv, interceptarTelegram, llamar, solicitud, update, env, vigilarObjetos } from "./utiles";

/**
 * Lo que recibe el dueño cuando la prueba no le da un guion al modelo simulado: el modelo
 * contesta la clave GRACIAS (pruebas/utiles.ts) y el texto lo pone el servidor (A2-16).
 */
const DEL_MODELO = TEXTOS.cortesia;

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("secreto del webhook (CA-1)", () => {
  test.each([
    ["ausente", null],
    ["incorrecto", "secreto-de-prueba-no"],
    ["de otro largo", "x"],
    ["vacío", ""],
  ])("%s → 401 y nada se procesa", async (_caso, secreto) => {
    const { usos, entorno } = vigilarObjetos();
    const { espia } = interceptarTelegram();
    const respuesta = await llamar(solicitud(update(), { secreto }), entorno);
    expect(respuesta.status).toBe(401);
    expect(espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
    expect(usos).toEqual([]);
  });

  test("si el Worker no tiene secreto configurado, rechaza todo", async () => {
    const { espia } = interceptarTelegram();
    const respuesta = await llamar(solicitud(update(), { secreto: "" }), { ...env, TELEGRAM_WEBHOOK_SECRET: "" });
    expect(respuesta.status).toBe(401);
    expect(espia).not.toHaveBeenCalled();
  });

  test("la comparación usa timingSafeEqual", async () => {
    const espia = vi.spyOn(crypto.subtle, "timingSafeEqual");
    expect(await secretoValido("abc", "abc")).toBe(true);
    expect(await secretoValido("abd", "abc")).toBe(false);
    expect(espia).toHaveBeenCalledTimes(2);
  });
});

describe("rutas", () => {
  test.each([
    ["GET", "/telegram"],
    ["PUT", "/telegram"],
    ["POST", "/"],
    ["POST", "/telegram/"],
    ["POST", "/interno/proponer"],
    ["GET", "/"],
  ])("%s %s → 404", async (metodo, ruta) => {
    const { espia } = interceptarTelegram();
    const respuesta = await llamar(solicitud(update(), { metodo, ruta }));
    expect(respuesta.status).toBe(404);
    expect(espia).not.toHaveBeenCalled();
  });
});

describe("respuestas", () => {
  test("una pregunta pasa por el modelo: «escribiendo…» y después su respuesta", async () => {
    const { enviados, acciones, peticiones } = interceptarTelegram();
    const respuesta = await llamar(solicitud(update({ texto: "¿cuántos Gallos se vendieron esta semana?" })));
    expect(respuesta.status).toBe(200);
    expect(acciones).toEqual([{ chat_id: DUENO, action: "typing" }]);
    expect(peticiones).toHaveLength(1);
    expect(enviados).toEqual([
      { url: `https://api.telegram.org/bot${TOKEN}/sendMessage`, chat_id: DUENO, text: DEL_MODELO },
    ]);
  });

  test("los comandos y lo que no es texto no llaman al modelo ni muestran «escribiendo…»", async () => {
    const { acciones, peticiones } = interceptarTelegram();
    for (const texto of ["/start", "/ayuda", null]) await llamar(solicitud(update({ texto })));
    expect(peticiones).toEqual([]);
    expect(acciones).toEqual([]);
  });

  test.each([
    ["/start", TEXTOS.saludo],
    ["/start@AyLupitaReportesBot", TEXTOS.saludo],
    ["/ayuda", TEXTOS.ayuda],
  ])("%s → texto fijo", async (texto, esperado) => {
    const { enviados } = interceptarTelegram();
    await llamar(solicitud(update({ texto })));
    expect(enviados.map((e) => e.text)).toEqual([esperado]);
  });

  test("un mensaje que no es texto", async () => {
    const { enviados } = interceptarTelegram();
    await llamar(solicitud(update({ texto: null })));
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.soloTexto]);
  });

  test("A4b-01: el chat del administrador no pregunta si no está en la lista de dueños", async () => {
    const { espia } = interceptarTelegram();
    expect((await llamar(solicitud(update({ chat: ADMIN })))).status).toBe(200);
    expect(espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
  });

  test("A4b-01: si el chat de Julio también está en TELEGRAM_CHAT_IDS, pregunta como cualquier dueño", async () => {
    const { enviados } = interceptarTelegram();
    await llamar(solicitud(update({ chat: ADMIN })), { ...env, TELEGRAM_CHAT_IDS: `${DUENO}, ${ADMIN}` });
    expect(enviados).toMatchObject([{ chat_id: ADMIN, text: DEL_MODELO }]);
  });

  test("updates sin mensaje o mal formados → 200 sin hacer nada", async () => {
    const { usos, entorno } = vigilarObjetos();
    const { espia } = interceptarTelegram();
    for (const cuerpo of [{ update_id: 7, edited_message: {} }, { update_id: "7" }, { nada: true }, null]) {
      expect((await llamar(solicitud(cuerpo), entorno)).status).toBe(200);
    }
    expect(espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
    expect(usos).toEqual([]);
  });
});

describe("duplicados (R6)", () => {
  test("el mismo update_id se procesa una sola vez", async () => {
    const { enviados } = interceptarTelegram();
    const u = update();
    const { usos, entorno } = vigilarObjetos();
    expect((await llamar(solicitud(u), entorno)).status).toBe(200);
    expect((await llamar(solicitud(u), entorno)).status).toBe(200);
    expect(enviados).toHaveLength(1);
    expect(usos).toContain("getByName");
  });

  test("updates distintos sí se procesan", async () => {
    const { enviados } = interceptarTelegram();
    await llamar(solicitud(update()));
    await llamar(solicitud(update()));
    expect(enviados).toHaveLength(2);
  });
});

describe("lista blanca y chats privados (CA-2)", () => {
  test("chat no autorizado → 200, sin respuesta y sin tocar el estado", async () => {
    const { espia } = interceptarTelegram();
    const { usos, entorno } = vigilarObjetos();
    const respuesta = await llamar(solicitud(update({ chat: EXTRANO, texto: "/start" })), entorno);
    expect(respuesta.status).toBe(200);
    expect(espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
    expect(usos).toEqual([]);
  });

  test.each(["group", "supergroup"] as const)("%s → 200 sin respuesta, aunque el id esté autorizado", async (tipo) => {
    const { espia } = interceptarTelegram();
    const { usos, entorno } = vigilarObjetos({ ...env, TELEGRAM_CHAT_IDS: "-100123" });
    for (const chat of [-100123, DUENO]) {
      expect((await llamar(solicitud(update({ chat, tipo })), entorno)).status).toBe(200);
    }
    expect(espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
    expect(usos).toEqual([]);
  });

  test("la lista acepta comas y espacios, y no incluye al administrador (A4b-01)", () => {
    const ids = chatsAutorizados({ ...env, TELEGRAM_CHAT_IDS: " 1, 2\n3,,x ", TELEGRAM_CHAT_ID_ADMIN: "9" });
    expect([...ids].sort()).toEqual(["1", "2", "3"]);
  });

  test("sin lista configurada no se atiende a nadie", async () => {
    const { espia } = interceptarTelegram();
    await llamar(solicitud(update()), { ...env, TELEGRAM_CHAT_IDS: "", TELEGRAM_CHAT_ID_ADMIN: "" });
    expect(espia).not.toHaveBeenCalled();
  });
});

describe("200 inmediato (CA-3)", () => {
  test("responde antes de que termine el envío, que sigue en waitUntil", async () => {
    let liberar!: () => void;
    const pendiente = new Promise<void>((r) => (liberar = r));
    let enviado = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      await pendiente;
      enviado = true;
      return Response.json({ ok: true });
    });

    const ctx = createExecutionContext();
    const esperar = vi.spyOn(ctx, "waitUntil");
    const respuesta = await worker.fetch(
      solicitud(update()) as Request<unknown, IncomingRequestCfProperties>, env, ctx,
    );
    expect(respuesta.status).toBe(200);
    expect(esperar).toHaveBeenCalledTimes(1);
    expect(enviado).toBe(false);

    liberar();
    await waitOnExecutionContext(ctx);
    expect(enviado).toBe(true);
  });

  test("un fallo de Telegram no cambia el 200", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error(`https://api.telegram.org/bot${TOKEN}/sendMessage`));
    expect((await llamar(solicitud(update()))).status).toBe(200);
  });
});

describe("topes en el webhook (CA-9, CA-10)", () => {
  test("al pasar el límite diario, una respuesta fija y después silencio", async () => {
    const { enviados } = interceptarTelegram();
    const entorno = { ...env, LIMITE_MENSAJES_DIA: "2", LIMITE_MENSAJES_MINUTO: "100" };
    for (let i = 0; i < 4; i++) await llamar(solicitud(update()), entorno);
    expect(enviados.map((e) => e.text)).toEqual([DEL_MODELO, DEL_MODELO, TEXTOS.topeDia]);
  });

  test("al pasar el límite por minuto, aviso de esperar", async () => {
    const { enviados } = interceptarTelegram();
    const entorno = { ...env, LIMITE_MENSAJES_DIA: "100", LIMITE_MENSAJES_MINUTO: "1" };
    await llamar(solicitud(update()), entorno);
    await llamar(solicitud(update()), entorno);
    // Puede caer justo en el cambio de minuto; entonces los dos pasan.
    const textos = enviados.map((e) => e.text);
    expect([[DEL_MODELO, TEXTOS.topeMinuto], [DEL_MODELO, DEL_MODELO]]).toContainEqual(textos);
  });

  test("con el gasto del día en el tope, las preguntas reciben la respuesta fija y /start no", async () => {
    const { enviados, peticiones } = interceptarTelegram();
    const entorno = { ...env, PRESUPUESTO_DIARIO_USD: "0.001" };
    await sumarGasto(env, new Date(), 0.001);
    await llamar(solicitud(update()), entorno);
    await llamar(solicitud(update({ texto: "/start" })), entorno);
    expect(enviados.map((e) => e.text)).toEqual([TEXTOS.topeDia, TEXTOS.saludo]);
    // CA-9: pasado el tope no hay ni una llamada al modelo.
    expect(peticiones).toEqual([]);
  });

  test("con el gasto en 0 hay presupuesto", async () => {
    const { enviados } = interceptarTelegram();
    await llamar(solicitud(update()), { ...env, PRESUPUESTO_DIARIO_USD: "0.01" });
    expect(enviados.map((e) => e.text)).toEqual([DEL_MODELO]);
  });
});
