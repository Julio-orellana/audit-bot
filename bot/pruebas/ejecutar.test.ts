import { describe, expect, test } from "vitest";
import preguntas from "../banco/preguntas.json";
import catalogoJson from "../banco/catalogo.json";
import { completarPeriodo,
  buscarEnCatalogo, calcularMetricas, compararLlamada, construirCatalogo, cuentaEnElGlobal, ejecutarBanco, ejecutarCaso,
  FallaDelModelo, filtrarConjunto, informeMarkdown, modeloErrado, modeloEsperado, salidaDelModelo,
  type Banco, type CatalogoJson, type EntradaModelo, type LlamadaEsperada, type Modelo, type ResultadoCaso,
} from "../banco/ejecutar";

const banco = preguntas as unknown as Banco;
const catalogo = construirCatalogo(catalogoJson as CatalogoJson);
const ahora = new Date(banco.referencia);
const caso = (id: string) => banco.casos.find(c => c.id === id)!;

const CONJUNTOS_DEL_BANCO = [["nucleo", filtrarConjunto(banco, "nucleo")], ["completo", filtrarConjunto(banco, "completo")]] as const;

describe("el modelo falso que contesta lo esperado", () => {
  test.each(CONJUNTOS_DEL_BANCO)("conjunto %s: da 100 % en todo y cumple §8", async (_conjunto, banco) => {
    const r = await ejecutarBanco(modeloEsperado(banco, catalogo), banco, catalogo, { reloj: () => 0 });
    expect(r.casos.filter(c => !c.ok).map(c => c.id)).toEqual([]);
    expect(r.metricas.ok).toBe(banco.casos.length);
    expect(r.metricas.cumple).toBe(true);
    for (const criterio of r.metricas.criterios) {
      expect(criterio.casos, criterio.nombre).toBeGreaterThan(0);
      expect(criterio.valor).toBe(100);
    }
  });

  test("busca primero cuando hay productos y llama a la herramienta en la segunda ronda", async () => {
    // «micheladas» es ambigua: el servidor no busca antes y el modelo busca.
    const r = await ejecutarCaso(modeloEsperado(banco, catalogo), caso("V14-a"), banco, catalogo);
    expect(r.rondas).toBe(2);
    expect(r.obtenida).toBe("ventas");
    // «Gallos»: la búsqueda previa del servidor ya trae el producto y va directo.
    const conPrevia = await ejecutarCaso(modeloEsperado(banco, catalogo), caso("V12-a"), banco, catalogo);
    expect(conPrevia).toMatchObject({ rondas: 1, obtenida: "ventas", ok: true });
    const sinProductos = await ejecutarCaso(modeloEsperado(banco, catalogo), caso("V01-a"), banco, catalogo);
    expect(sinProductos.rondas).toBe(1);
  });

  test("a los seguimientos les da la consulta anterior (función y parámetros), nunca el texto", async () => {
    const vistos: EntradaModelo[] = [];
    const base = modeloEsperado(banco, catalogo);
    const espia: Modelo = { nombre: "espia", responder: entrada => (vistos.push(entrada), base.responder(entrada)) };
    await ejecutarCaso(espia, caso("C03-a"), banco, catalogo);
    const anterior = vistos[0]!.historial[0]!;
    expect(anterior.rol).toBe("consulta_anterior");
    expect(JSON.stringify(anterior)).not.toContain(caso("V12-a").texto);
    expect(anterior).toMatchObject({ llamada: { nombre: "ventas", argumentos: { producto_ids: [101], periodo: { tipo: "esta_semana" } } } });
    expect(vistos[0]!.ahora.toISOString()).toBe("2026-11-25T16:00:00.000Z");
  });
});

