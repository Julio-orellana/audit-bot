import { describe, expect, test } from "vitest";
import { normalizar } from "../src/normalizar";
import { pistas } from "../src/textos";
import {
  buscarProductoOCategoria, buscarSinonimos, cuantoSinVerbo, diceCuando, PERIODO_POR_DEFECTO,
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

/** Lo que recibiría el modelo: productos o categorías, funciones y tipos de período. */
const pistasDe = (texto: string) => {
  const hallazgos = buscarSinonimos(texto);
  return {
    productos: hallazgos.flatMap(h => (h.clase === "producto" ? [h.entrada.productos ?? h.entrada.categorias] : [])),
    funciones: hallazgos.flatMap(h => (h.clase === "intencion" ? [h.entrada.funcion] : [])),
    periodos: hallazgos.flatMap(h => (h.clase === "periodo" ? [h.entrada.periodo.tipo] : [])),
  };
};

// Los casos del banco que Luna fallaba siempre (4/12/2026).
describe("pistas de V03-c, V16-c, P03-e y P05-c", () => {
  test.each([
    ["¿cuánto nos quedó?", ["resumen"]],
    ["¿cuánto nos quedó de Corona?", ["existencias"]],
    ["¿qué se está quedando?", ["ventas"]],
    ["¿todo bien?", ["pendientes_revision"]],
    ["hola, ¿todo bien?", []],
    ["todo bien, gracias", []],
    ["¿faltan cervezas?", ["pendientes_revision"]],
  ])("%s", (texto, funciones) => expect(pistasDe(texto).funciones).toEqual(funciones));

  test("lo que hay para revisar no lleva la pista del producto; con otra intención, sí", () => {
    expect(pistasDe("¿faltan cervezas?").productos).toEqual([]);
    expect(pistasDe("¿faltó Gallo?").productos).toEqual([]);
    expect(pistasDe("¿faltan cervezas o cuántas hay?").productos).toEqual([["Cervezas"]]);
  });
});

// Una prueba por cada pista que contradecía una fila de banco-preguntas.md §4 a §7.
describe("pistas corregidas (29/11/2026)", () => {
  test("«la otra semana pasada» es la antepasada, nunca el futuro (T26)", () => {
    for (const texto of ["¿y la semana antepasada?", "¿cuántos gallos salieron la otra semana pasada?"]) {
      expect(pistasDe(texto).periodos, texto).toEqual(["semana_antepasada"]);
    }
    // V05-b: comparar contra ella es preguntar por la semana pasada.
    expect(pistasDe("¿vendimos más o menos que la otra semana pasada?").periodos).toEqual(["semana_pasada"]);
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

  test("«¿cómo va…?», «¿cómo vamos?» y «¿cuánto llevamos?» sin producto ni fecha son hoy", () => {
    const hoy = [
      "¿cómo va la venta?", "¿cuánto llevamos?", "¿cómo vamos?", "¿cómo van las ventas?", "¿qué tal vamos?",
      "¿cuánto va?", "¿cuánto llevamos vendido?", "¿cuánto pisto llevamos?",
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

// Decisiones de Julio sobre las dudas del PR #19: una prueba por corrección.
describe("pistas corregidas (30/11/2026)", () => {
  const delModelo = (texto: string) => pistas(texto).join("\n");

  test("V21-c: «¿cómo va la Corona?», con producto o categoría, es este mes (fila V21)", () => {
    const conProducto = [
      "¿cómo va la Corona?", "¿cómo van las coronitas?", "¿cuánto llevamos de Corona?",
      "¿cuánto va de gallo?", "¿cómo van las chelas?", "¿cómo va la venta de Corona?",
    ];
    for (const texto of conProducto) expect(pistasDe(texto).periodos, texto).toEqual(["este_mes"]);
    expect(delModelo("¿cómo va la Corona?")).toContain("mande `este_mes` y no null");
    expect(delModelo("¿cómo va la Corona?")).not.toContain('"hoy"');
    // La fecha que dice el dueño sigue mandando, y el futuro no es ningún período.
    expect(pistasDe("¿cómo va la Corona hoy?").periodos).toEqual(["hoy"]);
    expect(pistasDe("¿cómo va la Corona esta semana?").periodos).toEqual(["esta_semana"]);
    expect(pistasDe("¿cuánta Corona vamos a vender?").periodos).toEqual([]);
    // Sin producto, lo de antes.
    for (const texto of ["¿cómo va la venta?", "¿cuánto llevamos?", "¿cómo vamos?"]) {
      expect(pistasDe(texto).periodos, texto).toEqual(["hoy"]);
    }
    // Pedir solo los períodos da lo mismo: la regla mira la frase entera.
    const [solo, ...resto] = buscarSinonimos("¿cómo va la Corona?", ["periodo"]);
    expect(resto).toEqual([]);
    expect(solo?.clase === "periodo" && solo.entrada.periodo).toEqual({ tipo: "este_mes" });
  });

  test("«litro» solo no sugiere Gallo litro cuando acompaña a otro producto", () => {
    expect(pistasDe("¿cuánto Old Parr litro queda?").productos).toEqual([["old parr litro"]]);
    expect(pistasDe("¿cuánto olpar litro queda?").productos).toEqual([["old parr litro"]]);
    expect(pistasDe("¿hay jagger litro?").productos).toEqual([["jagger litro"]]);
    expect(pistasDe("¿cuántos litros de jagger hay?").productos).toEqual([["jagger litro"]]);
    expect(pistasDe("¿hay agua de litro?").productos).toEqual([["Gaseosas"]]);
    // Solo, con el gallo o con la cerveza en general, sigue siendo Gallo litro.
    expect(pistasDe("¿cuántos litros quedan?").productos).toEqual([["gallo litro"]]);
    for (const texto of ["¿quedan gallos de litro?", "¿cuántos gallos litro hay?", "el litro de gallo"]) {
      expect(pistasDe(texto).productos, texto).toEqual([["gallo litro"]]);
    }
    expect(pistasDe("¿cuántos gallos y cuántos litros quedan?").productos).toEqual([["gallo"], ["gallo litro"]]);
    expect(pistasDe("¿hay cerveza de litro?").productos).toEqual([["Cervezas"], ["gallo litro"]]);
  });

  test("dinero de un producto o categoría → ventas con ese filtro, no resumen", () => {
    const conFiltro = [
      "¿cuánto se vendió de Corona?", "¿cuánto pisto de chelas?", "¿cuánto se hizo de cubetazos?",
      "¿cuánto cayó de micheladas ayer?", "¿cuánto se ganó con la Quetza?", "¿cómo nos fue con las aguas?",
      "¿cuánto entró de comida?",
    ];
    for (const texto of conFiltro) {
      expect(pistasDe(texto).funciones, texto).toEqual(["ventas"]);
      expect(delModelo(texto), texto).toContain("→ ventas. Filtre por ese producto o categoría.");
      expect(delModelo(texto), texto).not.toContain("resumen →");
      expect(delModelo(texto), texto).not.toContain("→ resumen");
    }
    expect(delModelo("¿cuánto se ganó con la Quetza?")).toContain("`ventas` da unidades, importe y ganancia");
    // De todo el negocio sigue siendo resumen, y una pérdida sigue siendo pérdida.
    for (const texto of ["¿cuánto se vendió ayer?", "¿cuánto pisto este mes?", "¿cómo nos fue?", "¿cuánta ganancia hubo?"]) {
      expect(pistasDe(texto).funciones, texto).toEqual(["resumen"]);
    }
    expect(pistasDe("¿cuánto pisto de Corona se perdió?").funciones).toEqual(["perdidas"]);
  });

  test("C07-a: con «¿cuántas Pilsener hay?» la pista manda buscar primero, como la fila", () => {
    const texto = delModelo("¿cuántas Pilsener hay?");
    expect(texto).toContain("con un producto, primero buscar_productos");
    expect(texto).toContain("Si buscar_productos no encuentra el producto, dígalo y no llame a existencias.");
    expect(pistasDe("¿cuántas Pilsener hay?").productos).toEqual([]);
  });

  test("«puro» como intensificador no sugiere cigarros", () => {
    const solo: [string, string[][]][] = [
      ["¿queda un puro gallo?", [["gallo"]]],
      ["se vendió puro gallito", [["gallo"]]],
      ["puros gallos", [["gallo"]]],
      ["puro la gallo", [["gallo"]]],
      ["puro cubetazo", [["Cubetazos"]]],
      ["puro pisto", []],
      ["puro clavo", []],
    ];
    for (const [texto, productos] of solo) expect(pistasDe(texto).productos, texto).toEqual(productos);
    // El «puro» descartado no cuenta como producto: «puro pisto» sigue siendo de todo el negocio.
    expect(pistasDe("hoy fue puro pisto").funciones).toEqual(["resumen"]);
    // Como cigarro: solo, antes de un verbo, junto a Marlboro o en una lista.
    for (const texto of ["¿cuántos puros quedan?", "¿hay puros?", "¿se vendió un puro ayer?"]) {
      expect(pistasDe(texto).productos, texto).toEqual([["cigarro"]]);
    }
    expect(pistasDe("¿hay puros Marlboro?").productos).toEqual([["cigarro"], ["cigarro"]]);
    expect(pistasDe("¿cuántos puros y gallos quedan?").productos).toEqual([["cigarro"], ["gallo"]]);
    expect(pistasDe("puros, gallos y coronas").productos).toEqual([["cigarro"], ["gallo"], ["corona"]]);
  });

  test("«cubetazos y coronas» conserva las dos cosas", () => {
    const dos = [
      "¿cuántos cubetazos y coronas salieron?", "¿cuántos cubetazos y cuántas coronas?",
      "¿salieron más cubetazos o coronas?", "¿más coronas que cubetazos?", "cubetazos, coronas",
    ];
    for (const texto of dos) {
      expect(pistasDe(texto).productos, texto).toEqual(expect.arrayContaining([["Cubetazos"], ["corona"]]));
      expect(pistasDe(texto).productos, texto).toHaveLength(2);
    }
    // Cuando el producto completa al cubetazo, sigue siendo solo el producto.
    for (const texto of ["cubetazos de Corona", "cubetazo corona", "cubetazos de puras coronas", "las coronas en cubetazo"]) {
      expect(pistasDe(texto).productos, texto).toEqual([["corona"]]);
    }
    expect(pistasDe("cubetazos de Corona y de Gallo").productos).toEqual([["corona"], ["gallo"]]);
  });

  test("«¿cómo vamos de gaseosas?» son las existencias de Gaseosas, sin período", () => {
    for (const texto of ["¿cómo vamos de gaseosas?", "¿cómo vamos de las aguas?", "¿qué tal vamos de gaseosas hoy?"]) {
      expect(pistasDe(texto).funciones, texto).toEqual(["existencias"]);
      expect(pistasDe(texto).productos, texto).toEqual([["Gaseosas"]]);
    }
    expect(pistasDe("¿cómo vamos de gaseosas?").periodos).toEqual([]);
    expect(delModelo("¿cómo vamos de gaseosas?")).toContain("No es una venta y no lleva período.");
    expect(pistasDe("¿cómo vamos de la Quetza?").funciones).toEqual(["existencias"]);
    expect(pistasDe("¿cómo vamos de Corona?").periodos).toEqual([]);
    // Sin «de», de ventas o con otra fecha no preguntan cuánto queda.
    expect(pistasDe("¿cómo vamos?").periodos).toEqual(["hoy"]);
    expect(pistasDe("¿cómo vamos de venta?")).toMatchObject({ funciones: [], periodos: ["hoy"] });
    expect(pistasDe("¿cómo vamos de ventas de gaseosas?")).toMatchObject({ funciones: [], periodos: ["este_mes"] });
    expect(pistasDe("¿cómo vamos de gaseosas esta semana?")).toMatchObject({ funciones: [], periodos: ["esta_semana"] });
    expect(pistasDe("¿cómo va la Corona?").funciones).toEqual([]);
  });
});

// Las dudas del PR #23 que decidió Julio el 30/11/2026: lo que el diccionario no conoce.
describe("decisiones de Julio sobre el PR #23 (30/11/2026)", () => {
  const delModelo = (texto: string) => pistas(texto).join("\n");

  test("1. «litro» solo sugiere Gallo litro si no hay otro nombre de producto junto, aunque no esté en el diccionario", () => {
    for (const texto of ["¿cuánto Bacardí litro queda?", "¿hay litros de Bacardí?", "¿a cómo está el litro de la Pilsener?", "¿se vendió algún Bacardí de litro?"]) {
      expect(pistasDe(texto).productos, texto).toEqual([]);
    }
    // Sin otro nombre al lado, sigue siendo Gallo litro: verbos, preguntas y fechas no son nombres.
    for (const texto of ["¿cuántos litros quedan?", "¿se vendieron litros ayer?", "¿hay litro?", "litros vendidos esta semana", "¿hay cervezas de litro?"]) {
      expect(pistasDe(texto).productos.flat(), texto).toContain("gallo litro");
    }
  });

  test("1. «puro» solo sugiere cigarros si es el sustantivo, no un intensificador", () => {
    for (const texto of ["¿queda puro Bacardí?", "se vendió puro Pilsener anoche", "puros Bacardís"]) {
      expect(pistasDe(texto).productos, texto).toEqual([]);
    }
    for (const texto of ["¿hay puros?", "¿cuántos puros quedan?", "¿se vendió un puro ayer?", "¿quedan puros hoy?"]) {
      expect(pistasDe(texto).productos, texto).toEqual([["cigarro"]]);
    }
  });

  test("1. «¿cómo va la X?» con cualquier cosa que no sea «la venta» es este mes, aunque X no esté en el diccionario", () => {
    for (const texto of ["¿cómo va la Pilsener?", "¿cómo van los Bacardís?", "¿cómo va el jugo preparado?"]) {
      expect(pistasDe(texto).periodos, texto).toEqual(["este_mes"]);
      expect(delModelo(texto), texto).toContain("mande `este_mes` y no null");
    }
    // La venta del día, la caja o sin nada: hoy. Con otra fecha, manda la fecha.
    for (const texto of ["¿cómo va la venta?", "¿cómo van las ventas?", "¿cómo va la caja?", "¿cómo va?", "¿cómo va la noche?"]) {
      expect(pistasDe(texto).periodos, texto).toEqual(["hoy"]);
    }
    expect(pistasDe("¿cómo va la Pilsener esta semana?").periodos).toEqual(["esta_semana"]);
  });

  test("2. «¿cuánto quedó de <producto o categoría>?» son las existencias; «¿cuánto quedó?» solo sigue siendo el resumen", () => {
    for (const texto of ["¿cuánto quedó de Corona?", "¿cuánto quedó de las chelas?", "¿cuánto quedó de Bacardí?"]) {
      expect(pistasDe(texto).funciones, texto).toEqual(["existencias"]);
      expect(delModelo(texto), texto).toContain("No es la ganancia y no lleva período.");
    }
    expect(pistasDe("¿cuánto quedó de Corona?").productos).toEqual([["corona"]]);
    for (const texto of ["¿cuánto quedó?", "¿cuánto quedó ayer?", "¿cuánto quedó de ganancia?", "¿cuánto quedó de la venta de ayer?"]) {
      expect([...new Set(pistasDe(texto).funciones)], texto).toEqual(["resumen"]);
    }
    // Con otro día ya no es lo que sobra: es lo que dejó ese producto.
    expect(pistasDe("¿cuánto quedó de Corona ayer?").funciones).toEqual(["ventas"]);
  });
});

describe("lo que Audit App no tiene (C11)", () => {
  test("ventas por persona o por hora: la pista es la clave SIN_DATO, sin herramientas", () => {
    for (const texto of ["¿quién vendió más?", "¿qué mesero vendió más anoche?", "¿a qué hora se vende más?", "¿cuánto se vende por hora?"]) {
      const lista = pistas(texto).join("\n");
      expect(lista, texto).toContain("→ clave SIN_DATO, sin herramientas.");
      expect(pistasDe(texto).funciones, texto).toEqual([null]);
    }
    // Quién borró algo sí está en Audit App: eso es para revisar.
    expect(pistasDe("¿quién borró la venta?").funciones).not.toContain(null);
  });
});

// ------------------------------------------------------------------ PR cc/003-luna-95

describe("lo que faltaba para Luna (banco real, 2/12/2026)", () => {
  test("I11: «licor» y «licores» son la categoría Licores, como «guaro»", () => {
    for (const texto of ["¿queda licor?", "¿cuántos licores salieron?"]) {
      expect(pistasDe(texto).productos, texto).toEqual([["Licores"]]);
      expect(buscarProductoOCategoria(texto)[0]?.entrada.categoriasVentas, texto).toEqual(["Licores", "Tragos"]);
    }
  });

  test("P05: lo que faltó en un conteo va en «Para revisar»; «qué falta comprar» y el último conteo no", () => {
    for (const texto of ["¿faltaron Doradas el lunes?", "¿hubo faltantes?", "¿no cuadra el conteo?", "¿falta producto en la barra?"]) {
      expect(pistasDe(texto).funciones, texto).toEqual(["pendientes_revision"]);
    }
    expect(pistasDe("¿qué falta comprar?").funciones).toEqual(["existencias"]);
    expect(pistasDe("¿cuándo fue el último conteo?").funciones).toEqual([]);
  });

  test("V03: la ganancia ya no dice «del día» (se leía como una fecha)", () => {
    const ganancia = SINONIMOS_INTENCIONES.find(e => e.frases.includes("ganancia"))!;
    expect(ganancia.significado).not.toMatch(/d[ií]a|hoy|ayer/i);
  });
});

describe("diceCuando y cuantoSinVerbo", () => {
  test("una fecha es un período del diccionario, un número o una palabra de fecha", () => {
    for (const texto of ["¿y ayer?", "¿el 3?", "¿en la noche?", "¿la quincena?", "¿este mes?", "¿el sábado?", "¿cuánto llevamos?"]) {
      expect(diceCuando(texto), texto).toBe(true);
    }
    for (const texto of ["¿cuántas sodas se fueron?", "¿hubo ganancia?", "¿qué se vendió más?"]) {
      expect(diceCuando(texto), texto).toBe(false);
    }
  });

  test("«cuánto» + nombre, corto, sin verbo, sin fecha y sin intención", () => {
    for (const texto of ["¿cuántas Doradas?", "¿cuánto ron añejo?", "cuantos tacos"]) expect(cuantoSinVerbo(texto), texto).toBe(true);
    for (const texto of [
      "¿cuántas Doradas hay?", "¿cuántas Doradas ayer?", "¿cuánto cuesta la Dorada?", "¿cuántas Doradas pidieron?",
      "¿cuánto pisto?", "¿qué Doradas?", "¿cuántas Doradas de las grandes de la barra de afuera?",
    ]) {
      expect(cuantoSinVerbo(texto), texto).toBe(false);
    }
  });
});
