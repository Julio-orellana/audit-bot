/**
 * La guarda de cifras (003-T10, R1, CA-5): una cifra inventada se bloquea y una
 * respaldada pasa. Y la plantilla de respaldo, que solo copia de los resultados.
 */
import { describe, expect, test } from "vitest";
import { dinero, fechaCorta, horaYDia, instanteEnGuatemala } from "../src/formato";
import { resolverPeriodo, type Periodo } from "../src/fechas";
import { camposSinTipo, cifrasConRespaldo, extraerCifras, numeroCanonico, numerosEnPalabras, revisarCifras } from "../src/guarda_cifras";
import { armarPlantilla } from "../src/plantilla";
import { PALABRAS_PROHIBIDAS } from "../src/textos";

// Resultados con la forma real de las herramientas (los valores del día D de 001 §6).
const PERIODO = { desde: "2026-11-18", hasta: "2026-11-18", etiqueta: "miércoles 18 de noviembre de 2026" };
const CORTE = { datos_hasta: "2026-11-18T23:48:00-06:00", datos_hasta_texto: "11:48 p. m. del miércoles 18 de noviembre" };

const RESUMEN = {
  periodo_resuelto: PERIODO,
  periodo_anterior: { desde: "2026-11-11", hasta: "2026-11-11", etiqueta: "miércoles 11 de noviembre de 2026" },
  vendio: { actual: "575.00", anterior: "500.00", diferencia: "75.00", porcentaje: 15 },
  productos_vendidos: { actual: 17, anterior: 20, diferencia: -3, porcentaje: -15 },
  costo: { actual: "309.00", anterior: "280.50", diferencia: "28.50", porcentaje: 10 },
  perdida: { actual: "120.00", anterior: "0.00", diferencia: "120.00", porcentaje: null },
  perdida_mermas: "48.00", perdida_faltantes: "72.00",
  ganancia: { actual: "146.00", anterior: "219.50", diferencia: "-73.50", porcentaje: -33 },
  lineas_venta: 3, dias_con_datos: 1, dias_con_datos_anterior: 1,
  ...CORTE,
};

const VENTAS = {
  periodo_resuelto: { desde: "2026-11-16", hasta: "2026-11-22", etiqueta: "del lunes 16 al domingo 22 de noviembre de 2026" },
  modo: "por_producto_base",
  productos_base: [{
    producto_base_id: 41, producto_base: "Gallo", base_unidades: 1234, base_importe: "30850.50",
    presentaciones: [
      { producto_id: 41, producto: "Gallo", es_derivado: false, factor: 1, cantidad: 1010, unidades_base: 1010, importe: "25250.50" },
      { producto_id: 52, producto: "Cubetazo gallo", es_derivado: true, factor: 8, cantidad: 28, unidades_base: 224, importe: "5600.00" },
    ],
  }],
  ids_no_encontrados: [], recortado: false,
  ...CORTE,
};

const EXISTENCIAS = {
  productos: [
    { producto_id: 41, producto: "Gallo", categoria: "Cervezas", activo: true, es_derivado: false, producto_base_id: 41,
      producto_base: "Gallo", factor: 1, existencias: 70, alcanza_para: null, existencias_base: 70,
      ultimo_conteo_fecha: "2026-11-17", ultimo_conteo_cantidad: 68, ultimo_conteo_ocurrido_en: "2026-11-17T09:10:00-06:00" },
    { producto_id: 52, producto: "Cubetazo gallo", categoria: "Cubetazos", activo: true, es_derivado: true, producto_base_id: 41,
      producto_base: "Gallo", factor: 8, existencias: null, alcanza_para: 8, existencias_base: 70,
      ultimo_conteo_fecha: null, ultimo_conteo_cantidad: null, ultimo_conteo_ocurrido_en: null },
  ],
  total_filas: 2, total_existencias: 70, recortado: false, ids_no_encontrados: [],
  ...CORTE,
};

const revisar = (respuesta: string, resultados: unknown[] = [RESUMEN], pregunta = "¿cómo nos fue ayer?") =>
  revisarCifras(respuesta, { resultados, pregunta });

// ------------------------------------------------------------------ lo esencial

