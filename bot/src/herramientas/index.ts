/**
 * Las 6 herramientas del modelo (CONTRATO §4.3) y su ejecución (§4.4).
 *
 * `pregunta.ts` le entrega `HERRAMIENTAS` al modelo y ejecuta con `ejecutarHerramienta`
 * cada llamada que pide (003-T9 a T12), y también la opción que el dueño elige en una
 * aclaración (`aclaracion.ts`). El banco (`banco/correr.ts`) usa las mismas definiciones.
 */
import * as buscar_productos from "./buscar_productos";
import {
  aResultadoError, conAjustes, crearContexto, errorDeEsquema, ErrorHerramienta,
  type Ajuste, type Contexto, type Definicion, type Esquema, type ResultadoError,
} from "./comun";
import * as existencias from "./existencias";
import * as pendientes_revision from "./pendientes_revision";
import * as perdidas from "./perdidas";
import * as resumen from "./resumen";
import * as ventas from "./ventas";

const MODULOS = { buscar_productos, existencias, ventas, perdidas, resumen, pendientes_revision } as const;

export type NombreHerramienta = keyof typeof MODULOS;

/** Las definiciones, en el orden del contrato, tal como se entregan al modelo. */
export const HERRAMIENTAS: readonly Definicion[] = Object.values(MODULOS).map((m) => m.definicion);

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

export { crearContexto, CODIGOS_ERROR, type Ajuste, type CodigoError, type Contexto, type MotivoAjuste } from "./comun";
