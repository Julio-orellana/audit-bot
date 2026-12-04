import { resolverPeriodo } from "../fechas";
import { columnas, ErrorHerramienta, MAX_FILAS, type Contexto, type Definicion } from "./comun";

export const definicion = {
  name: "pendientes_revision",
  description:
    "Lo que hay para revisar: ventas borradas o cambiadas, faltantes del conteo sin revisar, faltantes " +
    "descartados o reducidos y registros con la hora mal puesta. Devuelve lo que sigue abierto y lo de los " +
    "últimos 7 días.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: [],
    properties: {},
  },
} as const satisfies Definicion;

export type Argumentos = Record<string, never>;

const COLUMNAS = [
  "orden", "prioridad", "tipo", "dia", "momento", "producto", "cantidad", "monto", "quien", "motivo",
  "detalle", "referencia", "abierto",
] as const;

export async function ejecutar(_argumentos: Argumentos, contexto: Contexto) {
  // §4.4: :desde = hoy − 6 y :hasta = hoy, en Guatemala.
  const ventana = resolverPeriodo({ tipo: "ultimos_n_dias", n: 7 }, contexto.ahora);
  if ("error" in ventana) throw new ErrorHerramienta(ventana.error);
  const [filas, datos_hasta] = await Promise.all([
    contexto.consultor.consulta("para_revisar", { desde: ventana.desde, hasta: ventana.hasta, filas: MAX_FILAS }),
    contexto.datosHasta(),
  ]);
  const total_filas = (filas[0]?.total_filas as number | undefined) ?? 0;
  return {
    periodo_resuelto: ventana,
    elementos: filas.slice(0, MAX_FILAS).map((f) => columnas(f, COLUMNAS)),
    total_filas,
    recortado: total_filas > MAX_FILAS,
    datos_hasta,
  };
}

/** No tiene parámetros (A2-03). */
export function efectivos(): Argumentos {
  return {};
}
