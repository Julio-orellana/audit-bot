/**
 * Las pruebas de la auditoría de seguridad A2 del bot (29/11/2026), una sección por
 * hallazgo corregido. Comprueban el comportamiento ya corregido; lo diferido (A2-04 con
 * Durable Objects y A2-10) está en 003 tasks.md.
 *
 * Nada sale a la red: Telegram y el proveedor del modelo están simulados (utiles.ts).
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import gitignore from "../../.gitignore?raw";
import paquete from "../package.json";
import leeme from "../README.md";
import { leerOpciones, opcionesParaGuardar, type Opcion } from "../src/aclaracion";
import * as guarda from "../src/guarda_cifras";
import { afirmaUnDato, cifrasConRespaldo, extraerCifras, revisarCifras } from "../src/guarda_cifras";
import type { Env } from "../src/env";
import { crearContexto, ejecutarHerramienta, HERRAMIENTAS } from "../src/herramientas";
import { MAX_CUERPO_BYTES, MAX_PREGUNTA, PLAZO_ENTREGA_MS, procesar } from "../src/index";
import { textoVisible } from "../src/pregunta";
import { depurar, FUNCION_DESCONOCIDA, FUNCIONES_INTERNAS, hashChat } from "../src/registro";
import { claveUltima, consultasParaRecordar, guardarUltima, leerUltima } from "../src/seguimiento";
import { enviarMensaje, esUpdate, TIEMPO_ENVIO_MS } from "../src/telegram";
import { TEXTOS } from "../src/textos";
import { claves, momentoGuatemala } from "../src/topes";
import { DUENO, SECRETO, clavesKv, env, interceptarRed, llamar, periodo, solicitud, update } from "./utiles";

const AHORA = new Date("2026-11-29T18:00:00Z");
const mensajeDe = (text: string) => ({ message_id: 1, chat: { id: DUENO, type: "private" as const }, text });
let siguienteUpdate = 900_000;

/**
 * Un KV en memoria que anota cada operación, para comprobar QUÉ se escribe y EN QUÉ ORDEN.
 * No tiene latencia de réplica: es el caso más favorable para KV.
 */
function kvEnMemoria() {
  const datos = new Map<string, { valor: string; metadata?: unknown }>();
  const operaciones: string[] = [];
  const kv = {
    async get(clave: string) {
      operaciones.push(`get ${clave}`);
      return datos.get(clave)?.valor ?? null;
    },
    async put(clave: string, valor: string, opciones?: { metadata?: unknown }) {
      operaciones.push(`put ${clave}`);
      datos.set(clave, { valor, metadata: opciones?.metadata });
    },
    async delete(clave: string) {
      operaciones.push(`delete ${clave}`);
      datos.delete(clave);
    },
    async list(opciones: { prefix?: string } = {}) {
      operaciones.push(`list ${opciones.prefix ?? ""}`);
      const keys = [...datos].filter(([clave]) => clave.startsWith(opciones.prefix ?? ""))
        .map(([name, { metadata }]) => ({ name, metadata }));
      return { keys, list_complete: true, cacheStatus: null };
    },
  };
  const entorno: Env = { ...env, ESTADO: kv as unknown as KVNamespace };
  const escrituras = () => operaciones.filter((o) => !o.startsWith("get ") && !o.startsWith("list "));
  return { datos, operaciones, escrituras, entorno };
}

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ------------------------------------------------------------------ A2-12 y A2-13 (configuración)

describe("A2-12 · secretos locales de cada entorno de Wrangler", () => {
  test("el repositorio ignora .dev.vars y sus variantes por entorno", () => {
    const lineas = gitignore.split(/\r?\n/);
    expect(lineas).toContain(".dev.vars");
    expect(lineas).toContain(".dev.vars.*");
  });
});

