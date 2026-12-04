/**
 * Seguimiento (003-T12, spec §3, plan §6, CA-15): «¿y la semana pasada?» reutiliza la
 * última consulta del mismo chat si fue hace menos de 15 minutos.
 *
 * En KV, `ultima:<hash del chat>` guarda SOLO la función y sus parámetros EFECTIVOS
 * (auditoría A2-03): los que el servidor validó y usó. Son ids de producto, el período
 * (números y valores enumerados), `orden`, `limite` y nombres de categoría TAL COMO ESTÁN
 * EN EL CATÁLOGO (salen del resultado, no de lo que mandó el modelo). Un parámetro que el
 * servidor ignoró no se guarda. De `buscar_productos` se guardan los ids de los productos
 * que encontró, nunca el texto buscado. Así en KV no queda texto de la conversación: ni la
 * pregunta, ni la respuesta, ni los resultados, ni palabras que el modelo haya copiado.
 *
 * Al leer se vuelve a validar todo con las mismas reglas; lo que no cumple —o lo que se
 * guardó con el formato anterior a la corrección— cuenta como nada.
 */
import type { Env } from "./env";
import { parametrosEfectivos, sonParametrosEfectivos } from "./herramientas";
import { codigoDeError, type Ejecucion } from "./modelo";
import type { ConsultaAnterior } from "./textos";

export const TTL_ULTIMA_S = 15 * 60;
/** Consultas que se recuerdan: las de la última ronda con datos (pueden ir varias en paralelo). */
export const MAX_CONSULTAS = 4;
/** Tope del valor guardado; una consulta normal ocupa unos 200 caracteres. */
const MAX_CARACTERES = 4000;

export const claveUltima = (chat: string) => `ultima:${chat}`;

/** Versión del formato guardado. Lo de una versión anterior se descarta al leer. */
const VERSION = 2;

interface Guardado {
  v: typeof VERSION;
  /** Cuándo se guardó, en milisegundos. KV puede tardar en vencer una clave: la edad se comprueba al leer. */
  en: number;
  consultas: ConsultaAnterior[];
}

/**
 * De todo lo que se ejecutó en una pregunta, lo que vale la pena recordar: las
 * consultas con datos de la última ronda que las tuvo, con sus parámetros efectivos.
 * `buscar_productos` solo se recuerda si fue lo único (una pregunta de precio).
 */
export function consultasParaRecordar(ejecuciones: readonly Ejecucion[]): ConsultaAnterior[] {
  const buenas = ejecuciones.filter((e) => codigoDeError(e.resultado) === undefined);
  const recordar = (lista: readonly Ejecucion[]) => lista.flatMap((e) => {
    const parametros = parametrosEfectivos(e.nombre, e.argumentos, e.resultado);
    return parametros === null ? [] : [{ funcion: e.nombre, parametros }];
  });
  const conDatos = buenas.filter((e) => e.nombre !== "buscar_productos");
  if (conDatos.length > 0) {
    const ultimaRonda = Math.max(...conDatos.map((e) => e.ronda));
    return recordar(conDatos.filter((e) => e.ronda === ultimaRonda)).slice(0, MAX_CONSULTAS);
  }
  return recordar(buenas).slice(-MAX_CONSULTAS);
}

/**
 * Guarda la última consulta del chat. Si en la pregunta no se consultó nada (un
 * saludo, una aclaración), no toca lo guardado: la consulta anterior sigue valiendo
 * hasta que venza.
 */
export async function guardarUltima(env: Env, chat: string, ejecuciones: readonly Ejecucion[], ahora: Date): Promise<void> {
  const consultas = consultasParaRecordar(ejecuciones);
  if (consultas.length === 0) return;
  const valor = JSON.stringify({ v: VERSION, en: ahora.getTime(), consultas } satisfies Guardado);
  if (valor.length > MAX_CARACTERES) return;
  await env.ESTADO.put(claveUltima(chat), valor, { expirationTtl: TTL_ULTIMA_S });
}

/**
 * Deja un PDF pendiente al que ya se le preguntó una vez lo que le falta (005 R8 y R10). Quien
 * llama espera a que termine antes de preguntar: sin esto guardado, la pregunta se repetiría.
 */
export async function dejarPdfPendiente(env: Env, chat: string, parametros: unknown, ahora: Date): Promise<void> {
  const consultas = [{ funcion: "pedir_pdf", parametros, insistido: true as const }];
  await env.ESTADO.put(claveUltima(chat), JSON.stringify({ v: VERSION, en: ahora.getTime(), consultas } satisfies Guardado), { expirationTtl: TTL_ULTIMA_S });
}

/** La última consulta del chat, si tiene menos de 15 minutos. Algo mal guardado cuenta como nada. */
export const leerUltima = async (env: Env, chat: string, ahora: Date) => (await leerUltimaConHora(env, chat, ahora)).consultas;

/** Lo mismo, y cuándo se hizo. */
export async function leerUltimaConHora(env: Env, chat: string, ahora: Date): Promise<{ en: Date; consultas: ConsultaAnterior[] }> {
  const crudo = await env.ESTADO.get(claveUltima(chat));
  const nada = { en: ahora, consultas: [] };
  if (crudo === null) return nada;
  try {
    const guardado = JSON.parse(crudo) as Partial<Guardado>;
    const edad = ahora.getTime() - Number(guardado.en);
    if (guardado.v !== VERSION) return nada;
    if (!(edad >= 0 && edad < TTL_ULTIMA_S * 1000) || !Array.isArray(guardado.consultas)) return nada;
    const consultas = guardado.consultas
      .filter((c) => typeof c === "object" && c !== null && typeof c.funcion === "string"
        && sonParametrosEfectivos(c.funcion, c.parametros))
      .slice(0, MAX_CONSULTAS)
      .map((c) => ({ funcion: c.funcion, parametros: c.parametros, ...(c.insistido === true && { insistido: true as const }) }));
    return { en: new Date(Number(guardado.en)), consultas };
  } catch {
    return nada;
  }
}
