/** Un producto o una categoría que no existe: los nombres parecidos y la respuesta con el nombre. */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { opcionesElegidas, type Opcion } from "../src/aclaracion";
import * as consultasBase from "../src/consultas";
import { procesar } from "../src/index";
import type { Ejecucion } from "../src/modelo";
import { hashChat } from "../src/registro";
import { claveUltima } from "../src/seguimiento";
import { masParecidos, sinEncontrar } from "../src/sugerencias";
import { TEXTOS } from "../src/textos";
import { aclaracionGuardada, DUENO, env, interceptarRed, periodo, SECRETO, type Paso } from "./utiles";

const AHORA = new Date("2026-11-19T12:00:00-06:00");

describe("los más parecidos", () => {
  const CATALOGO = ["Gallo litro", "Corona", "cubetazo gallo", "Gallo", "BACARDY", "Cervezas", "gallo", "Gallo lata", "Ron zacapà edicion"]
    .map((nombre) => ({ nombre }));
  test.each([
    ["galo", ["Gallo", "Gallo lata", "Gallo litro"]],
    ["bacardi", ["BACARDY"]],
    ["cervesa", ["Cervezas"]],
    ["ron sacapa", ["Ron zacapà edicion"]],
  ])("%s", (termino, primeros) => {
    expect(masParecidos([termino], CATALOGO).map((c) => c.nombre)).toEqual(primeros);
  });

  test("si nada se le parece, no se sugiere", () => {
    expect(masParecidos(["whisky"], CATALOGO)).toEqual([]);
    expect(masParecidos(["galo"], [])).toEqual([]);
  });
});

test("con una sola sugerencia, vale «sí» o el nombre; lo demás es una pregunta nueva", () => {
  const una: Opcion[] = [{ herramienta: "existencias", parametros: {}, producto_id: 1, nombre: "gallo lata" }];
  for (const si of ["sí", "Sí, esa", "correcto", "gallo lata", "la lata"]) expect(opcionesElegidas(si, una), si).toEqual(una);
  for (const no of ["no", "no, esa no", "corona", "sí, la corona"]) expect(opcionesElegidas(no, una), no).toBeNull();
  const dos = [...una, { ...una[0]!, producto_id: 2, nombre: "gallo litro" }];
  expect(opcionesElegidas("sí", dos)).toBeNull();
});

test("un apodo aprobado (004) sí encontró su producto, aunque no se llame así", () => {
  const resultado = { texto_buscado: "truenito", productos: [{ nombre: "Trueno Azul" }], sinonimos: [{ frase: "truenito", busquedas: ["trueno azul"] }] };
  expect(sinEncontrar([{ ronda: 1, nombre: "buscar_productos", argumentos: {}, resultado, duracionMs: 0 } as unknown as Ejecucion])).toEqual([]);
});

test("solo cuenta como no encontrado si nada se encontró ni se consultó", () => {
  const e = (nombre: string, resultado: Record<string, unknown>) => ({ ronda: 1, nombre, argumentos: {}, resultado, duracionMs: 0 }) as Ejecucion;
  const nada = e("buscar_productos", { texto_buscado: "ron", productos: [] });
  const categoria = e("ventas", { error: { codigo: "categoria_desconocida", desconocidas: ["botanas"], validas: [] } });
  expect(sinEncontrar([])).toEqual([]);
  expect(sinEncontrar([nada, categoria])).toEqual(["ron", "botanas"]);
  // «ron» a media palabra en «Corona» no es haberlo encontrado.
  expect(sinEncontrar([e("buscar_productos", { texto_buscado: "ron", productos: [{ nombre: "Corona" }] })])).toEqual(["ron"]);
  expect(sinEncontrar([nada, e("buscar_productos", { texto_buscado: "gallo", productos: [{ nombre: "Gallo" }] })])).toEqual([]);
  expect(sinEncontrar([nada, e("buscar_productos", { texto_buscado: "modelo negra", productos: [], sinonimos: [{}] })])).toEqual([]);
  expect(sinEncontrar([nada, e("ventas", { productos: [] })])).toEqual([]);
  expect(sinEncontrar([nada, e("ventas", { error: { codigo: "fecha_futura" } })])).toEqual([]);
});

// ------------------------------------------------------------------ una base propia, en memoria

/**
 * Las filas que devuelve cada consulta con los casos de referencia (`db/fixtures/casos_referencia.sql`),
 * tal como las da Postgres. Antes estas pruebas leían la base compartida de la suite: con todos
 * los archivos corriendo a la vez, una conexión lenta dejaba vencer el plazo de la sugerencia y
 * salía el texto de respaldo. Con sus propias filas no dependen de la base, del orden ni del reloj.
 * Las consultas de verdad se prueban en `base.test.ts`.
 */
