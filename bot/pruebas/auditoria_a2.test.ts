/**
 * Las pruebas de la auditoría de seguridad A2 del bot (29/11/2026), una sección por
 * hallazgo corregido. Comprueban el comportamiento ya corregido.
 *
 * Nada sale a la red: Telegram y el proveedor del modelo están simulados (utiles.ts).
 */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import gitignore from "../../.gitignore?raw";
import paquete from "../package.json";
import leeme from "../README.md";
import { guardarAclaracion, leerOpciones, opcionesParaGuardar, tomarAclaracion, type Opcion } from "../src/aclaracion";
import * as guarda from "../src/guarda_cifras";
import { afirmaUnDato, cifrasConRespaldo, extraerCifras, revisarCifras } from "../src/guarda_cifras";
import type { Env } from "../src/env";
import { ABANDONADO_MS, aTiempo, estadoDelChat, estadoGlobal } from "../src/estado";
import { crearContexto, ejecutarHerramienta, HERRAMIENTAS } from "../src/herramientas";
import { cotaTokensEntrada, ErrorModelo, LIMITES, MIN_TOKENS_SALIDA } from "../src/modelo";
import { leerRespuestaAnthropic } from "../src/modelo/anthropic";
import { leerRespuestaOpenai } from "../src/modelo/openai";
import { MAX_CUERPO_BYTES, MAX_PREGUNTA, PLAZO_ENTREGA_MS, procesar } from "../src/index";
import { textoVisible } from "../src/pregunta";
import { depurar, FUNCION_DESCONOCIDA, FUNCIONES_INTERNAS, hashChat } from "../src/registro";
import { claveUltima, consultasParaRecordar, guardarUltima, leerUltima } from "../src/seguimiento";
import { enviarMensaje, esUpdate, TIEMPO_ENVIO_MS } from "../src/telegram";
import { instrucciones, TEXTOS } from "../src/textos";
import {
  admitirMensaje, cotaDePregunta, gastoDelDiaMicro, leerTopes, liquidarGasto, reservarGasto, sumarGasto,
} from "../src/topes";
import {
  aclaracionGuardada, DUENO, filasDelChat, PROVEEDORES, SECRETO, clavesKv, env, envCon, interceptarRed, llamar, periodo, solicitud, update,
} from "./utiles";

const AHORA = new Date("2026-11-29T18:00:00Z");
const mensajeDe = (text: string) => ({ message_id: 1, chat: { id: DUENO, type: "private" as const }, text });
let siguienteUpdate = 900_000;
const CON_BASE = (env as unknown as { PRUEBAS_CON_BASE: string }).PRUEBAS_CON_BASE === "1";

/**
 * El env con el objeto global intervenido: `antes` corre antes de cada llamada y, si lanza,
 * la llamada falla sin llegar al objeto. Para probar qué pasa si el estado falla o tarda.
 */
function conGlobal(antes: (metodo: string, args: unknown[]) => unknown, entorno: Env = env): Env {
  const real = estadoGlobal(entorno) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const interpuesto = new Proxy({}, {
    get: (_o, metodo: string) => async (...args: unknown[]) => {
      await antes(metodo, args);
      return real[metodo]!(...args);
    },
  });
  return { ...entorno, GLOBAL: { getByName: () => interpuesto } as unknown as Env["GLOBAL"] };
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
    expect(envio).toEqual({ ok: false, sinTiempo: true, parcial: true });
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
  // `leer` deja fuera la línea de «escribiendo…» (sus pruebas: escribiendo.test.ts); `lineas` la conserva.
  return { lineas, leer: () => lineas.map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r.evento !== "escribiendo") };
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

