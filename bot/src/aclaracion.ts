/**
 * Aclaraciones estructuradas (decisión de Julio sobre el PR #12, plan §6).
 *
 * Cuando el modelo le pregunta al dueño «¿cuántos se vendieron o cuántos quedan?», agrega
 * al final de su mensaje un bloque `<opciones>` con la llamada exacta de cada opción:
 *
 *   <opciones>[{"herramienta":"ventas","parametros":{…}},{"herramienta":"existencias","parametros":{…}}]</opciones>
 *
 * El servidor quita el bloque del texto (el dueño nunca lo ve), lo valida y guarda las
 * opciones en KV, `aclaracion:<hash del chat>`, 10 minutos. Si el siguiente mensaje del
 * chat es corto y nombra una sola opción con las palabras clave de abajo, el servidor
 * ejecuta esa llamada sin pasarle el texto al modelo.
 *
 * En KV queda SOLO la herramienta y sus parámetros: ids, valores enumerados, números y
 * nombres de categoría tal como están en el catálogo. Nunca el texto del dueño ni el de
 * la respuesta. Las palabras clave no se guardan: están aquí, fijas.
 */
import type { Env } from "./env";
import { HERRAMIENTAS, type Contexto } from "./herramientas";
import { errorDeEsquema, idsDeCategorias, type Definicion } from "./herramientas/comun";
import { normalizar } from "./normalizar";

export const TTL_ACLARACION_S = 10 * 60;
/** Un mensaje más largo que esto no es la respuesta a una aclaración: va como pregunta nueva. */
export const MAX_PALABRAS = 4;
/** Opciones de una aclaración: dos (vendido o lo que queda). */
export const MAX_OPCIONES = 2;
/** Tope del valor guardado; dos llamadas completas ocupan unos 500 caracteres. */
const MAX_CARACTERES = 4000;

export const claveAclaracion = (chat: string) => `aclaracion:${chat}`;

/**
 * Las herramientas que pueden ser una opción y las palabras con que el dueño las nombra.
 * Una palabra del mensaje coincide si EMPIEZA con una de estas («vend» cubre «vendidos»,
 * «vendieron» y «vendió»). Van sin tildes y en minúsculas, como se compara.
 */
export const PALABRAS_CLAVE = {
  ventas: ["vend", "venta", "salier", "salio"],
  existencias: ["qued", "hay", "bodega", "existencia", "inventario"],
} as const satisfies Record<string, readonly string[]>;

/** Con estas frases se piden las dos opciones. */
export const FRASES_DE_TODAS = ["los dos", "las dos", "ambos", "ambas"] as const;

/**
 * Palabras que pueden acompañar a una palabra clave sin cambiar lo que se pide («los que
 * quedan», «cuántos se vendieron»). Cualquier otra palabra («ayer», «corona», «no») dice
 * algo más que la opción: el mensaje va entonces como pregunta nueva, con el modelo.
 */
const RELLENO: ReadonlySet<string> = new Set([
  "y", "e", "a", "en", "de", "del", "el", "la", "lo", "los", "las", "que", "se", "me", "nos", "le",
  "cuantos", "cuantas", "cuanto", "cuanta", "cual", "cuales", "si", "pues", "por", "favor", "porfa",
  "solo", "ya", "son", "cosas", "quiero", "ver", "dime", "digame",
]);

export type HerramientaOpcion = keyof typeof PALABRAS_CLAVE;

/** Una opción: la llamada que se ejecuta si el dueño la elige. */
export interface Opcion {
  herramienta: HerramientaOpcion;
  parametros: Record<string, unknown>;
}

interface Guardado {
  /** Cuándo se guardó, en milisegundos. KV puede tardar en vencer una clave: la edad se comprueba al leer. */
  en: number;
  opciones: Opcion[];
}

const esOpcion = (nombre: unknown): nombre is HerramientaOpcion =>
  typeof nombre === "string" && Object.hasOwn(PALABRAS_CLAVE, nombre);

const definicionDe = (herramienta: HerramientaOpcion): Definicion => HERRAMIENTAS.find((h) => h.name === herramienta)!;

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === "object" && valor !== null && !Array.isArray(valor);

// ------------------------------------------------------------------ el bloque del modelo

const BLOQUE = /<opciones>([\s\S]*?)<\/opciones>/i;
/** También un bloque sin cerrar: lo que venga después de `<opciones>` nunca se le envía al dueño. */
const BLOQUES = /<opciones>[\s\S]*?(?:<\/opciones>|$)/gi;
const CERCAS = /^```(?:json)?\s*|\s*```$/g;

export interface TextoConOpciones {
  /** El texto del modelo sin el bloque: lo que se le envía al dueño. */
  texto: string;
  /** El JSON del bloque, sin leer todavía; `null` si el modelo no puso ninguno. */
  bloque: string | null;
}

/** Separa el bloque `<opciones>` del texto que va al dueño. */
export function separarOpciones(textoDelModelo: string): TextoConOpciones {
  const bloque = BLOQUE.exec(textoDelModelo)?.[1]?.trim().replace(CERCAS, "") ?? null;
  const hayBloque = /<opciones>/i.test(textoDelModelo);
  return { texto: textoDelModelo.replace(BLOQUES, "").trim(), bloque: hayBloque ? bloque ?? "" : null };
}