describe("A2-13 · el CLI del despliegue está fijado en el proyecto", () => {
  test("wrangler tiene versión exacta en devDependencies", () => {
    expect(String(Reflect.get(paquete.devDependencies, "wrangler") ?? "")).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("el README no usa un wrangler resuelto fuera del lockfile", () => {
    const comandos = leeme.split("\n").filter((l) => /^\s*(?:npx|npm exec)\b.*\bwrangler\b/.test(l));
    expect(comandos.length).toBeGreaterThan(0);
    for (const comando of comandos) expect(comando, comando).toMatch(/^\s*npx --no-install wrangler\b/);
  });
});

// ------------------------------------------------------------------ A2-14

describe("A2-14 · el validador de un update exige el mensaje completo", () => {
  const mensaje = { message_id: 1, chat: { id: DUENO, type: "private" }, text: "Hola" };

  test("un mensaje bien formado pasa, con texto o sin él", () => {
    expect(esUpdate({ update_id: 1, message: mensaje })).toBe(true);
    expect(esUpdate({ update_id: 1, message: { message_id: 1, chat: mensaje.chat, photo: [] } })).toBe(true);
    expect(esUpdate({ update_id: 1 })).toBe(true);
  });

  test.each([
    ["sin message_id", { chat: mensaje.chat, text: "Hola" }],
    ["message_id que no es un entero", { ...mensaje, message_id: "1" }],
    ["tipo de chat desconocido", { ...mensaje, chat: { id: DUENO, type: "privado" } }],
    ["chat sin tipo", { ...mensaje, chat: { id: DUENO } }],
    ["id de chat que no es un entero", { ...mensaje, chat: { id: String(DUENO), type: "private" } }],
    ["texto que no es texto", { ...mensaje, text: 7 }],
    ["texto más largo de lo que deja Telegram", { ...mensaje, text: "a".repeat(4097) }],
  ])("%s → no es un update válido", (_caso, message) => {
    expect(esUpdate({ update_id: 1, message })).toBe(false);
  });
});

// ------------------------------------------------------------------ A2-09

describe("A2-09 · el cuerpo se limita antes de interpretarlo", () => {
  test("un tamaño declarado excesivo se descarta sin leer el cuerpo", async () => {
    const red = interceptarRed();
    const req = solicitud(update());
    req.headers.set("content-length", "100000000");
    const json = vi.spyOn(req, "json");
    const respuesta = await llamar(req);
    expect(respuesta.status).toBe(200);
    expect(json).not.toHaveBeenCalled();
    expect(req.bodyUsed).toBe(false);
    expect(red.espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
  });

  test.each(["-1", "1e3", "muchos", ""])("un tamaño declarado ilegible (%j) también se descarta", async (declarado) => {
    const red = interceptarRed();
    const req = solicitud(update());
    req.headers.set("content-length", declarado);
    expect((await llamar(req)).status).toBe(200);
    expect(red.espia).not.toHaveBeenCalled();
  });

  test("sin el encabezado se cuentan los bytes reales: un cuerpo que pasa del tope no se interpreta", async () => {
    const red = interceptarRed();
    const enorme = JSON.stringify({ ...update(), relleno: "x".repeat(MAX_CUERPO_BYTES) });
    const flujo = new ReadableStream<Uint8Array>({
      start(control) {
        control.enqueue(new TextEncoder().encode(enorme));
        control.close();
      },
    });
    const base = solicitud(update());
    const req = new Request(base.url, { method: "POST", headers: base.headers, body: flujo, duplex: "half" } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    expect((await llamar(req)).status).toBe(200);
    expect(red.espia).not.toHaveBeenCalled();
    expect(await clavesKv()).toEqual([]);
  });

  test("un cuerpo normal por debajo del tope se atiende", async () => {
    const red = interceptarRed();
    await llamar(solicitud(update({ texto: "/ayuda" })));
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.ayuda]);
  });

  test("una «pregunta» más larga que una pregunta no se le entrega al modelo", async () => {
    const red = interceptarRed();
    await llamar(solicitud(update({ texto: "¿cuánto se vendió ayer? ".repeat(60) })));
    expect("¿cuánto se vendió ayer? ".repeat(60).length).toBeGreaterThan(MAX_PREGUNTA);
    expect(red.peticiones).toEqual([]);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.muyLargo]);
  });
});

// ------------------------------------------------------------------ A2-11

describe("A2-11 · el envío a Telegram usa el tiempo que queda", () => {
  test("con el tiempo del turno consumido, el envío recibe solo el margen restante", async () => {
    const red = interceptarRed();
    const simulado = red.espia.getMockImplementation()!;
    const timeout = vi.spyOn(AbortSignal, "timeout");
    let reloj = 0;
    red.espia.mockImplementation(async (entrada, init) => {
      const respuesta = await simulado(entrada, init);
      if (String(entrada).endsWith("/responses")) reloj = 24_999;
      return respuesta;
    });
    await procesar(env, siguienteUpdate++, mensajeDe("Hola"), AHORA, { reloj: () => reloj });
    expect(red.enviados).toHaveLength(1);
    const concedido = Number(timeout.mock.calls.at(-1)?.[0]);
    expect(concedido).toBe(PLAZO_ENTREGA_MS - 24_999);
    expect(concedido).toBeLessThanOrEqual(5_001);
  });

  test("con tiempo de sobra, un envío no espera más de 10 s", async () => {
    interceptarRed();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect(await enviarMensaje(env, DUENO, "hola", { vence: 60_000, reloj: () => 0 })).toEqual({ ok: true });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([TIEMPO_ENVIO_MS]);
  });

  test("cada trozo de un mensaje largo recibe lo que queda, no 10 s nuevos; sin tiempo, no se envía", async () => {
    const red = interceptarRed();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    let reloj = 0;
    const simulado = red.espia.getMockImplementation()!;
    red.espia.mockImplementation(async (entrada, init) => {
      reloj += 4_000; // cada sendMessage «tarda» 4 s
      return simulado(entrada, init);
    });
    const largo = Array.from({ length: 2_100 }, () => "palabra").join(" "); // 3 trozos
    const envio = await enviarMensaje(env, DUENO, largo, { vence: 7_000, reloj: () => reloj });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([7_000, 3_000]);
    expect(red.enviados).toHaveLength(2);
    expect(envio).toEqual({ ok: false, sinTiempo: true });
  });
});

