/** Las fechas como se dicen en el bar (2/12/2026): cortas, relativas y sin el año. */
import { describe, expect, test } from "vitest";
import { datosHasta, diaCorto, periodoCorto } from "../src/formato";
import { resolverPeriodo, type Periodo } from "../src/fechas";
import { revisarCifras } from "../src/guarda_cifras";

// Miércoles 2 de diciembre de 2026.
const HOY = "2026-12-02";
const p = (desde: string, hasta = desde, hoy = HOY) => periodoCorto({ desde, hasta }, hoy);

describe("períodos cortos", () => {
  test.each([
    ["2026-12-02", "2026-12-02", "hoy"],
    ["2026-12-01", "2026-12-01", "ayer"],
    ["2026-11-30", "2026-11-30", "el lunes 30"],
    ["2026-11-18", "2026-11-18", "el miércoles 18 de noviembre"],
    ["2025-12-24", "2025-12-24", "el miércoles 24 de diciembre de 2025"],
    ["2026-11-30", "2026-12-02", "esta semana"],
    ["2026-11-23", "2026-11-29", "la semana pasada"],
    ["2026-11-28", "2026-11-29", "el fin de semana"],
    ["2026-12-01", "2026-12-02", "este mes"],
    ["2026-11-01", "2026-11-30", "en noviembre"],
    ["2025-12-01", "2025-12-31", "en diciembre de 2025"],
    ["2026-11-27", "2026-12-01", "del viernes 27 al martes 1"],
    ["2026-10-05", "2026-10-09", "del lunes 5 al viernes 9 de octubre"],
    ["2026-10-30", "2026-11-03", "del viernes 30 de octubre al martes 3 de noviembre"],
  ])("%s a %s → %s", (desde, hasta, texto) => {
    expect(p(desde, hasta)).toBe(texto);
  });

  test("si «esta semana» y «este mes» son los mismos días, se dicen las fechas", () => {
    expect(p("2026-06-01", "2026-06-03", "2026-06-03")).toBe("del lunes 1 al miércoles 3");
  });

  test("lo que no son fechas no se nombra", () => {
    for (const raro of [null, undefined, {}, { desde: "x", hasta: "y" }, { desde: "2026-02-31", hasta: "2026-02-31" }]) {
      expect(periodoCorto(raro, HOY)).toBeNull();
    }
    expect(diaCorto(null, HOY)).toBeNull();
  });

  test("la guarda de cifras acepta todos los nombres cortos contra su período resuelto", () => {
    const ahora = new Date("2026-12-02T12:00:00-06:00");
    const tipos = ["hoy", "ayer", "esta_semana", "semana_pasada", "semana_antepasada", "fin_de_semana", "este_mes", "mes_pasado"] as const;
    for (const tipo of tipos) {
      const resuelto = resolverPeriodo({ tipo } as Periodo, ahora);
      expect(resuelto).not.toHaveProperty("error");
      const nombre = periodoCorto(resuelto, HOY)!;
      expect(revisarCifras(`Datos ${nombre}.`, { resultados: [{ periodo_resuelto: resuelto }], pregunta: "" }).ok, nombre).toBe(true);
    }
    for (const [desde, hasta] of [["2026-11-30", "2026-11-30"], ["2026-11-27", "2026-12-01"], ["2026-10-30", "2026-11-03"]]) {
      const periodo_resuelto = { desde, hasta };
      const nombre = periodoCorto(periodo_resuelto, HOY)!;
      expect(revisarCifras(`Ventas ${nombre}.`, { resultados: [{ periodo_resuelto }], pregunta: "" }).ok, nombre).toBe(true);
    }
  });
});

describe("datos hasta", () => {
  const corte = (hasta: string | undefined, datos_hasta: string | null) =>
    datosHasta({ ...(hasta ? { periodo_resuelto: { desde: hasta, hasta } } : {}), datos_hasta }, HOY);

  test("solo si el período incluye hoy", () => {
    expect(corte(HOY, "2026-12-02T19:30:00-06:00")).toBe("7:30 p. m.");
    expect(corte("2026-12-01", "2026-12-02T19:30:00-06:00")).toBeNull();
    expect(corte(undefined, "2026-12-02T19:30:00-06:00")).toBeNull();
    expect(corte(HOY, null)).toBeNull();
  });

  test("si lo último es de otro día, se dice de cuál", () => {
    expect(corte(HOY, "2026-12-01T23:48:00-06:00")).toBe("11:48 p. m. de ayer");
    expect(corte(HOY, "2026-11-28T23:48:00-06:00")).toBe("11:48 p. m. del sábado 28 de noviembre");
  });
});