describe.skipIf(!CON_BASE)("A2-02 · la guarda revisa exactamente el texto que llega al chat", () => {
  /** Una consulta con datos: sin ninguna, o en un día sin movimientos, el modelo no redacta. */
  const CON_DATOS = { llamadas: [{ nombre: "resumen", argumentos: { periodo: periodo("dia", { desde: { dia: 18, mes: 11, anio: 2026 } }) } }] };

  test("lo revisado y lo enviado son el mismo texto, ya sin markdown", async () => {
    const revision = vi.spyOn(guarda, "revisarCifras");
    const red = interceptarRed([
      CON_DATOS,
      { texto: "**No pude** consultar `eso`." },
    ]);
    await procesar(env, siguienteUpdate++, mensajeDe("¿cómo nos fue ayer?"), AHORA, { respuestaDirecta: false });
    expect(red.enviados.map((e) => e.text)).toEqual(["No pude consultar eso."]);
    expect(revision).toHaveBeenCalledTimes(1);
    expect(revision.mock.calls[0]![0]).toBe(red.enviados[0]!.text);
  });

  test("una cifra que solo aparece al quitar el markdown se revisa como va a salir", async () => {
    // «1`2» son un 1 y un 2 (los dos escritos por el dueño); sin las comillas es un 12 que nadie escribió.
    expect(textoVisible("Solo veo 1`2 productos.")).toBe("Solo veo 12 productos.");
    expect(revisarCifras("Solo veo 1`2 productos.", { resultados: [], pregunta: "¿el 1 o el 2?" }).ok).toBe(true);
    const red = interceptarRed([
      CON_DATOS,
      { texto: "Solo veo 1`2 productos." },
    ]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿el 1 o el 2?"), AHORA);
    expect(registros.leer().map((r) => r.evento)).toContain("cifra_sin_respaldo");
    expect(red.enviados).toHaveLength(1);
    expect(red.enviados[0]!.text).not.toContain("12 productos");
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
  const mensajes = async () => filasDelChat(await hashChat(DUENO, SECRETO), "SELECT * FROM mensajes");
  const limitado: Env = { ...env, LIMITE_MENSAJES_DIA: "3", LIMITE_MENSAJES_MINUTO: "100" };

  test.each([
    ["del día", limitado, TEXTOS.topeDia],
    ["del minuto", { ...env, LIMITE_MENSAJES_MINUTO: "3" } as Env, TEXTOS.topeMinuto],
  ])("cupo %s: el que lo agota se cuenta y recibe el aviso una vez; los demás no escriben nada", async (_caso, entorno, aviso) => {
    const red = interceptarRed();
    for (let i = 0; i < 3; i++) await procesar(entorno, siguienteUpdate++, mensajeDe("/ayuda"), AHORA);
    const ultimo = siguienteUpdate++;
    await procesar(entorno, ultimo, mensajeDe("/ayuda"), AHORA);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.ayuda, TEXTOS.ayuda, TEXTOS.ayuda, aviso]);
    const antes = await mensajes();
    expect(antes).toHaveLength(4);
    // Ni una segunda entrega del que avisó, ni mensajes nuevos.
    await procesar(entorno, ultimo, mensajeDe("/ayuda"), AHORA);
    for (const texto of ["/ayuda", "¿cuánto se vendió ayer?", "hola"]) await procesar(entorno, siguienteUpdate++, mensajeDe(texto), AHORA);
    expect(await mensajes()).toEqual(antes);
    expect(red.espia).toHaveBeenCalledTimes(4);
  });

  test("lo que un chat puede dejar en un día queda acotado por su tope", async () => {
    interceptarRed();
    for (let i = 0; i < 50; i++) await procesar(limitado, siguienteUpdate++, mensajeDe("/ayuda"), AHORA);
    expect(await mensajes()).toHaveLength(4);
    expect(await clavesKv()).toEqual([]);
  });
});

// ------------------------------------------------------------------ A2-05

describe("A2-05 · el gasto de una pregunta se reserva antes de llamar al modelo", () => {
  /** Una herramienta que falla por sus argumentos: hay segunda petición sin necesitar la base. */
  const MAL_LLAMADA = { nombre: "resumen", argumentos: { periodo: "no es un período" } };

  test("un saldo que no alcanza ni para la entrada de la primera petición no inicia el turno", async () => {
    const entorno: Env = { ...env, PRESUPUESTO_DIARIO_USD: "0.000001", PRECIO_ENTRADA_USD_MTOK: "2" };
    const red = interceptarRed();
    const registros = capturarRegistros();
    await procesar(entorno, siguienteUpdate++, mensajeDe("¿cuánto se vendió ayer?"), AHORA);
    expect(red.peticiones).toHaveLength(0);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.topeDia]);
    expect(registros.leer().at(-1)).toMatchObject({ evento: "tope_gasto", codigo_error: "presupuesto", peticiones: 0 });
    // No se llamó al modelo: la reserva se soltó.
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(0);
  });

  test.each(PROVEEDORES)("la reserva ya está anotada cuando sale la petición al modelo, y después queda el costo real · %s", async (proveedor) => {
    const entorno = envCon(proveedor);
    const topes = leerTopes(entorno);
    const red = interceptarRed([{ texto: "Con gusto.", uso: { entrada: 2_000, salida: 300 } }]);
    const simulado = red.espia.getMockImplementation()!;
    const alPedir: number[] = [];
    red.espia.mockImplementation(async (entrada, init) => {
      if (!String(entrada).includes("api.telegram.org")) alPedir.push(await gastoDelDiaMicro(env, AHORA));
      return simulado(entrada, init);
    });
    await procesar(entorno, siguienteUpdate++, mensajeDe("hola"), AHORA);
    expect(alPedir).toEqual([cotaDePregunta(topes, LIMITES)]);
    expect(alPedir[0]).toBeGreaterThan(350);
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(350); // 2000 × 0.10 + 300 × 0.50
  });

  test("con poco saldo, el tope de salida de la petición baja a lo que queda", async () => {
    const entorno: Env = { ...env, PRESUPUESTO_DIARIO_USD: "0.004" };
    const topes = leerTopes(entorno);
    const red = interceptarRed();
    await procesar(entorno, siguienteUpdate++, mensajeDe("hola"), AHORA);
    expect(red.peticiones).toHaveLength(1);
    const concedido = Number(red.peticiones[0]!.cuerpo.max_output_tokens);
    expect(concedido).toBeGreaterThanOrEqual(MIN_TOKENS_SALIDA);
    expect(concedido).toBeLessThan(LIMITES.maxTokensSalida);
    // Entrada (por su cota) más toda la salida concedida caben en lo reservado.
    const cota = cotaTokensEntrada({ instrucciones: instrucciones(AHORA), mensajes: [], herramientas: HERRAMIENTAS });
    expect(cota * topes.precioEntradaUsdMtok + concedido * topes.precioSalidaUsdMtok).toBeLessThanOrEqual(4_000);
  });

  test("a media pregunta: si lo reservado no alcanza para otra petición, no se hace", async () => {
    const entorno: Env = { ...env, PRESUPUESTO_DIARIO_USD: "0.01" };
    // La primera petición cuesta 8 500 de las 10 000 millonésimas: la segunda ya no cabe.
    const red = interceptarRed([{ llamadas: [MAL_LLAMADA], uso: { entrada: 80_000, salida: 1_000 } }, { texto: "no debería" }]);
    const registros = capturarRegistros();
    await procesar(entorno, siguienteUpdate++, mensajeDe("¿cómo nos fue ayer?"), AHORA);
    expect(red.peticiones).toHaveLength(1);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.topeDia]);
    expect(registros.leer().at(-1)).toMatchObject({ evento: "tope_gasto", codigo_error: "presupuesto", peticiones: 1 });
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(8_500);
  });

  test("una respuesta sin `usage` no se acepta como costo cero", () => {
    const corte = (leer: () => unknown) => {
      try {
        leer();
      } catch (error) {
        return error as ErrorModelo;
      }
      throw new Error("no lanzó");
    };
    const sinUsage = [
      corte(() => leerRespuestaOpenai({ status: "completed", output: [] })),
      corte(() => leerRespuestaOpenai({ status: "completed", output: [], usage: { input_tokens: "muchos" } })),
      corte(() => leerRespuestaAnthropic({ stop_reason: "end_turn", content: [{ type: "text", text: "Hola" }] })),
      corte(() => leerRespuestaAnthropic({ stop_reason: "end_turn", content: [], usage: { output_tokens: 3 } })),
    ];
    for (const error of sinUsage) expect(error).toMatchObject({ codigo: "modelo_respuesta", usoConocido: false });
    // Un error HTTP no cobra tokens: ese costo sí se conoce, y es cero.
    expect(new ErrorModelo("modelo_http", 500)).toMatchObject({ usoConocido: true, uso: { entrada: 0, salida: 0 } });
  });

  test("una petición de costo desconocido (se cortó por tiempo) se cobra por su cota, no por cero", async () => {
    const red = interceptarRed([{ texto: "tarde", demoraMs: 3_000 }]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("hola"), AHORA, { limites: { porLlamadaMs: 50, totalMs: 5_000 } });
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.falla]);
    const topes = leerTopes(env);
    const cota = cotaTokensEntrada({ instrucciones: instrucciones(AHORA), mensajes: [], herramientas: HERRAMIENTAS });
    const minimo = cota * topes.precioEntradaUsdMtok + LIMITES.maxTokensSalida * topes.precioSalidaUsdMtok;
    expect(await gastoDelDiaMicro(env, AHORA)).toBeGreaterThanOrEqual(minimo);
    expect(registros.leer().at(-1)).toMatchObject({ evento: "error", codigo_error: "modelo_tiempo" });
  });

  test("si la liquidación falla, la reserva (que es mayor) se queda como cargo", async () => {
    const entorno = conGlobal((metodo) => {
      if (metodo === "cargar") throw new Error("estado no disponible");
    });
    interceptarRed();
    const registros = capturarRegistros();
    await procesar(entorno, siguienteUpdate++, mensajeDe("hola"), AHORA);
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(cotaDePregunta(leerTopes(env), LIMITES));
    expect(registros.leer()).toContainEqual(expect.objectContaining({ evento: "error", codigo_error: "estado" }));
  });

  test("la cota de entrada nunca queda por debajo de los bytes que se envían", () => {
    const solicitud = { instrucciones: "ñandú ✓", mensajes: [{ rol: "usuario" as const, texto: "¿cuánto?" }], herramientas: [] };
    expect(cotaTokensEntrada(solicitud)).toBeGreaterThan(new TextEncoder().encode("ñandú ✓¿cuánto?").length);
  });

  test.each([
    ["otro modelo con los precios de luna", { MODELO_ID: "gpt-6.2-sol" }],
    ["un precio mal escrito", { PRECIO_SALIDA_USD_MTOK: "0.05" }],
    ["un modelo que no está en la tabla", { MODELO_ID: "modelo-inventado" }],
    ["sin modelo", { MODELO_ID: "" }],
  ])("precios que no son los del modelo (%s): se cuenta con el más alto conocido", (_caso, cambio) => {
    expect(leerTopes(env).precioDudoso).toBe(false);
    expect(leerTopes({ ...env, ...cambio })).toMatchObject({ precioEntradaUsdMtok: 2, precioSalidaUsdMtok: 10, precioDudoso: true });
  });

  test("el más alto conocido incluye el configurado", () => {
    const topes = leerTopes({ ...env, MODELO_ID: "modelo-inventado", PRECIO_ENTRADA_USD_MTOK: "8", PRECIO_SALIDA_USD_MTOK: "3" });
    expect(topes).toMatchObject({ precioEntradaUsdMtok: 8, precioSalidaUsdMtok: 10 });
  });

  test("los precios dudosos dejan una alerta sin datos, y el gasto se cobra a ese precio", async () => {
    interceptarRed([{ texto: "GRACIAS", uso: { entrada: 1_000, salida: 10 } }]);
    const registros = capturarRegistros();
    await procesar({ ...env, MODELO_ID: "modelo-inventado" }, siguienteUpdate++, mensajeDe("gracias"), AHORA);
    expect(registros.leer()[0]).toEqual({ evento: "error", codigo_error: "precio_modelo" });
    expect(registros.lineas.join()).not.toContain("modelo-inventado");
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(2_100); // 1000 × 2 + 10 × 10
  });

  test("un precio en 0 no vale: se usa el de por defecto y se marca la configuración", () => {
    const topes = leerTopes({ ...env, PRECIO_ENTRADA_USD_MTOK: "0", PRECIO_SALIDA_USD_MTOK: "0.00" });
    expect(topes).toMatchObject({ precioEntradaUsdMtok: 0.1, precioSalidaUsdMtok: 0.5, configInvalida: true });
  });
});

