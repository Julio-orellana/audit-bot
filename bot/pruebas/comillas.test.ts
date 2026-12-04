/**
 * Regla del proyecto (`spec/constitution/mission.md`): ningún texto que vea el usuario lleva
 * comillas angulares (U+00AB y U+00BB); se usan comillas rectas.
 *
 * Dos cosas la sostienen: los textos fijos no las traen, y `enviarMensaje` (el único lugar por
 * donde el bot le escribe a alguien) cambia las que traiga cualquier otro texto: un motivo o un
 * nombre escrito en Audit App, o lo que redacte el modelo. `fetch` está simulado.
 *
 * Con un texto que viene de Postgres: `inventario_bajo.test.ts` (el nombre de un producto) y
 * `pregunta.test.ts` (lo que redacta el modelo sobre resultados de la base). El motivo de una
 * pérdida y el de un asunto para revisar, entre comillas rectas: `guarda_cifras.test.ts`.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { AVISO_DESPACHO } from "../src/despachar";
import { AVISO_FALLA, AVISO_INCIERTO, AVISO_INCOMPLETO, AVISO_REINICIO } from "../src/inventario_bajo";
import { AVISO_PDF } from "../src/pdf";
import { comillasRectas, enviarMensaje, LIMITE_MENSAJE } from "../src/telegram";
import {
  confirmacionPdf, estadoPdf, noDisponible, NOTA_SIN_FECHA, NOTA_SIN_VERBO, preguntaEntreProductos, TEXTOS,
} from "../src/textos";
import { DUENO, env } from "./utiles";

const ANGULARES = /[«»]/;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Lo que de verdad sale hacia Telegram: el `text` de cada `sendMessage`. */
function capturar(): string[] {
  const enviados: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_entrada, init) => {
    enviados.push(JSON.parse(String(init?.body)).text);
    return Response.json({ ok: true, result: { message_id: enviados.length } });
  });
  return enviados;
}

/** Todas las cadenas de un valor, por dentro de objetos y listas. */
function cadenas(valor: unknown): string[] {
  if (typeof valor === "string") return [valor];
  if (Array.isArray(valor)) return valor.flatMap(cadenas);
  if (typeof valor === "object" && valor !== null) return Object.values(valor).flatMap(cadenas);
  return [];
}

describe("comillasRectas", () => {
  test("cambia las dos comillas angulares por la recta y deja lo demás igual", () => {
    expect(comillasRectas("Motivo: «se cayó la «caja»».")).toBe('Motivo: "se cayó la "caja"".');
    expect(comillasRectas("«»")).toBe('""');
    // Otras comillas y signos no son de esta regla.
    const otro = "Q1,234.50 | “curvas” | ‹simples› | 'rectas' | \"dobles\" | ¿qué? | 5 < 6 > 4";
    expect(comillasRectas(otro)).toBe(otro);
    expect(comillasRectas("")).toBe("");
  });
});

describe("los textos fijos no las traen", () => {
  test("respuestas, avisos y textos del PDF a pedido", () => {
    const fijos = [
      ...cadenas(TEXTOS), ...cadenas(AVISO_PDF), AVISO_DESPACHO, AVISO_FALLA, AVISO_INCIERTO, AVISO_INCOMPLETO, AVISO_REINICIO,
      NOTA_SIN_FECHA, NOTA_SIN_VERBO, noDisponible("Excel"),
      preguntaEntreProductos(["Gallo", "Gallo lata"]), preguntaEntreProductos(["Gallo", "Gallo lata", "Gallo litro"]),
      confirmacionPdf(["Gallo"], "ayer"), confirmacionPdf(["Gallo", "Cabro"], "del 1 al 7", true),
      estadoPdf("7:05 p. m.", ["Gallo"], "ayer"), estadoPdf("7:05 p. m.", [], "del 1 al 7", true),
    ];
    expect(fijos.length).toBeGreaterThan(30);
    for (const texto of fijos) expect(texto, texto).not.toMatch(ANGULARES);
    // Donde antes iban angulares ahora van rectas.
    expect(TEXTOS.saludo).toContain('"¿cuánto se vendió ayer?"');
    expect(preguntaEntreProductos(["Gallo", "Gallo lata"])).toContain('"los dos"');
  });
});

describe("última protección: enviarMensaje", () => {
  test("un texto que las trae sale con comillas rectas", async () => {
    const enviados = capturar();
    const envio = await enviarMensaje(env, DUENO, "• 4 Gallo | Q48 | «se cayó la «caja» de atrás»");
    expect(envio).toEqual({ ok: true });
    expect(enviados).toEqual(['• 4 Gallo | Q48 | "se cayó la "caja" de atrás"']);
  });

  test("en todos los trozos de un mensaje largo, sin cambiar dónde se parte", async () => {
    const renglon = "«motivo largo de prueba» ".repeat(10).trim();
    const largo = Array.from({ length: 60 }, () => renglon).join("\n");
    expect(largo.length).toBeGreaterThan(LIMITE_MENSAJE * 2);
    const enviados = capturar();
    await enviarMensaje(env, DUENO, largo);
    expect(enviados.length).toBeGreaterThan(2);
    for (const trozo of enviados) expect(trozo).not.toMatch(ANGULARES);
    expect(enviados.join("\n")).toBe(largo.replace(/[«»]/g, '"'));
  });

  test("un texto sin ellas sale igual", async () => {
    const enviados = capturar();
    await enviarMensaje(env, DUENO, TEXTOS.saludo);
    expect(enviados).toEqual([TEXTOS.saludo]);
  });
});
