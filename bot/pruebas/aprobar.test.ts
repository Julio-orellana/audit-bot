/**
 * 004-b · Aprobación de apodos (T7), uso inmediato (R7), copia (T9) y la prueba de punta a punta
 * (T10). El producto nuevo es inventado y vive solo en el Postgres de las pruebas; Telegram y
 * OpenAI son simulados: cualquier otra dirección hace fallar la prueba.
 */
import { reset } from "cloudflare:test";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { apodosEn, sinApodos, textoRepetidos, textoRespaldo } from "../src/catalogo/aprobados";
import {
  botonesDe, entregar, masParecidos, revisarApodos, textoAgregado, textoGuardado, textoNoEstaba, textoNoVale, textoPalabra, textoPropuesta,
  textoQuitado, textoSinProducto, TEXTOS_APODOS,
} from "../src/catalogo/aprobar";
import { anotarNoEncontrados } from "../src/catalogo/no_encontrados";
import type { Apodo } from "../src/catalogo/proponer";
import type { Producto } from "../src/catalogo/validar";
import type { Env } from "../src/env";
import { estadoDelChat, estadoGlobal } from "../src/estado";
import { hashChat } from "../src/registro";
import { TEXTOS } from "../src/textos";
import {
  ADMIN, clavesKv, cuerpoDelProveedor, DUENO, env, envCon, llamar, periodo, SECRETO, solicitud, TOKEN, TUTEO, update, URL_OPENAI, type Paso,
} from "./utiles";

const base = env as unknown as { PRUEBAS_CON_BASE: string; PRUEBAS_BASE_ADMIN: string };
const CON_BASE = base.PRUEBAS_CON_BASE === "1" && base.PRUEBAS_BASE_ADMIN !== "";
const NUEVO = 900;
const entorno = envCon("openai", { TELEGRAM_CHAT_IDS: `${DUENO}, ${ADMIN}` });
/** Lunes 7/12/2026, 6:47 a. m. en Guatemala: cuando corre el cron. */
const LUNES = new Date("2026-12-07T12:47:00Z");
const DIA = 86_400_000;

interface Enviado { chat_id: number; text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } }

/** Telegram y OpenAI simulados. `guion`: lo que contesta el modelo, en orden. */
function red(guion: Paso[] = []) {
  const enviados: Enviado[] = [];
  const telegram: { metodo: string; cuerpo: Record<string, any> }[] = [];
  const archivos: FormData[] = [];
  const modelo: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url === URL_OPENAI) {
      modelo.push(JSON.parse(String(init!.body)));
      return Response.json(cuerpoDelProveedor("openai", guion[modelo.length - 1] ?? { texto: "GRACIAS" }));
    }
    if (!url.startsWith(`https://api.telegram.org/bot${TOKEN}/`)) throw new Error("dirección no simulada");
    const metodo = url.split("/").at(-1)!;
    if (metodo === "sendDocument") archivos.push(init!.body as FormData);
    else {
      const cuerpo = JSON.parse(String(init!.body));
      if (metodo === "sendMessage") enviados.push(cuerpo);
      else telegram.push({ metodo, cuerpo });
    }
    return Response.json({ ok: true, result: {} });
  });
  /** El dato del botón que dice `texto`, en el último mensaje o en el último cambio de botones. */
  const boton = (texto: string) => {
    const filas = [enviados.at(-1)?.reply_markup, telegram.findLast((t) => t.metodo === "editMessageReplyMarkup")?.cuerpo.reply_markup]
      .flatMap((m) => m?.inline_keyboard.flat() ?? []) as { text: string; callback_data: string }[];
    const b = filas.findLast((x) => x.text.includes(texto));
    if (!b) throw new Error(`no hay botón ${texto}`);
    return b.callback_data;
  };
  const avisos = () => telegram.flatMap((t) => (t.metodo === "answerCallbackQuery" && t.cuerpo.text ? [t.cuerpo.text as string] : []));
  return { enviados, telegram, archivos, modelo, boton, avisos };
}

let siguiente = 50_000;
const tocar = (data: string, chat = ADMIN, e: Env = entorno) => llamar(solicitud({
  update_id: siguiente++,
  callback_query: { id: "toque", from: { id: chat }, data, message: { message_id: 7, chat: { id: chat, type: "private" } } },
}), e);
const escribir = (texto: string, chat = ADMIN, e: Env = entorno) => llamar(solicitud(update({ chat, texto, updateId: siguiente++ })), e);
const chatDeJulio = async () => estadoDelChat(env, await hashChat(ADMIN, SECRETO));
const aprobados = () => estadoGlobal(env).aprobados();
const abiertas = async () => (await (await chatDeJulio()).propuestas()).filter((p) => p.abierta);

