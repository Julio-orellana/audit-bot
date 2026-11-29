import { expect, test } from "vitest";
import { TEXTOS } from "../src/textos";

test("el aviso de preparación trata de usted", () => {
  expect(TEXTOS.enPreparacion).toBe("Estoy en preparación; pronto podré responder sus preguntas.");
});

test.each(Object.entries(TEXTOS))("%s no tutea", (_clave, texto) => {
  // El bot trata de usted a los dueños (002 §5 y textos de 003).
  expect(texto).not.toMatch(/\b(tus?|te|ti|puedes|quieres|escribe|escríbeme|pregúntame)\b/i);
});
