/**
 * El adaptador del modelo (003-T9) con respuestas de proveedor simuladas: las mismas
 * pruebas para OpenAI (Responses API) y para Anthropic (Messages API). Ninguna sale a la red.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { HERRAMIENTAS } from "../src/herramientas";
import {
  CODIGOS_MODELO, conversar, crearAdaptador, ErrorModelo, LIMITES,
  type Adaptador, type Conversacion, type EntradaConversacion, type Resultado,
} from "../src/modelo";
import { leerRespuestaAnthropic, VERSION_ANTHROPIC } from "../src/modelo/anthropic";
import { cuerpoOpenai, entradaOpenai, leerRespuestaOpenai } from "../src/modelo/openai";
import { detalleDelProveedor } from "../src/modelo/tipos";
import {
  envCon, interceptarRed, periodo, PROVEEDORES, URL_ANTHROPIC, URL_OPENAI, type Paso, type Peticion,
} from "./utiles";

afterEach(() => {
  vi.restoreAllMocks();
});

const BUSCAR = { nombre: "buscar_productos", argumentos: { texto: "gallo" } };
const VENTAS = {
  nombre: "ventas",
  argumentos: { producto_ids: [1], categorias: null, periodo: periodo("ayer"), orden: null, limite: null },
};
const RESULTADOS: Record<string, Resultado> = {
  buscar_productos: { texto_buscado: "gallo", productos: [{ producto_id: 1, nombre: "Gallo", producto_base_id: 1 }] },
  ventas: { modo: "por_producto_base", productos_base: [{ producto_base: "Gallo", base_unidades: 17 }] },
  existencias: { productos: [{ producto: "Gallo", existencias: 70 }] },
};

/** Una conversación con el proveedor simulado y unas herramientas de mentira. */
async function correr(
  proveedor: (typeof PROVEEDORES)[number],
  guion: readonly Paso[],
  cambios: Partial<EntradaConversacion> = {},
) {
  const red = interceptarRed(guion);
  const ejecutadas: { nombre: string; argumentos: unknown }[] = [];
  const conversacion = await conversar({
    adaptador: crearAdaptador(envCon(proveedor)),
    instrucciones: "INSTRUCCIONES-DE-PRUEBA",
    mensaje: "¿cuántos gallos se vendieron ayer?",
    herramientas: HERRAMIENTAS,
    ejecutar: async (nombre, argumentos) => {
      ejecutadas.push({ nombre, argumentos });
      return RESULTADOS[nombre] ?? { error: { codigo: "herramienta_desconocida" } };
    },
    vence: Date.now() + LIMITES.totalMs,
    ...cambios,
  });
  return { conversacion, ejecutadas, ...red };
}

/** Lo que el proveedor recibió como resultados de herramientas en una petición. */
function resultadosEnviados(peticion: Peticion): { id: string; contenido: string; esError: boolean }[] {
  if (peticion.url === URL_OPENAI) {
    return (peticion.cuerpo.input as Record<string, unknown>[])
      .filter((e) => e.type === "function_call_output")
      .map((e) => ({ id: String(e.call_id), contenido: String(e.output), esError: false }));
  }
  return (peticion.cuerpo.messages as { role: string; content: unknown }[])
    .flatMap((m) => (Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : []))
    .filter((b) => b.type === "tool_result")
    .map((b) => ({ id: String(b.tool_use_id), contenido: String(b.content), esError: b.is_error === true }));
}

function herramientasAbiertas(peticion: Peticion): boolean {
  const eleccion = peticion.cuerpo.tool_choice;
  return peticion.url === URL_OPENAI ? eleccion === "auto" : (eleccion as { type: string }).type === "auto";
}