const limpio = (apodo: string): Apodo => ({ apodo, advertencias: [] });
const dudoso = (apodo: string): Apodo => ({ apodo, advertencias: ["sin_probar"] });
const proponer = (apodos: Apodo[], ahora = new Date()) =>
  entregar(entorno, ADMIN, { texto: "Producto nuevo", producto: { id: NUEVO, nombre: "Trueno Azul" }, parecidos: [], apodos }, ahora);

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** El producto inventado existe solo mientras corren estas pruebas. */
async function enLaBase(sql: string) {
  const admin = new Client({ connectionString: base.PRUEBAS_BASE_ADMIN });
  admin.on("error", () => {});
  await admin.connect();
  await admin.query(sql).finally(() => admin.end().catch(() => {}));
}
const borrar = `DELETE FROM public.inventario_producto WHERE id = ${NUEVO}`;

describe("sin la base", () => {
  test("los botones llevan solo el código y la acción, y caben en 64 bytes", async () => {
    const { enviados } = red();
    await proponer([limpio("truenito"), dudoso("rayito")]);
    const [fila] = enviados[0]!.reply_markup!.inline_keyboard;
    expect(fila!.map((b) => b.text)).toEqual(["✅ Aprobar", "✏️ Elegir", "❌ Rechazar"]);
    const [propuesta] = await abiertas();
    const { codigo } = propuesta!;
    for (const b of [...botonesDe(codigo, propuesta!), ...botonesDe(codigo, propuesta!, true)].flat()) {
      expect(b.callback_data).toMatch(/^apodo:[a-z]+\d?:[0-9a-f]{32}$/);
      expect(b.callback_data.length).toBeLessThanOrEqual(64);
    }
  });

  test.each<[string, number, Env]>([
    ["otro dueño", DUENO, entorno],
    ["el administrador fuera de TELEGRAM_CHAT_IDS", ADMIN, envCon("openai")],
  ])("CA-5: %s no cambia nada", async (_caso, chat, e) => {
    const { enviados, telegram, boton } = red();
    await proponer([limpio("truenito")]);
    const antes = await (await chatDeJulio()).propuestas();
    for (const accion of ["Aprobar", "Elegir", "Rechazar"]) await tocar(boton(accion), chat, e);
    expect([await (await chatDeJulio()).propuestas(), await aprobados(), enviados.length, telegram]).toEqual([antes, {}, 1, []]);
  });

  test("de otro dueño, \"quitar:\" es una pregunta como cualquiera", async () => {
    await estadoGlobal(env).cambiarAprobados({ truenito: NUEVO }, 1);
    const { modelo, enviados } = red();
    await escribir("quitar: truenito", DUENO);
    expect([modelo.length, enviados[0]!.text, await aprobados()]).toEqual([1, TEXTOS.cortesia, { truenito: NUEVO }]);
  });

  test("Rechazar archiva: no guarda nada, quita los botones y el código ya no sirve", async () => {
    const { enviados, telegram, boton, avisos } = red();
    await proponer([limpio("truenito")]);
    const [aprobar, rechazar] = [boton("Aprobar"), boton("Rechazar")];
    await tocar(rechazar);
    expect(enviados.at(-1)!.text).toBe(TEXTOS_APODOS.rechazada);
    expect(telegram.find((t) => t.metodo === "editMessageReplyMarkup")!.cuerpo.reply_markup).toEqual({ inline_keyboard: [] });
    await tocar(aprobar);
    expect([avisos(), await aprobados(), await abiertas()]).toEqual([[TEXTOS_APODOS.cerrada], {}, []]);
  });

  test("Elegir: marcar dos veces lo mismo no lo deshace, y sin ninguno marcado no se cierra", async () => {
    const { boton, avisos } = red();
    await proponer([limpio("truenito"), dudoso("rayito")]);
    await tocar(boton("Elegir"));
    const [desmarcar, marcar] = [boton("✅ truenito"), boton("⬜ rayito")];
    for (const b of [desmarcar, desmarcar, marcar, marcar]) await tocar(b);
    expect((await abiertas())[0]!.apodos.map((a) => a.marcado)).toEqual([false, true]);
    await tocar(boton("✅ rayito"));
    await tocar(boton("Guardar"));
    expect([avisos(), (await abiertas()).length]).toEqual([[TEXTOS_APODOS.marqueUno], 1]);
  });

  test("si la base no contesta, no se guarda nada y el botón sigue sirviendo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { boton, avisos } = red();
    await proponer([limpio("truenito")]);
    await tocar(boton("Aprobar"), ADMIN, { ...entorno, HYPERDRIVE: undefined as never });
    expect([avisos(), await aprobados(), (await abiertas()).length]).toEqual([[TEXTOS_APODOS.noGuardado], {}, 1]);
  });

  test("\"agregar:\" sin haber tocado Elegir lo explica", async () => {
    const { enviados, modelo } = red();
    await proponer([limpio("truenito")]);
    await escribir("agregar: rayito");
    expect([enviados.at(-1)!.text, modelo]).toEqual([TEXTOS_APODOS.sinEleccion, []]);
  });

  test("CA-8: recordatorio a los 3 días, archivo a los 7 y nada aprobado", async () => {
    const { enviados } = red();
    const creada = new Date(LUNES.getTime() - 6 * DIA + 10 * 60_000); // Martes, 10 minutos después del cron.
    await proponer([limpio("truenito")], creada);
    const dia = (n: number) => revisarApodos(entorno, new Date(creada.getTime() - 10 * 60_000 + n * DIA));
    const cuantos = [];
    for (const n of [1, 2, 3, 4, 6]) cuantos.push((await dia(n), enviados.length));
    expect(cuantos).toEqual([1, 1, 2, 2, 2]);
    expect(enviados[1]!.text).toBe(`${TEXTOS_APODOS.recordatorio}\n\nProducto nuevo`);
    expect(enviados[1]!.reply_markup).toEqual(enviados[0]!.reply_markup);
    expect(await abiertas()).toHaveLength(1);
    await dia(7);
    expect([await abiertas(), enviados.length, await aprobados()]).toEqual([[], 2, {}]);
  });

  test("cambios simultáneos: no se pisan, y cada versión anterior queda en KV con su fecha", async () => {
    await Promise.all([["truenito", 1], ["rayito", 2], ["centella", 3]].map(([a, id], i) => estadoGlobal(env).cambiarAprobados({ [a!]: Number(id) }, LUNES.getTime() + i)));
    expect(await env.ESTADO.get("sinonimos:aprobados", "json")).toEqual({ truenito: 1, rayito: 2, centella: 3 });
    const claves = (await clavesKv()).filter((k) => k.startsWith("sinonimos:respaldo:"));
    expect(claves[0]).toMatch(/^sinonimos:respaldo:2026-12-07T12:47:00\.000Z:[0-9a-f-]{36}$/);
    expect(await Promise.all(claves.map((k) => env.ESTADO.get(k, "json")))).toEqual([{}, { truenito: 1 }, { truenito: 1, rayito: 2 }]);
    const { keys } = await env.ESTADO.list({ prefix: "sinonimos:respaldo:" });
    expect(keys[0]!.expiration! - Date.now() / 1000).toBeGreaterThan(89 * 86_400);
  });

  test("los lunes manda el JSON completo, solo si el chat está en la lista; sin apodos, nada", async () => {
    const { archivos, enviados } = red();
    await revisarApodos(entorno, LUNES);
    await estadoGlobal(env).cambiarAprobados({ truenito: NUEVO, gallito: 1 }, 1);
    await revisarApodos(envCon("openai"), LUNES);
    await revisarApodos(entorno, new Date(LUNES.getTime() + DIA));
    expect(archivos).toHaveLength(0);
    await revisarApodos(entorno, LUNES);
    expect([archivos[0]!.get("chat_id"), archivos[0]!.get("caption")]).toEqual([String(ADMIN), textoRespaldo(2)]);
    const archivo = archivos[0]!.get("document") as unknown as File;
    expect([archivo.name, JSON.parse(await archivo.text())]).toEqual(["apodos-2026-12-07.json", { truenito: NUEVO, gallito: 1 }]);
    // "gallito" ya está en el diccionario del repositorio: gana ese, y se avisa.
    expect(enviados.map((e) => e.text)).toEqual([textoRepetidos(["gallito"])]);
  });

  test("qué apodos dice una pregunta", () => {
    const lista = { truenito: 1, "truenito negro": 2, gallito: 3 };
    expect(apodosEn("¿Cuántos TRUENITOS negros y gallitos hay?", lista)).toEqual(["truenito negro"]);
    expect(apodosEn("¿cuántas cervezas hay?", lista)).toEqual([]);
    expect(sinApodos("¿cuántos gallitos cero hay?", ["gallito cero"])).not.toContain("gallito");
  });

  test("los 5 más parecidos a una palabra mal escrita, solo activos", () => {
    const p = (id: number, nombre: string, activo = true): Producto => ({ id, nombre, categoria: "Cervezas", activo, base: null, factor: 1 });
    const catalogo = ["Marinero", "Trueno Azul", "Zarpazo", "Brumosa Light", "Centella", "Rayo"].map((n, i) => p(i + 1, n));
    const parecidos = masParecidos("truemo", [...catalogo, p(9, "Truemo", false)]);
    expect([parecidos.length, parecidos[0]]).toEqual([5, { id: 2, nombre: "Trueno Azul" }]);
  });

  test("los textos tratan de usted y llevan comillas rectas, también en los botones", () => {
    const angular = String.fromCharCode(0xab) + "Trueno" + String.fromCharCode(0xbb);
    const producto: Producto = { id: 1, nombre: angular, categoria: "Licores", activo: true, base: null, factor: 1 };
    const textos = [
      ...Object.values(TEXTOS_APODOS), textoPropuesta(producto, [dudoso("x")]), textoPalabra("x"), textoGuardado(["x"], angular), textoSinProducto(angular),
      ...(["corto", "largo", "generico", "diccionario", "categoria", "producto"] as const).map((m) => textoNoVale("x", m)),
      textoAgregado("x"), textoQuitado(["x"]), textoNoEstaba("x"), textoRespaldo(1), textoRepetidos(["x"]),
      ...botonesDe("0", { texto: "", producto: null, parecidos: [{ id: 1, nombre: angular }], apodos: [] }).flat().map((b) => b.text),
    ];
    for (const texto of textos) {
      expect(texto).not.toMatch(/[«»]/);
      expect(texto).not.toMatch(TUTEO);
    }
  });
});

