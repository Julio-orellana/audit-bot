import { columnas, conAjustes, type Contexto, type Definicion } from "./comun";
import { ajustesDePeriodo, ESQUEMA_PERIODO, resolver, type PeriodoModelo } from "./periodo";

export const definicion = {
  name: "perdidas",
  description:
    "Lo que se perdió en un período: producto quebrado o vencido y faltantes ya confirmados, al costo. " +
    "Devuelve los totales y el detalle.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["periodo"],
    properties: { periodo: ESQUEMA_PERIODO },
  },
} as const satisfies Definicion;

export interface Argumentos {
  periodo: PeriodoModelo;
}

/** §4.4: detalle de hasta 10 filas. */
export const MAX_DETALLE = 10;

const COLUMNAS = [
  "movimiento_id", "fecha", "origen", "producto_id", "producto", "cantidad", "costo_unitario", "costo",
  "motivo", "registrado_por", "confirmado_en", "discrepancia_id", "fecha_conteo",
] as const;

export async function ejecutar({ periodo }: Argumentos, contexto: Contexto) {
  const periodo_resuelto = resolver(periodo, contexto.ahora);
  const ajustes = ajustesDePeriodo(periodo);
  const [filas, datos_hasta] = await Promise.all([
    contexto.consultor.consulta("perdidas", { desde: periodo_resuelto.desde, hasta: periodo_resuelto.hasta, filas: MAX_DETALLE }),
    contexto.datosHasta(),
  ]);
  const primera = filas[0];
  // Sin filas no hubo pérdidas (§3.9): los totales son cero, no se calculan aquí.
  const total_filas = (primera?.total_filas as number | undefined) ?? 0;
  return conAjustes({
    periodo_resuelto,
    total_perdida: primera?.total_perdida ?? "0.00",
    total_mermas: primera?.total_mermas ?? "0.00",
    total_faltantes: primera?.total_faltantes ?? "0.00",
    total_filas,
    detalle: filas.slice(0, MAX_DETALLE).map((f) => columnas(f, COLUMNAS)),
    recortado: total_filas > MAX_DETALLE,
    datos_hasta,
  }, ajustes);
}

/** Los parámetros efectivos (A2-03): el período, que el esquema ya limita a números y valores enumerados. */
export function efectivos({ periodo }: Argumentos): Argumentos {
  return { periodo };
}