// ------------------------------------------------------------------ A2-06

/** Los registros de `procesar`, ya leídos como JSON. */
function capturarRegistros() {
  const lineas: string[] = [];
  for (const metodo of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
      lineas.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  return { lineas, leer: () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>) };
}

describe("A2-06 · `funcion` del registro es una lista cerrada", () => {
  test("una etiqueta ajena al vocabulario se sustituye, aunque tenga forma de nombre", () => {
    expect(depurar({ evento: "herramienta", funcion: "muestra_sintetica" }).funcion).toBe(FUNCION_DESCONOCIDA);
    expect(depurar({ evento: "mensaje", funcion: "clave_secreta_abc" }).funcion).toBe(FUNCION_DESCONOCIDA);
    // Lo que ni siquiera tiene forma de nombre sigue sin salir.
    expect(depurar({ evento: "mensaje", funcion: "¿cuántas hay?" })).toEqual({ evento: "mensaje" });
  });

  test("las 6 herramientas y los motivos internos salen tal cual", () => {
    for (const funcion of [...HERRAMIENTAS.map((h) => h.name), ...FUNCIONES_INTERNAS]) {
      expect(depurar({ evento: "mensaje", funcion }).funcion).toBe(funcion);
    }
  });

  test("de punta a punta: el nombre de herramienta que inventa el proveedor no llega al registro", async () => {
    interceptarRed([
      { llamadas: [{ nombre: "dato_del_dueno_filtrado", argumentos: {} }] },
      { texto: "No pude consultar eso." },
    ]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿cuánto se vendió ayer?"), AHORA);
    expect(registros.lineas.join("\n")).not.toContain("dato_del_dueno_filtrado");
    expect(registros.leer()).toContainEqual(expect.objectContaining({
      evento: "herramienta", funcion: FUNCION_DESCONOCIDA, error_herramienta: "herramienta_desconocida",
    }));
  });
});

// ------------------------------------------------------------------ A2-01

describe("A2-01 · la pregunta solo respalda el mismo dato, con su tipo; los errores, nada", () => {
  const RESUMEN = { vendio: { actual: "575.00" }, productos_vendidos: { actual: 67 } };
  const VENTAS = { productos_base: [{ producto_base: "Gallo", base_unidades: 22, base_importe: "500.00" }] };
  const revisar = (respuesta: string, pregunta: string, resultados: unknown[] = []) =>
    revisarCifras(respuesta, { resultados, pregunta });

  test("una cantidad pedida no certifica ventas en quetzales", () => {
    expect(revisar("Ventas: Q3.", "Muestre los 3 productos principales").ok).toBe(false);
    expect(revisar("El total fue de Q3.", "Muestre los 3 productos principales").sinRespaldo).toEqual(["q:3"]);
  });

  test("los límites de un error de validación no son cantidades del negocio", () => {
    const error = { error: { codigo: "limite_fuera_de_rango", minimo: 1, maximo: 20 } };
    const respaldo = cifrasConRespaldo({ pregunta: "", resultados: [error] });
    expect(respaldo.cantidad.size).toBe(0);
    expect(revisar("Quedan 20 Gallos.", "", [error]).ok).toBe(false);
  });

  test("ningún metadato de un error respalda una cifra: ni los nombres que repite ni un campo con nombre de dato", () => {
    const errores = [
      { error: { codigo: "categoria_desconocida", desconocidas: ["oferta 2x1 a 40"], validas: ["Cervezas", "Tragos 3x100"] } },
      { error: { codigo: "demasiados_productos", maximo: 20, importe: "999.00", cantidad: 15, porcentaje: 12 } },
    ];
    const respaldo = cifrasConRespaldo({ pregunta: "", resultados: errores });
    for (const tipo of ["dinero", "cantidad", "porcentaje", "dias"] as const) expect(respaldo[tipo].size, tipo).toBe(0);
    expect(respaldo.fechas).toEqual([]);
    for (const respuesta of ["Se vendieron 40.", "Hay 100 tragos.", "Vendió Q999.", "Subió 12%.", "Puedo mostrar hasta 20."]) {
      expect(revisar(respuesta, "", errores).ok, respuesta).toBe(false);
    }
  });

  test("un error junto a un resultado bueno: el bueno respalda; el error, no", () => {
    const error = { error: { codigo: "limite_fuera_de_rango", minimo: 1, maximo: 20 } };
    expect(revisar("De Gallo se vendieron 22 (Q500).", "", [error, VENTAS]).ok).toBe(true);
    expect(revisar("De Gallo se vendieron 20.", "", [error, VENTAS]).sinRespaldo).toEqual(["c:20"]);
  });

  test("el texto que se buscó es un eco de la conversación: no respalda cifras", () => {
    const busqueda = { texto_buscado: "gallo 40", productos: [{ producto_id: 1, nombre: "Gallo", precio_venta_actual: "20.00" }] };
    expect(revisar("Gallo cuesta Q20.", "", [busqueda]).ok).toBe(true);
    expect(revisar("Hay 40 Gallos.", "", [busqueda]).ok).toBe(false);
  });

  test("el mismo dato que escribió el dueño, con su tipo, sí pasa", () => {
    expect(revisar("Estos son los 5 más vendidos.", "dame el top cinco").ok).toBe(true);
    expect(revisar("Estos son los 5 más vendidos.", "dame los 5 más vendidos").ok).toBe(true);
    expect(revisar("Todavía no llega a Q1,000: vendió Q575.", "¿ya llegamos a Q1,000?", [RESUMEN]).ok).toBe(true);
    expect(revisar("Sí, ya pasó de Q500: vendió Q575.", "¿ya pasamos de 500 quetzales?", [RESUMEN]).ok).toBe(true);
    expect(revisar("No tengo datos de hace 400 días.", "¿y hace 400 días?").ok).toBe(true);
    expect(revisar("No tengo datos de los últimos 400 días.", "¿y los últimos 400?").ok).toBe(true);
    expect(revisar("No encuentro ventas del 15 de noviembre.", "¿cuánto se vendió el 15 de noviembre?").ok).toBe(true);
  });

  test.each([
    ["una cantidad como importe", "Vendió Q5 en total.", "dame el top 5"],
    ["un importe como cantidad", "Se vendieron 1,000 cervezas.", "¿ya llegamos a Q1,000?"],
    ["un importe como porcentaje", "Subió 1,000%.", "¿ya llegamos a Q1,000?"],
    ["unos días como cantidad", "Se vendieron 400.", "¿y hace 400 días?"],
    ["el día de una fecha como cantidad", "Se vendieron 15 cervezas.", "¿cuánto se vendió el 15 de noviembre?"],
    ["el año de una fecha como importe", "Vendió Q2,026.", "¿cómo nos fue en noviembre de 2026?"],
    ["una hora como cantidad", "Quedan 7 cervezas.", "¿y a las 7:00?"],
  ])("el número de la pregunta no cambia de tipo: %s", (_caso, respuesta, pregunta) => {
    expect(revisar(respuesta, pregunta, [VENTAS]).ok).toBe(false);
  });

  test.each([
    ["lo vendido", "Sí, ya vendió Q1,000.", "¿ya llegamos a Q1,000?"],
    ["lo vendido, en unidades", "Sí, se vendieron 40 Gallos.", "¿se vendieron 40 gallos ayer?"],
    ["lo vendido, con la medida detrás", "Sí: 40 Gallos vendidos.", "¿se vendieron 40 gallos ayer?"],
    ["las existencias", "Quedan 24 cervezas.", "¿quedan las 24 que compramos?"],
    ["las existencias, con «hay»", "Sí, hay 24.", "¿quedan las 24 que compramos?"],
    ["las existencias, con la medida detrás", "Son 24 en bodega.", "¿quedan las 24 que compramos?"],
    ["la ganancia", "La ganancia fue de Q300.", "¿ganamos Q300?"],
    ["la ganancia, con la medida detrás", "Sí: Q300 de ganancia.", "¿ganamos Q300?"],
    ["un total", "El total es Q1,000.", "¿ya llegamos a Q1,000?"],
    ["lo que se lleva", "Llevan Q1,000.", "¿ya llegamos a Q1,000?"],
  ])("un número de la pregunta nunca vale como dato del negocio: %s", (_caso, respuesta, pregunta) => {
    // Los resultados no traen esa cifra: solo estaba en la pregunta.
    expect(revisar(respuesta, pregunta, [RESUMEN, VENTAS]).ok).toBe(false);
  });

  test("si los resultados SÍ traen la cifra, afirmarla es correcto", () => {
    expect(revisar("Sí, se vendieron 22 Gallos.", "¿se vendieron 22 gallos ayer?", [VENTAS]).ok).toBe(true);
    expect(revisar("No: se vendieron 22, no 40.", "¿se vendieron 40 gallos ayer?", [VENTAS]).ok).toBe(true);
    expect(revisar("Sí, ya vendió Q575.", "¿ya llegamos a Q575?", [RESUMEN]).ok).toBe(true);
  });

  test("`afirmaUnDato` mira solo las palabras pegadas a la cifra, dentro de su frase", () => {
    const afirma = (frase: string, cual = 0) => {
      const { analizado, lugares } = extraerCifras(frase);
      return afirmaUnDato(analizado, lugares[cual]![0], lugares[cual]![1]);
    };
    for (const frase of ["Se vendieron 40.", "Quedan 40", "hay 40", "Vendió Q40", "40 vendidos", "40 unidades vendidas", "Q40 de ganancia", "Ventas: Q40"]) {
      expect(afirma(frase), frase).toBe(true);
    }
    for (const frase of ["Estos son los 5 más vendidos.", "El top 5 de ayer", "Todavía no llega a Q1,000", "Ya pasó de Q500", "No tengo datos de hace 400 días"]) {
      expect(afirma(frase), frase).toBe(false);
    }
    // La coma corta la frase: en «se vendieron 22, no 40» solo el 22 va afirmado.
    expect([afirma("Se vendieron 22, no 40.", 0), afirma("Se vendieron 22, no 40.", 1)]).toEqual([true, false]);
  });
});

// ------------------------------------------------------------------ A2-03

describe("A2-03 · el seguimiento guarda solo parámetros efectivos", () => {
  /** Un contexto sin base: `categorias.sql` devuelve el catálogo de abajo y lo demás, nada. */
  const CATALOGO = [
    { categoria_id: 1, categoria: "Cervezas", categoria_busqueda: "cervezas" },
    { categoria_id: 2, categoria: "Cubetazos", categoria_busqueda: "cubetazos" },
  ];
  const contexto = () => crearContexto({ consulta: async (nombre: string) => (nombre === "categorias" ? CATALOGO : []) } as never, AHORA);
  const BASE = { producto_ids: [1], categorias: null, orden: null, limite: null };
  const ejecutar = async (nombre: string, argumentos: unknown, ronda = 1) => {
    const resultado = await ejecutarHerramienta(nombre, argumentos, contexto()) as Record<string, unknown>;
    expect(resultado, nombre).not.toHaveProperty("error");
    return { ronda, nombre, argumentos, resultado, duracionMs: 1 };
  };

  test("una categoría que el servidor ignoró no se guarda", async () => {
    const argumentos = { ...BASE, periodo: null, categorias: ["anotación de prueba"] };
    const guardado = consultasParaRecordar([await ejecutar("ventas", argumentos)]);
    expect(JSON.stringify(guardado)).not.toContain("anotación de prueba");
    expect(guardado).toEqual([{ funcion: "ventas", parametros: { ...BASE, periodo: null } }]);
  });

  test("lo que el servidor ignoró queda en null: orden y límite con productos, límite sin orden", async () => {
    const ventas = await ejecutar("ventas", { producto_ids: [2, 2, 1], categorias: null, periodo: periodo("ayer"), orden: "menos", limite: 3 });
    const existencias = await ejecutar("existencias", { ...BASE, limite: 7 });
    expect(consultasParaRecordar([ventas, existencias])).toEqual([
      { funcion: "ventas", parametros: { producto_ids: [2, 1], categorias: null, periodo: periodo("ayer"), orden: null, limite: null } },
      { funcion: "existencias", parametros: BASE },
    ]);
  });

  test("las categorías se guardan con el nombre del catálogo, no como las escribió el modelo", async () => {
    const pedidas = ["  CERVEZA ", "cubetazos"];
    const ventas = await ejecutar("ventas", { producto_ids: null, categorias: pedidas, periodo: null, orden: null, limite: null });
    const existencias = await ejecutar("existencias", { producto_ids: null, categorias: pedidas, orden: null, limite: null });
    const guardado = consultasParaRecordar([ventas, existencias]);
    expect(guardado.map((c) => (c.parametros as { categorias: string[] }).categorias.sort())).toEqual([["Cervezas", "Cubetazos"], ["Cervezas", "Cubetazos"]]);
    expect(JSON.stringify(guardado)).not.toMatch(/CERVEZA|cubetazos/);
  });

  test("un parámetro que la herramienta no tiene (texto libre del modelo) no se guarda", async () => {
    const conNota = { periodo: periodo("ayer"), nota: "el dueño dijo que revise la caja" };
    const guardado = consultasParaRecordar([await ejecutar("resumen", conNota)]);
    expect(guardado).toEqual([{ funcion: "resumen", parametros: { periodo: periodo("ayer") } }]);
    expect(JSON.stringify(guardado)).not.toContain("caja");
  });

  test("una búsqueda se recuerda por los ids del catálogo que encontró, no por el fragmento escrito", () => {
    const consulta = consultasParaRecordar([{
      ronda: 1, nombre: "buscar_productos", argumentos: { texto: "gall" }, duracionMs: 1,
      resultado: { texto_buscado: "gall", productos: [{ producto_id: 1, nombre: "Gallo" }, { producto_id: 2, nombre: "Gallo lata" }] },
    }]);
    expect(consulta).toEqual([{ funcion: "buscar_productos", parametros: { producto_ids: [1, 2] } }]);
    expect(JSON.stringify(consulta)).not.toContain("gall");
    expect(JSON.stringify(consulta)).not.toContain("Gallo");
  });

  test("al leer se aplica el mismo contrato: lo guardado con el formato anterior, o con texto, se descarta", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const buena = { funcion: "resumen", parametros: { periodo: periodo("ayer") } };
    const guardar = (valor: unknown) => env.ESTADO.put(claveUltima(chat), JSON.stringify(valor));

    // El formato anterior a la corrección (sin versión) podía traer texto: no se lee.
    await guardar({ en: AHORA.getTime(), consultas: [buena, { funcion: "buscar_productos", parametros: { texto: "frase del dueño" } }] });
    expect(await leerUltima(env, chat, AHORA)).toEqual([]);

    // Con el formato nuevo, cada consulta se valida entera; la que no cumple se descarta.
    await guardar({ v: 2, en: AHORA.getTime(), consultas: [
      buena,
      { funcion: "buscar_productos", parametros: { texto: "frase del dueño" } },
      { funcion: "buscar_productos", parametros: { producto_ids: [1], texto: "frase" } },
      { funcion: "resumen", parametros: { periodo: periodo("ayer"), nota: "texto libre" } },
      { funcion: "ventas", parametros: { producto_ids: [0], categorias: null, periodo: null, orden: null, limite: null } },
      { funcion: "existencias", parametros: { ...BASE, categorias: ["x".repeat(81)] } },
      { funcion: "funcion_inventada", parametros: {} },
      { funcion: "buscar_productos", parametros: { producto_ids: [4, 5] } },
    ] });
    expect(await leerUltima(env, chat, AHORA)).toEqual([buena, { funcion: "buscar_productos", parametros: { producto_ids: [4, 5] } }]);
  });

  test("de punta a punta: lo que queda en KV no trae texto de los argumentos del modelo", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const ventas = await ejecutar("ventas", { ...BASE, periodo: null, categorias: ["me dijo el dueño que…"], extra: "palabras sueltas" });
    await guardarUltima(env, chat, [ventas], AHORA);
    const guardado = (await env.ESTADO.get(claveUltima(chat)))!;
    expect(guardado).not.toMatch(/dueño|palabras|extra/);
    expect(JSON.parse(guardado)).toEqual({ v: 2, en: AHORA.getTime(), consultas: [{ funcion: "ventas", parametros: { ...BASE, periodo: null } }] });
  });
});

