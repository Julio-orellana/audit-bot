/** El banco de voz con los transcriptores falsos (007 CA-12). El real lo corre Julio. */
import { expect, test } from "vitest";
import voz from "../banco/voz.json";
import { correrVoz, falsoErrado, falsoEsperado, faltantes } from "../banco/voz_evaluar";

test("con la transcripción esperada, todo pasa, con y sin ruido", async () => {
  const { tasas, aprobado, resultados } = await correrVoz(voz.casos, falsoEsperado);
  expect(resultados).toHaveLength(voz.casos.length * 2);
  expect(tasas).toEqual({ limpio: 1, ruido: 1 });
  expect(aprobado).toBe(true);
});

test("con una transcripción equivocada, no pasa", async () => {
  const { tasas, aprobado } = await correrVoz(voz.casos, falsoErrado);
  expect(tasas).toEqual({ limpio: 0, ruido: 0 });
  expect(aprobado).toBe(false);
});

test("se comparan palabras enteras, sin tildes ni signos, y con alternativas", () => {
  const caso = { id: "X", frase: "", claves: ["cubetazos|cubetazo", "perdio"] };
  expect(faltantes(caso, "¿Un CUBETAZO se perdió?")).toEqual([]);
  expect(faltantes(caso, "¿cubetazote perdió?")).toEqual(["cubetazos|cubetazo"]);
});
