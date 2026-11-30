import {
  columnas, conAjustes, ids, idsDeCategorias, limite, MAX_FILAS,
  type Ajuste, type Contexto, type Definicion, type Fila,
} from "./comun";
import { ajustesDePeriodo, ESQUEMA_PERIODO, resolver, type PeriodoModelo, type PeriodoResuelto } from "./periodo";

export const definicion = {
  name: "ventas",
  description:
    "Lo que se vendió en un período. Con `producto_ids`: por producto base, en unidades base y con el desglose " +
    "por presentación. Con `categorias`: por producto dentro de esas categorías, con totales. Sin ninguno de los " +
    "dos: lo más vendido o lo menos vendido.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["producto_ids", "categorias", "periodo", "orden", "limite"],
    properties: {
      producto_ids: {
        anyOf: [{ type: "array", items: { type: "integer" } }, { type: "null" }],
        description:
          "Ids de producto base que devolvió buscar_productos (`producto_base_id`). null si se pregunta por " +
          "categoría o por lo más vendido.",
      },
      categorias: {
        anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }],
        description: "Nombres de categoría tal como están en el catálogo. null si se pregunta por productos o por lo más vendido.",
      },
      periodo: ESQUEMA_PERIODO,
      orden: {
        anyOf: [{ type: "string", enum: ["mas", "menos"] }, { type: "null" }],
        description: "Solo sin productos ni categorías: mas = lo más vendido, menos = lo menos vendido. null = mas.",
      },
      limite: {
        anyOf: [{ type: "integer" }, { type: "null" }],
        description: "Cuántos productos devolver. null = 20 con `categorias` y 5 sin productos ni categorías.",
      },
    },
  },
} as const satisfies Definicion;

export interface Argumentos {
  producto_ids: number[] | null;
  categorias: string[] | null;
  periodo: PeriodoModelo;
  orden: "mas" | "menos" | null;
  limite: number | null;
}

const PRESENTACION = ["producto_id", "producto", "es_derivado", "factor", "cantidad", "unidades_base", "importe"] as const;
const POR_CATEGORIA = [
  "categoria_id", "categoria", "producto_id", "producto", "producto_base_id", "producto_base", "es_derivado",
  "factor", "cantidad", "unidades_base", "importe",
] as const;
const RANKING = [
  "puesto", "producto_id", "producto", "categoria", "activo", "es_derivado", "producto_base_id", "producto_base",
  "factor", "cantidad", "unidades_base", "importe",
] as const;

/** Con `producto_ids`: `ventas_unidades_base.sql`, agrupado por producto base. */
async function porProductoBase(base_ids: number[], periodo: PeriodoResuelto, contexto: Contexto) {
  const filas = await contexto.consultor.consulta("ventas_unidades_base", {
    desde: periodo.desde, hasta: periodo.hasta, producto_base_ids: base_ids,
  });
  const bases = new Map<unknown, { producto_base_id: unknown; producto_base: unknown; base_unidades: unknown;
    base_importe: unknown; presentaciones: Record<string, unknown>[] }>();
  let mostradas = 0;
  for (const f of filas) {
    let base = bases.get(f.producto_base_id);
    if (!base) {
      // Los totales de cada base vienen en cada fila (§3.7): aunque se recorten las
      // presentaciones, el total de la base no se pierde.
      base = { producto_base_id: f.producto_base_id, producto_base: f.producto_base,
        base_unidades: f.base_unidades, base_importe: f.base_importe, presentaciones: [] };
      bases.set(f.producto_base_id, base);
    }
    if (mostradas < MAX_FILAS) {
      base.presentaciones.push(columnas(f, PRESENTACION));
      mostradas++;
    }
  }
  return {
    modo: "por_producto_base" as const,
    productos_base: [...bases.values()],
    // Un id que no es de un producto base (o no existe) no devuelve nada (§3.7).
    ids_no_encontrados: base_ids.filter((id) => !bases.has(id)),
    recortado: filas.length > mostradas,
  };
}