describe.each(PROVEEDORES)("%s", (proveedor) => {
  const url = proveedor === "openai" ? URL_OPENAI : URL_ANTHROPIC;

  // ---------------------------------------------------------------- la petición

  test("la petición lleva el modelo, la clave, las 6 herramientas estrictas y el tope de tokens", async () => {
    const { peticiones, conversacion } = await correr(proveedor, [{ texto: "Con gusto." }]);
    expect(conversacion).toMatchObject({ texto: "Con gusto.", rondas: 0, peticiones: 1 });
    expect(peticiones).toHaveLength(1);
    const { cuerpo, encabezados } = peticiones[0]!;
    expect(peticiones[0]!.url).toBe(url);
    expect(encabezados["content-type"]).toBe("application/json");

    const herramientas = cuerpo.tools as Record<string, unknown>[];
    expect(herramientas.map((h) => h.name)).toEqual(HERRAMIENTAS.map((h) => h.name));
    for (const [i, h] of herramientas.entries()) {
      expect(h.strict).toBe(true);
      expect(h.description).toBe(HERRAMIENTAS[i]!.description);
      // El esquema del contrato va sin cambios, en el campo de cada proveedor.
      expect(h[proveedor === "openai" ? "parameters" : "input_schema"]).toEqual(JSON.parse(JSON.stringify(HERRAMIENTAS[i]!.parameters)));
    }

    if (proveedor === "openai") {
      expect(encabezados.authorization).toBe("Bearer clave-inventada-openai");
      expect(cuerpo).toMatchObject({
        model: "gpt-6-luna", store: false, instructions: "INSTRUCCIONES-DE-PRUEBA",
        tool_choice: "auto", parallel_tool_calls: true, max_output_tokens: LIMITES.maxTokensSalida,
      });
      expect(cuerpo.input).toEqual([{ role: "user", content: "¿cuántos gallos se vendieron ayer?" }]);
      for (const h of herramientas) expect(h.type).toBe("function");
    } else {
      expect(encabezados["x-api-key"]).toBe("clave-inventada-anthropic");
      expect(encabezados["anthropic-version"]).toBe(VERSION_ANTHROPIC);
      expect(cuerpo).toMatchObject({
        model: "claude-haiku-5-5", system: "INSTRUCCIONES-DE-PRUEBA",
        tool_choice: { type: "auto" }, max_tokens: LIMITES.maxTokensSalida,
      });
      expect(cuerpo.messages).toEqual([{ role: "user", content: "¿cuántos gallos se vendieron ayer?" }]);
      // Nada de muestreo ni de pensamiento: cada modelo acepta valores distintos.
      for (const campo of ["temperature", "top_p", "top_k", "thinking", "output_config"]) {
        expect(cuerpo).not.toHaveProperty(campo);
      }
    }
  });

  // ---------------------------------------------------------------- rondas

  test("ronda única: una herramienta y después la respuesta", async () => {
    const { conversacion, ejecutadas, peticiones } = await correr(proveedor, [
      { llamadas: [VENTAS], uso: { entrada: 1000, salida: 50 } },
      { texto: "Se vendieron 17 Gallos.", uso: { entrada: 1200, salida: 30 } },
    ]);
    expect(conversacion).toMatchObject({
      texto: "Se vendieron 17 Gallos.", rondas: 1, peticiones: 2, uso: { entrada: 2200, salida: 80 },
    });
    expect(conversacion.error).toBeUndefined();
    expect(ejecutadas).toEqual([VENTAS]);
    expect(conversacion.ejecuciones).toMatchObject([{ ronda: 1, nombre: "ventas", resultado: RESULTADOS.ventas }]);
    // La segunda petición lleva el resultado, unido a su llamada por el id.
    const [resultado] = resultadosEnviados(peticiones[1]!);
    expect(JSON.parse(resultado!.contenido)).toEqual(RESULTADOS.ventas);
    expect(resultado!.id).toMatch(/^llamada_\d+$/);
  });

  test("varias rondas: buscar, vender y redactar; el turno del modelo vuelve tal cual", async () => {
    const { conversacion, ejecutadas, peticiones } = await correr(proveedor, [
      { llamadas: [BUSCAR] },
      { llamadas: [VENTAS], texto: "Déjeme revisar." },
      { texto: "Se vendieron 17 Gallos." },
    ]);
    expect(conversacion).toMatchObject({ texto: "Se vendieron 17 Gallos.", rondas: 2, peticiones: 3 });
    expect(ejecutadas).toEqual([BUSCAR, VENTAS]);
    expect(conversacion.ejecuciones.map((e) => [e.ronda, e.nombre])).toEqual([[1, "buscar_productos"], [2, "ventas"]]);

    // El razonamiento (OpenAI) y el pensamiento (Anthropic) se reenvían sin tocar.
    const tercera = JSON.stringify(peticiones[2]!.cuerpo);
    if (proveedor === "openai") {
      const entrada = peticiones[2]!.cuerpo.input as Record<string, unknown>[];
      expect(entrada.map((e) => e.type ?? e.role)).toEqual([
        "user", "reasoning", "function_call", "function_call_output",
        "reasoning", "function_call", "message", "function_call_output",
      ]);
      expect(tercera).toContain("cifrado-de-prueba");
    } else {
      const mensajes = peticiones[2]!.cuerpo.messages as { role: string; content: { type: string }[] }[];
      expect(mensajes.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
      expect(mensajes[1]!.content.map((b) => b.type)).toEqual(["thinking", "tool_use"]);
      expect(mensajes[3]!.content.map((b) => b.type)).toEqual(["thinking", "text", "tool_use"]);
      expect(tercera).toContain("firma-de-prueba");
    }
    expect(resultadosEnviados(peticiones[2]!)).toHaveLength(2);
  });

  test("llamadas en paralelo: se ejecutan a la vez y los resultados vuelven juntos", async () => {
    let enCurso = 0;
    let maximo = 0;
    const { conversacion, peticiones } = await correr(proveedor, [
      { llamadas: [BUSCAR, { nombre: "buscar_productos", argumentos: { texto: "corona" } }, VENTAS] },
      { texto: "Listo." },
    ], {
      ejecutar: async (nombre) => {
        enCurso++;
        maximo = Math.max(maximo, enCurso);
        await new Promise((r) => setTimeout(r, 15));
        enCurso--;
        return RESULTADOS[nombre]!;
      },
    });
    expect(maximo).toBe(3);
    expect(conversacion).toMatchObject({ rondas: 1, peticiones: 2 });
    expect(conversacion.ejecuciones.map((e) => e.ronda)).toEqual([1, 1, 1]);
    const enviados = resultadosEnviados(peticiones[1]!);
    expect(enviados).toHaveLength(3);
    expect(new Set(enviados.map((r) => r.id)).size).toBe(3);
    if (proveedor === "anthropic") {
      // Todos en UN mensaje de usuario.
      const mensajes = peticiones[1]!.cuerpo.messages as { role: string; content: unknown[] }[];
      expect(mensajes.at(-1)!.content).toHaveLength(3);
    }
  });

  test("tope de 3 rondas: la cuarta petición va con las herramientas cerradas", async () => {
    const { conversacion, peticiones, ejecutadas } = await correr(proveedor, [
      { llamadas: [BUSCAR] }, { llamadas: [VENTAS] }, { llamadas: [VENTAS] },
      { texto: "Se vendieron 17 Gallos." },
      { llamadas: [VENTAS] },
    ]);
    expect(conversacion).toMatchObject({ texto: "Se vendieron 17 Gallos.", rondas: 3, peticiones: 4 });
    expect(ejecutadas).toHaveLength(3);
    expect(peticiones.map(herramientasAbiertas)).toEqual([true, true, true, false]);
    // Con las herramientas cerradas se siguen declarando: el historial las usa.
    expect((peticiones[3]!.cuerpo.tools as unknown[]).length).toBe(6);
  });

  test("tope de 3 rondas: si aun así pide una cuarta, no se ejecuta y la conversación falla", async () => {
    const siempre: Paso = { llamadas: [VENTAS] };
    const { conversacion, peticiones, ejecutadas } = await correr(proveedor, [siempre, siempre, siempre, siempre, siempre]);
    expect(conversacion).toMatchObject({ texto: "", error: "modelo_rondas", rondas: 3, peticiones: 4 });
    expect(peticiones).toHaveLength(4);
    expect(ejecutadas).toHaveLength(3);
    // Los tokens de las 4 peticiones se cuentan igual.
    expect(conversacion.uso).toEqual({ entrada: 400, salida: 80 });
  });

  test("el límite de rondas se puede bajar", async () => {
    const { conversacion, peticiones } = await correr(
      proveedor, [{ llamadas: [BUSCAR] }, { texto: "Listo." }], { limites: { rondas: 1 } },
    );
    expect(conversacion).toMatchObject({ texto: "Listo.", rondas: 1 });
    expect(peticiones.map(herramientasAbiertas)).toEqual([true, false]);
  });

  // ---------------------------------------------------------------- tiempos

  test("tiempo límite por petición: se corta y no se reintenta", async () => {
    const inicio = Date.now();
    const { conversacion, peticiones } = await correr(
      proveedor, [{ texto: "tarde", demoraMs: 2_000 }], { limites: { porLlamadaMs: 40 } },
    );
    expect(conversacion).toMatchObject({ texto: "", error: "modelo_tiempo", peticiones: 1 });
    expect(peticiones).toHaveLength(1);
    expect(Date.now() - inicio).toBeLessThan(1_000);
  });

  test("presupuesto total: aunque cada petición quepa en su límite, el total corta", async () => {
    const inicio = Date.now();
    const lento: Paso = { llamadas: [VENTAS], demoraMs: 60 };
    const { conversacion, peticiones } = await correr(proveedor, [lento, lento, lento, lento], {
      vence: inicio + 150, limites: { porLlamadaMs: 100 },
    });
    expect(conversacion).toMatchObject({ texto: "", error: "tiempo_total" });
    expect(peticiones.length).toBeLessThan(4);
    expect(Date.now() - inicio).toBeLessThan(1_000);
  });

  test("presupuesto total: una herramienta lenta también lo agota", async () => {
    const inicio = Date.now();
    const { conversacion, peticiones } = await correr(proveedor, [{ llamadas: [VENTAS] }, { texto: "tarde" }], {
      vence: inicio + 80,
      ejecutar: () => new Promise((r) => setTimeout(() => r(RESULTADOS.ventas!), 2_000)),
    });
    expect(conversacion).toMatchObject({ texto: "", error: "tiempo_total", peticiones: 1 });
    expect(peticiones).toHaveLength(1);
    expect(Date.now() - inicio).toBeLessThan(1_000);
  });

  test("fuera de tiempo, lo que ya respondió se conserva: en una ronda a medias y de las rondas anteriores", async () => {
    // Dos llamadas en paralelo: una responde y la otra se cuelga hasta que se acaba el tiempo.
    const inicio = Date.now();
    const EXISTENCIAS = { nombre: "existencias", argumentos: { producto_ids: [1], categorias: null, orden: null, limite: null } };
    const aMedias = await correr(proveedor, [{ llamadas: [VENTAS, EXISTENCIAS] }, { texto: "tarde" }], {
      vence: inicio + 80,
      ejecutar: (nombre) => (nombre === "ventas"
        ? Promise.resolve(RESULTADOS.ventas!)
        : new Promise((r) => setTimeout(() => r(RESULTADOS.existencias!), 2_000))),
    });
    expect(aMedias.conversacion).toMatchObject({ texto: "", error: "tiempo_total", rondas: 1 });
    expect(aMedias.conversacion.ejecuciones.map((e) => [e.ronda, e.nombre, e.resultado])).toEqual([[1, "ventas", RESULTADOS.ventas]]);
    vi.restoreAllMocks();

    // La ronda terminó y el modelo no alcanzó a redactar.
    const despues = await correr(proveedor, [{ llamadas: [VENTAS] }, { texto: "tarde", demoraMs: 2_000 }], {
      limites: { porLlamadaMs: 60 },
    });
    expect(despues.conversacion).toMatchObject({ texto: "", error: "modelo_tiempo", rondas: 1, peticiones: 2 });
    expect(despues.conversacion.ejecuciones.map((e) => e.nombre)).toEqual(["ventas"]);
    expect(Date.now() - inicio).toBeLessThan(2_000);
  });

  // ---------------------------------------------------------------- llamadas que decide el servidor

  test("iniciales: el servidor ejecuta las llamadas y el modelo solo redacta, con las herramientas cerradas", async () => {
    const EXISTENCIAS = { nombre: "existencias", argumentos: { producto_ids: [1], categorias: null, orden: null, limite: null } };
    const { conversacion, ejecutadas, peticiones } = await correr(proveedor, [{ texto: "Se vendieron 17 y quedan 70." }], {
      mensaje: "ESTO-NO-SE-ENVIA",
      iniciales: {
        llamadas: [VENTAS, EXISTENCIAS],
        mensaje: (ejecuciones) => `RESULTADOS ${JSON.stringify(ejecuciones.map((e) => [e.nombre, e.resultado]))}`,
      },
    });
    expect(ejecutadas).toEqual([VENTAS, EXISTENCIAS]);
    expect(conversacion).toMatchObject({ texto: "Se vendieron 17 y quedan 70.", rondas: 1, peticiones: 1 });
    expect(conversacion.ejecuciones.map((e) => [e.ronda, e.nombre])).toEqual([[1, "ventas"], [1, "existencias"]]);
    expect(peticiones).toHaveLength(1);
    expect(herramientasAbiertas(peticiones[0]!)).toBe(false);
    const cuerpo = JSON.stringify(peticiones[0]!.cuerpo);
    expect(cuerpo).toContain("RESULTADOS");
    expect(cuerpo).toContain("base_unidades");
    expect(cuerpo).not.toContain("ESTO-NO-SE-ENVIA");
  });

  test("iniciales: si el modelo pide otra herramienta, no se ejecuta; y un error fatal corta sin llamar al modelo", async () => {
    const iniciales = { llamadas: [VENTAS], mensaje: () => "RESULTADOS" };
    const insiste = await correr(proveedor, [{ llamadas: [BUSCAR] }, { texto: "no debería" }], { iniciales });
    expect(insiste.conversacion).toMatchObject({ texto: "", error: "modelo_rondas", peticiones: 1 });
    expect(insiste.ejecutadas).toEqual([VENTAS]);
    vi.restoreAllMocks();

    const sinBase = await correr(proveedor, [{ texto: "no debería" }], {
      iniciales, ejecutar: async () => ({ error: { codigo: "base_no_disponible" } }), fatales: new Set(["base_no_disponible"]),
    });
    expect(sinBase.conversacion).toMatchObject({ error: "herramienta", errorHerramienta: "base_no_disponible", peticiones: 0 });
    expect(sinBase.peticiones).toEqual([]);
  });

  test("con el presupuesto ya vencido no se llama al modelo", async () => {
    const { conversacion, espia } = await correr(proveedor, [{ texto: "x" }], { vence: Date.now() - 1 });
    expect(conversacion).toMatchObject({ error: "tiempo_total", peticiones: 0 });
    expect(espia).not.toHaveBeenCalled();
  });

  test("con reloj simulado: 15 s por petición y 25 s en total son los valores por defecto", async () => {
    expect(LIMITES).toMatchObject({ rondas: 3, porLlamadaMs: 15_000, totalMs: 25_000 });
    // El reloj salta 26 s durante la herramienta: al volver ya no queda presupuesto.
    let ahora = 1_000_000;
    const { conversacion, peticiones } = await correr(proveedor, [{ llamadas: [VENTAS] }, { texto: "tarde" }], {
      reloj: () => ahora,
      vence: ahora + LIMITES.totalMs,
      ejecutar: async () => {
        ahora += 26_000;
        return RESULTADOS.ventas!;
      },
    });
    expect(conversacion).toMatchObject({ error: "tiempo_total", rondas: 1 });
    expect(peticiones).toHaveLength(1);
    expect(conversacion.ejecuciones[0]!.duracionMs).toBe(26_000);
  });

  // ---------------------------------------------------------------- fallas del proveedor

  test.each([401, 429, 500, 529])("HTTP %i → modelo_http, sin el mensaje del proveedor", async (http) => {
    const { conversacion } = await correr(proveedor, [{ http }]);
    expect(conversacion).toMatchObject({ texto: "", error: "modelo_http", http, peticiones: 1 });
    expect(JSON.stringify(conversacion)).not.toContain("mensaje-del-proveedor");
  });

  test("una respuesta que no tiene la forma esperada → modelo_respuesta", async () => {
    for (const cuerpo of [{}, [], "texto", { status: "completed" }, { stop_reason: "end_turn" }, null]) {
      const { conversacion } = await correr(proveedor, [{ cuerpo }]);
      expect(conversacion.error).toBe("modelo_respuesta");
      vi.restoreAllMocks();
    }
  });

  test("si fetch falla, modelo_red; el mensaje del error no sale", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("clave-inventada en el mensaje del error"));
    const conversacion = await conversar({
      adaptador: crearAdaptador(envCon(proveedor)), instrucciones: "", mensaje: "hola", herramientas: HERRAMIENTAS,
      ejecutar: async () => ({}), vence: Date.now() + 1_000,
    });
    expect(conversacion).toMatchObject({ error: "modelo_red", peticiones: 1 });
    expect(JSON.stringify(conversacion)).not.toContain("clave-inventada");
  });

  // ---------------------------------------------------------------- herramientas

  test("un error de herramienta vuelve al modelo como error, y el modelo puede corregir", async () => {
    const { conversacion, peticiones } = await correr(proveedor, [
      { llamadas: [VENTAS] }, { llamadas: [VENTAS] }, { texto: "Solo tengo datos hasta hoy." },
    ], {
      ejecutar: async () => ({ error: { codigo: "fecha_futura" } }),
    });
    expect(conversacion).toMatchObject({ texto: "Solo tengo datos hasta hoy.", rondas: 2 });
    const [resultado] = resultadosEnviados(peticiones[1]!);
    expect(JSON.parse(resultado!.contenido)).toEqual({ error: { codigo: "fecha_futura" } });
    if (proveedor === "anthropic") expect(resultado!.esError).toBe(true);
  });

  test("un error fatal (la base no responde) corta la conversación sin otra petición", async () => {
    const { conversacion, peticiones } = await correr(proveedor, [{ llamadas: [BUSCAR, VENTAS] }, { texto: "no debería" }], {
      ejecutar: async (nombre) => (nombre === "ventas" ? { error: { codigo: "base_no_disponible" } } : RESULTADOS[nombre]!),
      fatales: new Set(["base_no_disponible"]),
    });
    expect(conversacion).toMatchObject({ texto: "", error: "herramienta", errorHerramienta: "base_no_disponible", peticiones: 1 });
    expect(peticiones).toHaveLength(1);
    expect(conversacion.ejecuciones).toHaveLength(2);
  });

  test("si la herramienta lanza, cuenta como error_interno", async () => {
    const { conversacion } = await correr(proveedor, [{ llamadas: [VENTAS] }, { texto: "No pude." }], {
      ejecutar: async () => {
        throw new Error("detalle interno");
      },
    });
    expect(conversacion.ejecuciones[0]!.resultado).toEqual({ error: { codigo: "error_interno" } });
    expect(conversacion.texto).toBe("No pude.");
  });

  test("más llamadas de las permitidas en una ronda: las de más no se ejecutan", async () => {
    const muchas = Array.from({ length: 5 }, () => BUSCAR);
    const { conversacion, ejecutadas, peticiones } = await correr(
      proveedor, [{ llamadas: muchas }, { texto: "Listo." }], { limites: { llamadasPorRonda: 2 } },
    );
    expect(ejecutadas).toHaveLength(2);
    expect(conversacion.ejecuciones.map((e) => (e.resultado.error as { codigo?: string } | undefined)?.codigo)).toEqual([
      undefined, undefined, "demasiadas_llamadas", "demasiadas_llamadas", "demasiadas_llamadas",
    ]);
    // Cada llamada recibe su resultado: el proveedor exige uno por cada id.
    expect(resultadosEnviados(peticiones[1]!)).toHaveLength(5);
  });

  // ---------------------------------------------------------------- configuración

  test("sin la clave del proveedor elegido o sin MODELO_ID → modelo_config", () => {
    const clave = proveedor === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    for (const cambios of [{ [clave]: "" }, { [clave]: undefined }, { MODELO_ID: " " }]) {
      expect(() => crearAdaptador(envCon(proveedor, cambios))).toThrowError(ErrorModelo);
    }
    // La clave del otro proveedor no sirve.
    const otra = proveedor === "openai" ? { OPENAI_API_KEY: undefined } : { ANTHROPIC_API_KEY: undefined };
    expect(() => crearAdaptador(envCon(proveedor, otra))).toThrowError("modelo_config");
  });

  test("el adaptador dice su proveedor y su modelo", () => {
    const adaptador = crearAdaptador(envCon(proveedor, { MODELO_ID: " modelo-x " }));
    expect(adaptador).toMatchObject({ proveedor, modelo: "modelo-x" });
  });
});

