/**
 * Nombres de categoría → las del catálogo (CONTRATO §4.4). `categorias` es texto libre
 * en el esquema: el servidor lo normaliza (mayúsculas, tildes y la «s» final) y, si una no
 * existe, contesta con un error que trae las válidas —leídas del catálogo, nunca escritas en
 * el código— y, si el diccionario del bar reconoce la palabra («aguas» → Gaseosas), las que
 * le corresponden. Así el modelo puede corregir la llamada en la ronda siguiente.
 *
 * El diccionario también dice qué categorías forman un grupo («cerveza», en ventas, es Cervezas
 * y Cubetazos). El servidor completa el grupo solo si la pregunta lo abarca entero; si el dueño
 * lo acota, respeta lo que acotó, y si no queda claro, no consulta: pregunta (`alcanceDe`, A5-09).
 *
 * Sin la base: la usan `idsDeCategorias` (con `categorias.sql`) y el banco (con su catálogo
 * sintético). El banco la carga con Node: rutas con `.ts`.
 */
import { normalizar, sinPlural } from "../normalizar.ts";
import { buscarSinonimos, palabrasDe, type EntradaProducto } from "../sinonimos.ts";
import { ErrorHerramienta } from "./errores.ts";

export interface CategoriaCatalogo {
  categoria_id: number;
  categoria: string;
  /** El nombre normalizado (CONTRATO §1.3), como lo trae `categorias.sql`. */
  categoria_busqueda: string;
}

/** Como mucho cuántas categorías se aceptan en una llamada. */
export const MAX_CATEGORIAS = 10;

/** Las categorías del catálogo que corresponden a un nombre, o ninguna. */
function delCatalogo(nombre: string, catalogo: readonly CategoriaCatalogo[]): CategoriaCatalogo[] {
  const pedida = normalizar(nombre);
  const exactas = catalogo.filter((c) => c.categoria_busqueda === pedida);
  return exactas.length ? exactas : catalogo.filter((c) => sinPlural(c.categoria_busqueda) === sinPlural(pedida));
}

/** El grupo del diccionario en el catálogo: «cerveza» es Cervezas y, en ventas, también Cubetazos. */
function grupo(entrada: EntradaProducto, catalogo: readonly CategoriaCatalogo[], ventas = false): CategoriaCatalogo[] {
  const nombres = (ventas ? entrada.categoriasVentas : undefined) ?? entrada.categorias ?? [];
  return nombres.flatMap((nombre) => delCatalogo(nombre, catalogo));
}

// ------------------------------------------------------------------ qué abarca la pregunta (A5-09)

/** Palabras que no cuentan entre una palabra que acota y lo que acota: «solo LAS cervezas», «cervezas DE lata». */
const RELLENO: ReadonlySet<string> = new Set(["el", "la", "los", "las", "lo", "de", "del", "en", "por", "un", "una", "unos", "unas", "contar"]);
/** «solo las cervezas»: van antes de lo que acotan. Si después no hay nada que conozca el diccionario, se mira lo de antes. */
const ACOTA_ANTES: ReadonlySet<string> = new Set(["solo", "solamente", "unicamente", "exclusivamente"]);
/** «cervezas nada más»: van después. La segunda palabra, si la llevan. */
const ACOTA_DESPUES: ReadonlyMap<string, string | null> = new Map([["nada", "mas"], ["no", "mas"], ["nomas", null]]);
/** «cervezas sin cubetazos». */
const EXCLUYE: ReadonlySet<string> = new Set(["sin", "menos", "excepto", "salvo", "quitando"]);
/** Una parte de la categoría que el catálogo no separa: «las embotelladas», «de lata». Acota, aunque no se pueda consultar aparte. */
const SUBCATEGORIAS: ReadonlySet<string> = new Set([
  "embotellada", "embotelladas", "embotellado", "embotellados", "botella", "botellas", "enlatada", "enlatadas", "enlatado",
  "enlatados", "lata", "latas", "suelta", "sueltas", "suelto", "sueltos", "individual", "individuales", "unidad", "unidades",
]);

interface Mencion {
  inicio: number;
  fin: number;
  /** El grupo de categorías que nombra, si nombra alguno. */
  entrada: EntradaProducto | null;
}

/** Lo que la pregunta dice de las categorías que nombra. */
interface Alcance {
  /** Las entradas del diccionario que nombran categorías, con si el dueño las acotó. */
  grupos: { entrada: EntradaProducto; acotado: boolean }[];
  /** Las que el dueño quitó: «sin cubetazos». */
  excluidas: EntradaProducto[];
  /** Hay una palabra que acota y no se sabe a qué. */
  dudoso: boolean;
}