describe.skipIf(!CON_BASE)("con un producto nuevo inventado en la base", () => {
  beforeAll(() => enLaBase(`${borrar}; INSERT INTO public.inventario_producto
    (id, nombre, precio_venta_actual, activo, creado_en, categoria_id, producto_base_id, factor_equivalencia)
    VALUES (${NUEVO}, 'Trueno Azul', 40, true, now(), 3, NULL, 1)`));
  afterAll(() => enLaBase(borrar));

  const pregunta = "¿cuántos truenitos se vendieron ayer?";
  const ventas: Paso = { llamadas: [{ nombre: "ventas", argumentos: { producto_ids: [NUEVO], categorias: null, periodo: periodo("ayer"), orden: null, limite: null } }] };
  const busca: Paso = { llamadas: [{ nombre: "buscar_productos", argumentos: { texto: "truenito" } }] };
  const recibido = (cuerpo: Record<string, unknown> | undefined) => JSON.stringify(cuerpo?.input);

  test("T10: propuesta → Aprobar → la pregunta encuentra el producto → quitar → ya no", async () => {
    const idea: Paso = { texto: JSON.stringify({ apodos: ["truenito"], preguntas: [{ apodo: "truenito", texto: pregunta }] }) };
    const { enviados, modelo, boton } = red([idea, ventas, ventas, { texto: "SIN_DATO" }, busca, { texto: "SIN_DATO" }]);
    const interno = solicitud({ ids: [NUEVO] }, { ruta: "/interno/proponer", secreto: null });
    interno.headers.set("X-Interno-Secreto", "interno-de-prueba");
    expect(await (await llamar(interno, entorno)).json()).toEqual({ faltan: [], pendientes: [] });
    expect(enviados[0]!.text).toContain('Producto nuevo: "Trueno Azul"');
    expect(await aprobados(), "nada se aprueba solo").toEqual({});

    await tocar(boton("Aprobar"));
    expect(enviados.at(-1)!.text).toBe(textoGuardado(["truenito"], "Trueno Azul"));
    expect(await env.ESTADO.get("sinonimos:aprobados", "json")).toEqual({ truenito: NUEVO });

    // CA-6: la siguiente pregunta, de cualquier dueño, ya lleva el producto.
    await escribir(pregunta, DUENO);
    expect(recibido(modelo[2])).toContain(`\\"producto_id\\":${NUEVO}`);

    // CA-7: al quitarlo, ni la búsqueda previa ni la del modelo lo encuentran.
    const hasta = modelo.length;
    await escribir("Quitar: Truenitos");
    expect(enviados.at(-1)!.text).toBe(textoQuitado(["truenito"]));
    await escribir(pregunta, DUENO);
    expect(modelo.length).toBeGreaterThan(hasta);
    for (const m of modelo.slice(hasta)) expect(recibido(m)).not.toContain(`producto_id\\":${NUEVO}`);
    await escribir("quitar: truenito");
    expect(enviados.at(-1)!.text).toBe(textoNoEstaba("truenito"));
  });

  test("los apodos aprobados se leen una vez por mensaje, aunque el modelo busque tres veces", async () => {
    await estadoGlobal(env).cambiarAprobados({ truenito: NUEVO }, 1);
    const { modelo } = red([busca, busca, busca, { texto: "SIN_DATO" }]);
    let lecturas = 0;
    const GLOBAL = { getByName: (nombre: string) => new Proxy(env.GLOBAL.getByName(nombre), {
      get: (objeto, clave) => (...argumentos: unknown[]) => {
        if (clave === "aprobados") lecturas++;
        return (objeto as any)[clave](...argumentos);
      },
    }) };
    await escribir(pregunta, DUENO, { ...entorno, GLOBAL: GLOBAL as never });
    expect(modelo.length).toBeGreaterThan(2);
    expect(lecturas).toBe(1);
  });

  test("Aprobar guarda los que no tienen advertencia; los demás piden Elegir", async () => {
    const { enviados, boton } = red();
    await proponer([limpio("truenito"), dudoso("rayito")]);
    const aprobar = boton("Aprobar");
    await Promise.all([tocar(aprobar), tocar(aprobar)]);
    expect(await aprobados()).toEqual({ truenito: NUEVO });
    // Dos toques simultáneos: una confirmación y una sola lista para elegir.
    expect(enviados).toHaveLength(3);
    expect(enviados.at(-1)!.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["⬜ rayito", "💾 Guardar", "❌ Rechazar"]);
    await tocar(boton("rayito"));
    await tocar(boton("Guardar"));
    expect([await aprobados(), await abiertas()]).toEqual([{ truenito: NUEVO, rayito: NUEVO }, []]);
  });

  test("\"agregar:\" pasa por las reglas y entra a la propuesta en la que está eligiendo", async () => {
    const { enviados, boton } = red();
    await proponer([limpio("truenito")]);
    await tocar(boton("Elegir"));
    await escribir("agregar: grande");
    expect(enviados.at(-1)!.text).toBe(textoNoVale("grande", "generico"));
    await escribir("agregar: Michelada");
    expect(enviados.at(-1)!.text).toBe(textoNoVale("michelada", "diccionario"));
    await escribir("Agregar: Rayito");
    expect(enviados.at(-1)!.text).toBe(textoAgregado("rayito"));
    expect(await aprobados(), "todavía no se guarda").toEqual({});
    await tocar(boton("Guardar"));
    expect(await aprobados()).toEqual({ truenito: NUEVO, rayito: NUEVO });
  });

  test("las reglas se miran otra vez al aprobar: el catálogo y los apodos pudieron cambiar", async () => {
    const { enviados, boton } = red();
    await proponer([limpio("truenito"), limpio("rayito")]);
    await estadoGlobal(env).cambiarAprobados({ rayito: 4 }, 1);
    await tocar(boton("Aprobar"));
    expect(enviados.at(-1)!.text).toBe(`${textoGuardado(["truenito"], "Trueno Azul")}\n${textoNoVale("rayito", "diccionario")}`);
    expect(await aprobados()).toEqual({ truenito: NUEVO, rayito: 4 });
  });

  test("T8: una palabra no encontrada se aprueba al elegir su producto, y una rechazada no vuelve", async () => {
    const { enviados } = red();
    const proponerPalabras = async () => {
      const interno = solicitud({ ids: [] }, { ruta: "/interno/proponer", secreto: null });
      interno.headers.set("X-Interno-Secreto", "interno-de-prueba");
      await llamar(interno, entorno);
    };
    for (const _ of [1, 2]) await anotarNoEncontrados(env, ["truemo", "zumbador"], new Date());
    await proponerPalabras();
    expect(enviados.map((e) => e.text).sort()).toEqual([textoPalabra("truemo"), textoPalabra("zumbador")]);
    const [truemo, zumbador] = ["truemo", "zumbador"].map((t) => enviados.find((e) => e.text.includes(t))!.reply_markup!.inline_keyboard.flat());
    expect(truemo![0]!.text).toBe("Trueno Azul");
    expect(truemo!.length).toBeLessThanOrEqual(6);
    await tocar(truemo![0]!.callback_data);
    await tocar(zumbador!.at(-1)!.callback_data);
    expect(await aprobados()).toEqual({ truemo: NUEVO });

    const hasta = enviados.length;
    for (const _ of [1, 2]) await anotarNoEncontrados(env, ["zumbador"], new Date());
    await proponerPalabras();
    expect(enviados).toHaveLength(hasta);
  });
});
