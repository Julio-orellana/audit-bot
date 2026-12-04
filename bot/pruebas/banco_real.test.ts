/**
 * El modelo real del banco (`npm run banco -- --modelo=real`) con el proveedor simulado,
 * y los dos entornos de wrangler.toml. Ninguna prueba llama a una API real: la corrida
 * de verdad la hace Julio a mano, con la clave en su terminal (003-T18).
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import catalogoJson from "../banco/catalogo.json";
import preguntas from "../banco/preguntas.json";
import {
  construirCatalogo, ejecutarCaso, FallaDelModelo, llamadaEsperada, type Banco, type CatalogoJson, type Mensaje,
} from "../banco/ejecutar";
import { costoDelBanco, formaDeLaEntrada, modeloReal } from "../banco/modelo_real";
import { herramientasPara } from "../src/herramientas";
import { PREVIA_FALTA, PREVIA_HECHA } from "../src/textos";
import { crearAdaptador } from "../src/modelo";
import wrangler from "../wrangler.toml?raw";
import { envCon, interceptarRed, PROVEEDORES, URL_OPENAI, type Paso, type Peticion } from "./utiles";

const banco = preguntas as unknown as Banco;
const catalogo = construirCatalogo(catalogoJson as CatalogoJson);
const AHORA = new Date(banco.referencia);
const caso = (id: string) => banco.casos.find((c) => c.id === id)!;

afterEach(() => {
  vi.restoreAllMocks();
});

function mensajeRecibido(peticion: Peticion): string {
  const cuerpo = peticion.cuerpo as { input?: { content?: unknown }[]; messages?: { content?: unknown }[] };
  return String((peticion.url === URL_OPENAI ? cuerpo.input : cuerpo.messages)![0]!.content);
}

describe.each(PROVEEDORES)("modelo real del banco · %s", (proveedor) => {
  const crear = (guion: readonly Paso[], opciones = {}) => {
    const red = interceptarRed(guion);
    const modelo = modeloReal({
      adaptador: crearAdaptador(envCon(proveedor)), herramientas: herramientasPara, esperaMs: 1, ...opciones,
    });
    return { modelo, ...red };
  };

  test("se llama como el modelo y manda lo mismo que el Worker: instrucciones, 6 herramientas y el mensaje marcado", async () => {
    const { modelo, peticiones } = crear([{ texto: TEXTO }]);
    const respuesta = await modelo.responder({ texto: "¿cuántas chelas hay?", historial: [], ahora: AHORA });
    expect(modelo.nombre).toBe(proveedor === "openai" ? "gpt-6-luna" : "claude-haiku-5-5");
    expect(respuesta).toEqual({ tipo: "texto", texto: TEXTO });
    const { cuerpo } = peticiones[0]!;
    expect((cuerpo.tools as unknown[]).length).toBe(6);
    expect(String(proveedor === "openai" ? cuerpo.instructions : cuerpo.system))
      .toContain("calculadas por el servidor: miércoles 25 de noviembre de 2026, 10:00 a. m.");
    expect(mensajeRecibido(peticiones[0]!)).toContain("<mensaje_del_dueno>\n¿cuántas chelas hay?\n</mensaje_del_dueno>");
    expect(mensajeRecibido(peticiones[0]!)).toContain('"chelas": categorías Cervezas');
    // Una llamada por turno: el banco compara una sola.
    if (proveedor === "openai") expect(cuerpo).toMatchObject({ store: false, parallel_tool_calls: false });
    else expect(cuerpo.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
  });

  test("devuelve la primera llamada con sus argumentos", async () => {
    const argumentos = { producto_ids: null, categorias: ["Cervezas"], orden: null, limite: null };
    const { modelo } = crear([{ llamadas: [{ nombre: "existencias", argumentos }, { nombre: "resumen", argumentos: { periodo: null } }] }]);
    expect(await modelo.responder({ texto: "¿cuántas cervezas hay?", historial: [], ahora: AHORA }))
      .toEqual({ tipo: "herramienta", llamada: { nombre: "existencias", argumentos } });
  });

  test("la búsqueda previa del servidor llega en <contexto_del_servidor>, como en el Worker; un error de herramienta va marcado", async () => {
    const { modelo, peticiones } = crear([
      { llamadas: [{ nombre: "existencias", argumentos: { producto_ids: [110], categorias: null, orden: null, limite: null } }] },
    ]);
    const r = await ejecutarCaso(modelo, caso("C04-b"), banco, catalogo);
    expect(r).toMatchObject({ ok: true, rondas: 1 });
    const mensaje = mensajeRecibido(peticiones[0]!);
    expect(mensaje).toContain(`${PREVIA_HECHA}\n- buscar_productos {"texto":"modelo"}`);
    expect(mensaje).toContain(PREVIA_FALTA);
    expect(mensaje).toContain('"nombre":"MODELO"');
    expect(mensaje).toContain('"nombre_coincide":"exacto"');
    expect(mensaje.indexOf(PREVIA_HECHA)).toBeLessThan(mensaje.indexOf("<mensaje_del_dueno>"));
  });

  test("la consulta anterior del banco llega como contexto de seguimiento (CA-15)", async () => {
    const anterior = llamadaEsperada((caso("V12-a") as { esperado: Parameters<typeof llamadaEsperada>[0] }).esperado, catalogo);
    const historial: Mensaje[] = [{ rol: "consulta_anterior", llamada: anterior }];
    const { modelo, peticiones } = crear([{ texto: "¿De qué?" }]);
    await modelo.responder({ texto: "¿y la semana pasada?", historial, ahora: AHORA });
    expect(mensajeRecibido(peticiones[0]!)).toContain(`Consulta anterior de este chat (hace menos de 15 minutos):\n- ventas ${JSON.stringify(anterior.argumentos)}`);
  });

  test("en la segunda ronda reenvía el turno del proveedor tal cual, con el resultado simulado", async () => {
    const { modelo, peticiones } = crear([
      { llamadas: [{ nombre: "buscar_productos", argumentos: { texto: "gallo" } }] },
      { texto: "¿Cuántos se vendieron o cuántos quedan?" },
    ]);
    const resultado = await ejecutarCaso(modelo, caso("C05-a"), banco, catalogo);
    expect(resultado).toMatchObject({ ok: true, obtenida: "ninguna", rondas: 2 });
    expect(peticiones).toHaveLength(2);
    const segunda = JSON.stringify(peticiones[1]!.cuerpo);
    // El razonamiento (OpenAI) o el pensamiento (Anthropic) del primer turno vuelve sin tocar.
    expect(segunda).toContain(proveedor === "openai" ? "cifrado-de-prueba" : "firma-de-prueba");
    // Y el resultado de la búsqueda simulada con el catálogo sintético.
    expect(segunda).toContain("producto_base_id");
    expect(segunda).toMatch(/llamada_\d+/);
  });

  test("un caso del banco de principio a fin: buscar y después vender", async () => {
    const esperado = (caso("V12-a") as { esperado: Parameters<typeof llamadaEsperada>[0] }).esperado;
    const { modelo } = crear([
      { llamadas: [{ nombre: "buscar_productos", argumentos: { texto: "gallos" } }] },
      { llamadas: [llamadaEsperada(esperado, catalogo)] },
    ]);
    expect(await ejecutarCaso(modelo, caso("V12-a"), banco, catalogo)).toMatchObject({ ok: true, obtenida: "ventas", rondas: 2 });
    expect(modelo.uso()).toEqual({ entrada: 200, salida: 40, peticiones: 2, reintentos: 0 });
  });

  test("sin el turno recordado (otra pregunta), arma el historial con lo que le da el ejecutor", async () => {
    const { modelo, peticiones } = crear([{ texto: "Listo." }]);
    const llamada = { nombre: "buscar_productos" as const, argumentos: { texto: "corona" } };
    await modelo.responder({
      texto: "¿hay coronas?", ahora: AHORA,
      historial: [{ rol: "llamada", llamada }, { rol: "resultado", nombre: "buscar_productos", resultado: { productos: [] } }],
    });
    const cuerpo = JSON.stringify(peticiones[0]!.cuerpo);
    expect(cuerpo).toContain("banco_1");
    expect(cuerpo).toContain("corona");
  });

  test("una falla pasajera se reintenta; el uso cuenta todas las peticiones", async () => {
    const { modelo, peticiones } = crear([{ http: 529 }, { http: 429 }, { texto: "Con gusto." }]);
    expect(await modelo.responder({ texto: "hola", historial: [], ahora: AHORA })).toEqual({ tipo: "texto", texto: "Con gusto." });
    expect(peticiones).toHaveLength(3);
    expect(modelo.uso()).toMatchObject({ peticiones: 3, reintentos: 2, entrada: 100, salida: 20 });
  });

  test("si el proveedor sigue fallando, la falla lleva el código, type/code/param y la forma enviada, sin texto", async () => {
    const siempre = crear([{ http: 500 }, { http: 500 }, { http: 500 }]);
    const falla = await siempre.modelo.responder({ texto: "hola", historial: [], ahora: AHORA }).catch((e: unknown) => e);
    expect(falla).toBeInstanceOf(FallaDelModelo);
    expect((falla as FallaDelModelo).detalle).toBe("modelo_http 500 · type=error · enviado: usuario");
    expect(String((falla as Error).message)).not.toContain("mensaje-del-proveedor");
    expect(String((falla as Error).message)).not.toContain("hola");
    vi.restoreAllMocks();
    // Una clave rechazada no se reintenta.
    const sinPermiso = crear([{ http: 401 }, { texto: "no" }]);
    await expect(sinPermiso.modelo.responder({ texto: "hola", historial: [], ahora: AHORA })).rejects.toThrowError(/modelo_http 401/);
    expect(sinPermiso.peticiones).toHaveLength(1);
  });
});

const TEXTO = "¿En bodega o vendidas?";

test("la forma de lo enviado, para el diagnóstico de una falla: solo tipos, sin texto", () => {
  expect(formaDeLaEntrada([
    { rol: "usuario", texto: "¿cuántos gallos?" },
    { rol: "asistente", texto: "", llamadas: [{ id: "c1", nombre: "buscar_productos", argumentos: { texto: "gallo" } }],
      crudo: [{ type: "reasoning", encrypted_content: "x" }, { type: "function_call", arguments: '{"texto":"gallo"}' }] },
    { rol: "resultados", resultados: [{ id: "c1", nombre: "buscar_productos", contenido: "{}", esError: false }] },
    { rol: "asistente", texto: "Déjeme ver", llamadas: [{ id: "banco_2", nombre: "ventas", argumentos: {} }] },
  ])).toBe("usuario · asistente[reasoning+function_call] · resultados[1] · asistente(rehecho:texto+1 llamada)");
});

test("costo del banco: tokens × precios por millón", () => {
  expect(costoDelBanco({ entrada: 250_000, salida: 12_000 }, 0.1, 0.5)).toBeCloseTo(0.031, 10);
  expect(costoDelBanco({ entrada: 250_000, salida: 12_000 }, 2, 10)).toBeCloseTo(0.62, 10);
});

// ------------------------------------------------------------------ wrangler.toml

describe("wrangler.toml: desarrollo y producción (decisión del 29/11/2026)", () => {
  /** Las tablas del archivo: nombre de la sección → sus claves con comillas. */
  function secciones(): Map<string, Record<string, string>[]> {
    const mapa = new Map<string, Record<string, string>[]>();
    let actual: Record<string, string> = {};
    for (const linea of wrangler.split("\n")) {
      const titulo = /^\s*\[+([^\]]+)\]+\s*$/.exec(linea);
      if (titulo) {
        actual = {};
        mapa.set(titulo[1]!, [...(mapa.get(titulo[1]!) ?? []), actual]);
        continue;
      }
      const par = /^\s*([A-Za-z_]+)\s*=\s*"([^"]*)"/.exec(linea);
      if (par) actual[par[1]!] = par[2]!;
    }
    return mapa;
  }
  const tablas = secciones();
  const unica = (nombre: string) => tablas.get(nombre)![0]!;
  /** Se enciende y se apaga sin tocar esta prueba (008). */
  const FECHA_O_VACIA = expect.stringMatching(/^(?:\d{4}-\d{2}-\d{2})?$/);

  test("desarrollo (por defecto): modelo mayor y topes amplios", () => {
    expect(unica("vars")).toEqual({
      MODELO_PROVEEDOR: "openai", MODELO_ID: "gpt-6.2-sol",
      PRESUPUESTO_DIARIO_USD: "10.00", PRECIO_ENTRADA_USD_MTOK: "2.00", PRECIO_SALIDA_USD_MTOK: "10.00",
      PRECIO_AUDIO_USD_MIN: "0.0045", LIMITE_MENSAJES_DIA: "200", LIMITE_MENSAJES_MINUTO: "20",
      APRENDIZAJE_HASTA: FECHA_O_VACIA,
    });
  });

  test("producción: gpt-6-luna con los precios y los topes de los dueños", () => {
    expect(unica("env.produccion.vars")).toEqual({
      MODELO_PROVEEDOR: "openai", MODELO_ID: "gpt-6-luna",
      PRESUPUESTO_DIARIO_USD: "0.50", PRECIO_ENTRADA_USD_MTOK: "0.10", PRECIO_SALIDA_USD_MTOK: "0.50",
      PRECIO_AUDIO_USD_MIN: "0.0045", LIMITE_MENSAJES_DIA: "40", LIMITE_MENSAJES_MINUTO: "6",
      APRENDIZAJE_HASTA: FECHA_O_VACIA,
    });
  });

  test("wrangler no hereda nada: producción repite las variables, el KV y el Hyperdrive", () => {
    expect(Object.keys(unica("env.produccion.vars")).sort()).toEqual(Object.keys(unica("vars")).sort());
    for (const [base, produccion] of [["kv_namespaces", "env.produccion.kv_namespaces"], ["hyperdrive", "env.produccion.hyperdrive"]]) {
      expect(tablas.get(produccion!)!.map((t) => t.binding)).toEqual(tablas.get(base!)!.map((t) => t.binding));
      // Cada entorno con su propio recurso: el estado de las pruebas no se mezcla con el real.
      expect(tablas.get(produccion!)![0]!.id).not.toBe(tablas.get(base!)![0]!.id);
    }
  });

  test("el archivo no lleva ningún secreto ni dato de los dueños", () => {
    expect(wrangler).not.toMatch(/(API_KEY|TOKEN|SECRET|SECRETO|CHAT_IDS?(_ADMIN)?)\s*=/);
    expect(wrangler).not.toMatch(/sk-[A-Za-z0-9]|postgres(ql)?:\/\//);
  });

  test("las pruebas corren con el entorno de producción", () => {
    const entorno = envCon("openai");
    expect(entorno).toMatchObject({ MODELO_ID: "gpt-6-luna", PRECIO_ENTRADA_USD_MTOK: "0.10", LIMITE_MENSAJES_DIA: "40" });
    expect(entorno.ESTADO).toBeDefined();
    expect(entorno.HYPERDRIVE.connectionString).toMatch(/^postgres/);
  });
});