describe("configuración", () => {
  test("un proveedor desconocido → modelo_config", () => {
    expect(() => crearAdaptador({ MODELO_PROVEEDOR: "otro", MODELO_ID: "x", OPENAI_API_KEY: "k" })).toThrowError("modelo_config");
    expect(() => crearAdaptador({})).toThrowError("modelo_config");
  });

  test("MODELO_PROVEEDOR no distingue mayúsculas ni espacios", () => {
    expect(crearAdaptador({ MODELO_PROVEEDOR: " OpenAI ", MODELO_ID: "x", OPENAI_API_KEY: "k" }).proveedor).toBe("openai");
  });

  test("MODELO_ESFUERZO: sin ella no se manda `reasoning`; con una inválida, modelo_config", async () => {
    const con = (MODELO_ESFUERZO?: string) => crearAdaptador({ ...envCon("openai"), MODELO_ESFUERZO });
    const normal = await correr("openai", [{ texto: "GRACIAS" }], { adaptador: con() });
    expect(normal.peticiones[0]!.cuerpo).not.toHaveProperty("reasoning");
    vi.restoreAllMocks();
    const bajo = await correr("openai", [{ texto: "GRACIAS" }], { adaptador: con(" Low ") });
    expect(bajo.peticiones[0]!.cuerpo.reasoning).toEqual({ effort: "low" });
    expect(() => con("minimal")).toThrowError("modelo_config");
  });

  test("los códigos de error son una lista cerrada de identificadores", () => {
    for (const codigo of CODIGOS_MODELO) expect(codigo).toMatch(/^modelo_[a-z]+$/);
  });
});

