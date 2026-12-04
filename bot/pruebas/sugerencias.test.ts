/** Un producto o una categoría que no existe: los nombres parecidos y la respuesta con el nombre. */
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { opcionesElegidas, type Opcion } from "../src/aclaracion";
import { procesar } from "../src/index";
import type { Ejecucion } from "../src/modelo";
import { hashChat } from "../src/registro";
import { claveUltima } from "../src/seguimiento";
import { masParecidos, sinEncontrar } from "../src/sugerencias";
import { TEXTOS } from "../src/textos";
import { aclaracionGuardada, DUENO, env, interceptarRed, periodo, SECRETO, type Paso } from "./utiles";

const CON_BASE = (env as unknown as { PRUEBAS_CON_BASE: string }).PRUEBAS_CON_BASE === "1";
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

describe.skipIf(!CON_BASE)("de punta a punta, contra Postgres", () => {
  beforeEach(() => reset());
  afterEach(() => void vi.restoreAllMocks());

  let siguiente = 900_000;
  async function preguntar(texto: string, guion: readonly Paso[]) {
    vi.restoreAllMocks();
    const red = interceptarRed(guion);
    for (const metodo of ["log", "info", "warn", "error"] as const) vi.spyOn(console, metodo).mockImplementation(() => undefined);
    await procesar(env, siguiente++, { message_id: 1, chat: { id: DUENO, type: "private" }, text: texto }, AHORA);
    return { ...red, textos: red.enviados.map((e) => e.text) };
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
    expect((await preguntar("¿hay whisky?", [buscar("whisky"), { texto: "No encontré whisky." }])).textos).toEqual(["No encontré whisky."]);
    expect((await preguntar("anotá 2 galos", [buscar("galos"), { texto: "SOLO_CONSULTA" }])).textos).toEqual([TEXTOS.soloConsulta]);
  });
});