// ------------------------------------------------------------------ A2-04

describe("A2-04 · las operaciones de estado son atómicas (Durable Objects)", () => {
  const CHAT = "0123456789abcdef";

  test("dos entregas del mismo update, una después de la otra o a la vez, producen una sola respuesta", async () => {
    const red = interceptarRed();
    const entregar = (id: number) => procesar(env, id, mensajeDe("/ayuda"), AHORA);
    await entregar(77);
    await entregar(77);
    expect(red.enviados).toHaveLength(1);
    await Promise.all(Array.from({ length: 5 }, () => entregar(79)));
    expect(red.enviados).toHaveLength(2);
  });

  test("dos entregas simultáneas de una pregunta llaman al modelo una sola vez y dejan un solo cargo", async () => {
    const red = interceptarRed([{ texto: "GRACIAS", uso: { entrada: 1_000, salida: 10 } }]);
    await Promise.all([1, 2].map(() => procesar(env, 80, mensajeDe("gracias"), AHORA)));
    expect(red.peticiones).toHaveLength(1);
    expect(red.enviados).toHaveLength(1);
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(105);
  });

  test("el mensaje queda admitido y su gasto reservado antes de salir a la red", async () => {
    const red = interceptarRed();
    const simulado = red.espia.getMockImplementation()!;
    const chat = await hashChat(DUENO, SECRETO);
    let alSalir: unknown;
    red.espia.mockImplementation(async (entrada, init) => {
      alSalir ??= {
        mensajes: await filasDelChat(chat, "SELECT update_id, terminado FROM mensajes"), gasto: await gastoDelDiaMicro(env, AHORA),
      };
      return simulado(entrada, init);
    });
    await procesar(env, 78, mensajeDe("hola"), AHORA);
    expect(alSalir).toEqual({ mensajes: [{ update_id: 78, terminado: 0 }], gasto: cotaDePregunta(leerTopes(env), LIMITES) });
  });

  test("mensajes simultáneos del mismo chat: pasan los que caben, ni uno más, y el aviso sale una vez", async () => {
    const topes = { ...leerTopes(env), mensajesMinuto: 3, mensajesDia: 100 };
    const admisiones = await Promise.all(Array.from({ length: 10 }, (_, i) => admitirMensaje(env, CHAT, i, AHORA, topes)));
    expect(admisiones.filter((a) => a.tipo === "admitido")).toHaveLength(3);
    expect(admisiones.filter((a) => a.tipo === "tope" && a.avisar)).toHaveLength(1);
  });

  test("dos mensajes simultáneos después de una aclaración: la recibe uno solo", async () => {
    const parametros = { producto_ids: [1], categorias: null, orden: null, limite: null };
    const opciones: Opcion[] = [
      { herramienta: "ventas", parametros: { ...parametros, periodo: null } }, { herramienta: "existencias", parametros },
    ];
    await guardarAclaracion(env, CHAT, opciones, AHORA);
    const tomar = () => tomarAclaracion(env, CHAT, AHORA);
    const leidas = await Promise.all([tomar(), tomar(), tomar()]);
    expect(leidas.filter((l) => l !== null)).toEqual([opciones]);
  });

  test("cargos simultáneos: se suman completos", async () => {
    await Promise.all(Array.from({ length: 20 }, () => sumarGasto(env, AHORA, 0.01)));
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(200_000);
  });

  test("preguntas simultáneas nunca reservan el mismo saldo", async () => {
    const topes = { ...leerTopes(env), presupuestoUsd: 0.01 };
    const reservas = await Promise.all(["601", "602", "603"].map((id) => reservarGasto(env, AHORA, topes, id, 8_000)));
    expect(reservas).toEqual([8_000, 2_000, 0]);
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(10_000);
  });

  test("el cargo de una pregunta es idempotente: liquidarlo dos veces no lo cuenta dos veces", async () => {
    expect(await reservarGasto(env, AHORA, leerTopes(env), "501", 9_000)).toBe(9_000);
    await liquidarGasto(env, AHORA, "501", 0.0004);
    await liquidarGasto(env, AHORA, "501", 0.0004);
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(400);
    await liquidarGasto(env, AHORA, "501", 0);
    expect(await gastoDelDiaMicro(env, AHORA)).toBe(0);
  });

  describe("un mensaje admitido no es uno terminado", () => {
    const despues = (ms: number) => new Date(AHORA.getTime() + ms);
    const admitir = (ms: number) => admitirMensaje(env, CHAT, 90, despues(ms), leerTopes(env));

    test("admitido y sin terminar: se retoma una vez, pasado el tiempo en que Cloudflare ya lo cortó", async () => {
      expect(await admitir(0)).toEqual({ tipo: "admitido", intento: 1 });
      expect(await admitir(ABANDONADO_MS - 1)).toEqual({ tipo: "duplicado" });
      // Dos entregas a la vez de un mensaje abandonado: lo retoma una.
      expect(await Promise.all([admitir(ABANDONADO_MS), admitir(ABANDONADO_MS)])).toEqual([
        { tipo: "admitido", intento: 2 }, { tipo: "duplicado" },
      ]);
      expect(await admitir(3 * ABANDONADO_MS)).toEqual({ tipo: "duplicado" });
      // No volvió a gastar cupo.
      expect(await filasDelChat(CHAT, "SELECT COUNT(*) AS n FROM mensajes")).toEqual([{ n: 1 }]);
    });

    test("ya contestado: no se retoma nunca", async () => {
      const red = interceptarRed();
      await procesar(env, 91, mensajeDe("/ayuda"), AHORA);
      await procesar(env, 91, mensajeDe("/ayuda"), despues(ABANDONADO_MS));
      expect(red.enviados).toHaveLength(1);
    });
  });

  test("los objetos no guardan el id del chat ni texto de la conversación", async () => {
    interceptarRed();
    await procesar(env, 92, mensajeDe("texto privado del dueño"), AHORA);
    const guardado = JSON.stringify(await filasDelChat(await hashChat(DUENO, SECRETO), "SELECT * FROM mensajes"));
    expect(guardado).not.toMatch(new RegExp(`${DUENO}|privado`));
  });
});

