/**
 * Las reglas fijas de los apodos (004 R5), sin modelo: un apodo genérico o repetido nunca
 * llega como recomendado (CA-4). Funciones puras: `aprobar.ts` las vuelve a correr, porque
 * entre la propuesta y la aprobación el catálogo pudo cambiar.
 */
import banco from "../../banco/preguntas.json";
import { esCoincidenciaDirecta, textoDeBusqueda } from "../herramientas/busqueda";
import { sinPlural } from "../normalizar";
import { palabrasDe, SINONIMOS_INTENCIONES, SINONIMOS_PERIODOS, SINONIMOS_PRODUCTOS } from "../sinonimos";

/** Un producto del catálogo vivo, con lo que hace falta para proponer y validar. */
export interface Producto {
  id: number;
  nombre: string;
  categoria: string;
  activo: boolean;
  /** El nombre de su producto base, si descuenta de otro. */
  base: string | null;
  factor: number;
}

/** Los apodos ya aprobados y el id de su producto (KV `sinonimos:aprobados`, plan §2). */
export type Aprobados = Readonly<Record<string, number>>;

export type Motivo = "corto" | "largo" | "generico" | "diccionario" | "categoria" | "producto" | "compuesto";

export const MIN_LETRAS = 3;
export const MAX_APODO = 40;

/** Las palabras de un apodo como las compara el diccionario: sin tildes, signos ni la «s» final. */
export const clave = (texto: string) => palabrasDe(texto).map(sinPlural).join(" ");

/** Palabras que no distinguen un producto de otro: un apodo hecho solo de ellas no vale. */
export const GENERICAS: ReadonlySet<string> = new Set([
  "litro", "grande", "pequeño", "oferta", "agua", "light", "unidad", "botella", "caja",
  "mediano", "chico", "chica", "medio", "media", "doble", "lata", "vaso", "copa", "jarra", "paquete", "combo", "promo",
  "promoción", "onza", "oz", "ml", "mililitro", "personal", "normal", "especial", "extra", "nuevo", "nueva", "producto",
  "bebida", "comida", "fría", "frío", "helada", "helado", "negra", "negro", "rubia", "clara", "oscura", "roja", "blanca",
  // No nombran nada por sí solas: «la grande» y «de litro» siguen siendo genéricos.
  "el", "la", "los", "las", "un", "una", "de", "del", "con", "sin", "y", "en", "para",
].map(clave));

const esGenerica = (palabra: string) => GENERICAS.has(palabra) || /^[0-9]+$/.test(palabra);

const DICCIONARIO: ReadonlySet<string> = new Set(
  [...SINONIMOS_PRODUCTOS, ...SINONIMOS_INTENCIONES, ...SINONIMOS_PERIODOS].flatMap((e) => e.frases.map(clave)),
);

/** Las frases con que el diccionario nombra un producto, una categoría o un grupo de categorías («cerveza» es Cervezas y Cubetazos). */
const NOMBRES_DEL_DICCIONARIO: ReadonlySet<string> = new Set(SINONIMOS_PRODUCTOS.flatMap((e) => e.frases.map(clave)));

/**
 * ¿El apodo es una lista de nombres? Sus palabras se reparten enteras en dos o más nombres de
 * `nombres` (ya como `clave`), con o sin palabras de enlace entre ellos («gallo michelada»,
 * «ron y cola»). Un apodo así se confunde con una pregunta por varias cosas (A5-14).
 */
function juntaNombres(apodo: string, nombres: ReadonlySet<string>): boolean {
  const palabras = clave(apodo).split(" ").filter(Boolean);
  const largos = [...new Set([...nombres].map((n) => n.split(" ").length))];
  /** Desde la palabra `i`, cuántos nombres como mucho caben hasta el final; -1 si no se puede repartir. */
  const memoria = new Map<number, number>();
  const desde = (i: number): number => {
    if (i === palabras.length) return 0;
    const sabido = memoria.get(i);
    if (sabido !== undefined) return sabido;
    let mejor = -1;
    for (const largo of largos) {
      if (i + largo > palabras.length || !nombres.has(palabras.slice(i, i + largo).join(" "))) continue;
      const resto = desde(i + largo);
      if (resto >= 0) mejor = Math.max(mejor, resto + 1);
    }
    if (esGenerica(palabras[i]!)) mejor = Math.max(mejor, desde(i + 1));
    memoria.set(i, mejor);
    return mejor;
  };
  return desde(0) >= 2;
}