/**
 * Qué abarca la pregunta. Mira dónde está cada palabra que acota respecto de lo que el diccionario
 * reconoce (categorías, productos, períodos e intenciones):
 *
 *   «solo las cervezas», «cervezas nada más», «cervezas, solo las embotelladas», «cervezas de lata»
 *       → el grupo «cerveza» queda acotado;
 *   «cervezas sin cubetazos» → Cubetazos queda excluida;
 *   «cervezas solo de ayer» → acota el período: el grupo sigue entero;
 *   «solo quiero saber cuántas cervezas…» → acota algo que el diccionario no reconoce: dudoso.
 */
function alcanceDe(pregunta: string): Alcance {
  const palabras = palabrasDe(pregunta);
  const menciones: Mencion[] = buscarSinonimos(pregunta).map((c) => ({
    inicio: c.inicio, fin: c.fin,
    entrada: c.clase === "producto" && (c.entrada.categorias?.length || c.entrada.categoriasVentas?.length) ? c.entrada : null,
  }));
  const saltar = (i: number, paso: 1 | -1) => {
    while (RELLENO.has(palabras[i] ?? "")) i += paso;
    return i;
  };
  /** La mención que empieza justo después de `i`, o la que termina justo antes. */
  const despuesDe = (i: number) => menciones.find((m) => m.inicio === saltar(i, 1));
  const antesDe = (i: number) => menciones.find((m) => m.fin - 1 === saltar(i, -1));

  const acotadas = new Set<EntradaProducto>();
  const excluidas = new Set<EntradaProducto>();
  let dudoso = false;
  const acotar = (mencion: Mencion | undefined) => {
    if (mencion === undefined) dudoso = true;
    else if (mencion.entrada !== null) acotadas.add(mencion.entrada);
  };
  for (const [i, palabra] of palabras.entries()) {
    // Dentro de una frase del diccionario no acota: «no más» puede ser parte de otra cosa.
    if (menciones.some((m) => i >= m.inicio && i < m.fin)) continue;
    if (EXCLUYE.has(palabra)) {
      const quitada = despuesDe(i + 1)?.entrada;
      if (quitada) excluidas.add(quitada);
    } else if (ACOTA_ANTES.has(palabra)) {
      // «cervezas, solo las embotelladas»: la subcategoría que sigue es de la categoría de antes.
      const sigue = saltar(i + 1, 1);
      acotar(SUBCATEGORIAS.has(palabras[sigue] ?? "") ? antesDe(i - 1) : despuesDe(i + 1) ?? antesDe(i - 1));
    } else if (ACOTA_DESPUES.has(palabra)) {
      const segunda = ACOTA_DESPUES.get(palabra)!;
      if (segunda !== null && palabras[i + 1] !== segunda) continue;
      acotar(antesDe(i - 1) ?? despuesDe(i + (segunda === null ? 1 : 2)));
    } else if (SUBCATEGORIAS.has(palabra)) {
      // Solo si va pegada a una categoría: suelta, o en el nombre de un producto, no dice nada.
      const suya = antesDe(i - 1);
      if (suya?.entrada) acotadas.add(suya.entrada);
    }
  }
  const entradas = [...new Set(menciones.flatMap((m) => (m.entrada === null ? [] : [m.entrada])))];
  return {
    grupos: entradas.filter((e) => !excluidas.has(e)).map((entrada) => ({ entrada, acotado: acotadas.has(entrada) })),
    excluidas: [...excluidas],
    dudoso,
  };
}

/**
 * Las categorías de la llamada, ajustadas a lo que abarca la pregunta (A5-09):
 *
 *   - si el dueño nombró un grupo entero («cervezas») y el modelo mandó solo una parte, se agrega
 *     el resto. Una que nombró aparte la decide el modelo;
 *   - si lo acotó («solo», «nada más», una subcategoría), no se agrega nada, y se quita lo que el
 *     grupo suma en ventas y él no nombró: «cervezas nada más» es Cervezas, sin Cubetazos;
 *   - lo que excluyó («sin cubetazos») se quita;
 *   - si acotó y no se sabe qué, o no queda ninguna categoría, lanza `categoria_dudosa` con las
 *     dos lecturas: el servidor pregunta en lugar de consultar.
 */