const producto = (id: number, nombre: string, categoria: string, base: [number, string], resto: Record<string, unknown>) => ({
  producto_id: id, producto_base_id: base[0], producto: nombre, categoria, producto_base: base[1], activo: true,
  es_derivado: id !== base[0], factor: 1, con_inventario: true, alcanza_para: null, ultimo_conteo_fecha: "2026-11-18",
  ultimo_conteo_cantidad: 67, ultimo_conteo_ocurrido_en: "2026-11-19T05:30:00.000Z", total_existencias: 89, total_filas: 4, ...resto,
});
const EXISTENCIAS = [
  producto(1, "Gallo", "Cervezas", [1, "Gallo"], { existencias: 70, existencias_base: 70 }),
  producto(2, "Gallo lata", "Cervezas", [2, "Gallo lata"], { existencias: 19, existencias_base: 19, ultimo_conteo_cantidad: 18 }),
  producto(3, "Cubetazo gallo", "Cubetazos", [1, "Gallo"], { factor: 6, existencias: null, existencias_base: 70, alcanza_para: 11 }),
  producto(4, "Michelada", "Preparadas", [4, "Michelada"], {
    con_inventario: false, existencias: 0, existencias_base: 0, ultimo_conteo_fecha: null, ultimo_conteo_cantidad: null, ultimo_conteo_ocurrido_en: null,
  }),
];
const vendido = (id: number, nombre: string, base: [number, string], factor: number, cantidad: number, importe: string) => ({
  producto_base_id: base[0], producto_base: base[1], producto_id: id, producto: nombre, es_derivado: id !== base[0], factor,
  cantidad, unidades_base: cantidad * factor, importe,
});
const BASE: Record<string, (valores: Record<string, unknown>) => unknown[] | null> = {
  corte: () => [{ ultimo_en_servidor: "2026-11-19T05:48:00.000Z", ultimo_ocurrido_en: "2026-11-19T05:35:00.000Z", zona: "America/Guatemala" }],
  // Ninguna de las palabras de estas pruebas está en el catálogo.
  buscar_productos: () => [],
  existencias: (v) => (v.producto_ids === null && v.categoria_ids === null ? EXISTENCIAS : null),
  categorias: () => ["Cervezas", "Cubetazos", "Preparadas"].map((categoria, i) => ({
    categoria_id: i + 1, categoria, categoria_busqueda: categoria.toLowerCase(), productos: i === 0 ? 2 : 1, productos_activos: i === 0 ? 2 : 1,
  })),
  ventas_unidades_base: (v) => (JSON.stringify([v.desde, v.hasta, v.producto_base_ids]) !== '["2026-11-18","2026-11-18",[1]]' ? null : [
    vendido(1, "Gallo", [1, "Gallo"], 1, 10, "200.00"), vendido(3, "Cubetazo gallo", [1, "Gallo"], 6, 2, "300.00"),
  ].map((f) => ({ ...f, base_unidades: 22, base_importe: "500.00", total_filas: 2 }))),
  ventas_por_categoria: (v) => (JSON.stringify([v.desde, v.hasta, v.categoria_ids]) !== '["2026-11-18","2026-11-18",[1,2]]' ? null : [
    { ...vendido(3, "Cubetazo gallo", [1, "Gallo"], 6, 2, "300.00"), categoria_id: 2, categoria: "Cubetazos", categoria_cantidad: 2, categoria_unidades_base: 12, categoria_importe: "300.00" },
    { ...vendido(1, "Gallo", [1, "Gallo"], 1, 10, "200.00"), categoria_id: 1, categoria: "Cervezas", categoria_cantidad: 15, categoria_unidades_base: 15, categoria_importe: "275.00" },
    { ...vendido(2, "Gallo lata", [2, "Gallo lata"], 1, 5, "75.00"), categoria_id: 1, categoria: "Cervezas", categoria_cantidad: 15, categoria_unidades_base: 15, categoria_importe: "275.00" },
  ].map((f) => ({ ...f, total_cantidad: 17, total_unidades_base: 27, total_productos: 3, total_importe: "575.00" }))),
};

/** Cambia la conexión a Postgres por las filas de arriba. Una consulta que no está prevista hace fallar la prueba. */
function baseEnMemoria() {
  const pedidas: string[] = [];
  const consulta = async (nombre: string, valores: Record<string, unknown> = {}) => {
    pedidas.push(nombre);
    const filas = BASE[nombre]?.(valores) ?? null;
    if (filas === null) throw new Error(`consulta sin filas de prueba: ${nombre} ${JSON.stringify(valores)}`);
    return structuredClone(filas);
  };
  vi.spyOn(consultasBase, "abrirLector").mockImplementation(async () => ({
    consulta, una: async (nombre: string, valores?: Record<string, unknown>) => (await consulta(nombre, valores))[0], cerrar: async () => undefined,
  }) as never);
  return pedidas;
}