describe("lectura de respuestas", () => {
  const corte = (c: () => unknown) => {
    try {
      c();
    } catch (error) {
      return error as ErrorModelo;
    }
    throw new Error("no lanzó");
  };

  test("OpenAI: respuesta cortada por el tope de tokens → modelo_incompleto, con los tokens cobrados", () => {
    const error = corte(() => leerRespuestaOpenai({
      status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [],
      usage: { input_tokens: 900, output_tokens: 4096 },
    }));
    expect(error).toMatchObject({ codigo: "modelo_incompleto", uso: { entrada: 900, salida: 4096 } });
  });

  test("OpenAI: un rechazo → modelo_rechazo", () => {
    const error = corte(() => leerRespuestaOpenai({
      status: "completed", usage: { input_tokens: 10, output_tokens: 5 },
      output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }],
    }));
    expect(error.codigo).toBe("modelo_rechazo");
  });

  test("OpenAI: argumentos que no son JSON llegan como null (la herramienta los rechaza)", () => {
    const turno = leerRespuestaOpenai({
      status: "completed", usage: { input_tokens: 0, output_tokens: 0 },
      output: [{ type: "function_call", call_id: "c1", name: "ventas", arguments: "{no es json" }],
    });
    expect(turno.llamadas).toEqual([{ id: "c1", nombre: "ventas", argumentos: null }]);
    expect(turno.uso).toEqual({ entrada: 0, salida: 0 });
  });

  test("Anthropic: max_tokens → modelo_incompleto; refusal → modelo_rechazo", () => {
    const base = { content: [{ type: "thinking", thinking: "", signature: "f" }], usage: { input_tokens: 7, output_tokens: 3 } };
    expect(corte(() => leerRespuestaAnthropic({ ...base, stop_reason: "max_tokens" }))).toMatchObject({
      codigo: "modelo_incompleto", uso: { entrada: 7, salida: 3 },
    });
    expect(corte(() => leerRespuestaAnthropic({ ...base, stop_reason: "refusal" })).codigo).toBe("modelo_rechazo");
  });

  test("Anthropic: los bloques se leen por tipo y la caché cuenta como entrada", () => {
    const turno = leerRespuestaAnthropic({
      stop_reason: "tool_use",
      content: [
        { type: "thinking", thinking: "", signature: "f" },
        { type: "text", text: " Reviso. " },
        { type: "tool_use", id: "t1", name: "resumen", input: { periodo: null } },
      ],
      usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 9 },
    });
    expect(turno).toMatchObject({
      texto: "Reviso.", llamadas: [{ id: "t1", nombre: "resumen", argumentos: { periodo: null } }],
      uso: { entrada: 150, salida: 9 },
    });
  });

  test("una conversación nunca lanza ni deja un error sin código", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new TypeError("síncrono");
    });
    const conversacion: Conversacion = await conversar({
      adaptador: crearAdaptador(envCon("openai")), instrucciones: "", mensaje: "x", herramientas: HERRAMIENTAS,
      ejecutar: async () => ({}), vence: Date.now() + 500,
    });
    expect(conversacion.error).toBe("modelo_red");
  });
});