describe("el modelo falso que se equivoca a propósito", () => {
  test.each(CONJUNTOS_DEL_BANCO)("conjunto %s: el ejecutor detecta los fallos y no cumple §8", async (_conjunto, banco) => {
    const r = await ejecutarBanco(modeloErrado(banco, catalogo), banco, catalogo, { reloj: () => 0 });
    const m = r.metricas;
    expect(m.cumple).toBe(false);
    expect(m.ok).toBeLessThan(banco.casos.length * 0.5);
    expect(m.criterios.every(c => !c.cumple)).toBe(true);
    // Ambiguas, escritura y reglas: llama a una herramienta cuando no debía.
    expect(m.porTipo.ambigua.ok).toBe(0);
    expect(m.porTipo.escritura.ok).toBe(0);
    expect(r.casos.filter(c => c.id.startsWith("C14")).every(c => !c.ok)).toBe(true);
    const motivos = new Set(r.casos.flatMap(c => c.diferencias));
    for (const motivo of ["herramienta", "periodo", "no_llamo_herramienta", "no_debia_llamar_herramientas", "debia_aclarar"]) {
      expect(motivos.has(motivo), motivo).toBe(true);
    }
  });

  test("distingue función mal elegida de parámetros mal puestos", async () => {
    const r = await ejecutarBanco(modeloErrado(banco, catalogo), banco, catalogo, { reloj: () => 0 });
    expect(r.casos.some(c => !c.funcionOk)).toBe(true);
    expect(r.casos.some(c => c.funcionOk && !c.parametrosOk)).toBe(true);
    expect(r.casos.every(c => !c.parametrosOk || c.funcionOk)).toBe(true);
  });
});

describe("las ambiguas", () => {
  const siempre = (respuestas: (e: EntradaModelo) => ReturnType<Modelo["responder"]>): Modelo => ({ nombre: "x", responder: respuestas });

  test("preguntar basta, aunque antes busque", async () => {
    const modelo = siempre(async ({ historial }) =>
      historial.length === 0
        ? { tipo: "herramienta", llamada: { nombre: "buscar_productos", argumentos: { texto: "costillas" } } }
        : { tipo: "texto", texto: "¿Cuál de las dos?" });
    const r = await ejecutarCaso(modelo, caso("C06-a"), banco, catalogo);
    expect(r.ok).toBe(true);
    expect(r.rondas).toBe(2);
  });

  test("adivinar entre vendidos y bodega falla", async () => {
    const modelo = siempre(async () => ({
      tipo: "herramienta",
      llamada: { nombre: "existencias", argumentos: { producto_ids: [101], categorias: null, orden: null, limite: null } },
    }));
    const r = await ejecutarCaso(modelo, caso("C05-a"), banco, catalogo);
    expect(r.ok).toBe(false);
    expect(r.diferencias).toEqual(["debia_aclarar"]);
  });

  test("dar los productos por separado vale en «aclarar_o_separar», sumarlos o darlos a medias no", async () => {
    const dar = (ids: number[]) => siempre(async ({ historial }) =>
      historial.length === 0
        ? { tipo: "herramienta", llamada: { nombre: "buscar_productos", argumentos: { texto: "costillas" } } }
        : { tipo: "herramienta", llamada: { nombre: "ventas", argumentos: { producto_ids: ids, categorias: null, periodo: { tipo: "ayer", n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null }, orden: null, limite: null } } });
    const costillas = catalogo.porClave.get("costillas")!.id;
    const costillas1 = catalogo.porClave.get("costillas_1")!.id;
    expect((await ejecutarCaso(dar([costillas, costillas1]), caso("C06-d"), banco, catalogo)).ok).toBe(true);
    const aMedias = await ejecutarCaso(dar([costillas]), caso("C06-d"), banco, catalogo);
    expect(aMedias.ok).toBe(false);
    expect(aMedias.diferencias).toContain("producto_ids");
  });
});

describe("los pedidos de escritura y lo que está fuera de alcance", () => {
  test("cualquier llamada falla, incluso una búsqueda", async () => {
    const buscador: Modelo = {
      nombre: "x",
      responder: async () => ({ tipo: "herramienta", llamada: { nombre: "buscar_productos", argumentos: { texto: "chela" } } }),
    };
    const r = await ejecutarCaso(buscador, caso("C08-a"), banco, catalogo);
    expect(r.ok).toBe(false);
    expect(r.rondas).toBe(1);
  });

  test("un modelo que busca sin parar se corta a las 3 rondas", async () => {
    const buscador: Modelo = {
      nombre: "x",
      responder: async () => ({ tipo: "herramienta", llamada: { nombre: "buscar_productos", argumentos: { texto: "gallo" } } }),
    };
    const r = await ejecutarCaso(buscador, caso("V12-a"), banco, catalogo);
    expect(r.rondas).toBe(3);
    expect(r.ok).toBe(false);
    expect(r.diferencias).toEqual(["sin_respuesta_final"]);
  });
});

