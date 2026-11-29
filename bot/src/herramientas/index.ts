/**
 * Las 6 herramientas del modelo (CONTRATO §4.3) y su ejecución (§4.4).
 * Todavía no se conectan al modelo ni a index.ts del Worker (003-T9 a T12).
 */
import * as buscar_productos from "./buscar_productos";
import { aResultadoError, crearContexto, errorDeEsquema, ErrorHerramienta, type Contexto, type Definicion, type ResultadoError } from "./comun";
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
    const ruta = errorDeEsquema(modulo.definicion.parameters, argumentos);
    if (ruta !== null) throw new ErrorHerramienta("argumentos_invalidos", { campo: ruta });
    return await (modulo.ejecutar as (a: unknown, c: Contexto) => Promise<Record<string, unknown>>)(argumentos, contexto);
  } catch (error) {
    return aResultadoError(error);
  }
}

export { crearContexto, CODIGOS_ERROR, type CodigoError, type Contexto } from "./comun";