// ------------------------------------------------------------------ A2-11

describe("A2-11 · un vencimiento por mensaje llega al estado, a la base y al envío", () => {
  const nunca = () => new Promise<never>(() => {});

  test("una operación de estado colgada no pasa del vencimiento", async () => {
    await expect(aTiempo(nunca(), { vence: 20, reloj: () => 0 })).rejects.toThrow("estado_tiempo");
    await expect(aTiempo(nunca(), { vence: 0, reloj: () => 5 })).rejects.toThrow("estado_tiempo");
    expect(await aTiempo(Promise.resolve(7), { vence: 1_000, reloj: () => 0 })).toBe(7);
  });

  test("si el estado no contesta, el dueño recibe el texto de respaldo dentro del plazo", async () => {
    const red = interceptarRed();
    const registros = capturarRegistros();
    const entorno = conGlobal((metodo) => (metodo === "reservar" ? nunca() : undefined));
    await procesar(entorno, siguienteUpdate++, mensajeDe("¿cuánto se vendió ayer?"), AHORA, { limites: { totalMs: 300 } });
    expect(red.peticiones).toEqual([]);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.falla]);
    expect(registros.leer().at(-1)).toMatchObject({ evento: "error", codigo_error: "inesperado" });
  });

  test("con la liquidación colgada la respuesta sale igual", async () => {
    const red = interceptarRed();
    // Al liquidar ya solo quedan 50 ms del plazo de entrega.
    let reloj = 0;
    const entorno = conGlobal((metodo) => {
      if (metodo !== "cargar") return undefined;
      return nunca();
    });
    const simulado = red.espia.getMockImplementation()!;
    red.espia.mockImplementation(async (entrada, init) => {
      const respuesta = await simulado(entrada, init);
      if (!String(entrada).includes("api.telegram.org")) reloj = PLAZO_ENTREGA_MS - 300;
      return respuesta;
    });
    await procesar(entorno, siguienteUpdate++, mensajeDe("gracias"), AHORA, { reloj: () => reloj });
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.cortesia]);
  });
});