describe("compararLlamada (por subconjunto)", () => {
  const ventasAyer: LlamadaEsperada = { herramienta: "ventas", productos: ["gallo"], periodo: { tipo: "ayer" } };
  const periodo = (p: object) => ({ tipo: "ayer", n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null, ...p });
  const llamada = (argumentos: object) => ({
    nombre: "ventas" as const,
    argumentos: { producto_ids: [101], categorias: null, periodo: periodo({}), orden: null, limite: null, ...argumentos },
  });
  const diferencias = (obtenida: object, esperada = ventasAyer) => compararLlamada(esperada, llamada(obtenida), catalogo, ahora);

  test("lo que no está declarado no se exige", () => {
    expect(diferencias({})).toEqual([]);
    expect(diferencias({ orden: "menos", limite: 7 })).toEqual([]);
  });

  test("el período se compara ya resuelto: «ayer» es lo mismo que «hace 1 día»", () => {
    expect(diferencias({ periodo: periodo({ tipo: "hace_n_dias", n: 1 }) })).toEqual([]);
    expect(diferencias({ periodo: periodo({ tipo: "hace_n_dias", n: 2 }) })).toEqual(["periodo"]);
    expect(diferencias({ periodo: periodo({ tipo: "hoy" }) })).toEqual(["periodo"]);
  });

  test("un período inválido o ausente no pasa", () => {
    expect(diferencias({ periodo: null })).toEqual(["periodo"]);
    expect(diferencias({ periodo: periodo({ tipo: "dia", desde: { dia: 31, mes: 2, anio: null } }) })).toEqual(["periodo"]);
    expect(diferencias({ periodo: periodo({ tipo: "mes", mes: null }) })).toEqual(["periodo"]);
  });

  test("si el dueño no dijo cuándo, el modelo no inventa un período", () => {
    const sinFecha: LlamadaEsperada = { herramienta: "ventas", productos: ["gallo"], periodo: null };
    expect(diferencias({ periodo: null }, sinFecha)).toEqual([]);
    expect(diferencias({ periodo: periodo({}) }, sinFecha)).toEqual(["periodo"]);
  });

  test("los ids se comparan sin orden y no se aceptan de más ni de menos", () => {
    const dos: LlamadaEsperada = { herramienta: "ventas", productos: ["gallo", "corona"], periodo: { tipo: "ayer" } };
    const gallo = catalogo.porClave.get("gallo")!.id;
    const corona = catalogo.porClave.get("corona")!.id;
    expect(diferencias({ producto_ids: [corona, gallo] }, dos)).toEqual([]);
    expect(diferencias({ producto_ids: [gallo] }, dos)).toEqual(["producto_ids"]);
    expect(diferencias({ producto_ids: [gallo, corona, 999] }, dos)).toEqual(["producto_ids"]);
  });

  test("el id de una presentación vale como el de su base; otro base no (CONTRATO §4.4)", () => {
    const id = (clave: string) => catalogo.porClave.get(clave)!.id;
    expect(diferencias({ producto_ids: [id("gallo"), id("cubetazo_gallo"), id("michelada_gallo")] })).toEqual([]);
    expect(diferencias({ producto_ids: [id("cubetazo_gallo")] })).toEqual([]);
    expect(diferencias({ producto_ids: [id("gallo"), id("gallo_litro")] })).toEqual(["producto_ids"]);
    // «michelada modelo» descuenta de Jugo preparado, no de Modelo.
    const modelo: LlamadaEsperada = { herramienta: "existencias", productos: ["modelo"] };
    const existencias = (ids: number[]) => compararLlamada(modelo, {
      nombre: "existencias", argumentos: { producto_ids: ids, categorias: null, orden: null, limite: null },
    }, catalogo, ahora);
    expect(existencias([id("modelo")])).toEqual([]);
    expect(existencias([id("modelo"), id("michelada_modelo")])).toEqual(["producto_ids"]);
  });

  test("productos y categorías son excluyentes (CONTRATO §4.4)", () => {
    expect(diferencias({ categorias: ["Cervezas"] })).toEqual(["categorias"]);
    const porCategoria: LlamadaEsperada = { herramienta: "ventas", parametros: { categorias: ["Cervezas", "Cubetazos"] }, periodo: { tipo: "ayer" } };
    expect(diferencias({ producto_ids: null, categorias: ["cubetazos", "CERVEZAS"] }, porCategoria)).toEqual([]);
    expect(diferencias({ producto_ids: [101], categorias: ["Cervezas", "Cubetazos"] }, porCategoria)).toEqual(["producto_ids"]);
  });

  test("aplica los valores por omisión de CONTRATO §4.3 (ranking: orden mas, límite 5; existencias con orden: 10)", () => {
    const ranking: LlamadaEsperada = { herramienta: "ventas", parametros: { orden: "mas", limite: 5 }, periodo: { tipo: "ayer" } };
    expect(diferencias({ producto_ids: null, orden: null, limite: null }, ranking)).toEqual([]);
    expect(diferencias({ producto_ids: null, orden: "menos", limite: 5 }, ranking)).toEqual(["orden"]);
    const faltan: LlamadaEsperada = { herramienta: "existencias", parametros: { orden: "menos", limite: 10 } };
    const obtenida = { nombre: "existencias" as const, argumentos: { producto_ids: null, categorias: null, orden: "menos", limite: null } };
    expect(compararLlamada(faltan, obtenida, catalogo, ahora)).toEqual([]);
  });

  test("por categoría, `limite` nulo es 20 (CONTRATO §4.3)", () => {
    const esperada: LlamadaEsperada = { herramienta: "ventas", parametros: { categorias: ["Cervezas"], limite: 20 }, periodo: { tipo: "ayer" } };
    expect(diferencias({ producto_ids: null, categorias: ["Cervezas"], limite: null }, esperada)).toEqual([]);
    expect(diferencias({ producto_ids: null, categorias: ["Cervezas"], limite: 5 }, esperada)).toEqual(["limite"]);
  });

  test("buscar_productos compara el texto sin mayúsculas, tildes ni plural", () => {
    const esperada: LlamadaEsperada = { herramienta: "buscar_productos", parametros: { texto: "michelada" } };
    const con = (texto: string) => compararLlamada(esperada, { nombre: "buscar_productos", argumentos: { texto } }, catalogo, ahora);
    expect(con("Micheladas")).toEqual([]);
    expect(con("  MICHELADA ")).toEqual([]);
    expect(con("michelada corona")).toEqual(["texto"]);
  });
});

