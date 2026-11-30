import { describe, expect, test } from "vitest";
import { normalizar } from "../src/normalizar";
import {
  buscarProductoOCategoria, buscarSinonimos, PERIODO_POR_DEFECTO,
  SINONIMOS_INTENCIONES, SINONIMOS_PERIODOS, SINONIMOS_PRODUCTOS,
} from "../src/sinonimos";

describe("normalizar (CONTRATO §1.3)", () => {
  test.each([
    ["Ron zacapà edicion", "ron zacapa edicion"],
    ["MARINERO PEQUEÑO", "marinero pequeno"],
    ["TACO DE  PUYASO", "taco de puyaso"],
    ["  Jäger\t\nlitro \r", "jager litro"],
    ["¿CUÁNTAS Chelas?", "¿cuantas chelas?"],
  ])("%s → %s", (entrada, esperado) => {
    expect(normalizar(entrada)).toBe(esperado);
  });

  test("solo pasa a minúscula la A-Z (la Ñ y la Ç se cambian por la tabla)", () => {
    expect(normalizar("ÑANDÚ Ç")).toBe("nandu c");
    expect(normalizar("İ")).toBe("İ"); // sin conversión de idioma
  });

  test("aplicarla dos veces no cambia nada", () => {
    for (const texto of ["Ron zacapà edicion", "  Buchanan's ", "¿Qué hay?"]) {
      expect(normalizar(normalizar(texto))).toBe(normalizar(texto));
    }
  });
});

describe("los diccionarios", () => {
  const todas = [
    ...SINONIMOS_PRODUCTOS.flatMap(e => e.frases),
    ...SINONIMOS_INTENCIONES.flatMap(e => e.frases),
    ...SINONIMOS_PERIODOS.flatMap(e => e.frases),
  ];

  test("todas las frases están normalizadas", () => {
    for (const frase of todas) expect(frase, frase).toBe(normalizar(frase));
    expect(todas.length).toBeGreaterThan(100);
  });

  test("los productos de destino también están normalizados", () => {
    for (const entrada of SINONIMOS_PRODUCTOS) {
      for (const producto of entrada.productos ?? []) expect(producto, producto).toBe(normalizar(producto));
    }
  });

  test("ninguna frase se repite dentro de su diccionario", () => {
    for (const lista of [SINONIMOS_PRODUCTOS, SINONIMOS_INTENCIONES, SINONIMOS_PERIODOS]) {
      const frases = lista.flatMap(e => e.frases);
      expect(new Set(frases).size).toBe(frases.length);
    }
  });

  test("cada entrada de producto apunta a un producto o a una categoría", () => {
    for (const e of SINONIMOS_PRODUCTOS) expect((e.productos?.length ?? 0) + (e.categorias?.length ?? 0), e.frases[0]).toBeGreaterThan(0);
  });

  test("la regla del período por defecto es la de §3", () => {
    expect(PERIODO_POR_DEFECTO).toEqual({ hora_corte: 18, antes: "ayer", desde: "hoy" });
  });
});

describe("buscarProductoOCategoria", () => {
  const destinos = (texto: string) => buscarProductoOCategoria(texto).map(c => c.entrada.productos ?? c.entrada.categorias);

  test("«chelas» es la categoría Cervezas, y para ventas también Cubetazos", () => {
    const [chelas] = buscarProductoOCategoria("¿cuántas chelas hay?");
    expect(chelas?.entrada.categorias).toEqual(["Cervezas"]);
    expect(chelas?.entrada.categoriasVentas).toEqual(["Cervezas", "Cubetazos"]);
  });

  test("ignora mayúsculas, tildes, signos y plurales simples", () => {
    expect(destinos("GALLITOS")).toEqual([["gallo"]]);
    expect(destinos("¿Cuántos Gallos quedan?")).toEqual([["gallo"]]);
    expect(destinos("vudú")).toEqual([["vudu"]]);
    expect(destinos("¿y las COCORONAS?")).toEqual([]);
    expect(destinos("¿hay coronas?")).toEqual([["corona"]]);
    expect(destinos("tres baldes")).toEqual([["Cubetazos"]]);
  });

  test("la frase más larga gana: «gallo de litro» no es «gallo»", () => {
    expect(destinos("¿quedan gallos de litro?")).toEqual([["gallo litro"]]);
    expect(destinos("el litro de gallo")).toEqual([["gallo litro"]]);
    expect(destinos("cabro reserva")).toEqual([["cabro reserva"]]);
    expect(destinos("¿cuánto ron Zacapa?")).toEqual([["ron zacapa", "ron zacapa edicion"]]);
  });

  test("«cabro» a secas, «Zacapa», «costillas» y «marinero» son ambiguos: no se suman", () => {
    for (const texto of ["cabro", "Zacapa", "costillas", "marinero grande"]) {
      const [c] = buscarProductoOCategoria(texto);
      expect(c?.entrada.ambiguo, texto).toBe(true);
      expect(c?.entrada.productos?.length, texto).toBeGreaterThan(1);
    }
  });

  test("traduce el habla del bar de §2", () => {
    expect(destinos("la Quetza")).toEqual([["quetzalteca"]]);
    expect(destinos("un olpar")).toEqual([["old parr litro"]]);
    expect(destinos("Buchanan's")).toEqual([["buchanas"]]);
    expect(destinos("jagger")).toEqual([["jagger litro"]]);
    expect(destinos("¿cuántas aguas?")).toEqual([["Gaseosas"]]);
    expect(destinos("un shot")).toEqual([["Licores", "Tragos"]]);
    expect(destinos("la comida")).toEqual([["Carnes", "Ceviches", "Entradas", "Tacos", "MARISCOS"]]);
  });

  test("no inventa: lo que no está en el diccionario no da nada", () => {
    expect(destinos("¿cuántas Pilsener hay?")).toEqual([]);
    expect(destinos("")).toEqual([]);
  });
});