describe("búsqueda previa del servidor (ronda 0)", () => {
  test("se suma a las ejecuciones sin gastar rondas del modelo; el modelo sigue con sus 3", async () => {
    const previa = { ronda: 0, nombre: "buscar_productos", argumentos: { texto: "gallo" }, resultado: { productos: [] }, duracionMs: 1 };
    const pedidas: unknown[] = [];
    const adaptador: Adaptador = {
      proveedor: "openai", modelo: "falso",
      async pedir(solicitud) {
        pedidas.push(solicitud.permitirHerramientas);
        return pedidas.length <= 3
          ? { texto: "", llamadas: [{ id: `l${pedidas.length}`, nombre: "resumen", argumentos: { periodo: null } }], uso: { entrada: 1, salida: 1 }, crudo: null }
          : { texto: "listo", llamadas: [], uso: { entrada: 1, salida: 1 }, crudo: null };
      },
    };
    const conversacion = await conversar({
      adaptador, instrucciones: "", mensaje: "x", herramientas: HERRAMIENTAS, previas: [previa],
      ejecutar: async () => ({}), vence: Date.now() + 5_000,
    });
    expect(conversacion.ejecuciones.map((e) => [e.ronda, e.nombre])).toEqual([
      [0, "buscar_productos"], [1, "resumen"], [2, "resumen"], [3, "resumen"],
    ]);
    expect(conversacion).toMatchObject({ texto: "listo", rondas: 3, peticiones: 4 });
    expect(pedidas).toEqual([true, true, true, false]);
  });
});