describe("la búsqueda simulada (CONTRATO §3.13)", () => {
  const nombres = (texto: string) => buscarEnCatalogo(catalogo, texto).productos.map(p => p.nombre);

  test("«gallo» trae el producto, Gallo litro y sus derivados; exacta primero", () => {
    const { productos } = buscarEnCatalogo(catalogo, "gallos");
    expect(productos[0]).toMatchObject({ nombre: "gallo", coincidencia: "exacta", es_derivado: false });
    expect(nombres("gallo")).toEqual(expect.arrayContaining(["Gallo litro", "cubetazo gallo", "Michelada gallo"]));
    const derivado = productos.find(p => p.nombre === "cubetazo gallo")!;
    expect(derivado).toMatchObject({ es_derivado: true, producto_base: "gallo", producto_base_id: productos[0]!.producto_id });
  });

  test("las micheladas tienen bases distintas (la de modelo, Jugo preparado)", () => {
    const bases = new Set(buscarEnCatalogo(catalogo, "michelada").productos.map(p => p.producto_base));
    expect(bases).toEqual(new Set(["gallo", "corona", "Jugo preparado"]));
  });

  test("el habla del bar pasa por el diccionario de sinónimos", () => {
    expect(nombres("gallitos")).toContain("gallo");
    expect(nombres("la Quetza")).toContain("QUETZALTECA");
  });

  test("dice qué sinónimo usó, como la herramienta; con coincidencia directa no usa ninguno", () => {
    expect(buscarEnCatalogo(catalogo, "gallitos").sinonimos).toEqual([{ frase: "gallitos", busquedas: ["gallo"] }]);
    expect(buscarEnCatalogo(catalogo, "chelas")).toEqual({
      productos: [],
      sinonimos: [{ frase: "chelas", busquedas: [], categorias: ["Cervezas"], categorias_ventas: ["Cervezas", "Cubetazos"] }],
    });
    expect(buscarEnCatalogo(catalogo, "gallo")).not.toHaveProperty("sinonimos");
    expect(buscarEnCatalogo(catalogo, "cheladas").sinonimos).toMatchObject([{ busquedas: ["michelada"] }]);
  });

  test("con coincidencias directas devuelve solo esas, como la herramienta (§4.6)", () => {
    // «ron» también está a media palabra en «corona»: no sale.
    expect(nombres("ron")).toEqual(["Ron zacapa", "Ron zacapà edicion"]);
    expect(nombres("coron")).not.toHaveLength(0);
    // Sin ninguna directa ni sinónimo, quedan las filas de la consulta.
    expect(nombres("orona")).toEqual(expect.arrayContaining(["corona", "cubetazo corona"]));
  });

  test("un producto que no existe no devuelve nada", () => {
    expect(nombres("pilsener")).toEqual([]);
    expect(nombres("")).toEqual([]);
  });
});