/**
 * Lee el bloque y comprueba su forma, sin tocar la base: una lista de exactamente dos
 * opciones, cada una `{ herramienta, parametros }` y nada más, de herramientas distintas
 * que tengan palabras clave, y con `parametros` válidos contra el esquema estricto de esa
 * herramienta (todas las propiedades, ninguna de más). `null` si algo no cumple.
 */
export function leerOpciones(bloque: string): Opcion[] | null {
  let json: unknown;
  try {
    json = JSON.parse(bloque);
  } catch {
    return null;
  }
  if (!Array.isArray(json) || json.length !== MAX_OPCIONES) return null;
  const opciones: Opcion[] = [];
  for (const elemento of json) {
    if (!esObjeto(elemento) || Object.keys(elemento).length !== 2) return null;
    const { herramienta, parametros } = elemento;
    if (!esOpcion(herramienta) || !esObjeto(parametros)) return null;
    if (opciones.some((o) => o.herramienta === herramienta)) return null;
    if (errorDeEsquema(definicionDe(herramienta).parameters, parametros) !== null) return null;
    opciones.push({ herramienta, parametros });
  }
  return opciones;
}

/**
 * Deja en cada opción solo lo que se puede guardar: los nombres de categoría se cambian
 * por los del catálogo (`categorias.sql`). Si una categoría no existe, la aclaración no se
 * guarda: así en KV nunca queda un texto que no sea del catálogo. `null` si no se puede.
 */
export async function opcionesParaGuardar(opciones: readonly Opcion[], contexto: Contexto): Promise<Opcion[] | null> {
  const limpias: Opcion[] = [];
  for (const { herramienta, parametros } of opciones) {
    const pedidas = parametros.categorias;
    if (pedidas === null || (Array.isArray(pedidas) && pedidas.length === 0)) {
      limpias.push({ herramienta, parametros: { ...parametros, categorias: null } });
      continue;
    }
    try {
      const catalogo = await idsDeCategorias(pedidas as string[], contexto);
      limpias.push({ herramienta, parametros: { ...parametros, categorias: catalogo?.nombres ?? null } });
    } catch {
      return null;
    }
  }
  return limpias;
}

// ------------------------------------------------------------------ KV

export async function guardarAclaracion(env: Env, chat: string, opciones: readonly Opcion[], ahora: Date): Promise<boolean> {
  const valor = JSON.stringify({ en: ahora.getTime(), opciones: [...opciones] } satisfies Guardado);
  if (valor.length > MAX_CARACTERES) return false;
  await env.ESTADO.put(claveAclaracion(chat), valor, { expirationTtl: TTL_ACLARACION_S });
  return true;
}

/**
 * La aclaración pendiente del chat, si tiene menos de 10 minutos. Leerla la gasta: solo
 * vale para el siguiente mensaje, coincida o no, así que se borra aquí mismo. Algo mal
 * guardado cuenta como nada (lo guardado se vuelve a validar entero).
 */
export async function tomarAclaracion(env: Env, chat: string, ahora: Date): Promise<Opcion[] | null> {
  const clave = claveAclaracion(chat);
  const crudo = await env.ESTADO.get(clave);
  if (crudo === null) return null;
  await env.ESTADO.delete(clave);
  try {
    const guardado = JSON.parse(crudo) as Partial<Guardado>;
    const edad = ahora.getTime() - Number(guardado.en);
    if (!(edad >= 0 && edad < TTL_ACLARACION_S * 1000)) return null;
    return leerOpciones(JSON.stringify(guardado.opciones));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ la respuesta del dueño

/** Las palabras de un mensaje: sin tildes, en minúsculas y sin signos. */
function palabrasDe(texto: string): string[] {
  return normalizar(texto).split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Qué opciones eligió el dueño con su mensaje, o `null` si el mensaje no es la respuesta
 * a la aclaración (y entonces va como pregunta nueva):
 *
 *   - tiene como mucho 4 palabras;
 *   - sus palabras clave son de UNA sola opción («vendidos», «los que quedan»), o es una
 *     de las frases que piden las dos («los dos», «ambos»);
 *   - y no dice nada más: fuera de las palabras clave solo lleva palabras de relleno.
 */
export function opcionesElegidas(mensaje: string, opciones: readonly Opcion[]): Opcion[] | null {
  const palabras = palabrasDe(mensaje);
  if (palabras.length === 0 || palabras.length > MAX_PALABRAS) return null;

  const junto = ` ${palabras.join(" ")} `;
  const frase = FRASES_DE_TODAS.find((f) => junto.includes(` ${f} `));
  const resto = frase ? palabrasDe(junto.replace(` ${frase} `, " ")) : palabras;

  const nombradas = new Set<HerramientaOpcion>();
  for (const palabra of resto) {
    const herramienta = (Object.keys(PALABRAS_CLAVE) as HerramientaOpcion[])
      .find((h) => PALABRAS_CLAVE[h].some((clave) => palabra.startsWith(clave)));
    if (herramienta) nombradas.add(herramienta);
    else if (!RELLENO.has(palabra)) return null;
  }

  if (frase) return nombradas.size === 0 && opciones.length === MAX_OPCIONES ? [...opciones] : null;
  if (nombradas.size !== 1) return null;
  const elegida = opciones.find((o) => nombradas.has(o.herramienta));
  return elegida ? [elegida] : null;
}
