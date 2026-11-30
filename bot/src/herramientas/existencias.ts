import {
  columnas, conAjustes, ids, idsDeCategorias, limite, MAX_FILAS, type Ajuste, type Contexto, type Definicion,
} from "./comun";

export const definicion = {
  name: "existencias",
  description:
    "Cuánto hay de cada producto según el sistema y cuándo fue el último conteo físico. Sin productos ni " +
    "categorías devuelve todo. Con `orden` devuelve solo productos base con inventario, de menos a más o de " +
    "más a menos.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["producto_ids", "categorias", "orden", "limite"],
    properties: {
      producto_ids: {
        anyOf: [{ type: "array", items: { type: "integer" } }, { type: "null" }],
        description: "Ids que devolvió buscar_productos. null si se pregunta por categoría o por todo.",
      },
      categorias: {
        anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }],
        description: "Nombres de categoría tal como están en el catálogo. null si se pregunta por productos o por todo.",
      },
      orden: {
        anyOf: [{ type: "string", enum: ["menos", "mas"] }, { type: "null" }],
        description: "menos = lo que se está acabando; mas = lo que más hay; null = sin ordenar por cantidad.",
      },
      limite: {
        anyOf: [{ type: "integer" }, { type: "null" }],
        description: "Cuántos devolver cuando hay `orden`. null = 10.",
      },
    },
  },
} as const satisfies Definicion;

export interface Argumentos {
  producto_ids: number[] | null;
  categorias: string[] | null;
  orden: "menos" | "mas" | null;
  limite: number | null;
}

const COLUMNAS = [
  "producto_id", "producto", "categoria", "activo", "es_derivado", "producto_base_id", "producto_base",
  "factor", "existencias", "alcanza_para", "existencias_base",
  "ultimo_conteo_fecha", "ultimo_conteo_cantidad", "ultimo_conteo_ocurrido_en",
] as const;

/**
 * La preparación de una llamada, sin tocar la base (A2-07): los ids y el límite ya
 * validados. La comparten `ejecutar` y las opciones de una aclaración. Lanza `ErrorHerramienta`.
 */
export function preparar(argumentos: Argumentos) {
  const producto_ids = ids(argumentos.producto_ids, 20);
  // Sin `orden` no hay lista corta que recortar: `limite` no aplica y no se valida.
  const ajustes: Ajuste[] = argumentos.orden === null && argumentos.limite !== null
    ? [{ parametro: "limite", motivo: "no_aplica_sin_orden" }]
    : [];
  const filasPedidas = argumentos.orden === null ? MAX_FILAS : limite(argumentos.limite, 10);
  return { producto_ids, ajustes, filasPedidas };
}

export async function ejecutar(argumentos: Argumentos, contexto: Contexto) {
  const { producto_ids, ajustes, filasPedidas } = preparar(argumentos);
  const categorias = await idsDeCategorias(argumentos.categorias, contexto);
  const [filas, datos_hasta] = await Promise.all([
    contexto.consultor.consulta("existencias", {
      producto_ids,
      categoria_ids: categorias?.ids ?? null,
      orden: argumentos.orden,
      limite: filasPedidas,
    }),
    contexto.datosHasta(),
  ]);
  const encontrados = new Set(filas.map((f) => f.producto_id));
  const total_filas = (filas[0]?.total_filas as number | undefined) ?? 0;
  return conAjustes({
    productos: filas.map((f) => columnas(f, COLUMNAS)),
    total_filas,
    // Σ existencias de los productos base del resultado, antes del límite (§3.11).
    total_existencias: (filas[0]?.total_existencias as number | undefined) ?? 0,
    recortado: total_filas > filas.length,
    ...(categorias ? { categorias: categorias.nombres } : {}),
    // Con `orden` no salen derivados ni productos sin inventario: ahí no se avisa.
    ...(producto_ids && argumentos.orden === null && total_filas <= filas.length
      ? { ids_no_encontrados: producto_ids.filter((id) => !encontrados.has(id)) }
      : {}),
    datos_hasta,
  }, ajustes);
}

/** Los parámetros efectivos de una llamada que respondió bien (A2-03); ver `ventas.ts`. */
export function efectivos(argumentos: Argumentos, resultado: Record<string, unknown>): Argumentos | null {
  const producto_ids = ids(argumentos.producto_ids, 20);
  const pidioCategorias = (argumentos.categorias?.length ?? 0) > 0;
  // Los nombres del catálogo que resolvió el servidor; nunca los que escribió el modelo.
  const delCatalogo = Array.isArray(resultado.categorias)
    ? resultado.categorias.filter((c): c is string => typeof c === "string")
    : [];
  if (pidioCategorias && delCatalogo.length === 0) return null;
  return {
    producto_ids,
    categorias: pidioCategorias ? delCatalogo : null,
    orden: argumentos.orden,
    limite: argumentos.orden === null ? null : argumentos.limite,
  };
}