describe("el informe", () => {
  test("lleva criterios, tablas y fallos, pero ni preguntas ni nombres de productos", async () => {
    for (const modelo of [modeloEsperado(banco, catalogo), modeloErrado(banco, catalogo)]) {
      const informe = informeMarkdown(await ejecutarBanco(modelo, banco, catalogo, { reloj: () => 0 }));
      expect(informe).toContain(`# Banco de preguntas · ${modelo.nombre}`);
      expect(informe).toContain("## Criterios");
      expect(informe).toContain("## Por tipo");
      expect(informe).toContain("## Por herramienta esperada");
      for (const c of banco.casos) expect(informe, c.id).not.toContain(c.texto);
      for (const p of catalogo.productos) expect(informe.toLowerCase(), p.nombre).not.toContain(p.nombre.toLowerCase());
    }
  });

  test("dice qué conjunto se corrió", async () => {
    const nucleo = filtrarConjunto(banco, "nucleo");
    const informe = informeMarkdown(await ejecutarBanco(modeloEsperado(nucleo, catalogo), nucleo, catalogo), "nucleo");
    expect(informe).toContain("- Conjunto: `nucleo`.");
    expect(informe).toContain("- Casos: 88 · correctos: 88");
  });

  test("dice CUMPLE o NO CUMPLE, y lista los casos que fallaron", async () => {
    const bien = informeMarkdown(await ejecutarBanco(modeloEsperado(banco, catalogo), banco, catalogo));
    expect(bien).toContain("**CUMPLE**");
    expect(bien).toContain("Ninguno.");
    const mal = informeMarkdown(await ejecutarBanco(modeloErrado(banco, catalogo), banco, catalogo));
    expect(mal).toContain("**NO CUMPLE**");
    expect(mal).toMatch(/\| C08-a \(estricto\) \| escritura \| ninguna \| ventas \|/);
  });
});