describe("de punta a punta, con una base en memoria", () => {
  beforeEach(() => reset());
  afterEach(() => void vi.restoreAllMocks());

  // Cada prueba empieza con el estado vacío y sus propios mensajes: no importa en qué orden corran.
  async function preguntar(texto: string, guion: readonly Paso[]) {
    vi.restoreAllMocks();
    const pedidas = baseEnMemoria();
    const red = interceptarRed(guion);
    const errores: unknown[][] = [];
    for (const metodo of ["log", "info", "warn"] as const) vi.spyOn(console, metodo).mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation((...datos) => void errores.push(datos));
    await procesar(env, crypto.getRandomValues(new Uint32Array(1))[0]!, { message_id: 1, chat: { id: DUENO, type: "private" }, text: texto }, AHORA);
    // Ninguna consulta falló ni quedó fuera de plazo: si no, la respuesta sería otra por la razón equivocada.
    expect(errores.map((e) => String(e[0])).filter((linea) => /base_|tiempo|inesperado|sin filas/.test(linea))).toEqual([]);
    return { ...red, pedidas, textos: red.enviados.map((e) => e.text) };
  }
  const guardada = async () => JSON.parse((await aclaracionGuardada(await hashChat(DUENO, SECRETO))) ?? "null")?.opciones ?? null;
  const buscar = (texto: string): Paso => ({ llamadas: [{ nombre: "buscar_productos", argumentos: { texto } }] });

  test("un producto que no existe: sugiere 3 y el dueño contesta con el nombre", async () => {
    const { textos } = await preguntar("¿cuántos galos se vendieron ayer?", [buscar("galos"), { texto: "No encontré ese producto." }]);
    expect(textos).toEqual(["No encuentro ese nombre. ¿Quiso decir Gallo, Gallo lata o Cubetazo gallo?"]);
    expect((await guardada())[0]).toMatchObject({ herramienta: "ventas", producto_id: 1, parametros: { producto_ids: [1], periodo: periodo("ayer") } });

    const segunda = await preguntar("gallo normal", [{ texto: "no debería" }]);
    expect(segunda.peticiones).toHaveLength(0);
    expect(segunda.textos[0]).toMatch(/22/);
  });

  test("una categoría mal escrita también: al contestarla, en ventas va el grupo completo", async () => {
    const ventas = { producto_ids: null, categorias: ["cervesas"], periodo: null, orden: null, limite: null };
    const { textos } = await preguntar("¿cuántas cervesas se vendieron?", [{ llamadas: [{ nombre: "ventas", argumentos: ventas }] }, { texto: "No la encontré." }]);
    expect(textos).toEqual(["No encuentro ese nombre. ¿Quiso decir Cervezas?"]);
    expect(await guardada()).toHaveLength(1);
    expect((await guardada())[0]).toMatchObject({ categoria: "Cervezas", nombre: "cervezas", parametros: { producto_ids: null, categorias: ["Cervezas", "Cubetazos"] } });

    const segunda = await preguntar("Sí", [{ texto: "no debería" }]);
    expect(segunda.peticiones).toHaveLength(0);
    const ultima = JSON.parse((await env.ESTADO.get(claveUltima(await hashChat(DUENO, SECRETO))))!);
    expect(ultima.consultas[0].parametros.categorias.sort()).toEqual(["Cervezas", "Cubetazos"]);
  });

  test("si la pregunta no dice qué consultar, sugiere y pide la pregunta completa", async () => {
    const { textos } = await preguntar("¿a cuánto vendemos la galo?", [buscar("galo"), { texto: "No la encontré." }]);
    expect(textos[0]).toMatch(/^No encuentro ese nombre\. ¿Quiso decir Gallo, .+\? Escríbame la pregunta completa con ese nombre\.$/);
    expect(await guardada()).toBeNull();
  });

  test("nada parecido: como antes; un pedido de anotar sigue siendo «solo consulto»", async () => {
    const sinParecido = await preguntar("¿hay whisky?", [buscar("whisky"), { texto: "No encontré whisky." }]);
    expect(sinParecido.textos).toEqual(["No encontré whisky."]);
    // Sí se miró el catálogo: no es que la sugerencia no haya llegado a tiempo.
    expect(sinParecido.pedidas).toContain("existencias");
    expect((await preguntar("anotá 2 galos", [buscar("galos"), { texto: "SOLO_CONSULTA" }])).textos).toEqual([TEXTOS.soloConsulta]);
  });

  test("las pruebas de arriba no abren Postgres", async () => {
    const { pedidas } = await preguntar("¿cuántos galos se vendieron ayer?", [buscar("galos"), { texto: "No encontré ese producto." }]);
    expect(pedidas.length).toBeGreaterThan(0);
    expect(vi.mocked(consultasBase.abrirLector)).toHaveBeenCalled();
  });
});
