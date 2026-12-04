/**
 * Palabras que `buscar_productos` no encontró (004 R9, CA-9). En KV queda SOLO el término
 * normalizado, con cuántas preguntas lo trajeron y el último día: ni el resto del mensaje ni el
 * chat. El texto buscado lo escribe el modelo con palabras del dueño, así que lo que no parece
 * un nombre (una frase larga, un número de teléfono) no se guarda.
 */
import type { Env } from "../env";
import { codigoDeError, type Ejecucion } from "../modelo";
import { palabrasDe } from "../sinonimos";
import { momentoGuatemala } from "../topes";

export const PREFIJO_NO_ENCONTRADO = "no_encontrado:";
const TTL_S = 30 * 86_400;
/** Con cuántas preguntas entra a la propuesta. */
export const VECES_PARA_PROPONER = 2;
const MAX_PALABRAS = 3;
const MAX_TERMINO = 30;

interface Contador {
  veces: number;
  ultima: string;
}

/** Los términos que el modelo buscó y no dieron nada: ni un producto ni una frase del diccionario. */
export function terminosNoEncontrados(ejecuciones: readonly Ejecucion[]): string[] {
  const terminos = ejecuciones
    // La ronda 0 busca lo que dice el diccionario, no lo que escribió el dueño.
    .filter((e) => e.ronda > 0 && e.nombre === "buscar_productos" && codigoDeError(e.resultado) === undefined)
    .filter(({ resultado: r }) => Array.isArray(r.productos) && r.productos.length === 0 && r.sinonimos === undefined)
    .map(({ resultado: r }) => palabrasDe(String(r.texto_buscado ?? "")))
    .filter((p) => p.length <= MAX_PALABRAS && !p.some((x) => /[0-9]{4}/.test(x)))
    .map((p) => p.join(" "))
    .filter((t) => t.length <= MAX_TERMINO && /[a-z]{3}/.test(t));
  return [...new Set(terminos)];
}

/** Suma uno a cada término. Cada pregunta cuenta una vez por término, aunque el modelo lo busque dos veces. */
export async function anotarNoEncontrados(env: Env, terminos: readonly string[], ahora: Date): Promise<void> {
  const ultima = momentoGuatemala(ahora).dia;
  await Promise.all(terminos.map(async (termino) => {
    const clave = PREFIJO_NO_ENCONTRADO + termino;
    const previo = await env.ESTADO.get<Contador>(clave, "json");
    const contador: Contador = { veces: (previo?.veces ?? 0) + 1, ultima };
    // En los metadatos, para leerlos todos con un solo `list`.
    await env.ESTADO.put(clave, JSON.stringify(contador), { expirationTtl: TTL_S, metadata: contador });
  }));
}

/** Los términos que ya se repitieron lo suficiente. */
export async function terminosRepetidos(env: Env): Promise<string[]> {
  const { keys } = await env.ESTADO.list<Contador>({ prefix: PREFIJO_NO_ENCONTRADO });
  return keys.filter((k) => (k.metadata?.veces ?? 0) >= VECES_PARA_PROPONER).map((k) => k.name.slice(PREFIJO_NO_ENCONTRADO.length));
}

/** Ya están en una propuesta: si se vuelven a buscar, se cuentan desde cero. */
export async function olvidarTerminos(env: Env, terminos: readonly string[]): Promise<void> {
  await Promise.all(terminos.map((t) => env.ESTADO.delete(PREFIJO_NO_ENCONTRADO + t)));
}