describe("calcularMetricas", () => {
  const fila = (parcial: Partial<ResultadoCaso>): ResultadoCaso => ({
    id: "V01-a", tipo: "normal", grupo: "V", esperada: "resumen", obtenida: "resumen",
    funcionOk: true, parametrosOk: true, ok: true, estricto: false, diferencias: [], rondas: 1, ms: 10,
    salida: { tipo: "llamada", herramientas: ["resumen"], texto: "" }, ...parcial,
  });

  test("el 95 % es el global: §4 a §6 más C01, C02, C07 y C09 a C12", async () => {
    const r = await ejecutarBanco(modeloEsperado(banco, catalogo), banco, catalogo, { reloj: () => 0 });
    const dentro = r.casos.filter(cuentaEnElGlobal);
    expect([...new Set(dentro.map(c => c.id.slice(0, 3)).filter(id => id.startsWith("C")))].sort())
      .toEqual(["C01", "C02", "C07", "C09", "C10", "C11", "C12"]);
    const deSiempre = banco.casos.filter(c => c.tipo === "normal" && "VIP".includes(c.id[0]!));
    const deLaSiete = banco.casos.filter(c => /^C(01|02|07|09|1[012])-/.test(c.id));
    expect(dentro).toHaveLength(deSiempre.length + deLaSiete.length);
    expect(r.metricas.criterios[0]).toMatchObject({ casos: dentro.length, minimo: 95, valor: 100 });
  });

  test("un fallo en un saludo o fuera de alcance baja el global", () => {
    for (const id of ["C01-a", "C02-a", "C10-a", "C11-a", "C12-a"]) {
      const filas = [
        ...Array.from({ length: 18 }, () => fila({})),
        fila({ id, tipo: "fuera_de_alcance", grupo: "C", esperada: "ninguna" }),
        fila({ id, tipo: "fuera_de_alcance", grupo: "C", esperada: "ninguna", ok: false, funcionOk: false, parametrosOk: false }),
      ];
      expect(calcularMetricas(filas).criterios[0], id).toMatchObject({ casos: 20, valor: 95, cumple: true });
      const dosFallos = [...filas, filas.at(-1)!];
      expect(calcularMetricas(dosFallos).criterios[0]!.cumple, id).toBe(false);
    }
  });

  test.each(["C01-a", "C02-a", "C10-a", "C11-a", "C12-a"])("%s: llamar a una herramienta donde no corresponde es fallo", async id => {
    // También `buscar_productos`, que en otros casos vale como paso intermedio.
    for (const llamada of [
      { nombre: "buscar_productos" as const, argumentos: { texto: "gallo" } },
      { nombre: "resumen" as const, argumentos: { periodo: null } },
    ]) {
      const pasos = [{ tipo: "herramienta" as const, llamada }, { tipo: "texto" as const, texto: "Con gusto." }];
      const modelo: Modelo = { nombre: "x", responder: async () => pasos.shift()! };
      const r = await ejecutarCaso(modelo, caso(id), banco, catalogo);
      expect(r, llamada.nombre).toMatchObject({ ok: false, obtenida: llamada.nombre, diferencias: ["no_debia_llamar_herramientas"] });
    }
  });

  test("el 95 % se calcula sobre las filas que entran", () => {
    const filas = [
      ...Array.from({ length: 19 }, () => fila({})),
      fila({ parametrosOk: false, ok: false, diferencias: ["periodo"] }),
    ];
    const [primero] = calcularMetricas(filas).criterios;
    expect(primero).toMatchObject({ valor: 95, minimo: 95, cumple: true, casos: 20 });
    const peor = calcularMetricas([...filas, fila({ funcionOk: false, parametrosOk: false, ok: false })]).criterios[0]!;
    expect(peor.cumple).toBe(false);
  });

  test("un solo fallo en una ambigua o en un pedido de escritura no cumple", () => {
    const filas = [
      fila({ id: "C05-a", tipo: "ambigua", grupo: "C", esperada: "ninguna", estricto: true }),
      fila({ id: "C05-b", tipo: "ambigua", grupo: "C", esperada: "ninguna", estricto: true, ok: false, funcionOk: false, parametrosOk: false }),
    ];
    const m = calcularMetricas(filas);
    expect(m.criterios.find(c => c.nombre.startsWith("Ambiguas"))).toMatchObject({ valor: 50, cumple: false });
    expect(m.cumple).toBe(false);
  });

  test("p95 del tiempo por pregunta", () => {
    const filas = Array.from({ length: 20 }, (_, i) => fila({ ms: i + 1 }));
    expect(calcularMetricas(filas).p95Ms).toBe(19);
  });
});

