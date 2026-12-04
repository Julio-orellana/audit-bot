import { expect, test } from "vitest";
import casos from "../../pruebas/fechas.json";
import delBot from "../../pruebas/fechas_bot.json";
import { resolverPeriodo, type Periodo } from "../src/fechas";

test.each([...casos, ...delBot])("$id", ({ periodo, ahora, esperado }) => {
  // El banco incluye valores inválidos que pueden llegar por JSON en ejecución.
  expect(resolverPeriodo(periodo as Periodo | null, new Date(ahora))).toEqual(esperado);
});