function ajustarAlAlcance(
  pedidas: ReadonlySet<number>, pregunta: string, catalogo: readonly CategoriaCatalogo[], ventas?: boolean,
): Set<number> {
  const { grupos, excluidas, dudoso } = alcanceDe(pregunta);
  const idsDe = (lista: readonly CategoriaCatalogo[]) => new Set(lista.map((c) => c.categoria_id));
  const nombresDe = (ids: ReadonlySet<number>) => [...new Set(catalogo.filter((c) => ids.has(c.categoria_id)).map((c) => c.categoria))];
  const delGrupo = grupos.map(({ entrada, acotado }) => ({
    acotado, completo: idsDe(grupo(entrada, catalogo, ventas)), propio: idsDe(grupo(entrada, catalogo)),
  }));
  /** Lo que el dueño nombró con su propia palabra: no lo quita otro grupo ni un «sin». */
  const propias = new Set(delGrupo.flatMap((g) => [...g.propio]));
  type Grupo = (typeof delGrupo)[number];
  /**
   * ¿El modelo pidió algo de este grupo? Lo que el grupo suma en ventas no cuenta si el dueño lo
   * nombró aparte: en «¿más cervezas o cubetazos?», pedir Cubetazos no es pedir «cervezas».
   */
  const pedido = (g: Grupo) => [...g.completo].some((id) => pedidas.has(id) && (g.propio.has(id) || !propias.has(id)));
  // «sin cervezas» quita la categoría Cervezas, no lo que el grupo suma en ventas.
  const quitadas = new Set([...idsDe(excluidas.flatMap((e) => grupo(e, catalogo)))].filter((id) => !propias.has(id)));
  const aparte = new Set(delGrupo.filter((g) => !pedido(g)).flatMap((g) => [...g.completo]));

  const ids = new Set(pedidas);
  for (const g of delGrupo.filter(pedido)) {
    const suma = [...g.completo].filter((id) => !g.propio.has(id));
    if (dudoso && suma.length > 0) {
      throw new ErrorHerramienta("categoria_dudosa", { solo: nombresDe(g.propio), tambien: nombresDe(new Set(suma)) });
    }
    if (g.acotado) {
      for (const id of suma) if (!propias.has(id)) ids.delete(id);
    } else {
      for (const id of g.completo) if (!aparte.has(id)) ids.add(id);
    }
  }
  for (const id of quitadas) ids.delete(id);
  if (ids.size === 0) {
    const todas = new Set([...pedidas, ...quitadas]);
    throw new ErrorHerramienta("categoria_dudosa", { solo: nombresDe(new Set([...pedidas].filter((id) => !quitadas.has(id)))), tambien: nombresDe(todas) });
  }
  return ids;
}

/**
 * Lo que el diccionario del bar dice de unas palabras que no son categorías del catálogo:
 * «aguas» → Gaseosas. Con `ventas`, las de ventas («chelas» → Cervezas y Cubetazos). Solo
 * nombres que existen en el catálogo, sin repetidos.
 */
export function categoriasSugeridas(
  desconocidas: readonly string[], catalogo: readonly CategoriaCatalogo[], ventas = false,
): string[] {
  const sugeridas = new Set<string>();
  for (const palabra of desconocidas) {
    for (const c of buscarSinonimos(palabra, ["producto"])) {
      if (c.clase !== "producto") continue;
      for (const categoria of grupo(c.entrada, catalogo, ventas)) sugeridas.add(categoria.categoria);
    }
  }
  return [...sugeridas];
}

/**
 * Los ids y los nombres del catálogo de las categorías pedidas, ajustadas a lo que abarca
 * `pregunta` (`ajustarAlAlcance`). Una lista vacía cuenta como `null`. Si alguna no existe, lanza `categoria_desconocida` con `desconocidas` (como se
 * normalizaron), `validas` y, si el diccionario la reconoce, `sugeridas`. Si no queda claro qué
 * abarca la pregunta, lanza `categoria_dudosa`.
 */
export function resolverCategorias(
  valor: readonly string[] | null,
  catalogo: readonly CategoriaCatalogo[],
  opciones: { ventas?: boolean; maximo?: number; pregunta?: string } = {},
): { ids: number[]; nombres: string[] } | null {
  if (valor === null || valor.length === 0) return null;
  const maximo = opciones.maximo ?? MAX_CATEGORIAS;
  const pedidas = [...new Set(valor.map(normalizar))];
  if (pedidas.length > maximo) throw new ErrorHerramienta("demasiadas_categorias", { maximo });
  const ids = new Set<number>();
  const nombres = new Set<string>();
  const desconocidas: string[] = [];
  for (const pedida of pedidas) {
    const coinciden = delCatalogo(pedida, catalogo);
    if (coinciden.length === 0) desconocidas.push(pedida);
    for (const c of coinciden) {
      ids.add(c.categoria_id);
      nombres.add(c.categoria);
    }
  }
  if (desconocidas.length) {
    const sugeridas = categoriasSugeridas(desconocidas, catalogo, opciones.ventas);
    throw new ErrorHerramienta("categoria_desconocida", {
      desconocidas,
      validas: [...new Set(catalogo.map((c) => c.categoria))],
      ...(sugeridas.length ? { sugeridas } : {}),
    });
  }
  const ajustadas = ajustarAlAlcance(ids, opciones.pregunta ?? "", catalogo, opciones.ventas);
  // En el orden en que se pidieron y, después, las que completan el grupo.
  const orden = [...ids, ...ajustadas].filter((id, i, lista) => ajustadas.has(id) && lista.indexOf(id) === i);
  return { ids: orden, nombres: [...new Set(orden.flatMap((id) => catalogo.filter((c) => c.categoria_id === id).map((c) => c.categoria)))] };
}