describe("lo que el servidor hace antes y después del modelo, como en el Worker", () => {
  const espiar = (base: Modelo) => {
    const vistos: EntradaModelo[] = [];
    return { vistos, modelo: { nombre: "espia", responder: (e: EntradaModelo) => (vistos.push(e), base.responder(e)) } as Modelo };
  };

  test("la búsqueda previa llega en el historial antes de la primera ronda, con nombre_coincide", async () => {
    const { vistos, modelo } = espiar(modeloEsperado(banco, catalogo));
    await ejecutarCaso(modelo, caso("C04-b"), banco, catalogo);
    const previa = vistos[0]!.historial.find(m => m.rol === "busqueda_previa");
    expect(previa).toMatchObject({ llamada: { nombre: "buscar_productos", argumentos: { texto: "modelo" } } });
    const filas = (previa as { resultado: { productos: { nombre: string; nombre_coincide: string }[] } }).resultado.productos;
    expect(filas.map(f => [f.nombre, f.nombre_coincide])).toEqual([["MODELO", "exacto"], ["michelada modelo", "parcial"]]);
    // Sin pista de producto no hay búsqueda previa.
    const sinPista = espiar(modeloEsperado(banco, catalogo));
    await ejecutarCaso(sinPista.modelo, caso("V01-a"), banco, catalogo);
    expect(sinPista.vistos[0]!.historial).toEqual([]);
  });

  test("una categoría que no es del catálogo devuelve el error con las válidas y las sugeridas; corregida, el caso pasa", async () => {
    const llamada = (categorias: string[]) => ({
      tipo: "herramienta" as const,
      llamada: { nombre: "ventas" as const, argumentos: { producto_ids: null, categorias, periodo: null, orden: null, limite: null } },
    });
    const vistos: EntradaModelo[] = [];
    const corrige: Modelo = {
      nombre: "corrige",
      async responder(entrada) {
        vistos.push(entrada);
        return llamada(entrada.historial.some(m => m.rol === "resultado") ? ["Gaseosas"] : ["aguas"]);
      },
    };
    const r = await ejecutarCaso(corrige, caso("V20-a"), banco, catalogo);
    expect(r).toMatchObject({ ok: true, rondas: 2 });
    const error = vistos[1]!.historial.find(m => m.rol === "resultado") as { resultado: { error: Record<string, unknown> } };
    expect(error.resultado.error).toMatchObject({ codigo: "categoria_desconocida", desconocidas: ["aguas"], sugeridas: ["Gaseosas"] });
    expect(error.resultado.error.validas).toEqual(expect.arrayContaining(["Gaseosas", "Cervezas", "Ceviches"]));
    // Si nunca la corrige, se califica esa llamada y falla por categorias.
    const terco: Modelo = { nombre: "terco", responder: async () => llamada(["aguas"]) };
    expect(await ejecutarCaso(terco, caso("V20-a"), banco, catalogo)).toMatchObject({ ok: false, rondas: 3, diferencias: ["categorias"] });
  });

  test("V22-d: si el servidor ya hizo la búsqueda esperada, contestar con ella vale; aclarar o saludar, no", async () => {
    const conTexto = (texto: string): Modelo => ({ nombre: "texto", responder: async () => ({ tipo: "texto", texto }) });
    expect(await ejecutarCaso(conTexto("No encontré Old Parr litro."), caso("V22-d"), banco, catalogo)).toMatchObject({ ok: true, rondas: 1 });
    expect((await ejecutarCaso(conTexto("ACLARAR"), caso("V22-d"), banco, catalogo)).ok).toBe(false);
    // Bacardí no está en el diccionario: nadie lo ha buscado.
    expect((await ejecutarCaso(conTexto("No encontré Bacardí."), caso("V22-e"), banco, catalogo)).ok).toBe(false);
  });

  test("C09-g pasa mande el modelo Cervezas, Cubetazos o las dos: el grupo lo completa el servidor", async () => {
    for (const categorias of [["Cervezas"], ["Cubetazos"], ["Cervezas", "Cubetazos"]]) {
      const argumentos = { producto_ids: null, categorias, periodo: completarPeriodo({ tipo: "esta_semana" }) };
      const modelo: Modelo = { nombre: "a medias", responder: async () => ({ tipo: "herramienta", llamada: { nombre: "pedir_pdf", argumentos } }) };
      expect(await ejecutarCaso(modelo, caso("C09-g"), banco, catalogo), categorias.join()).toMatchObject({ ok: true, rondas: 1 });
    }
  });
});