// ------------------------------------------------------------------ forma de lo que se envía a OpenAI

describe("OpenAI sin estado (store: false): lo que se reenvía tiene que bastar solo", () => {
  const solicitud = {
    instrucciones: "x", herramientas: HERRAMIENTAS, permitirHerramientas: true, paralelas: true, maxTokensSalida: 100,
  };
  const llamada = { id: "call_1", nombre: "ventas", argumentos: VENTAS.argumentos };
  const conTurno = (crudo: unknown) => [
    { rol: "usuario" as const, texto: "¿cuántos gallos?" },
    { rol: "asistente" as const, texto: "", llamadas: [llamada], crudo },
    { rol: "resultados" as const, resultados: [{ id: "call_1", nombre: "ventas", contenido: "{}", esError: false }] },
  ];
  const funcionVentas = { type: "function_call", id: "fc_1", call_id: "call_1", name: "ventas", arguments: "{}" };

  test("pide el razonamiento cifrado, para poder devolverlo en la ronda siguiente", () => {
    const cuerpo = cuerpoOpenai("gpt-6-luna", { ...solicitud, mensajes: conTurno(undefined) });
    expect(cuerpo).toMatchObject({ store: false, include: ["reasoning.encrypted_content"] });
  });

  test("un razonamiento cifrado vuelve tal cual, con su llamada y su resultado", () => {
    const razonamiento = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "cifrado" };
    expect(entradaOpenai(conTurno([razonamiento, funcionVentas]))).toEqual([
      { role: "user", content: "¿cuántos gallos?" },
      razonamiento,
      funcionVentas,
      { type: "function_call_output", call_id: "call_1", output: "{}" },
    ]);
  });

  test("un razonamiento sin encrypted_content no se reenvía: el turno se rehace sin ids (si no, OpenAI responde 400)", () => {
    for (const razonamiento of [
      { type: "reasoning", id: "rs_1", summary: [] },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: null },
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "" },
    ]) {
      const entrada = entradaOpenai(conTurno([razonamiento, funcionVentas])) as Record<string, unknown>[];
      expect(entrada.map((e) => e.type ?? e.role)).toEqual(["user", "function_call", "function_call_output"]);
      // Ni el id del razonamiento ni el de la llamada (que OpenAI uniría con ese razonamiento).
      expect(JSON.stringify(entrada)).not.toMatch(/"id":"(rs|fc)_1"/);
      expect(entrada[1]).toEqual({ type: "function_call", call_id: "call_1", name: "ventas", arguments: JSON.stringify(VENTAS.argumentos) });
    }
  });
});