/** ¿El diccionario del repositorio ya tiene esta frase? Entonces gana sobre un apodo aprobado. */
export const estaEnElDiccionario = (apodo: string) => DICCIONARIO.has(clave(apodo));

/** El apodo como se guarda: en minúsculas, sin tildes ni signos. */
export const normalizarApodo = (texto: string) => palabrasDe(texto).join(" ");

/**
 * Por qué no vale un apodo, o `null` si pasa las reglas. `producto` es el que lo recibiría;
 * con `null` (una palabra que el bot no encontró) se compara con todo el catálogo.
 */
export function motivoDeRechazo(
  apodo: string, producto: Producto | null, catalogo: readonly Producto[], aprobados: Aprobados,
): Motivo | null {
  const buscado = clave(apodo);
  // Una palabra genérica no vuelve propio el nombre de otro: "marinero grande" se mira también como "marinero".
  const nucleo = palabrasDe(apodo).filter((p) => !esGenerica(sinPlural(p))).join(" ");
  const formas = [apodo, nucleo];
  if (buscado.replace(/[^a-z]/g, "").length < MIN_LETRAS) return "corto";
  if (apodo.length > MAX_APODO) return "largo";
  if (nucleo === "") return "generico";
  const ocupadas = new Set(Object.keys(aprobados).map(clave));
  if (formas.some((f) => DICCIONARIO.has(clave(f)) || ocupadas.has(clave(f)))) return "diccionario";
  if (catalogo.some((p) => formas.some((f) => clave(p.categoria) === clave(f)))) return "categoria";
  // `buscar_productos` mira primero los nombres: si el apodo ya encuentra otro producto, llevaría a ese.
  const choca = (p: Producto) => (p.id === producto?.id
    ? clave(p.nombre) === buscado
    : formas.some((f) => clave(p.nombre) === clave(f) || esCoincidenciaDirecta(textoDeBusqueda(f), p.nombre)));
  if (catalogo.some(choca)) return "producto";
  // Varios nombres juntos: de otros productos, de categorías, del diccionario (también sus grupos) o apodos ya aprobados.
  const nombres = new Set([
    ...catalogo.filter((p) => p.id !== producto?.id).map((p) => clave(p.nombre)), ...catalogo.map((p) => clave(p.categoria)),
    ...NOMBRES_DEL_DICCIONARIO, ...ocupadas,
  ]);
  nombres.delete("");
  return juntaNombres(apodo, nombres) ? "compuesto" : null;
}

/** Los signos que separan las cosas de una lista: lo que está a un lado y al otro no forma una misma frase. */
const SEPARADORES = /[,;\n\r¿?¡!()]+/;

/** Los trozos de un texto entre esos signos, cada uno como lo compara el diccionario (`clave`). */
export const trozosDe = (texto: string) => texto.split(SEPARADORES).map(clave).filter((t) => t !== "");

/**
 * ¿El texto dice el apodo, palabra por palabra, como lo reconocería el diccionario? Las palabras
 * tienen que ir seguidas y en el mismo trozo de la lista (A5-14): «Gallo, Michelada» nombra dos
 * cosas y no dice «gallo michelada». La «y» es una palabra más, así que «Gallo y Michelada» tampoco.
 */
export function diceElApodo(texto: string, apodo: string): boolean {
  const buscado = ` ${clave(apodo)} `;
  return trozosDe(texto).some((trozo) => ` ${trozo} `.includes(buscado));
}

/**
 * ¿Alguna pregunta del banco dice el apodo? Un apodo solo cambia las preguntas en las que
 * aparece: si no está en ninguna, el banco contesta igual que antes y no hace falta correrlo.
 */
export const estaEnElBanco = (apodo: string) => banco.casos.some((c) => diceElApodo(c.texto, apodo));