// ------------------------------------------------------------------ A2-08

describe("A2-08 · una aclaración solo queda activa si su pregunta se entregó", () => {
  const PARAMETROS = { producto_ids: null, categorias: ["Cervezas"], orden: null, limite: null };
  const OPCIONES = [
    { herramienta: "ventas", parametros: { ...PARAMETROS, periodo: null } },
    { herramienta: "existencias", parametros: PARAMETROS },
  ];
  const CON_BLOQUE = `¿Vendidas o las que quedan? <opciones>${JSON.stringify(OPCIONES)}</opciones>`;

  test.skipIf(!CON_BASE)("entregada: queda activa", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    interceptarRed([{ texto: CON_BLOQUE }]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿cuántas cervezas?"), AHORA);
    expect(JSON.parse((await aclaracionGuardada(chat))!).opciones).toEqual([
      // En ventas, «cervezas» es también Cubetazos: el servidor completa el grupo.
      { ...OPCIONES[0], parametros: { ...OPCIONES[0]!.parametros, categorias: ["Cervezas", "Cubetazos"] } }, OPCIONES[1],
    ]);
    expect(registros.leer().map((r) => r.evento)).toEqual(["aclaracion_guardada", "mensaje"]);
  });

  test.skipIf(!CON_BASE).each([
    ["Telegram contesta 403", () => new Response(null, { status: 403 })],
    ["la red falla", () => { throw new TypeError("sin red"); }],
  ])("no entregada (%s): no queda activa", async (_caso, falla) => {
    const chat = await hashChat(DUENO, SECRETO);
    const red = interceptarRed([{ texto: CON_BLOQUE }]);
    const simulado = red.espia.getMockImplementation()!;
    red.espia.mockImplementation(async (entrada, init) => (String(entrada).endsWith("/sendMessage") ? falla() : simulado(entrada, init)));
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿cuántas cervezas?"), AHORA);
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(registros.leer().map((r) => r.evento)).toEqual(["envio_fallido", "aclaracion_no_entregada", "mensaje"]);
  });

  test.skipIf(!CON_BASE)("sin tiempo para enviarla: tampoco queda activa", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const red = interceptarRed([{ texto: CON_BLOQUE }]);
    const simulado = red.espia.getMockImplementation()!;
    // El modelo contesta a tiempo (a los 24 s) y la aclaración se valida; pero el estado tarda
    // y, al ir a enviar, ya pasó el plazo de entrega (29 s).
    let reloj = 0;
    red.espia.mockImplementation(async (entrada, init) => {
      const respuesta = await simulado(entrada, init);
      if (!String(entrada).includes("api.telegram.org")) reloj = 24_000;
      return respuesta;
    });
    const entorno = conGlobal((metodo) => {
      // La liquidación del gasto es lo último antes de enviar.
      if (metodo === "cargar") reloj = 30_000;
    });
    const registros = capturarRegistros();
    await procesar(entorno, siguienteUpdate++, mensajeDe("¿cuántas cervezas?"), AHORA, { reloj: () => reloj });
    expect(red.enviados).toEqual([]);
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(registros.leer()).toContainEqual(expect.objectContaining({ evento: "envio_fallido", codigo_error: "telegram_tiempo" }));
    expect(registros.leer().map((r) => r.evento)).toContain("aclaracion_no_entregada");
  });

  test.skipIf(!CON_BASE)("si mientras se contestaba llegó otro mensaje del chat, la aclaración ya no se activa", async () => {
    const chat = await hashChat(DUENO, SECRETO);
    const red = interceptarRed([{ texto: CON_BLOQUE }]);
    const simulado = red.espia.getMockImplementation()!;
    red.espia.mockImplementation(async (entrada, init) => {
      // Mientras sale el sendMessage, otro mensaje del mismo chat es admitido.
      if (String(entrada).endsWith("/sendMessage")) await admitirMensaje(env, chat, siguienteUpdate++, AHORA, leerTopes(env));
      return simulado(entrada, init);
    });
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿cuántas cervezas?"), AHORA);
    expect(red.enviados).toHaveLength(1);
    expect(await aclaracionGuardada(chat)).toBeNull();
    expect(registros.leer().map((r) => r.evento)).toEqual(["aclaracion_no_entregada", "mensaje"]);
  });
});