// ------------------------------------------------------------------ A2-02

describe("A2-02 · la guarda revisa exactamente el texto que llega al chat", () => {
  test("lo revisado y lo enviado son el mismo texto, ya sin markdown", async () => {
    const revision = vi.spyOn(guarda, "revisarCifras");
    const red = interceptarRed([
      { llamadas: [{ nombre: "resumen", argumentos: { periodo: "no es un período" } }] },
      { texto: "**No pude** consultar `eso`." },
    ]);
    await procesar(env, siguienteUpdate++, mensajeDe("¿cómo nos fue ayer?"), AHORA);
    expect(red.enviados.map((e) => e.text)).toEqual(["No pude consultar eso."]);
    expect(revision).toHaveBeenCalledTimes(1);
    expect(revision.mock.calls[0]![0]).toBe(red.enviados[0]!.text);
  });

  test("una cifra que solo aparece al quitar el markdown se revisa como va a salir", async () => {
    // «1`2» son un 1 y un 2 (los dos escritos por el dueño); sin las comillas es un 12 que nadie escribió.
    expect(textoVisible("Solo veo 1`2 productos.")).toBe("Solo veo 12 productos.");
    expect(revisarCifras("Solo veo 1`2 productos.", { resultados: [], pregunta: "¿el 1 o el 2?" }).ok).toBe(true);
    const red = interceptarRed([
      { llamadas: [{ nombre: "resumen", argumentos: { periodo: "no es un período" } }] },
      { texto: "Solo veo 1`2 productos." },
    ]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿el 1 o el 2?"), AHORA);
    expect(registros.leer().map((r) => r.evento)).toContain("cifra_sin_respaldo");
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.sinDato]);
  });
});

