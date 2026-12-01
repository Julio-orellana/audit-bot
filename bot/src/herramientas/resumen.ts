import { conAjustes, type Contexto, type Definicion } from "./comun";
import { ajustesDePeriodo, anterior, ESQUEMA_PERIODO, resolver, type PeriodoModelo } from "./periodo";

export const definicion = {
  name: "resumen",
  description:
    "Cómo le fue al negocio en un período: lo que vendió, lo que le costó, lo que se perdió, la ganancia y " +
    "los productos vendidos, con la comparación contra el período anterior equivalente. Mismas definiciones " +
    "que el PDF.",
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

const MEDIDAS = ["vendio", "productos_vendidos", "costo", "perdida", "ganancia"] as const;

export async function ejecutar({ periodo }: Argumentos, contexto: Contexto) {
  const periodo_resuelto = resolver(periodo, contexto.ahora);
  const ajustes = ajustesDePeriodo(periodo);
  const periodo_anterior = anterior(periodo, periodo_resuelto);
  const [fila, datos_hasta] = await Promise.all([
    contexto.consultor.consulta("resumen_comparado", {
      desde: periodo_resuelto.desde,
      hasta: periodo_resuelto.hasta,
      desde_ant: periodo_anterior.desde,
      hasta_ant: periodo_anterior.hasta,
    }).then((filas) => filas[0] ?? {}),
    contexto.datosHasta(),
  ]);
  const medida = (m: (typeof MEDIDAS)[number]) => ({
    actual: fila[m], anterior: fila[`${m}_ant`], diferencia: fila[`${m}_dif`], porcentaje: fila[`${m}_pct`],
  });
  return conAjustes({
    periodo_resuelto,
    periodo_anterior,
    vendio: medida("vendio"),
    productos_vendidos: medida("productos_vendidos"),
    costo: medida("costo"),
    perdida: medida("perdida"),
    perdida_mermas: fila.perdida_mermas,
    perdida_faltantes: fila.perdida_faltantes,
    ganancia: medida("ganancia"),
    lineas_venta: fila.lineas_venta,
    dias_con_datos: fila.dias_con_datos,
    dias_con_datos_anterior: fila.dias_con_datos_ant,
    datos_hasta,
  }, ajustes);
}

/** Los parámetros efectivos (A2-03): el período, que el esquema ya limita a números y valores enumerados. */
export function efectivos({ periodo }: Argumentos): Argumentos {
  return { periodo };
}
