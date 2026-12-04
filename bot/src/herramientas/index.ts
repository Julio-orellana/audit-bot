/**
 * Las herramientas del modelo y su ejecución (CONTRATO §4.4): las 6 que consultan (§4.3) y
 * `pedir_pdf` (005), que no da cifras.
 *
 * `pregunta.ts` le entrega al modelo las de `herramientasPara` y ejecuta con `ejecutarHerramienta`
 * cada llamada que pide (003-T9 a T12), y también la opción que el dueño elige en una
 * aclaración (`aclaracion.ts`). El banco (`banco/correr.ts`) usa las mismas definiciones.
 */
import * as buscar_productos from "./buscar_productos";
import {
  aResultadoError, conAjustes, crearContexto, errorDeEsquema, ErrorHerramienta,
  type Ajuste, type Contexto, type Definicion, type Esquema, type ResultadoError,
} from "./comun";
import * as existencias from "./existencias";
import * as pedir_pdf from "./pedir_pdf";
import * as pendientes_revision from "./pendientes_revision";
import * as perdidas from "./perdidas";
import * as resumen from "./resumen";
import * as ventas from "./ventas";
import { preguntaPorSuPdf } from "../pedido_pdf";
import { empiezaPreguntando, palabrasDe, pidePdf } from "../sinonimos";

const CONSULTAS = { buscar_productos, existencias, ventas, perdidas, resumen, pendientes_revision } as const;
const MODULOS = { ...CONSULTAS, pedir_pdf } as const;

export type NombreHerramienta = keyof typeof MODULOS;

/** Las 6 definiciones de CONTRATO §4.3, en su orden. */
export const HERRAMIENTAS: readonly Definicion[] = Object.values(CONSULTAS).map((m) => m.definicion);
/** Las 6 y `pedir_pdf`. */
export const HERRAMIENTAS_CON_PDF: readonly Definicion[] = Object.values(MODULOS).map((m) => m.definicion);

/**
 * Las herramientas que se le entregan al modelo. `pedir_pdf` va solo si el dueño pidió un PDF,
 * o si está contestando de qué o de cuándo lo quiere: en las demás preguntas, también en las que
 * son por un PDF (A4b-10), el modelo no puede pedir uno.
 */
export function herramientasPara(pregunta: string, anteriores: readonly { funcion: string }[]): readonly Definicion[] {
  const palabras = palabrasDe(pregunta);
  const pide = pidePdf(pregunta) ? preguntaPorSuPdf(pregunta) === null
    : anteriores.some((a) => a.funcion === "pedir_pdf") && !palabras.includes("pdf") && !empiezaPreguntando(palabras);
  return pide ? HERRAMIENTAS_CON_PDF : HERRAMIENTAS;
}

export type ResultadoHerramienta = Record<string, unknown> | ResultadoError;

/** Como máximo cuántos parámetros desconocidos se nombran en `ajustes`. */
const MAX_DESCONOCIDOS = 5;
/** Solo se repite un nombre inventado por el modelo si es corto y sin cifras. */
const NOMBRE_REPETIBLE = /^[a-z_]{1,40}$/i;

/**
 * Quita los parámetros que la herramienta no tiene y los anota. Solo los de primer nivel
 * y solo si `argumentos` es un objeto simple; lo demás lo revisa el esquema.
 */
function sinDesconocidos(esquema: Esquema, argumentos: unknown): { argumentos: unknown; ajustes: Ajuste[] } {
  const prototipo = typeof argumentos === "object" && argumentos !== null ? Object.getPrototypeOf(argumentos) : undefined;
  if (prototipo !== Object.prototype && prototipo !== null) return { argumentos, ajustes: [] };
  const entradas = Object.entries(argumentos as Record<string, unknown>);
  const conocido = ([clave]: [string, unknown]) => Object.hasOwn(esquema.properties ?? {}, clave);
  const nombres = entradas.filter((e) => !conocido(e))
    .map(([clave]) => (NOMBRE_REPETIBLE.test(clave) ? clave : "(otro)"));
  return {
    argumentos: Object.fromEntries(entradas.filter(conocido)),
    ajustes: [...new Set(nombres)].slice(0, MAX_DESCONOCIDOS)
      .map((parametro) => ({ parametro, motivo: "parametro_desconocido" })),
  };
}