// ------------------------------------------------------------------ A2-07

describe("A2-07 · una opción de aclaración solo se guarda si es ejecutable y coherente", () => {
  const CATALOGO = [{ categoria_id: 1, categoria: "Cervezas", categoria_busqueda: "cervezas" }];
  const contexto = () => crearContexto({ consulta: async (nombre: string) => (nombre === "categorias" ? CATALOGO : []) } as never, AHORA);
  const PARAMETROS = { producto_ids: [1], categorias: null, orden: null, limite: null };
  const VENTAS: Opcion = { herramienta: "ventas", parametros: { ...PARAMETROS, periodo: null } };
  const EXISTENCIAS: Opcion = { herramienta: "existencias", parametros: PARAMETROS };
  const guardables = async (opciones: unknown[], encontrados?: Map<number, string>) => {
    const leidas = leerOpciones(JSON.stringify(opciones));
    expect(leidas, "el bloque cumple el esquema").not.toBeNull();
    return opcionesParaGuardar(leidas!, contexto(), encontrados);
  };

  test("la pareja normal se guarda tal cual", async () => {
    expect(await guardables([VENTAS, EXISTENCIAS])).toEqual([VENTAS, EXISTENCIAS]);
  });

  test.each([
    ["un id que no es válido (0)", [VENTAS, { ...EXISTENCIAS, parametros: { ...PARAMETROS, producto_ids: [0] } }]],
    ["un id negativo en ventas", [{ ...VENTAS, parametros: { ...VENTAS.parametros, producto_ids: [-3] } }, EXISTENCIAS]],
    ["más productos de los que admite la herramienta", [
      { ...VENTAS, parametros: { ...VENTAS.parametros, producto_ids: Array.from({ length: 21 }, (_, i) => i + 1) } }, EXISTENCIAS,
    ]],
    ["un límite fuera de rango", [VENTAS, { ...EXISTENCIAS, parametros: { ...PARAMETROS, orden: "menos", limite: 500 } }]],
    ["un período que no se puede resolver", [
      { ...VENTAS, parametros: { ...VENTAS.parametros, periodo: periodo("mes", { mes: 13 }) } }, EXISTENCIAS,
    ]],
    ["un período futuro", [
      { ...VENTAS, parametros: { ...VENTAS.parametros, periodo: periodo("dia", { desde: { dia: 25, mes: 12, anio: 2030 } }) } }, EXISTENCIAS,
    ]],
    ["una categoría que no existe", [
      { ...VENTAS, parametros: { ...VENTAS.parametros, producto_ids: null, categorias: ["Postres"] } },
      { ...EXISTENCIAS, parametros: { ...PARAMETROS, producto_ids: null, categorias: ["Postres"] } },
    ]],
  ])("no se guarda: %s", async (_caso, opciones) => {
    expect(await guardables(opciones)).toBeNull();
  });

  test.each([
    ["las dos opciones hablan de productos distintos", [VENTAS, { ...EXISTENCIAS, parametros: { ...PARAMETROS, producto_ids: [2] } }]],
    ["una es de un producto y la otra de una categoría", [
      VENTAS, { ...EXISTENCIAS, parametros: { ...PARAMETROS, producto_ids: null, categorias: ["Cervezas"] } },
    ]],
  ])("no se guarda si las opciones no hablan de lo mismo: %s", async (_caso, opciones) => {
    expect(await guardables(opciones)).toBeNull();
  });

  test("lo que el servidor ignoraría no se guarda: queda la llamada tal como se va a ejecutar", async () => {
    const guardadas = await guardables([
      { ...VENTAS, parametros: { ...VENTAS.parametros, categorias: ["texto que el servidor ignora"], orden: "mas", limite: 3 } },
      { ...EXISTENCIAS, parametros: { ...PARAMETROS, limite: 9 } },
    ]);
    expect(guardadas).toEqual([VENTAS, EXISTENCIAS]);
    expect(JSON.stringify(guardadas)).not.toContain("ignora");
  });

  test("entre productos: cada opción ejecutable y todas del mismo período", async () => {
    const encontrados = new Map([[1, "Gallo"], [2, "Gallo lata"]]);
    const deVentas = (id: number, tipo: string | null) => ({
      herramienta: "ventas", producto_id: id,
      parametros: { producto_ids: [id], categorias: null, periodo: tipo === null ? null : periodo(tipo), orden: null, limite: null },
    });
    expect(await guardables([deVentas(1, "ayer"), deVentas(2, "ayer")], encontrados)).toEqual([
      { ...deVentas(1, "ayer"), nombre: "gallo" }, { ...deVentas(2, "ayer"), nombre: "gallo lata" },
    ]);
    expect(await guardables([deVentas(1, "ayer"), deVentas(2, "hoy")], encontrados)).toBeNull();
    expect(await guardables([deVentas(1, "mes"), deVentas(2, "mes")], encontrados)).toBeNull(); // «mes» sin decir cuál
  });
});

