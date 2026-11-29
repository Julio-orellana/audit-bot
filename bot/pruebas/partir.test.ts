import { describe, expect, test } from "vitest";
import { LIMITE_MENSAJE, partirMensaje } from "../src/telegram";

const palabras = (texto: string) => texto.split(/[ \t\r\n]+/).filter(Boolean);

function textoLargo(n: number): string {
  const partes = [];
  for (let i = 0; i < n; i++) {
    partes.push(`Gallo ${i}: vendió Q${(1000 + i * 37).toLocaleString("en-US")}.50 y quedan 1,234 unidades.`);
    if (i % 7 === 6) partes.push("\n\n");
    else if (i % 3 === 2) partes.push("\n");
  }
  return partes.join(" ");
}

describe("partir mensajes (CA-14)", () => {
  test("un texto corto queda igual", () => {
    expect(partirMensaje("Hay 24 Gallos.")).toEqual(["Hay 24 Gallos."]);
    expect(partirMensaje("")).toEqual([]);
  });

  test("exactamente 4096 caracteres no se parte", () => {
    const texto = "a".repeat(LIMITE_MENSAJE);
    expect(partirMensaje(texto)).toEqual([texto]);
  });

  test("un texto largo sale en trozos de hasta 4096 sin perder ni cortar palabras o cifras", () => {
    const texto = textoLargo(400);
    expect(texto.length).toBeGreaterThan(3 * LIMITE_MENSAJE);
    const trozos = partirMensaje(texto);
    expect(trozos.length).toBeGreaterThan(3);
    for (const trozo of trozos) {
      expect(trozo.length).toBeLessThanOrEqual(LIMITE_MENSAJE);
      expect(trozo.length).toBeGreaterThan(0);
      expect(trozo).toBe(trozo.trim());
    }
    // Cada palabra (y cada cifra, como Q15,763.50 o 1,234) aparece entera y en orden.
    expect(trozos.flatMap(palabras)).toEqual(palabras(texto));
  });

  test("prefiere cortar en un párrafo", () => {
    const primero = "uno ".repeat(30).trim();
    const segundo = "dos ".repeat(30).trim();
    expect(partirMensaje(`${primero}\n\n${segundo}`, 150)).toEqual([primero, segundo]);
  });

  test("una cifra justo en el borde pasa entera al trozo siguiente", () => {
    const texto = `${"x".repeat(10)} Q12,345.67`;
    expect(partirMensaje(texto, 15)).toEqual(["x".repeat(10), "Q12,345.67"]);
  });

  test("no corta en un espacio duro", () => {
    expect(partirMensaje("aaa bb cc", 8)).toEqual(["aaa", "bb cc"]);
  });

  test("una palabra más larga que el límite se corta sin partir un emoji", () => {
    const texto = "a".repeat(9) + "🍺" + "b".repeat(5);
    const trozos = partirMensaje(texto, 10);
    expect(trozos.join("")).toBe(texto);
    expect(trozos[0]).toBe("a".repeat(9));
    for (const trozo of trozos) expect(trozo.length).toBeLessThanOrEqual(10);
  });
});