/** Con `categorias`: `categorias.sql` → `ventas_por_categoria.sql`. */
async function porCategoria(categorias: { ids: number[]; nombres: string[] }, cuantos: number,
  periodo: PeriodoResuelto, contexto: Contexto) {
  // Se piden todas las filas y se recortan aquí, para no perder los totales de una
  // categoría cuyos productos queden fuera del límite.
  const filas = await contexto.consultor.consulta("ventas_por_categoria", {
    desde: periodo.desde, hasta: periodo.hasta, categoria_ids: categorias.ids, limite: null,
  });
  const totales = new Map<unknown, Fila>();
  for (const f of filas) if (!totales.has(f.categoria_id)) totales.set(f.categoria_id, f);
  const primera = filas[0];
  return {
    modo: "por_categoria" as const,
    categorias: [...totales.values()].map((f) => columnas(f, [
      "categoria_id", "categoria", "categoria_cantidad", "categoria_unidades_base", "categoria_importe",
    ] as const)),
    categorias_sin_ventas: categorias.nombres.filter((n) => ![...totales.values()].some((f) => f.categoria === n)),
    productos: filas.slice(0, cuantos).map((f) => columnas(f, POR_CATEGORIA)),
    // Sin filas no se vendió nada (§3.8): los totales son cero, no se calculan aquí.
    total_productos: primera?.total_productos ?? 0,
    total_cantidad: primera?.total_cantidad ?? 0,
    total_unidades_base: primera?.total_unidades_base ?? 0,
    total_importe: primera?.total_importe ?? "0.00",
    recortado: filas.length > cuantos,
  };
}

/** Sin ninguno: `ventas_por_producto.sql`, lo más o lo menos vendido. */
async function ranking(orden: "mas" | "menos", cuantos: number, periodo: PeriodoResuelto, contexto: Contexto) {
  const filas = await contexto.consultor.consulta("ventas_por_producto", {
    desde: periodo.desde, hasta: periodo.hasta, orden, limite: cuantos,
  });
  const primera = filas[0];
  const total_productos = (primera?.total_productos as number | undefined) ?? 0;
  return {
    modo: "ranking" as const,
    orden,
    // El límite que aplicó el servidor (5 si el modelo no pidió otro): con él se respalda
    // «los 5 más vendidos». La posición de cada fila no respalda cifras.
    limite: cuantos,
    productos: filas.map((f) => columnas(f, RANKING)),
    total_productos,
    total_cantidad: primera?.total_cantidad ?? 0,
    total_importe: primera?.total_importe ?? "0.00",
    recortado: total_productos > filas.length,
  };
}

/**
 * Deja en `null` lo que no aplica al modo de la llamada y lo anota. Con `producto_ids`
 * (lo más preciso) no aplican `categorias`, `orden` ni `limite`; con `categorias` no
 * aplica `orden`. Lo ignorado no se valida.
 */
function ajustar(argumentos: Argumentos) {
  const producto_ids = ids(argumentos.producto_ids, 20);
  let categorias = argumentos.categorias?.length ? argumentos.categorias : null;
  let { orden, limite: cuantos } = argumentos;
  const ajustes: Ajuste[] = [];
  const ignorar = (parametro: string, motivo: Ajuste["motivo"]) => ajustes.push({ parametro, motivo });
  if (producto_ids) {
    if (categorias !== null) ignorar("categorias", "no_aplica_con_producto_ids");
    if (orden !== null) ignorar("orden", "no_aplica_con_producto_ids");
    if (cuantos !== null) ignorar("limite", "no_aplica_con_producto_ids");
    categorias = orden = cuantos = null;
  } else if (categorias !== null && orden !== null) {
    ignorar("orden", "no_aplica_con_categorias");
    orden = null;
  }
  ajustes.push(...ajustesDePeriodo(argumentos.periodo));
  return { producto_ids, categorias, orden, limite: cuantos, ajustes };
}

export async function ejecutar(argumentos: Argumentos, contexto: Contexto) {
  const { producto_ids, ajustes, ...resto } = ajustar(argumentos);
  // Por categoría, `null` son las 20 filas; en el ranking, 5 (CONTRATO §4.3).
  const cuantos = limite(resto.limite, resto.categorias ? MAX_FILAS : 5);
  const periodo_resuelto = resolver(argumentos.periodo, contexto.ahora);

  const categorias = await idsDeCategorias(resto.categorias, contexto);
  const [detalle, datos_hasta] = await Promise.all([
    producto_ids
      ? porProductoBase(producto_ids, periodo_resuelto, contexto)
      : categorias
        ? porCategoria(categorias, cuantos, periodo_resuelto, contexto)
        : ranking(resto.orden ?? "mas", cuantos, periodo_resuelto, contexto),
    contexto.datosHasta(),
  ]);
  return conAjustes({ periodo_resuelto, ...detalle, datos_hasta }, ajustes);
}