// ------------------------------------------------------------------ A2-15

describe("A2-15 · con el cupo agotado, un mensaje descartado no deja estado", () => {
  test("cupo del día cerrado y aviso ya dado: ni la marca del update ni contadores", async () => {
    const { datos, escrituras, entorno } = kvEnMemoria();
    const chat = await hashChat(DUENO, SECRETO);
    datos.set(claves.mensajesDia(chat, momentoGuatemala(AHORA).dia), { valor: "41" }); // tope de producción: 40
    const red = interceptarRed();
    const antes = datos.size;
    for (const texto of ["/ayuda", "¿cuánto se vendió ayer?", "hola"]) {
      await procesar(entorno, siguienteUpdate++, mensajeDe(texto), AHORA);
    }
    expect(datos.size).toBe(antes);
    expect(escrituras()).toEqual([]);
    expect(red.espia).not.toHaveBeenCalled();
  });

  test("cupo del minuto cerrado y aviso ya dado: tampoco se escribe", async () => {
    const { datos, escrituras, entorno } = kvEnMemoria();
    const chat = await hashChat(DUENO, SECRETO);
    const { dia, minuto } = momentoGuatemala(AHORA);
    datos.set(claves.mensajesMinuto(chat, dia, minuto), { valor: "7" }); // tope de producción: 6
    const red = interceptarRed();
    await procesar(entorno, siguienteUpdate++, mensajeDe("/ayuda"), AHORA);
    expect(escrituras()).toEqual([]);
    expect(red.espia).not.toHaveBeenCalled();
  });

  test("el mensaje que agota el cupo sí se cuenta y recibe el aviso, una sola vez", async () => {
    const { datos, escrituras, entorno } = kvEnMemoria();
    const chat = await hashChat(DUENO, SECRETO);
    const claveDia = claves.mensajesDia(chat, momentoGuatemala(AHORA).dia);
    datos.set(claveDia, { valor: "40" });
    const red = interceptarRed();
    const primero = siguienteUpdate++;
    await procesar(entorno, primero, mensajeDe("/ayuda"), AHORA);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.topeDia]);
    expect(datos.get(claveDia)?.valor).toBe("41");
    // Ese sí fue admitido para el aviso: su marca queda y una segunda entrega no avisa otra vez.
    const escritas = escrituras().length;
    await procesar(entorno, primero, mensajeDe("/ayuda"), AHORA);
    await procesar(entorno, siguienteUpdate++, mensajeDe("/ayuda"), AHORA);
    expect(red.enviados).toHaveLength(1);
    expect(escrituras()).toHaveLength(escritas);
  });

  test("lo que un chat puede dejar en KV en un día queda acotado por su tope", async () => {
    const { datos, entorno } = kvEnMemoria();
    interceptarRed();
    const limitado: Env = { ...entorno, LIMITE_MENSAJES_DIA: "3", LIMITE_MENSAJES_MINUTO: "100" };
    for (let i = 0; i < 50; i++) await procesar(limitado, siguienteUpdate++, mensajeDe("/ayuda"), AHORA);
    // 3 atendidos + el del aviso: 4 marcas de update y los dos contadores. Los otros 46, nada.
    expect([...datos.keys()].filter((clave) => clave.startsWith("upd:"))).toHaveLength(4);
    expect(datos.size).toBe(6);
  });
});