describe("detalle de un error del proveedor: type, code y param, nunca el mensaje", () => {
  test("toma los identificadores y deja el mensaje", () => {
    expect(detalleDelProveedor({ error: { message: "¿cuántos gallos? no vale", type: "invalid_request_error", code: "invalid_value", param: "input[3].call_id" } }))
      .toEqual({ tipo: "invalid_request_error", codigo: "invalid_value", param: "input[3].call_id" });
    expect(detalleDelProveedor({ type: "error", error: { type: "overloaded_error", message: "x" } })).toEqual({ tipo: "overloaded_error" });
  });

  test("lo que no parece un identificador se descarta", () => {
    expect(detalleDelProveedor({ error: { type: "un texto con espacios", code: null, param: "x".repeat(81) } })).toBeUndefined();
    expect(detalleDelProveedor({ error: "texto" })).toBeUndefined();
    expect(detalleDelProveedor(null)).toBeUndefined();
  });

  test.each(PROVEEDORES)("%s: el adaptador lo pone en ErrorModelo con modelo_http", async (proveedor) => {
    const adaptador = crearAdaptador(envCon(proveedor));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(
      { error: { message: "repite la pregunta", type: "invalid_request_error", code: "invalid_prompt", param: "input" } }, { status: 400 },
    ));
    const error = await adaptador.pedir({
      instrucciones: "x", mensajes: [{ rol: "usuario", texto: "hola" }], herramientas: HERRAMIENTAS,
      permitirHerramientas: true, paralelas: true, maxTokensSalida: 100,
    }, new AbortController().signal).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorModelo);
    expect(error).toMatchObject({ codigo: "modelo_http", http: 400, detalle: { tipo: "invalid_request_error", codigo: "invalid_prompt", param: "input" } });
    expect(JSON.stringify(error)).not.toContain("repite la pregunta");
  });
});
