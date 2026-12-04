import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { depurar, hashChat, registrar, type Registro } from "../src/registro";
import { TEXTOS } from "../src/textos";
import { DUENO, EXTRANO, SECRETO, TOKEN, interceptarTelegram, llamar, solicitud, update, env } from "./utiles";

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

beforeEach(async () => {
  await reset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("registros sin texto (CA-11)", () => {
  test("una conversación completa no deja en la consola ni el texto, ni las respuestas, ni tokens", async () => {
    const lineas = capturarConsola();
    const { enviados } = interceptarTelegram();
    const entorno = { ...env, LIMITE_MENSAJES_DIA: "4" };
    const preguntas = [
      "/start",
      "¿Cuántos Gallos zumbadores-7731 se vendieron esta semana?",
      "anotá 2 cervezas para la mesa púrpura",
      null,
      "¿y la semana pasada, flamingo-4242?",
      "mensaje después del tope, colibrí-9090",
    ];
    for (const texto of preguntas) await llamar(solicitud(update({ texto })), entorno);
    // Intentos que no pasan: secreto incorrecto con texto, chat ajeno y grupo.
    await llamar(solicitud(update({ texto: "secreto-malo nutria-5151" }), { secreto: "otro" }), entorno);
    await llamar(solicitud(update({ chat: EXTRANO, texto: "chat ajeno tapir-6262" })), entorno);
    await llamar(solicitud(update({ tipo: "group", texto: "grupo okapi-8383" })), entorno);
    // Un fallo de red con el token en el mensaje del error.
    vi.mocked(fetch).mockRejectedValueOnce(new Error(`fetch https://api.telegram.org/bot${TOKEN}/sendMessage`));
    await llamar(solicitud(update({ texto: "falla de red quetzal-1212" })), { ...env });

    expect(enviados.length).toBeGreaterThan(3);
    expect(lineas.length).toBeGreaterThan(5);
    const todo = lineas.join("\n");

    const prohibidos = [
      ...preguntas.filter((p): p is string => p !== null),
      "zumbadores", "púrpura", "flamingo", "colibrí", "nutria", "tapir", "okapi", "quetzal",
      ...Object.values(TEXTOS),
      TOKEN, "token-de-prueba", SECRETO, String(DUENO), String(EXTRANO), "api.telegram.org",
    ];
    for (const texto of prohibidos) expect(todo).not.toContain(texto);

    // Cada línea es JSON con campos permitidos únicamente.
    const permitidos = new Set([
      "evento", "chat", "funcion", "duracion_ms", "tokens_entrada", "tokens_salida", "costo_usd", "codigo_error", "http",
      "rondas", "peticiones", "error_herramienta",
      "ms_admision", "ms_busqueda_previa", "ms_modelo", "ms_herramientas", "ms_guarda", "ms_envio",
      // La línea de «escribiendo…» (telegram.ts): un número y un estado de una lista cerrada.
      "escribiendo_ms", "escribiendo_estado",
    ]);
    for (const linea of lineas) {
      for (const campo of Object.keys(JSON.parse(linea))) expect(permitidos).toContain(campo);
    }
  });

  test("depurar descarta campos de más y valores con otro formato", () => {
    const entrada = {
      evento: "mensaje",
      chat: "5550001111",
      funcion: "¿cuántas cervezas hay?",
      duracion_ms: 12,
      texto: "¿cuántas cervezas hay?",
      token: TOKEN,
      codigo_error: `error con ${TOKEN}`,
    } as unknown as Registro;
    expect(depurar(entrada)).toEqual({ evento: "mensaje", duracion_ms: 12 });
    expect(depurar({ evento: "texto libre" } as unknown as Registro)).toEqual({ evento: "error" });
  });

  test("los campos del modelo: tokens, costo, rondas y códigos cerrados", () => {
    expect(depurar({
      evento: "error", funcion: "ventas", tokens_entrada: 2200, tokens_salida: 80, costo_usd: 0.00026, rondas: 2, peticiones: 3,
      codigo_error: "modelo_http", http: 529, error_herramienta: "base_no_disponible",
    })).toEqual({
      evento: "error", funcion: "ventas", tokens_entrada: 2200, tokens_salida: 80, costo_usd: 0.00026, rondas: 2, peticiones: 3,
      codigo_error: "modelo_http", http: 529, error_herramienta: "base_no_disponible",
    });
    expect(depurar({ evento: "cifra_sin_respaldo", funcion: "resumen" })).toEqual({ evento: "cifra_sin_respaldo", funcion: "resumen" });
    // Un código de herramienta que no está en la lista cerrada (o un texto) no sale.
    for (const error_herramienta of ["Q575 no aparece", "codigo_inventado", "¿cuántas cervezas hay?"]) {
      expect(depurar({ evento: "herramienta", funcion: "ventas", error_herramienta })).toEqual({ evento: "herramienta", funcion: "ventas" });
    }
    expect(depurar({ evento: "error", codigo_error: "la respuesta decía Q164" as never })).toEqual({ evento: "error" });
  });

  test("los tiempos por fase: solo números", () => {
    const tiempos = { ms_admision: 120, ms_busqueda_previa: 80, ms_modelo: [900, 700], ms_herramientas: [40], ms_guarda: 0, ms_envio: 150 };
    expect(depurar({ evento: "mensaje", ...tiempos })).toEqual({ evento: "mensaje", ...tiempos });
    expect(depurar({ evento: "mensaje", ms_modelo: [5, "¿cuántos gallos?", null] as never, ms_envio: "Q575" as never }))
      .toEqual({ evento: "mensaje", ms_modelo: [5] });
  });

  test("registrar escribe una sola línea JSON", () => {
    const lineas = capturarConsola();
    registrar({ evento: "mensaje", chat: "0123456789abcdef", funcion: "ventas", duracion_ms: 3 });
    expect(lineas).toEqual(['{"evento":"mensaje","chat":"0123456789abcdef","funcion":"ventas","duracion_ms":3}']);
  });

  test("el hash del chat es estable, de 16 caracteres y depende del secreto", async () => {
    const a = await hashChat(DUENO, SECRETO);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await hashChat(DUENO, SECRETO)).toBe(a);
    expect(await hashChat(DUENO, "otro-secreto")).not.toBe(a);
    expect(await hashChat(EXTRANO, SECRETO)).not.toBe(a);
  });
});

// ------------------------------------------------------------------ todo pasa por registrar()

/** El código del Worker, archivo por archivo, como texto. */
const FUENTES = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("lo que antes se escribía directo en la consola pasa por registrar()", () => {
  test("solo registro.ts llama a console", () => {
    expect(Object.keys(FUENTES).length).toBeGreaterThan(30);
    const directos = Object.entries(FUENTES)
      .filter(([ruta, texto]) => !ruta.endsWith("/registro.ts") && /\bconsole\s*\.\s*(?:log|error|warn|info|debug)\b/.test(texto))
      .map(([ruta]) => ruta);
    expect(directos).toEqual([]);
  });

  test("el despacho: evento, intento, código HTTP y un código cerrado", () => {
    expect(depurar({ evento: "despacho_reporte", intento: 1, http: 204 })).toEqual({ evento: "despacho_reporte", intento: 1, http: 204 });
    expect(depurar({ evento: "despacho_pdf_fallido", intento: 2, codigo_error: "red" }))
      .toEqual({ evento: "despacho_pdf_fallido", intento: 2, codigo_error: "red" });
    expect(depurar({ evento: "despacho_reporte_fallido", codigo_error: "sin_token" })).toEqual({ evento: "despacho_reporte_fallido", codigo_error: "sin_token" });
    expect(depurar({ evento: "despacho_pdf_fallido", intento: 1, codigo_error: "sin_tiempo" }))
      .toEqual({ evento: "despacho_pdf_fallido", intento: 1, codigo_error: "sin_tiempo" });
    // Un intento que no es un número, o un código que no es de la lista, no sale.
    const raro = { evento: "despacho_pdf_fallido", intento: "ghp_token", codigo_error: "Bearer ghp_token" } as unknown as Registro;
    expect(depurar(raro)).toEqual({ evento: "despacho_pdf_fallido" });
  });

  test("«escribiendo…»: el estado es de una lista cerrada", () => {
    for (const estado of ["ok", "error", "tope", "http_403", "http_429"]) {
      expect(depurar({ evento: "escribiendo", chat: "0123456789abcdef", escribiendo_ms: 12, escribiendo_estado: estado }))
        .toEqual({ evento: "escribiendo", chat: "0123456789abcdef", escribiendo_ms: 12, escribiendo_estado: estado });
    }
    for (const estado of ["http_", "http_4033", "ok ", `https://api.telegram.org/bot${TOKEN}`, "hola"]) {
      expect(depurar({ evento: "escribiendo", escribiendo_estado: estado })).toEqual({ evento: "escribiendo" });
    }
  });

  test("la versión vieja de la base: solo tres números; lo que diga la base con otra forma no sale", () => {
    expect(depurar({ evento: "base_version_vieja", version_base: "1.1.0", version_necesaria: "1.2.0" }))
      .toEqual({ evento: "base_version_vieja", version_base: "1.1.0", version_necesaria: "1.2.0" });
    for (const version of ["1.1.0; DROP TABLE x", "1.1", "v1.1.0", "1.1.0\nGallo 575", "12345.1.0", ""]) {
      expect(depurar({ evento: "base_version_vieja", version_base: version, version_necesaria: "1.2.0" }))
        .toEqual({ evento: "base_version_vieja", version_necesaria: "1.2.0" });
    }
  });

  test.each([
    [{ evento: "despacho_reporte", intento: 1, http: 204 }, "log"],
    [{ evento: "despacho_reporte_fallido", intento: 1, http: 502 }, "error"],
    [{ evento: "despacho_aviso_enviado" }, "log"],
    [{ evento: "despacho_aviso_fallido", http: 403 }, "error"],
    [{ evento: "escribiendo", escribiendo_ms: 5, escribiendo_estado: "ok" }, "log"],
    [{ evento: "escribiendo", escribiendo_ms: 800, escribiendo_estado: "tope" }, "error"],
    [{ evento: "base_version_vieja", version_base: "1.1.0", version_necesaria: "1.2.0" }, "error"],
    [{ evento: "inventario_revisado", duracion_ms: 5 }, "log"],
    [{ evento: "inventario_revisado", duracion_ms: 5, codigo_error: "aviso_incierto" }, "error"],
    [{ evento: "inventario_fallido", duracion_ms: 5, codigo_error: "base_no_disponible" }, "error"],
  ] as [Registro, "log" | "error"][])("%j sale por console.%s", (linea, metodo) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    registrar(linea);
    expect([log.mock.calls.length, error.mock.calls.length]).toEqual(metodo === "log" ? [1, 0] : [0, 1]);
    expect(JSON.parse(String((metodo === "log" ? log : error).mock.calls[0]![0]))).toEqual(linea);
  });
});
