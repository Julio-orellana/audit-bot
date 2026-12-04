/**
 * A4b-13 · La normalización del secreto de firma (firma.ts) es la misma de `reporte/firma.py`.
 *
 * `pruebas/firma_secreto.json` es de los dos lenguajes: `reporte/pruebas/test_firma.py` lee el
 * mismo archivo. Cada caso dice qué referencia y qué firma salen de una clave tal como estaría
 * configurada, o `null` si la clave no se acepta. Los primeros 15 son los pares de la auditoría.
 */
import { describe, expect, test } from "vitest";
import casos from "../../pruebas/firma_secreto.json";
import { firmar, referencia, revisarSecreto, secretoDeFirma, type Entradas } from "../src/firma";

interface Caso {
  id: string;
  clave: string;
  chat: number;
  entradas: Entradas;
  esperado: { referencia: string; firma: string } | null;
}

const CASOS = casos as Caso[];
const ASCII = "secreto-de-prueba-0123456789abcdef";

describe("vectores compartidos con reporte/firma.py", () => {
  test("están los 15 pares de la auditoría: 6 se aceptan y 9 se rechazan en los dos lenguajes", () => {
    const pares = CASOS.filter((c) => c.id.startsWith("a4b-"));
    expect(pares).toHaveLength(15);
    expect(pares.filter((c) => c.esperado !== null)).toHaveLength(6);
    expect(CASOS.length).toBeGreaterThan(25);
  });

  test.each(CASOS.map((c) => [c.id, c] as const))("%s", async (_id, caso) => {
    const secreto = secretoDeFirma(caso.clave);
    const obtenido = secreto === null ? null : {
      referencia: await referencia(secreto, caso.chat), firma: await firmar(secreto, caso.entradas),
    };
    expect(obtenido).toEqual(caso.esperado);
  });
});

describe("secretoDeFirma", () => {
  test("recorta solo el espacio ASCII y los saltos de línea", () => {
    expect(secretoDeFirma(`\r\n  ${ASCII} \n`)).toBe(ASCII);
    // Lo de adentro no se toca.
    expect(secretoDeFirma(` ${ASCII} con espacios\tadentro `)).toBe(`${ASCII} con espacios\tadentro`);
  });

  test.each([
    ["U+FEFF, que trim() de JavaScript recorta y strip() de Python no", "﻿"],
    ["U+0085, que strip() de Python recorta y trim() de JavaScript no", "\u0085"],
    ["U+00A0, que recortan los dos", " "],
    ["un tabulador", "\t"],
    ["un espacio de ancho cero", "​"],
  ])("no adivina con %s en un extremo: la clave no se acepta", (_nombre, borde) => {
    expect(secretoDeFirma(`${borde}${ASCII}`)).toBeNull();
    expect(secretoDeFirma(`${ASCII}${borde}`)).toBeNull();
    expect(revisarSecreto(` ${ASCII}${borde}\n`)).toEqual({ invalido: "extremos" });
  });

  test("dice por qué no sirve, sin repetir el valor", () => {
    expect(revisarSecreto(undefined)).toEqual({ invalido: "falta" });
    expect(revisarSecreto(" \n")).toEqual({ invalido: "falta" });
    expect(revisarSecreto("x".repeat(31))).toEqual({ invalido: "corto" });
    expect(revisarSecreto(`${ASCII}\ud83d`)).toEqual({ invalido: "codificacion" });
    expect(revisarSecreto(ASCII)).toEqual({ secreto: ASCII });
  });
});