describe("buscarSinonimos (intención y período)", () => {
  test("separa producto, intención y período en una misma frase, en orden", () => {
    const hallazgos = buscarSinonimos("¿cuánto pisto de chelas hubo antier?");
    expect(hallazgos.map(h => h.clase)).toEqual(["intencion", "producto", "periodo"]);
    const [, , antier] = hallazgos;
    expect(antier?.clase === "periodo" && antier.entrada.periodo).toEqual({ tipo: "hace_n_dias", n: 2 });
  });

  test("intenciones: qué función y qué orden", () => {
    const f = (texto: string) => {
      const [h] = buscarSinonimos(texto, ["intencion"]);
      return h?.clase === "intencion" ? [h.entrada.funcion, h.entrada.orden] : null;
    };
    expect(f("¿qué hay que pedir?")).toEqual(["existencias", "menos"]);
    expect(f("lo más vendido")).toEqual(["ventas", "mas"]);
    expect(f("lo que no se vende")).toEqual(["ventas", "menos"]);
    expect(f("¿se quebró algo?")).toEqual(["perdidas", undefined]);
    expect(f("¿algún clavo?")).toEqual(["pendientes_revision", undefined]);
    expect(f("¿a cuánto lo vendemos?")).toEqual(["buscar_productos", undefined]);
  });

  test("períodos: días de la semana y meses con su número (CONTRATO §4.2)", () => {
    const p = (texto: string) => {
      const [h] = buscarSinonimos(texto, ["periodo"]);
      return h?.clase === "periodo" ? h.entrada.periodo : null;
    };
    expect(p("el sábado pasado")).toEqual({ tipo: "dia_semana", dia_semana: "sabado" });
    expect(p("el miércoles")).toEqual({ tipo: "dia_semana", dia_semana: "miercoles" });
    expect(p("¿cómo cerró en octubre?")).toEqual({ tipo: "mes", mes: 10 });
    expect(p("el finde")).toEqual({ tipo: "fin_de_semana" });
    expect(p("los últimos 7 días")).toEqual({ tipo: "ultimos_n_dias", n: 7 });
    expect(p("anoche")).toEqual({ tipo: "ayer" });
    expect(p("la otra semana")).toEqual({ tipo: "futuro" });
  });

  test("«el viernes pasado» es una sola coincidencia, no «el viernes» más otra", () => {
    expect(buscarSinonimos("el viernes pasado", ["periodo"])).toHaveLength(1);
  });

  test("una palabra no se cuenta en dos coincidencias", () => {
    const hallazgos = buscarSinonimos("gallo de litro");
    expect(hallazgos).toHaveLength(1);
    expect(hallazgos[0]?.frase).toBe("gallo de litro");
  });
});

