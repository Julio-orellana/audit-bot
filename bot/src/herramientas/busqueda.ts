/**
 * Qué cuenta como coincidencia directa en `buscar_productos` y cómo usa el diccionario
 * de sinónimos cuando no hay ninguna. Aquí no se consulta: la herramienta busca en la
 * base y el banco en su catálogo sintético, y los dos usan estas funciones. El banco la
 * carga con Node: rutas con `.ts`.
 */
import { normalizar, sinPlural } from "../normalizar.ts";
import { buscarProductoOCategoria } from "../sinonimos.ts";

/** Como `buscar_productos.sql` (CONTRATO §3.13): hasta 10 productos. */
export const MAX_PRODUCTOS = 10;
/** Búsquedas adicionales como máximo, por muchos sinónimos que traiga el texto. */
export const MAX_BUSQUEDAS_SINONIMO = 6;

/** El texto tal como se busca (§4.4): normalizado (§1.3) y sin la «s» final. */
export function textoDeBusqueda(texto: string): string {
  return sinPlural(normalizar(texto));
}

/**
 * Una coincidencia es directa si cada palabra buscada empieza alguna palabra del nombre.
 * `buscar_productos.sql` también encuentra letras a media palabra («chela» dentro de
 * «michelada»): eso solo no cuenta, o «chelas» nunca llegaría a ser Cervezas.
 */
export function esCoincidenciaDirecta(buscado: string, nombre: string): boolean {
  const conInicios = ` ${normalizar(nombre)}`;
  return buscado.split(" ").every((palabra) => conInicios.includes(` ${palabra}`));
}

/**
 * Las filas que son coincidencia directa, en el mismo orden. Si hay alguna, son lo único
 * que devuelve `buscar_productos` (§4.6): lo que la base encontró a media palabra («ron»
 * en «corona») es ruido. Si no hay ninguna, sale vacía.
 */
export function soloDirectas<T>(buscado: string, filas: readonly T[], nombre: (fila: T) => string): T[] {
  return filas.filter((fila) => esCoincidenciaDirecta(buscado, nombre(fila)));
}

/**
 * ¿Una fila de `buscar_productos` es el producto que se nombró? `exacto` si su nombre
 * entero es lo buscado —el texto o el destino de un sinónimo—, sin tildes, mayúsculas ni la
 * «s» final: «coronas» → corona. `parcial` si solo lo contiene («Michelada gallo» al buscar
 * «gallo») o se encontró a media palabra: es otro producto o una presentación de otro.
 */
export function nombreCoincide(nombre: string, buscados: readonly string[]): "exacto" | "parcial" {
  return buscados.includes(textoDeBusqueda(nombre)) ? "exacto" : "parcial";
}

export interface SinonimoUsado {
  /** La frase del diccionario que se reconoció en el texto. */
  frase: string;
  /** Lo que se buscó en lugar del texto original. */
  busquedas: string[];
  /** Si la frase es una categoría: sus nombres en el catálogo. No se buscan por nombre. */
  categorias?: string[];
  /** Las categorías que se usan si la pregunta es de ventas. */
  categorias_ventas?: string[];
  /** Son productos distintos: se dan por separado o se pregunta cuál; no se suman. */
  ambiguo?: true;
}

/**
 * Los sinónimos que aplican a `texto`, ya que buscar `buscado` no dio nada directo.
 * No repite búsquedas y omite el sinónimo que no aporta ninguna ni nombra categorías.
 */
export function sinonimosPara(texto: string, buscado: string): SinonimoUsado[] {
  const vistas = new Set([buscado]);
  let quedan = MAX_BUSQUEDAS_SINONIMO;
  const usados: SinonimoUsado[] = [];
  for (const { frase, entrada } of buscarProductoOCategoria(texto)) {
    const busquedas: string[] = [];
    for (const destino of (entrada.productos ?? []).map(textoDeBusqueda)) {
      if (quedan === 0 || vistas.has(destino)) continue;
      vistas.add(destino);
      busquedas.push(destino);
      quedan--;
    }
    if (busquedas.length === 0 && !entrada.categorias) continue;
    usados.push({
      frase,
      busquedas,
      ...(entrada.categorias ? { categorias: [...entrada.categorias] } : {}),
      ...(entrada.categoriasVentas ? { categorias_ventas: [...entrada.categoriasVentas] } : {}),
      ...(entrada.ambiguo ? { ambiguo: true as const } : {}),
    });
  }
  return usados;
}

/**
 * Junta los resultados de varias búsquedas por turnos (el primero de cada una, luego el
 * segundo…), sin repetidos y hasta `MAX_PRODUCTOS`: así una búsqueda con muchas filas no
 * deja fuera a las demás.
 */
export function intercalar<T>(listas: readonly (readonly T[])[], id: (fila: T) => unknown): T[] {
  const vistos = new Set<unknown>();
  const juntas: T[] = [];
  const largo = Math.max(0, ...listas.map((lista) => lista.length));
  for (let i = 0; i < largo; i++) {
    for (const lista of listas) {
      if (juntas.length === MAX_PRODUCTOS) return juntas;
      const fila = lista[i];
      if (fila === undefined || vistos.has(id(fila))) continue;
      vistos.add(id(fila));
      juntas.push(fila);
    }
  }
  return juntas;
}