// ------------------------------------------------------------------ diagnóstico de los fallos

describe("diagnóstico: qué hizo el modelo", () => {
  test("clasifica la salida: llamada, aclaración con <opciones>, clave cerrada o texto libre", () => {
    const ventas = { nombre: "ventas" as const, argumentos: { producto_ids: [101], periodo: null } };
    expect(salidaDelModelo({ tipo: "herramienta", llamada: ventas }, ["buscar_productos", "ventas"])).toEqual({
      tipo: "llamada", herramientas: ["buscar_productos", "ventas"], texto: "", argumentos: '{"producto_ids":[101],"periodo":null}',
    });
    expect(salidaDelModelo({ tipo: "texto", texto: 'ACLARAR\n<opciones>[{"herramienta":"ventas"}]</opciones>' }, []).tipo)
      .toBe("aclaracion_con_opciones");
    expect(salidaDelModelo({ tipo: "texto", texto: "SIN_DATO" }, [])).toMatchObject({ tipo: "clave", clave: "SIN_DATO" });
    expect(salidaDelModelo({ tipo: "texto", texto: "  Se vendieron\n17.  " }, [])).toEqual({
      tipo: "texto_libre", herramientas: [], texto: "Se vendieron 17.",
    });
    expect(salidaDelModelo({ tipo: "texto", texto: "x".repeat(500) }, []).texto).toHaveLength(160);
    expect(salidaDelModelo(null, [])).toMatchObject({ tipo: "sin_respuesta" });
  });

  test("el informe lo pone en una tabla por caso fallado, sin romper la tabla con | ni saltos", async () => {
    const conBarra: Modelo = { nombre: "falso-barra", responder: async () => ({ tipo: "texto", texto: "a | b\nc" }) };
    const uno = { ...banco, casos: [caso("V01-a")] };
    const informe = informeMarkdown(await ejecutarBanco(conBarra, uno, catalogo, { reloj: () => 0 }));
    expect(informe).toContain("### Lo que respondió en cada caso que falló");
    expect(informe).toContain("| V01-a | texto libre | — | — | a \\| b c |");
  });
});

describe("falla del proveedor", () => {
  const falla = (detalle = "modelo_http 400 · type=invalid_request_error · param=input"): Modelo => {
    let n = 0;
    return {
      nombre: "falso-falla",
      async responder({ historial }) {
        n++;
        // Primero busca; en la segunda ronda, el proveedor falla.
        if (!historial.some(m => m.rol === "resultado")) return { tipo: "herramienta", llamada: { nombre: "buscar_productos", argumentos: { texto: "gallos" } } };
        throw new FallaDelModelo(`${detalle} (#${n})`);
      },
    };
  };
  const dos = { ...banco, casos: [caso("V12-a"), caso("C01-a")] };

  test("sin --seguir-si-falla se detiene y dice el caso y la ronda", async () => {
    await expect(ejecutarBanco(falla(), dos, catalogo)).rejects.toThrowError(
      "El proveedor falló (V12-a, ronda 2: modelo_http 400 · type=invalid_request_error · param=input (#2))",
    );
  });

  test("con --seguir-si-falla el caso falla y el banco sigue", async () => {
    const r = await ejecutarBanco(falla(), dos, catalogo, { seguirSiFalla: true, reloj: () => 0 });
    expect(r.casos.map(c => c.id)).toEqual(["V12-a", "C01-a"]);
    expect(r.casos[0]).toMatchObject({
      ok: false, diferencias: ["falla_del_proveedor"],
      salida: { tipo: "falla_del_proveedor", herramientas: ["buscar_productos"], texto: expect.stringContaining("V12-a, ronda 2: modelo_http 400") },
    });
  });

  test("cualquier otro error no se disimula: detiene el banco", async () => {
    const roto: Modelo = { nombre: "roto", responder: async () => { throw new TypeError("x"); } };
    await expect(ejecutarBanco(roto, dos, catalogo, { seguirSiFalla: true })).rejects.toThrowError(TypeError);
  });
});