/**
 * Ejecuta una herramienta con los argumentos que mandó el modelo. Nunca lanza: una
 * falla vuelve como `{ error: { codigo, … } }` con un código cerrado.
 */
export async function ejecutarHerramienta(
  nombre: string,
  argumentos: unknown,
  contexto: Contexto,
): Promise<ResultadoHerramienta> {
  try {
    if (!Object.hasOwn(MODULOS, nombre)) throw new ErrorHerramienta("herramienta_desconocida");
    const modulo = MODULOS[nombre as NombreHerramienta];
    const limpios = sinDesconocidos(modulo.definicion.parameters, argumentos);
    const ruta = errorDeEsquema(modulo.definicion.parameters, limpios.argumentos);
    if (ruta !== null) throw new ErrorHerramienta("argumentos_invalidos", { campo: ruta });
    const ejecutar = modulo.ejecutar as (a: unknown, c: Contexto) => Promise<{ ajustes?: readonly Ajuste[] }>;
    const respuesta = await ejecutar(limpios.argumentos, contexto);
    return conAjustes(respuesta, [...limpios.ajustes, ...(respuesta.ajustes ?? [])]) as Record<string, unknown>;
  } catch (error) {
    return aResultadoError(error);
  }
}

type Efectivos = (argumentos: unknown, resultado: Record<string, unknown>) => Record<string, unknown> | null;

/**
 * Los parámetros EFECTIVOS de una llamada que respondió sin error (A2-03): solo lo que el
 * servidor validó y usó —ids, período, valores enumerados y nombres de categoría del
 * catálogo—. Es lo único de una consulta que se guarda para el seguimiento. `null` si la
 * herramienta no existe, dio error o los argumentos no cumplen su esquema.
 */
export function parametrosEfectivos(
  nombre: string, argumentos: unknown, resultado: Record<string, unknown>,
): Record<string, unknown> | null {
  try {
    if (!Object.hasOwn(MODULOS, nombre) || Object.hasOwn(resultado, "error")) return null;
    const modulo = MODULOS[nombre as NombreHerramienta];
    const limpios = sinDesconocidos(modulo.definicion.parameters, argumentos);
    if (errorDeEsquema(modulo.definicion.parameters, limpios.argumentos) !== null) return null;
    return (modulo.efectivos as Efectivos)(limpios.argumentos, resultado);
  } catch {
    return null;
  }
}

const MAX_NOMBRE_CATEGORIA = 80;

/**
 * ¿Unos parámetros leídos de KV tienen la forma de los que `parametrosEfectivos` guarda?
 * Lo guardado se vuelve a validar entero al leerlo: lo que no cumple cuenta como nada.
 */
export function sonParametrosEfectivos(nombre: string, parametros: unknown): parametros is Record<string, unknown> {
  if (!Object.hasOwn(MODULOS, nombre) || typeof parametros !== "object" || parametros === null) return false;
  const p = parametros as Record<string, unknown>;
  const idsValidos = (valor: unknown, maximo: number) => Array.isArray(valor) && valor.length >= 1 && valor.length <= maximo
    && valor.every((id) => Number.isSafeInteger(id) && id >= 1);
  // De una búsqueda se guardan los ids que encontró, no una llamada.
  if (nombre === "buscar_productos") return Object.keys(p).length === 1 && idsValidos(p.producto_ids, 10);
  if (errorDeEsquema(MODULOS[nombre as NombreHerramienta].definicion.parameters, p) !== null) return false;
  if (p.producto_ids !== undefined && p.producto_ids !== null && !idsValidos(p.producto_ids, 20)) return false;
  const categorias = p.categorias;
  return categorias === undefined || categorias === null || (Array.isArray(categorias) && categorias.length <= 10
    && categorias.every((c) => typeof c === "string" && c.length >= 1 && c.length <= MAX_NOMBRE_CATEGORIA));
}

export { crearContexto, CODIGOS_ERROR, type Ajuste, type CodigoError, type Contexto, type MotivoAjuste } from "./comun";
