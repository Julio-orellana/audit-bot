/** El banco de voz con los transcriptores falsos (007 CA-12). El real lo corre Julio. */
import { expect, test } from "vitest";
import catalogo from "../banco/catalogo.json";
import { construirCatalogo, type CatalogoJson } from "../banco/ejecutar";
import voz from "../banco/voz.json";
import { correrVoz, falsoErrado, falsoEsperado, faltantes } from "../banco/voz_evaluar";

const CATALOGO = construirCatalogo(catalogo as CatalogoJson);

test("con la transcripción esperada, todo pasa, con y sin ruido", async () => {
  const { tasas, aprobado, resultados } = await correrVoz(voz.casos, falsoEsperado, CATALOGO);
  expect(resultados).toHaveLength(voz.casos.length * 2);
  expect(tasas).toEqual({ limpio: 1, ruido: 1 });
  expect(aprobado).toBe(true);
});

test("con una transcripción equivocada, no pasa", async () => {
  const { tasas, aprobado } = await correrVoz(voz.casos, falsoErrado, CATALOGO);
  expect(tasas).toEqual({ limpio: 0, ruido: 0 });
  expect(aprobado).toBe(false);
});

test("se comparan palabras enteras, sin tildes ni signos, y con alternativas", () => {
  const caso = { id: "X", frase: "", claves: ["cubetazos|cubetazo", "perdio"] };
  expect(faltantes(caso, "¿Un CUBETAZO se perdió?", CATALOGO)).toEqual([]);
  expect(faltantes(caso, "¿cubetazote perdió?", CATALOGO)).toEqual(["cubetazos|cubetazo"]);
});

test("vale otra palabra si la búsqueda del bot llega al mismo producto", () => {
  const caso = (...claves: string[]) => ({ id: "X", frase: "", claves });
  expect(faltantes(caso("quetza", "queda"), "¿Cuánta quetzal queda?", CATALOGO)).toEqual([]);
  expect(faltantes(caso("chelas"), "¿Cuántas cervezas?", CATALOGO)).toEqual([]);
  expect(faltantes(caso("corona"), "¿Cuántas Gallo?", CATALOGO)).toEqual(["corona"]);
  expect(faltantes(caso("pdf", "semana pasada"), "Desde la semana pasada", CATALOGO)).toEqual(["pdf"]);
});