// ------------------------------------------------------------------ A2-16

describe("A2-16 · sin ninguna herramienta ejecutada, el modelo no afirma nada del negocio", () => {
  const preguntar = async (texto: string, delModelo: string) => {
    const red = interceptarRed([{ texto: delModelo }]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe(texto), AHORA);
    return { textos: red.enviados.map((e) => e.text), eventos: registros.leer().map((r) => [r.evento, r.funcion]), lineas: registros.lineas };
  };

  test.each([
    "Las existencias están agotadas.",
    "No se vendió nada ayer.",
    "Ayer fue un buen día para el bar.",
    "Quedan pocas cervezas, convendría pedir.",
    "Sí, ya llegaron a la meta.",
  ])("una afirmación sin consulta (%j) se cambia por una respuesta fija del servidor", async (delModelo) => {
    const { textos, eventos, lineas } = await preguntar("¿Qué queda en inventario?", delModelo);
    expect(textos).toEqual([TEXTOS.repetir]);
    expect(eventos).toEqual([["respuesta_sin_consulta", "sin_herramienta"], ["mensaje", "sin_herramienta"]]);
    expect(lineas.join("\n")).not.toContain(delModelo);
  });

  test.each([
    ["SALUDO", TEXTOS.saludo], ["GRACIAS", TEXTOS.cortesia], ["AYUDA", TEXTOS.ayuda], ["SOLO_CONSULTA", TEXTOS.soloConsulta],
    ["NO_REGISTRADO", TEXTOS.noRegistrado], ["SIN_DATO", TEXTOS.sinDato], ["SOLO_DATOS", TEXTOS.soloDatos], ["ACLARAR", TEXTOS.repetir],
  ])("la intención cerrada %s llega con el texto del servidor", async (clave, esperado) => {
    expect((await preguntar("hola", clave)).textos).toEqual([esperado]);
  });

  test("lo que el modelo agregue después de la clave no se envía", async () => {
    const { textos } = await preguntar("hola", "SALUDO\n¡Hola! Hoy las existencias están agotadas.");
    expect(textos).toEqual([TEXTOS.saludo]);
  });

  test("una clave nunca sale tal cual, tampoco después de consultar", async () => {
    const red = interceptarRed([
      { llamadas: [{ nombre: "resumen", argumentos: { periodo: "no es un período" } }] }, { texto: "SIN_DATO" },
    ]);
    await procesar(env, siguienteUpdate++, mensajeDe("¿cómo nos fue?"), AHORA);
    expect(red.enviados.map((e) => e.text)).toEqual([TEXTOS.sinDato]);
  });

  test("si el modelo no escribe nada y no consultó nada, la falla fija", async () => {
    const { textos, eventos } = await preguntar("¿Qué queda en inventario?", "");
    expect(textos).toEqual([TEXTOS.falla]);
    expect(eventos.at(-1)).toEqual(["error", "sin_herramienta"]);
  });

  test.each([
    ["un período de 900 días", periodo("ultimos_n_dias", { n: 900 }), "Son demasiados días para consultarlos de una vez. Pregunte por menos días."],
    ["una fecha futura", periodo("dia", { desde: { dia: 5, mes: 1, anio: 2027 } }), "Solo tengo datos hasta hoy."],
    ["argumentos mal armados", "no es un período", TEXTOS.repetir],
  ])("todas las consultas en error (%s): el texto es del servidor, no del modelo", async (_caso, pedido, esperado) => {
    const red = interceptarRed([
      { llamadas: [{ nombre: "resumen", argumentos: { periodo: pedido } }] }, { texto: "No se vendió nada en esos días." },
    ]);
    const registros = capturarRegistros();
    await procesar(env, siguienteUpdate++, mensajeDe("¿cómo nos fue entonces?"), AHORA);
    expect(red.enviados.map((e) => e.text)).toEqual([esperado]);
    expect(registros.lineas.join()).not.toContain("No se vendió");
  });

  test("las instrucciones le piden al modelo la clave, no una frase", () => {
    const texto = instrucciones(AHORA);
    expect(texto).toContain("Si no llama a ninguna herramienta, usted no redacta");
    expect(texto).toContain("Nunca afirme nada del negocio");
  });
});
