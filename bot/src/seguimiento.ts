/**
 * Seguimiento (003-T12, spec §3, plan §6, CA-15): «¿y la semana pasada?» reutiliza la
 * última consulta del mismo chat si fue hace menos de 15 minutos.
 *
 * En KV, `ultima:<hash del chat>` guarda SOLO la función y los parámetros de esa
 * consulta. Nunca la pregunta, la respuesta ni los resultados. Los parámetros los
 * eligió el modelo dentro de un esquema estricto: ids, nombres de categoría del
 * catálogo y el período. El único texto libre es el de `buscar_productos`, y de ese se
 * guarda lo que normalizó el servidor (`texto_buscado`), solo si encontró productos:
 * así queda un nombre del catálogo, no una frase del dueño.
 */
import type { Env } from "./env";
import { codigoDeError, type Ejecucion } from "./modelo";
import type { ConsultaAnterior } from "./textos";

export const TTL_ULTIMA_S = 15 * 60;
/** Consultas que se recuerdan: las de la última ronda con datos (pueden ir varias en paralelo). */
export const MAX_CONSULTAS = 4;
/** Tope del valor guardado; una consulta normal ocupa unos 200 caracteres. */
const MAX_CARACTERES = 4000;

export const claveUltima = (chat: string) => `ultima:${chat}`;

interface Guardado {
  /** Cuándo se guardó, en milisegundos. KV puede tardar en vencer una clave: la edad se comprueba al leer. */
  en: number;
  consultas: ConsultaAnterior[];
}

const FUNCION = /^[a-z_]{1,40}$/;

/**
 * De todo lo que se ejecutó en una pregunta, lo que vale la pena recordar: las
 * consultas con datos de la última ronda que las tuvo. `buscar_productos` solo se
 * recuerda si fue lo único (una pregunta de precio).
 */
export function consultasParaRecordar(ejecuciones: readonly Ejecucion[]): ConsultaAnterior[] {
  const buenas = ejecuciones.filter((e) => codigoDeError(e.resultado) === undefined && FUNCION.test(e.nombre));
  const conDatos = buenas.filter((e) => e.nombre !== "buscar_productos");
  if (conDatos.length > 0) {
    const ultimaRonda = Math.max(...conDatos.map((e) => e.ronda));
    return conDatos
      .filter((e) => e.ronda === ultimaRonda)
      .slice(0, MAX_CONSULTAS)
      .map((e) => ({ funcion: e.nombre, parametros: e.argumentos }));
  }
  const consultas: ConsultaAnterior[] = [];
  for (const e of buenas) {
    const { texto_buscado, productos } = e.resultado;
    if (typeof texto_buscado === "string" && Array.isArray(productos) && productos.length > 0) {
      consultas.push({ funcion: e.nombre, parametros: { texto: texto_buscado } });
    }
  }
  return consultas.slice(-MAX_CONSULTAS);
}

/**
 * Guarda la última consulta del chat. Si en la pregunta no se consultó nada (un
 * saludo, una aclaración), no toca lo guardado: la consulta anterior sigue valiendo
 * hasta que venza.
 */
export async function guardarUltima(env: Env, chat: string, ejecuciones: readonly Ejecucion[], ahora: Date): Promise<void> {
  const consultas = consultasParaRecordar(ejecuciones);
  if (consultas.length === 0) return;
  const valor = JSON.stringify({ en: ahora.getTime(), consultas } satisfies Guardado);
  if (valor.length > MAX_CARACTERES) return;
  await env.ESTADO.put(claveUltima(chat), valor, { expirationTtl: TTL_ULTIMA_S });
}

/** La última consulta del chat, si tiene menos de 15 minutos. Algo mal guardado cuenta como nada. */
export async function leerUltima(env: Env, chat: string, ahora: Date): Promise<ConsultaAnterior[]> {
  const crudo = await env.ESTADO.get(claveUltima(chat));
  if (crudo === null) return [];
  try {
    const guardado = JSON.parse(crudo) as Partial<Guardado>;
    const edad = ahora.getTime() - Number(guardado.en);
    if (!(edad >= 0 && edad < TTL_ULTIMA_S * 1000) || !Array.isArray(guardado.consultas)) return [];
    return guardado.consultas
      .filter((c) => typeof c === "object" && c !== null && typeof c.funcion === "string" && FUNCION.test(c.funcion))
      .slice(0, MAX_CONSULTAS)
      .map((c) => ({ funcion: c.funcion, parametros: c.parametros ?? {} }));
  } catch {
    return [];
  }
}
