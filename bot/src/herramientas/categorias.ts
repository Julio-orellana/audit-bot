/**
 * Nombres de categoría → las del catálogo (CONTRATO §4.4). `categorias` es texto libre
 * en el esquema: el servidor lo normaliza (mayúsculas, tildes y la «s» final) y, si una no
 * existe, contesta con un error que trae las válidas —leídas del catálogo, nunca escritas en
 * el código— y, si el diccionario del bar reconoce la palabra («aguas» → Gaseosas), las que
 * le corresponden. Así el modelo puede corregir la llamada en la ronda siguiente.
 *
 * Sin la base: la usan `idsDeCategorias` (con `categorias.sql`) y el banco (con su catálogo
 * sintético). El banco la carga con Node: rutas con `.ts`.
 */
import { normalizar, sinPlural } from "../normalizar.ts";
import { buscarProductoOCategoria, type EntradaProducto } from "../sinonimos.ts";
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

/**
 * Las categorías que le faltan a la llamada: si el dueño nombró un grupo («cervezas») y el
 * modelo mandó solo una parte, el resto. Una que el dueño nombró aparte («cervezas, sin los
 * cubetazos») la decide el modelo.
 */
function faltanDelGrupo(
  pedidas: ReadonlySet<number>, pregunta: string, catalogo: readonly CategoriaCatalogo[], ventas?: boolean,
): CategoriaCatalogo[] {
  const grupos = buscarProductoOCategoria(pregunta).map(({ entrada }) => grupo(entrada, catalogo, ventas));
  const pedido = (g: readonly CategoriaCatalogo[]) => g.some((c) => pedidas.has(c.categoria_id));
  const aparte = new Set(grupos.filter((g) => !pedido(g)).flat());
  return grupos.filter(pedido).flat().filter((c) => !pedidas.has(c.categoria_id) && !aparte.has(c));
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
    for (const { entrada } of buscarProductoOCategoria(palabra)) {
      for (const c of grupo(entrada, catalogo, ventas)) sugeridas.add(c.categoria);
    }
  }
  return [...sugeridas];
}

/**
 * Los ids y los nombres del catálogo de las categorías pedidas, con las que falten del grupo
 * que nombró el dueño en `pregunta`. Una lista vacía cuenta como `null`. Si alguna no existe, lanza `categoria_desconocida` con `desconocidas` (como se
 * normalizaron), `validas` y, si el diccionario la reconoce, `sugeridas`.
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
  for (const c of faltanDelGrupo(ids, opciones.pregunta ?? "", catalogo, opciones.ventas)) {
    ids.add(c.categoria_id);
    nombres.add(c.categoria);
  }
  return { ids: [...ids], nombres: [...nombres] };
}