describe("la guarda bloquea lo inventado y deja pasar lo respaldado", () => {
  test("una cifra respaldada pasa", () => {
    const r = revisar("El miércoles 18 de noviembre de 2026 vendió Q575 y la ganancia fue Q146. Datos hasta las 11:48 p. m.");
    // Una fecha entera cuenta como una cifra: la fecha, Q575, Q146 y la hora.
    expect(r).toEqual({ ok: true, total: 4, sinRespaldo: [] });
  });

  test("una cifra inventada se bloquea", () => {
    const r = revisar("El miércoles 18 de noviembre de 2026 vendió Q575 y la ganancia fue Q164.");
    expect(r.ok).toBe(false);
    expect(r.sinRespaldo).toEqual(["q:164"]);
  });

  test("basta una sola cifra sin respaldo entre muchas correctas", () => {
    const r = revisar("Vendió Q575, le costó Q309, se perdió Q120 y ganó Q146: un 26% de lo vendido.");
    expect(r.ok).toBe(false);
    expect(r.sinRespaldo).toEqual(["p:26"]);
  });

  test.each([
    ["una suma", "Entre los dos días vendió Q1,075."],
    ["una resta", "Le quedaron Q266 después del costo."],
    ["un promedio", "En promedio, Q33.82 por producto."],
    ["un redondeo", "Le costó unos Q280 el miércoles anterior."],
    ["un conteo propio", "Son 4 conceptos: vendió Q575."],
    ["una hora", "Datos hasta las 10:48 p. m."],
    ["una fecha", "El 19 de noviembre vendió Q575."],
    ["un año", "En 2025 vendió Q575."],
  ])("un cálculo del modelo no pasa: %s", (_caso, respuesta) => {
    expect(revisar(respuesta).ok).toBe(false);
  });

  test("sin resultados, cualquier cifra que no esté en la pregunta se bloquea", () => {
    expect(revisar("Ayer se vendieron 40 cervezas.", [], "¿cuántas cervezas se vendieron?").ok).toBe(false);
    expect(revisar("No tengo datos de los últimos 3 días.", [], "¿y los últimos 3 días?").ok).toBe(true);
    expect(revisar("¿Cuántos se vendieron o cuántos quedan?", [], "¿cuántos gallos?")).toEqual({ ok: true, total: 0, sinRespaldo: [] });
  });

  test("un id no respalda una cantidad", () => {
    // 41 y 52 son ids de producto en el resultado.
    expect(revisar("Se vendieron 41 Gallos.", [VENTAS]).ok).toBe(false);
    expect(revisar("Hay 52 cubetazos.", [EXISTENCIAS]).ok).toBe(false);
    expect(revisar("Hay 70 Gallos.", [EXISTENCIAS]).ok).toBe(true);
  });

  test("la posición de un elemento en «Para revisar» tampoco respalda una cantidad", () => {
    const pendientes = { elementos: [{ orden: 1, prioridad: 1, cantidad: 9 }, { orden: 2, prioridad: 5, cantidad: 9 }], total_filas: 2 };
    expect(revisar("Hay 2 cosas para revisar, de 9 unidades cada una.", [pendientes]).ok).toBe(true);
    expect(revisar("Se borró 1 venta.", [pendientes]).ok).toBe(false);
    expect(revisar("Hay 5 cosas para revisar.", [pendientes]).ok).toBe(false);
  });

  describe("el puesto del ranking no respalda cifras", () => {
    // Cinco filas, con `puesto` 1 a 5; ninguna cantidad vale 2 ni 5.
    const FILAS = ["Gallo", "Corona", "Michelada", "Cabro", "Modelo"].map((producto, i) => (
      { puesto: i + 1, producto_id: 40 + i, producto, cantidad: 90 - i * 10, importe: `${900 - i * 100}.00` }
    ));
    const ranking = (extra: Record<string, unknown> = {}) =>
      ({ modo: "ranking", orden: "mas", productos: FILAS, total_productos: 12, total_cantidad: 350, total_importe: "3500.00", ...extra });
    const preguntado = "¿qué es lo que más se vende?";

    test("un «2» inventado se bloquea, aunque haya un producto en el puesto 2", () => {
      expect(revisar("De Corona se vendieron 2.", [ranking({ limite: 5 })], preguntado).sinRespaldo).toEqual(["c:2"]);
      expect(revisar("Corona quedó en el puesto 2.", [ranking({ limite: 5 })], preguntado).sinRespaldo).toEqual(["c:2"]);
      expect(revisar("Son dos cervezas las que más se venden.", [ranking({ limite: 5 })], preguntado).ok).toBe(false);
      expect(revisar("De Corona se vendieron 80.", [ranking({ limite: 5 })], preguntado).ok).toBe(true);
    });

    test.each([
      ["el límite", { limite: 5 }],
      ["total_filas", { total_filas: 5 }],
      ["total_productos, el total de filas del ranking", { total_productos: 5 }],
    ])("«los 5 más vendidos» pasa si lo respalda %s", (_caso, extra) => {
      expect(revisar("Estos son los 5 más vendidos.", [ranking(extra)], preguntado).ok).toBe(true);
    });

    test("sin límite ni total que valga 5, «los 5 más vendidos» se bloquea", () => {
      expect(revisar("Estos son los 5 más vendidos.", [ranking()], preguntado).sinRespaldo).toEqual(["c:5"]);
      expect(revisar("Estos son los 5 más vendidos.", [ranking({ limite: 10 })], preguntado).ok).toBe(false);
      // Si el dueño escribió el número, repetírselo no es inventar.
      expect(revisar("Estos son los 5 más vendidos.", [ranking()], "dame los 5 más vendidos").ok).toBe(true);
    });

    test("la lista numerada al empezar el renglón sigue pasando: ordena, no es una cifra", () => {
      expect(revisar("Lo más vendido:\n1. Gallo: 90, Q900\n2. Corona: 80, Q800", [ranking({ limite: 5 })], preguntado).ok).toBe(true);
    });
  });

  test("una respuesta sin cifras pasa siempre", () => {
    expect(revisar("Eso no lo registra Audit App.", []).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ por tipo

describe("cada cifra se respalda solo con campos de su tipo (campos.ts)", () => {
  test("un dinero que solo coincide con una cantidad se bloquea", () => {
    // 70 son las existencias y 17 los productos vendidos: ningún campo de dinero vale eso.
    expect(revisar("Tiene Q70 en Gallos.", [EXISTENCIAS]).sinRespaldo).toEqual(["q:70"]);
    expect(revisar("Vendió Q17.").sinRespaldo).toEqual(["q:17"]);
    expect(revisar("Vendió 17 quetzales.").sinRespaldo).toEqual(["q:17"]);
    expect(revisar("Vendió diecisiete quetzales.").sinRespaldo).toEqual(["q:17"]);
    expect(revisar("Vendió 17 productos.").ok).toBe(true);
  });

  test("una cantidad que solo coincide con un dinero se bloquea", () => {
    // Q575 es lo vendido y Q146 la ganancia: ningún campo de cantidad vale eso.
    expect(revisar("Se vendieron 575 productos.").sinRespaldo).toEqual(["c:575"]);
    expect(revisar("Se vendieron 146 cervezas.").sinRespaldo).toEqual(["c:146"]);
    expect(revisar("Vendió Q575.").ok).toBe(true);
    // Las unidades (1,234) y el importe (Q30,850.50) de la misma fila no se cruzan.
    expect(revisar("Se vendieron 1,234 Gallos por Q30,850.50.", [VENTAS]).ok).toBe(true);
    expect(revisar("Se vendieron 30,850.50 Gallos por Q1,234.", [VENTAS]).sinRespaldo).toEqual(["c:30850.5", "q:1234"]);
  });

  test("dentro de una medida, cada valor tiene el tipo de la medida", () => {
    // vendio.anterior = Q500 (dinero); productos_vendidos.anterior = 20 (cantidad).
    expect(revisar("El miércoles anterior vendió Q500 en 20 productos.").ok).toBe(true);
    expect(revisar("El miércoles anterior vendió Q20 en 500 productos.").sinRespaldo).toEqual(["q:20", "c:500"]);
    // productos_vendidos.diferencia = −3 es una cantidad; vendio.diferencia = Q75, dinero.
    expect(revisar("Vendió 3 productos menos y Q75 más.").ok).toBe(true);
    expect(revisar("Vendió 75 productos menos.").ok).toBe(false);
  });

  test("un porcentaje solo lo respalda un porcentaje", () => {
    expect(revisar("Vendió 15% más que el miércoles anterior.").ok).toBe(true);
    expect(revisar("Vendió un 15 por ciento más.").ok).toBe(true);
    // 17 es una cantidad y 15 un porcentaje.
    expect(revisar("Vendió 17% más.").sinRespaldo).toEqual(["p:17"]);
    expect(revisar("Vendió 15 productos.").sinRespaldo).toEqual(["c:15"]);
    expect(revisar("Ganó Q15.").sinRespaldo).toEqual(["q:15"]);
  });

  test("el día, el mes y el año del período no respaldan cantidades ni dinero", () => {
    for (const respuesta of ["Se vendieron 18 Gallos.", "Se vendieron 11 productos.", "Vendió Q18.", "Vendió Q2,026.", "Son 2026 unidades."]) {
      expect(revisar(respuesta).ok, respuesta).toBe(false);
    }
    // Ni una cantidad respalda una fecha: 17 son los productos vendidos.
    expect(revisar("El 17 de noviembre vendió Q575.").sinRespaldo).toEqual(["f:*-11-17"]);
    expect(revisar("El 17/11 vendió Q575.").ok).toBe(false);
  });

  test("una fecha se compara entera: día, mes y año", () => {
    for (const fecha of [
      "el miércoles 18 de noviembre de 2026", "el 18 de noviembre", "el miércoles 18", "el día 18", "en noviembre de 2026", "en 2026",
    ]) {
      expect(revisar(`Vendió Q575 ${fecha}.`).ok, fecha).toBe(true);
    }
    for (const fecha of [
      "el 18 de octubre", "el 18 de noviembre de 2025", "el 18/10/2026", "el martes 17", "el día 19", "en diciembre de 2026", "en 2025",
    ]) {
      expect(revisar(`Vendió Q575 ${fecha}.`).ok, fecha).toBe(false);
    }
  });

  test("varios días con el mismo mes: «del 16 al 22», «16 y 17», «16, 17 y 18 de noviembre»", () => {
    expect(extraerCifras("del lunes 16 al domingo 22 de noviembre de 2026").cifras).toEqual(["f:2026-11-16", "f:2026-11-22"]);
    expect(extraerCifras("el 16, 17 y 18 de noviembre").cifras).toEqual(["f:*-11-16", "f:*-11-17", "f:*-11-18"]);
    expect(extraerCifras("del 26 de octubre al 1 de noviembre").cifras).toEqual(["f:*-10-26", "f:*-11-1"]);
    expect(extraerCifras("del 1 al 15").cifras).toEqual(["f:*-*-1", "f:*-*-15"]);
    // Un número suelto antes de una fecha sigue siendo una cantidad.
    expect(extraerCifras("último conteo: 67, el miércoles 18 de noviembre").cifras).toEqual(["c:67", "f:*-11-18"]);
    expect(extraerCifras("se vendieron 16 y el 22 de noviembre, 30").cifras).toEqual(["c:16", "f:*-11-22", "c:30"]);
    expect(revisar("Del 16 al 22 de noviembre se vendieron 1,234 Gallos.", [VENTAS]).ok).toBe(true);
    expect(revisar("Del 15 al 22 de noviembre se vendieron 1,234 Gallos.", [VENTAS]).sinRespaldo).toEqual(["f:*-11-15"]);
  });

  test.each<[string, Periodo]>([
    ["un día", { tipo: "ayer" }],
    ["una semana", { tipo: "semana_pasada" }],
    ["un mes", { tipo: "mes", mes: 10, anio: null }],
    ["entre dos meses", { tipo: "rango", desde: { dia: 26, mes: 10, anio: null }, hasta: { dia: 1, mes: 11, anio: null } }],
    ["entre dos años", { tipo: "rango", desde: { dia: 28, mes: 12, anio: 2025 }, hasta: { dia: 3, mes: 1, anio: 2026 } }],
    ["los últimos 7 días", { tipo: "ultimos_n_dias", n: 7 }],
  ])("la etiqueta del período resuelto siempre tiene respaldo: %s", (_caso, periodo) => {
    const resuelto = resolverPeriodo(periodo, new Date("2026-11-19T12:00:00-06:00"));
    if ("error" in resuelto) throw new Error(resuelto.error);
    // Solo con `desde` y `hasta`: la etiqueta no agrega nada que ellas no respalden.
    const { desde, hasta, etiqueta } = resuelto;
    const revision = revisarCifras(`Ventas, ${etiqueta}: nada.`, { resultados: [{ periodo_resuelto: { desde, hasta } }], pregunta: "" });
    expect(revision, etiqueta).toMatchObject({ ok: true });
    expect(revision.total).toBeGreaterThan(0);
  });

  test("las fechas de las filas también son campos de fecha: el último conteo y el día de un elemento para revisar", () => {
    expect(revisar("Hay 70 Gallos; el último conteo fue de 68, el martes 17 de noviembre a las 9:10 a. m.", [EXISTENCIAS]).ok).toBe(true);
    expect(revisar("El último conteo fue el lunes 16 de noviembre.", [EXISTENCIAS]).ok).toBe(false);
    expect(revisar("El último conteo fue a las 9:15.", [EXISTENCIAS]).ok).toBe(false);
  });

  test("un instante con otro desfase se lee en hora de Guatemala", () => {
    // Dentro de `detalle` (jsonb) los instantes salen como los escribe la base: aquí, en UTC.
    const pendientes = { elementos: [{ tipo: "reloj_mal_puesto", detalle: { registro: "venta", creado_en: "2026-11-19T05:48:00+00:00" } }] };
    expect(revisar("Se registró a las 11:48 p. m. del miércoles 18 de noviembre.", [pendientes]).ok).toBe(true);
    expect(revisar("Se registró a las 5:48 a. m.", [pendientes]).ok).toBe(false);
    expect(revisar("Se registró el jueves 19 de noviembre.", [pendientes]).ok).toBe(false);
  });

  test("un texto de la base respalda lo que trae escrito, con el tipo con que está escrito", () => {
    const perdidas = { detalle: [{ producto: "Gallo", cantidad: 4, costo: "48.00", motivo: "se cayeron 2 cajas de Q24 el 17/11" }] };
    expect(revisar("Gallo: 4, Q48. Motivo: «se cayeron 2 cajas de Q24 el 17/11».", [perdidas]).ok).toBe(true);
    expect(revisar("Se cayeron 24 cajas de Q2.", [perdidas]).sinRespaldo).toEqual(["c:24", "q:2"]);
  });

  test("un campo sin tipo no respalda nada", () => {
    const resultado = { productos: [{ producto: "Gallo", columna_nueva: 40, importe: "90.00" }], total_raro: "40.00" };
    expect(camposSinTipo(resultado)).toEqual(["columna_nueva", "total_raro"]);
    expect(revisar("Gallo: 40 unidades, Q90.", [resultado]).sinRespaldo).toEqual(["c:40"]);
    expect(revisar("Gallo: Q40.", [resultado]).sinRespaldo).toEqual(["q:40"]);
    expect(camposSinTipo(RESUMEN)).toEqual([]);
  });

  test("lo que escribió el dueño respalda el mismo dato, con su tipo (A2-01)", () => {
    expect(revisar("Todavía no llega a Q1,000: vendió Q575.", [RESUMEN], "¿ya llegamos a Q1,000?").ok).toBe(true);
    // Sin la «Q», el 1000 de la pregunta es una cantidad: no respalda un importe.
    expect(revisar("Todavía no llega a Q1,000: vendió Q575.", [RESUMEN], "¿ya llegamos a 1000?").sinRespaldo).toEqual(["q:1000"]);
    expect(revisar("No encuentro ventas del 15 de noviembre.", [], "¿y el 15?").ok).toBe(true);
    expect(revisar("No encuentro ventas del 16 de noviembre.", [], "¿y el 15?").ok).toBe(false);
  });

  test("el número de una lista no es una cifra, pero solo al empezar el renglón", () => {
    const lista = { productos: [{ producto: "Gallo", existencias: 70 }, { producto: "Corona", existencias: 40 }] };
    expect(revisar("Existencias:\n1. Gallo: 70\n  2) Corona: 40", [lista]).ok).toBe(true);
    expect(revisar("Hay 2 productos.", [lista]).sinRespaldo).toEqual(["c:2"]);
    expect(revisar("Gallo:\n70. Corona: 41.", [lista]).sinRespaldo).toEqual(["c:41"]);
  });
});

// ------------------------------------------------------------------ normalización

describe("las cifras se comparan por valor, no por cómo están escritas", () => {
  test.each([
    ["Q1,234", "q:1234"], ["Q 1,234.00", "q:1234"], ["1234.0", "c:1234"], ["Q30,850.50", "q:30850.5"],
    ["30850.5", "c:30850.5"], ["−Q73.50", "q:73.5"], ["Q-73.50", "q:73.5"], ["-73.5", "c:73.5"], ["015", "c:15"],
    ["0.50", "c:0.5"], ["12,5", "c:12.5"], ["15%", "p:15"], ["15 %", "p:15"], ["15 por ciento", "p:15"],
    ["Ｑ５７５", "q:575"], ["575 quetzales", "q:575"], ["1 quetzal", "q:1"], ["7 días", "d:7"], ["1 día", "d:1"],
  ])("%s → %s", (escrito, cifra) => {
    expect(extraerCifras(escrito).cifras).toEqual([cifra]);
  });

  test("numeroCanonico no pasa por number", () => {
    expect(numeroCanonico("00012345678901234567890.1200")).toBe("12345678901234567890.12");
    expect(numeroCanonico("0.00")).toBe("0");
  });

  test("miles con coma y centavos con punto, como el PDF", () => {
    expect(revisar("En unidades: 1,234. Importe: Q30,850.50. Sueltas: 1,010 (Q25,250.50).", [VENTAS]).ok).toBe(true);
    expect(revisar("Importe: Q30,850.", [VENTAS]).ok).toBe(false);
    expect(revisar("Importe: Q30.850,50.", [VENTAS]).ok).toBe(false);
  });

  test("el signo no cuenta: «bajó Q73.50» contra una diferencia de −73.50", () => {
    expect(revisar("La ganancia bajó Q73.50 (−33%).").ok).toBe(true);
  });

  test("horas: 23:48 respalda «11:48 p. m.» y «23:48», pero no otra hora ni el desfase", () => {
    for (const hora of ["11:48 p. m.", "11:48 p. m.", "11:48 p.m.", "23:48", "las 11:48"]) {
      expect(revisar(`Datos hasta las ${hora}`).ok, hora).toBe(true);
    }
    for (const hora of ["11:49 p. m.", "12:48", "6:00", "06:00"]) {
      expect(revisar(`Datos hasta las ${hora}`).ok, hora).toBe(false);
    }
    // Una hora no respalda una cantidad ni al revés.
    expect(extraerCifras("11:48").cifras).toEqual(["h:11:48"]);
    expect(revisar("Se vendieron 49 cervezas.").ok).toBe(false);
  });

  test("medianoche y mediodía", () => {
    const fuente = [{ datos_hasta: "2026-11-19T00:05:00-06:00" }, { momento: "2026-11-19T12:30:00-06:00" }];
    for (const hora of ["12:05 a. m.", "0:05", "00:05", "12:30 p. m."]) expect(revisar(hora, fuente).ok, hora).toBe(true);
    expect(revisar("1:05", fuente).ok).toBe(false);
  });

  test("fechas: el día, el mes y el año del período, en cualquier formato", () => {
    for (const fecha of ["18/11/2026", "18-11-2026", "2026-11-18", "el 18 de noviembre", "18/11"]) {
      expect(revisar(`Vendió Q575 el ${fecha}.`).ok, fecha).toBe(true);
    }
    expect(revisar("Vendió Q575 el 16/11.").ok).toBe(false);
  });

  test("los días que abarca el período resuelto tienen respaldo (los calcula el servidor)", () => {
    expect(revisar("En esos 7 días se vendieron 1,234 Gallos.", [VENTAS]).ok).toBe(true);
    expect(revisar("En esos 6 días se vendieron 1,234 Gallos.", [VENTAS]).ok).toBe(false);
    expect(cifrasConRespaldo({ resultados: [{ desde: "2028-02-28", hasta: "2028-03-01" }], pregunta: "" }).dias).toEqual(new Set(["3"]));
    // Los días del período no respaldan una cantidad de otra cosa.
    expect(revisar("En esos días se vendieron 7 Gallos.", [VENTAS]).ok).toBe(false);
  });

  test("los números de los textos de la base tienen respaldo: nombres, motivos y etiquetas", () => {
    const fuente = [{ productos: [{ nombre: "tragos 3x100", precio_venta_actual: "100.00" }, { nombre: "Coca-Cola 600 ml" }] }];
    expect(revisar("Tragos 3x100: Q100. Coca-Cola 600 ml: sin precio.", fuente).ok).toBe(true);
    expect(revisar("Tragos 3x100: Q300.", fuente).ok).toBe(false);
  });

  test("lo que escribió el dueño en la pregunta tiene respaldo", () => {
    expect(revisar("No encuentro ventas del 15 de noviembre.", [], "¿cuánto se vendió el 15 de noviembre?").ok).toBe(true);
    expect(revisar("Estos son los 5 más vendidos.", [], "dame el top cinco").ok).toBe(true);
  });

  test("la hora del reporte es la única cifra fija, y solo con esa frase", () => {
    for (const frase of ["El PDF llega cada mañana a las 7:00.", "llega a las 7 a. m.", "Llega a las 7 de la mañana", "a las 7."]) {
      expect(revisar(frase, []).ok, frase).toBe(true);
    }
    for (const frase of ["Se vendieron 7 cervezas.", "llega a las 7:30", "llega a las 8:00", "a las 70", "Q7"]) {
      expect(revisar(frase, []).ok, frase).toBe(false);
    }
  });
});

// ------------------------------------------------------------------ números en palabras

describe("números escritos con palabras", () => {
  test.each([
    ["quince", [15]], ["veintidos", [22]], ["treinta y cinco", [35]], ["ciento cuarenta y seis", [146]],
    ["quinientos setenta y cinco", [575]], ["mil doscientos treinta y cuatro", [1234]], ["dos mil", [2000]],
    ["treinta y un mil", [31000]], ["un millon", [1_000_000]], ["cien", [100]], ["cero", [0]],
    ["dos, tres y cuatro", [2, 3, 4]], ["veinte y treinta", [20, 30]], ["cinco diez", [5, 10]],
  ])("%s", (texto, esperado) => {
    // Recibe el texto ya en minúsculas y sin tildes (así lo deja `extraerCifras`).
    expect(numerosEnPalabras(texto)).toEqual(esperado);
  });

  test("con tildes y mayúsculas, a través de extraerCifras", () => {
    expect(extraerCifras("Veintidós, DIECISÉIS y un millón").cifras).toEqual(["c:22", "c:16", "c:1000000"]);
    expect(extraerCifras("quinientos quetzales, un treinta y tres por ciento y siete días").cifras).toEqual(["q:500", "p:33", "d:7"]);
  });

  test("«un», «una» y «uno» solos son artículos", () => {
    expect(numerosEnPalabras("se borro una venta y un registro; uno de ellos")).toEqual([]);
    expect(numerosEnPalabras("veintiun gallos y treinta y una coronas")).toEqual([21, 31]);
  });

  test("una cifra inventada en palabras también se bloquea", () => {
    expect(revisar("Se vendieron diecisiete productos.").ok).toBe(true);
    expect(revisar("Se vendieron diecisiete productos por quinientos setenta y cinco quetzales.").ok).toBe(true);
    // El 18 es el día del período: no respalda una cantidad.
    expect(revisar("Se vendieron dieciocho productos.").sinRespaldo).toEqual(["c:18"]);
    expect(revisar("Se vendieron veinticinco productos.").ok).toBe(false);
    expect(revisar("Ganó ciento sesenta y cuatro quetzales.").sinRespaldo).toEqual(["q:164"]);
    expect(revisar("La ganancia bajó un treinta y tres por ciento.").ok).toBe(true);
  });

  test.each(["el doble", "la mitad", "una docena", "el triple", "un tercio", "un centenar"])(
    "«%s» es una cantidad sin número: no tiene cómo respaldarse", (frase) => {
      expect(revisar(`Vendió ${frase} que el miércoles anterior.`).ok).toBe(false);
    },
  );

  test.each(["½", "²", "①", "٥٧٥", "Ⅳ"])("signos numéricos que no son dígitos comunes (%s) se bloquean", (signo) => {
    expect(revisar(`Vendió ${signo}`).ok).toBe(false);
  });
});

// ------------------------------------------------------------------ formato

describe("formato del dinero, las fechas y las horas", () => {
  test.each([
    ["575.00", "Q575"], ["1234.50", "Q1,234.50"], ["1234567.8", "Q1,234,567.80"], ["0.00", "Q0"], ["-73.50", "−Q73.50"],
    ["-0.00", "Q0"], [575, "Q575"], ["0.05", "Q0.05"], ["12.345", "Q12.345"],
  ])("dinero(%s) = %s", (valor, esperado) => {
    expect(dinero(valor)).toBe(esperado);
  });

  test("lo que no es un número no se escribe", () => {
    for (const valor of [null, undefined, "", "abc", "1e5", {}, NaN]) expect(dinero(valor)).toBeNull();
  });

  test("fechas y horas", () => {
    expect(fechaCorta("2026-11-18")).toBe("miércoles 18 de noviembre");
    expect(fechaCorta("2028-02-29")).toBe("martes 29 de febrero");
    expect(fechaCorta("2026-02-30")).toBeNull();
    expect(horaYDia("2026-11-18T23:48:00-06:00")).toBe("11:48 p. m. del miércoles 18 de noviembre");
    expect(horaYDia("2026-11-19T00:05:00-06:00")).toBe("12:05 a. m. del jueves 19 de noviembre");
    expect(horaYDia(null)).toBeNull();
  });
});

describe("un instante, en hora de Guatemala", () => {
  test.each([
    "2026-11-18T23:48:00-06:00", "2026-11-19T05:48:00+00:00", "2026-11-19T05:48:00Z", "2026-11-19T05:48:00.123456+00:00",
    "2026-11-19 05:48:00+00", "2026-11-19T06:48+0100", "2026-11-19t05:48:00z",
  ])("%s → 11:48 p. m. del 18", (instante) => {
    expect(instanteEnGuatemala(instante)).toEqual({ dia: "2026-11-18", hora: 23, minutos: "48" });
  });

  test("sin desfase, o si no es un instante, no se convierte", () => {
    for (const texto of ["2026-11-18T23:48:00", "2026-11-18", "23:48", "mañana", "2026-13-45T99:99:00Z", ""]) {
      expect(instanteEnGuatemala(texto), texto).toBeNull();
    }
  });
});

// ------------------------------------------------------------------ plantilla

describe("plantilla de respaldo", () => {
  const HOY = "2026-11-19";
  const PERDIDAS = {
    periodo_resuelto: PERIODO, total_perdida: "120.00", total_mermas: "48.00", total_faltantes: "72.00", total_filas: 2,
    detalle: [
      { movimiento_id: 901, fecha: "2026-11-18", origen: "merma", producto_id: 41, producto: "Gallo", cantidad: 4,
        costo_unitario: "12.00", costo: "48.00", motivo: "merma: se cayó\nla caja", registrado_por: "Ana" },
      { movimiento_id: 902, fecha: "2026-11-18", origen: "faltante_confirmado", producto_id: 41, producto: "Gallo", cantidad: 6,
        costo_unitario: "12.00", costo: "72.00", motivo: null, registrado_por: "Luis" },
    ],
    recortado: false, ...CORTE,
  };
  const PENDIENTES = {
    periodo_resuelto: { desde: "2026-11-13", hasta: "2026-11-19", etiqueta: "del viernes 13 al jueves 19 de noviembre de 2026" },
    elementos: [
      { orden: 1, prioridad: 1, tipo: "venta_eliminada", dia: "2026-11-18", momento: "2026-11-18T22:10:00-06:00",
        producto: "Gallo", cantidad: 2, monto: "50.00", quien: "Luis", motivo: "se equivocó", detalle: {}, referencia: "correccion:77", abierto: false },
      { orden: 2, prioridad: 3, tipo: "faltante_sin_revisar", dia: "2026-11-18", momento: "2026-11-18T09:00:00-06:00",
        producto: "Gallo lata", cantidad: 3, monto: "36.00", quien: "Ana", motivo: null, detalle: {}, referencia: "discrepancia:5", abierto: true },
    ],
    total_filas: 2, recortado: false, ...CORTE,
  };
  const BUSQUEDA = {
    texto_buscado: "michelada",
    productos: [
      { producto_id: 60, nombre: "Michelada gallo", categoria: "Cervezas", activo: true, es_derivado: true,
        producto_base_id: 41, producto_base: "Gallo", factor: 1, precio_venta_actual: "35.00", coincidencia: "prefijo" },
    ],
    ...CORTE,
  };
  const RANKING = {
    periodo_resuelto: PERIODO, modo: "ranking", orden: "mas",
    productos: [{ puesto: 1, producto_id: 41, producto: "Gallo", cantidad: 9, unidades_base: 9, importe: "225.00" },
      { puesto: 2, producto_id: 52, producto: "Cubetazo gallo", cantidad: 1, unidades_base: 8, importe: "350.00" }],
    total_productos: 2, total_cantidad: 10, total_importe: "575.00", recortado: false, ...CORTE,
  };
  const CATEGORIA = {
    periodo_resuelto: PERIODO, modo: "por_categoria",
    categorias: [{ categoria_id: 3, categoria: "Cervezas", categoria_cantidad: 9, categoria_unidades_base: 9, categoria_importe: "225.00" },
      { categoria_id: 4, categoria: "Cubetazos", categoria_cantidad: 1, categoria_unidades_base: 8, categoria_importe: "350.00" }],
    categorias_sin_ventas: ["Gaseosas"],
    productos: [{ categoria: "Cervezas", producto_id: 41, producto: "Gallo", cantidad: 9, unidades_base: 9, importe: "225.00" }],
    total_productos: 2, total_cantidad: 10, total_unidades_base: 17, total_importe: "575.00", recortado: false, ...CORTE,
  };

  const CASOS: [string, Record<string, unknown>][] = [
    ["resumen", RESUMEN], ["ventas", VENTAS], ["ventas", RANKING], ["ventas", CATEGORIA], ["existencias", EXISTENCIAS],
    ["perdidas", PERDIDAS], ["pendientes_revision", PENDIENTES], ["buscar_productos", BUSQUEDA],
  ];

  test.each(CASOS)("%s: toda cifra de la plantilla sale de los resultados y no usa palabras prohibidas", (nombre, resultado) => {
    const texto = armarPlantilla([{ nombre, resultado }], HOY)!;
    expect(texto).not.toBeNull();
    expect(revisarCifras(texto, { resultados: [resultado], pregunta: "" })).toMatchObject({ ok: true, sinRespaldo: [] });
    expect(extraerCifras(texto).cifras.length).toBeGreaterThan(0);
    // Las palabras prohibidas que vengan de la base las limpia `sinPalabrasProhibidas` al enviar.
    expect(texto.replace("merma: se cayó", "")).not.toMatch(PALABRAS_PROHIBIDAS);
  });

  test("resumen: los términos acordados, el período y hasta qué hora hay datos", () => {
    expect(armarPlantilla([{ nombre: "resumen", resultado: RESUMEN }], HOY)).toBe([
      "Resumen, miércoles 18 de noviembre de 2026:",
      "Vendió: Q575 (17 productos)",
      "Le costó ese producto: Q309",
      "Se perdió: Q120",
      "Ganancia: Q146. No incluye sueldos, alquiler, luz ni otros gastos.",
      "Período anterior (miércoles 11 de noviembre de 2026): vendió Q500; ganancia Q219.50.",
      "Diferencia en lo vendido: +Q75 (+15%).",
      "",
      "Datos hasta las 11:48 p. m. del miércoles 18 de noviembre.",
    ].join("\n"));
  });

  test("ventas de un producto: unidades con el desglose por presentación", () => {
    expect(armarPlantilla([{ nombre: "ventas", resultado: VENTAS }], "2026-11-23")).toBe([
      "Ventas, del lunes 16 al domingo 22 de noviembre de 2026:",
      "- Gallo: 1,234 unidades, Q30,850.50",
      "   · Gallo: 1,010, Q25,250.50",
      "   · Cubetazo gallo: 28 (×8 = 224 unidades), Q5,600",
      "",
      "Datos hasta las 11:48 p. m. del miércoles 18 de noviembre.",
    ].join("\n"));
  });

  test("existencias: lo del sistema, el último conteo aparte, y las presentaciones sin existencias propias", () => {
    expect(armarPlantilla([{ nombre: "existencias", resultado: EXISTENCIAS }], HOY)).toBe([
      "Existencias según el sistema:",
      "- Gallo: 70 (último conteo: 68, el martes 17 de noviembre)",
      "- Cubetazo gallo: usa las de Gallo; alcanza para 8",
      "",
      "Datos hasta las 11:48 p. m. del miércoles 18 de noviembre.",
    ].join("\n"));
  });

  test("pérdidas y para revisar", () => {
    const perdidas = armarPlantilla([{ nombre: "perdidas", resultado: PERDIDAS }], HOY)!;
    expect(perdidas).toContain("Lo que se perdió, miércoles 18 de noviembre de 2026: Q120");
    expect(perdidas).toContain("Producto quebrado o vencido: Q48. Faltantes confirmados en el conteo: Q72.");
    // El motivo de la base va en una sola línea.
    expect(perdidas).toContain("- Gallo: 4, Q48 (quebrado o vencido; motivo: «merma: se cayó la caja»)");
    expect(perdidas).toContain("- Gallo: 6, Q72 (faltó en el conteo)");

    const pendientes = armarPlantilla([{ nombre: "pendientes_revision", resultado: PENDIENTES }], HOY)!;
    expect(pendientes).toContain("Para revisar: 2");
    expect(pendientes).toContain("- Se borró una venta: Gallo, 2, Q50 · Luis · miércoles 18 de noviembre · escribió: «se equivocó»");
    expect(pendientes).toContain("- Faltó en el conteo y todavía no se ha revisado: Gallo lata, 3, Q36 · Ana · miércoles 18 de noviembre");
    expect(pendientes).toContain("Datos hasta las 11:48 p. m.");
  });

  test("un faltante confirmado solo en parte no se atribuye a nadie (auditoría A1, A09)", () => {
    const reducido = (cantidad_confirmada: number) => ({
      ...PENDIENTES, total_filas: 1,
      elementos: [{
        orden: 1, prioridad: 2, tipo: "faltante_reducido", dia: "2026-11-18", momento: "2026-11-18T10:00:00-06:00",
        producto: "Gallo", cantidad: 6, monto: "48.00", quien: "Ana", motivo: "se recalculó", abierto: false,
        detalle: { fecha_conteo: "2026-11-16", contado: 4, diferencia: -6, costo_unitario: "12.00", cantidad_confirmada },
        referencia: "discrepancia:9",
      }],
    });
    const texto = armarPlantilla([{ nombre: "pendientes_revision", resultado: reducido(2) }], HOY)!;
    expect(texto).toContain("- En el conteo del lunes 16 de noviembre faltaban 6 Gallo; al cerrarlo se confirmaron 2.");
    expect(texto).not.toMatch(/Ana|se recalculó|Q48/);
    expect(armarPlantilla([{ nombre: "pendientes_revision", resultado: reducido(1) }], HOY))
      .toContain("al cerrarlo se confirmó 1.");
    expect(armarPlantilla([{ nombre: "pendientes_revision", resultado: reducido(0) }], HOY))
      .toContain("faltaban 6 Gallo; al cerrarlo no se confirmó ninguno.");
  });

  test("ranking, categorías y precios", () => {
    expect(armarPlantilla([{ nombre: "ventas", resultado: RANKING }], HOY)).toContain("Lo más vendido, miércoles 18 de noviembre de 2026:\n1. Gallo: 9, Q225\n2. Cubetazo gallo: 1, Q350");
    const categoria = armarPlantilla([{ nombre: "ventas", resultado: CATEGORIA }], HOY)!;
    expect(categoria).toContain("Cervezas: 9 vendidos, Q225");
    expect(categoria).toContain("Cubetazos: 1 vendidos (equivalen a 8 unidades), Q350");
    expect(categoria).toContain("Total: 10 vendidos, Q575");
    expect(categoria).toContain("Sin ventas: Gaseosas.");
    expect(armarPlantilla([{ nombre: "buscar_productos", resultado: BUSQUEDA }], HOY))
      .toBe("Encontré estos productos:\n- Michelada gallo (Cervezas): Q35; es una presentación de Gallo");
  });

  test("la búsqueda es un paso intermedio: con ventas o existencias no se muestra", () => {
    const texto = armarPlantilla([{ nombre: "buscar_productos", resultado: BUSQUEDA }, { nombre: "ventas", resultado: VENTAS }], HOY)!;
    expect(texto).not.toContain("Encontré");
    expect(texto).toContain("Ventas, del lunes 16");
  });

  test("«datos hasta» solo si el período incluye hoy o ayer; en existencias, siempre", () => {
    expect(armarPlantilla([{ nombre: "resumen", resultado: RESUMEN }], "2026-11-19")).toContain("Datos hasta");
    expect(armarPlantilla([{ nombre: "resumen", resultado: RESUMEN }], "2026-11-25")).not.toContain("Datos hasta");
    expect(armarPlantilla([{ nombre: "existencias", resultado: EXISTENCIAS }], "2026-11-25")).toContain("Datos hasta");
  });

  const AVISO = "Esto es lo que alcancé a consultar; puede faltar información.";
  const CORTE_ESCRITO = "Datos hasta las 11:48 p. m. del miércoles 18 de noviembre.";
  const tarde = (resultados: { nombre: string; resultado: Record<string, unknown> }[], hoy = HOY) =>
    armarPlantilla(resultados, hoy, { fueraDeTiempo: true });

  test("fuera de tiempo: «datos hasta» con cualquier período y, al final, el aviso", () => {
    const texto = tarde([{ nombre: "resumen", resultado: RESUMEN }], "2026-11-25")!;
    expect(texto.endsWith(`\n\n${CORTE_ESCRITO}\n\n${AVISO}`)).toBe(true);
    expect(revisarCifras(texto, { resultados: [RESUMEN], pregunta: "" }).ok).toBe(true);
    expect(texto).not.toMatch(PALABRAS_PROHIBIDAS);
    // Sin `datos_hasta` en los resultados no se inventa; el aviso sale igual.
    const sinCorte = tarde([{ nombre: "resumen", resultado: { ...RESUMEN, datos_hasta: null } }])!;
    expect(sinCorte).not.toContain("Datos hasta");
    expect(sinCorte.endsWith(AVISO)).toBe(true);
    // La plantilla de la guarda de cifras no lleva el aviso: ahí no se acabó el tiempo.
    expect(armarPlantilla([{ nombre: "resumen", resultado: RESUMEN }], HOY)).not.toContain(AVISO);
  });

  test("fuera de tiempo: con otros resultados, la búsqueda no se muestra", () => {
    const texto = tarde([{ nombre: "buscar_productos", resultado: BUSQUEDA }, { nombre: "existencias", resultado: EXISTENCIAS }])!;
    expect(texto).toMatch(/^Existencias según el sistema:/);
    expect(texto).not.toContain("Encontré estos productos");
    expect(texto.endsWith(AVISO)).toBe(true);
  });

  test("fuera de tiempo: solo búsquedas de productos, no hay plantilla", () => {
    const busqueda = { nombre: "buscar_productos", resultado: BUSQUEDA };
    expect(tarde([busqueda])).toBeNull();
    expect(tarde([busqueda, { nombre: "buscar_productos", resultado: { texto_buscado: "x", productos: [], ...CORTE } }])).toBeNull();
    // Una búsqueda más una consulta que dio error siguen siendo solo búsqueda.
    expect(tarde([busqueda, { nombre: "resumen", resultado: { error: { codigo: "fecha_futura" } } }])).toBeNull();
    // Fuera del caso de tiempo, la búsqueda sola sigue saliendo (preguntas de precio).
    expect(armarPlantilla([busqueda], HOY)).toMatch(/^Encontré estos productos:/);
  });

  test("fuera de tiempo: sin nada que decir, ni el mensaje de un error ni un aviso suelto", () => {
    expect(tarde([])).toBeNull();
    expect(tarde([{ nombre: "resumen", resultado: { error: { codigo: "fecha_futura" } } }])).toBeNull();
    // Un resultado sin la forma esperada no deja ninguna línea.
    expect(tarde([{ nombre: "resumen", resultado: {} }, { nombre: "ventas", resultado: { error: { codigo: "fecha_futura" } } }])).toBeNull();
  });

  test("sin datos: lo que se pueda decir del error, o nada", () => {
    const error = (codigo: string, extra = {}) => [{ nombre: "ventas", resultado: { error: { codigo, ...extra } } }];
    expect(armarPlantilla(error("fecha_futura"), HOY)).toBe("Solo tengo datos hasta hoy.");
    expect(armarPlantilla(error("categoria_desconocida", { validas: ["Cervezas", "Gaseosas"] }), HOY))
      .toBe("No conozco esa categoría. Las que hay: Cervezas, Gaseosas.");
    expect(armarPlantilla(error("argumentos_invalidos"), HOY)).toBeNull();
    expect(armarPlantilla([], HOY)).toBeNull();
    expect(armarPlantilla([{ nombre: "otra_cosa", resultado: { a: 1 } }], HOY)).toBeNull();
  });

  test("resultados vacíos o con otra forma no inventan valores", () => {
    expect(armarPlantilla([{ nombre: "resumen", resultado: {} }], HOY)).toBeNull();
    expect(armarPlantilla([{ nombre: "existencias", resultado: { productos: [] } }], HOY)).toBe("No encuentro existencias de ese producto.");
    expect(armarPlantilla([{ nombre: "pendientes_revision", resultado: { elementos: [], total_filas: 0 } }], HOY)).toBe("No hay nada para revisar.");
    const raro = armarPlantilla([{ nombre: "ventas", resultado: { modo: "ranking", productos: [{ producto: 5, cantidad: "x" }] } }], HOY)!;
    expect(raro).not.toMatch(/null|undefined|NaN/);
  });
});