// Una prueba por cada pista que contradecía una fila de banco-preguntas.md §4 a §7.
describe("pistas corregidas (29/11/2026)", () => {
  /** Lo que recibiría el modelo: productos o categorías, funciones y tipos de período. */
  const pistasDe = (texto: string) => {
    const hallazgos = buscarSinonimos(texto);
    return {
      productos: hallazgos.flatMap(h => (h.clase === "producto" ? [h.entrada.productos ?? h.entrada.categorias] : [])),
      funciones: hallazgos.flatMap(h => (h.clase === "intencion" ? [h.entrada.funcion] : [])),
      periodos: hallazgos.flatMap(h => (h.clase === "periodo" ? [h.entrada.periodo.tipo] : [])),
    };
  };

  test("V05-b: «la otra semana pasada» es la antepasada, nunca el futuro", () => {
    for (const texto of ["¿vendimos más o menos que la otra semana pasada?", "¿y la semana antepasada?"]) {
      const periodos = buscarSinonimos(texto, ["periodo"]);
      expect(periodos, texto).toHaveLength(1);
      const [p] = periodos;
      expect(p?.clase === "periodo" && p.entrada.periodo, texto).toEqual({ tipo: "semana_pasada" });
      expect(p?.clase === "periodo" && p.entrada.nota, texto).toContain("antepasada (hace 2 semanas), nunca el futuro");
    }
    // Sin «pasada» sigue siendo la próxima.
    expect(pistasDe("¿cuánto se va a vender la otra semana?").periodos).toEqual(["futuro"]);
  });

  test("V06-c: «el sábado y domingo» es el fin de semana, no solo el sábado", () => {
    for (const texto of ["¿cómo estuvo el sábado y domingo?", "el sábado y el domingo", "sábado y domingo"]) {
      expect(pistasDe(texto).periodos, texto).toEqual(["fin_de_semana"]);
    }
    expect(pistasDe("¿cómo estuvo el sábado?").periodos).toEqual(["dia_semana"]);
  });

  test("P06-b: «pisto» es resumen, salvo que la frase hable de pérdida", () => {
    expect(pistasDe("¿cuánto pisto se ha ido en pérdidas?").funciones).toEqual(["perdidas"]);
    for (const texto of ["¿cuánto pisto se fue en quebrados?", "¿cuánto pisto se pierde?", "el pisto de las mermas"]) {
      expect(pistasDe(texto).funciones, texto).toEqual(["perdidas"]);
    }
    expect(pistasDe("¿cuánto pisto este mes?").funciones).toEqual(["resumen"]);
  });

  test("I11-b: «guaro» son los Licores; los Tragos solo cuentan en ventas", () => {
    const [guaro] = buscarProductoOCategoria("¿cuánto guaro queda?");
    expect(guaro?.entrada.categorias).toEqual(["Licores"]);
    expect(guaro?.entrada.categoriasVentas).toEqual(["Licores", "Tragos"]); // V19-a
    expect(pistasDe("¿cuántos tragos salieron?").productos).toEqual([["Licores", "Tragos"]]); // V19-b
  });

  test("I04-c: si se nombra el producto, la pista es el producto y no la categoría Cubetazos", () => {
    expect(pistasDe("¿alcanza para cubetazos de Corona?").productos).toEqual([["corona"]]);
    expect(pistasDe("¿cuántos baldes de gallo salieron?").productos).toEqual([["gallo"]]);
    expect(buscarProductoOCategoria("cubetazo corona").map(c => c.entrada.productos)).toEqual([["corona"]]);
    // Sin producto, o junto a otra presentación, la categoría se queda.
    expect(pistasDe("¿cuántos cubetazos se vendieron el finde?").productos).toEqual([["Cubetazos"]]);
    expect(pistasDe("¿cuántos cubetazos y micheladas salieron?").productos).toEqual([["Cubetazos"], ["michelada"]]);
  });

  test("«¿cómo va…?», «¿cómo vamos?» y «¿cuánto llevamos?» sin otra fecha son hoy", () => {
    const hoy = [
      "¿cómo va la venta?", "¿cuánto llevamos?", "¿cómo vamos?", "¿cómo van las ventas?", "¿qué tal vamos?",
      "¿cuánto va?", "¿cuánto llevamos vendido?", "¿cuánto pisto llevamos?", "¿cómo va la Corona?",
    ];
    for (const texto of hoy) expect(pistasDe(texto).periodos, texto).toEqual(["hoy"]);
    expect(pistasDe("¿cómo va la venta?").funciones).toEqual(["resumen"]);
    const [pista] = buscarSinonimos("¿cuánto llevamos?", ["periodo"]);
    expect(pista?.clase === "periodo" && pista.entrada.nota).toContain("mande `hoy` y no null");
  });

  test("con otra fecha, o hablando del futuro, «cómo va» y «llevamos» no agregan hoy", () => {
    const casos: [string, string[]][] = [
      ["¿cómo vamos esta semana?", ["esta_semana"]], // V04-c
      ["¿cuánto llevamos de la semana?", []], // V04-d
      ["¿cuánto llevamos del mes?", []], // V07-a
      ["¿cómo va el mes?", []], // V07-c
      ["¿cuánto llevamos de la quincena?", ["quincena"]], // V10-b
      ["¿cuánto pisto llevamos hoy?", ["hoy"]], // V01-b
      ["¿cómo va la venta de ayer?", ["ayer"]],
      ["¿cómo vamos del 1 al 15?", []],
      ["¿cuánto vamos a vender la otra semana?", ["futuro"]], // C12-a
      ["¿cuánto vamos a vender?", []],
      ["¿cuánto va a costar?", []],
    ];
    for (const [texto, periodos] of casos) expect(pistasDe(texto).periodos, texto).toEqual(periodos);
    expect(pistasDe("va pues").periodos).toEqual([]); // C02-c
  });

  test("P03-a: «¿hay algo que revisar?» es para revisar, no existencias", () => {
    expect(pistasDe("¿Hay algo que revisar?").funciones).toEqual(["pendientes_revision"]);
    expect(pistasDe("¿qué hay que revisar?").funciones).toEqual(["pendientes_revision"]);
    expect(pistasDe("¿cuántas chelas hay?").funciones).toEqual(["existencias"]);
  });
});
