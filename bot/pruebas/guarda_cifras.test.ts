/**
 * La guarda de cifras (003-T10, R1, CA-5): una cifra inventada se bloquea y una
 * respaldada pasa. Y la plantilla de respaldo, que solo copia de los resultados.
 */
import { describe, expect, test } from "vitest";
import { dinero, fechaCorta, horaYDia } from "../src/formato";
import { cifrasConRespaldo, extraerCifras, numeroCanonico, numerosEnPalabras, revisarCifras } from "../src/guarda_cifras";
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
    expect(r).toEqual({ ok: true, total: 5, sinRespaldo: [] });
  });

  test("una cifra inventada se bloquea", () => {
    const r = revisar("El miércoles 18 de noviembre de 2026 vendió Q575 y la ganancia fue Q164.");
    expect(r.ok).toBe(false);
    expect(r.sinRespaldo).toEqual(["n:164"]);
  });

  test("basta una sola cifra sin respaldo entre muchas correctas", () => {
    const r = revisar("Vendió Q575, le costó Q309, se perdió Q120 y ganó Q146: un 26% de lo vendido.");
    expect(r.ok).toBe(false);
    expect(r.sinRespaldo).toEqual(["n:26"]);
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

  test("una respuesta sin cifras pasa siempre", () => {
    expect(revisar("Eso no lo registra Audit App.", []).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ normalización

describe("las cifras se comparan por valor, no por cómo están escritas", () => {
  test.each([
    ["Q1,234", "1234"], ["Q 1,234.00", "1234"], ["1234.0", "1234"], ["Q30,850.50", "30850.5"],
    ["30850.5", "30850.5"], ["−Q73.50", "73.5"], ["-73.5", "73.5"], ["015", "15"], ["0.50", "0.5"], ["12,5", "12.5"],
    ["15%", "15"], ["15 %", "15"], ["Ｑ５７５", "575"],
  ])("%s → %s", (escrito, valor) => {
    expect(extraerCifras(escrito).cifras).toEqual([`n:${valor}`]);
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
    const fuente = [{ datos_hasta: "2026-11-19T00:05:00-06:00" }, { otro: "2026-11-19T12:30:00-06:00" }];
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
    expect(cifrasConRespaldo({ resultados: [{ desde: "2028-02-28", hasta: "2028-03-01" }], pregunta: "" }).has("n:3")).toBe(true);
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
    expect(extraerCifras("Veintidós, DIECISÉIS y un millón").cifras).toEqual(["n:22", "n:16", "n:1000000"]);
  });

  test("«un», «una» y «uno» solos son artículos", () => {
    expect(numerosEnPalabras("se borro una venta y un registro; uno de ellos")).toEqual([]);
    expect(numerosEnPalabras("veintiun gallos y treinta y una coronas")).toEqual([21, 31]);
  });

  test("una cifra inventada en palabras también se bloquea", () => {
    expect(revisar("Se vendieron diecisiete productos.").ok).toBe(true);
    expect(revisar("Se vendieron dieciocho productos por quinientos setenta y cinco quetzales.").ok).toBe(true);
    expect(revisar("Se vendieron veinticinco productos.").ok).toBe(false);
    expect(revisar("Ganó ciento sesenta y cuatro quetzales.").sinRespaldo).toEqual(["n:164"]);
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
