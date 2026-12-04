import {
  columnas, conAjustes, ids, idsDeCategorias, limite, MAX_FILAS,
  type Ajuste, type Contexto, type Definicion, type Fila,
} from "./comun";
import { ajustesDePeriodo, ESQUEMA_PERIODO, resolver, type PeriodoModelo, type PeriodoResuelto } from "./periodo";

export const definicion = {
  name: "ventas",
  description:
    "Lo que se vendió en un período. Con `producto_ids`: por producto base, en unidades base y con el desglose " +
    "por presentación. Con `categorias`: por producto dentro de esas categorías, con totales. Los dos traen importe, " +
    "costo y ganancia. Sin ninguno de los dos: lo más vendido o lo menos vendido.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["producto_ids", "categorias", "periodo", "orden", "limite"],
    properties: {
      producto_ids: {
        anyOf: [{ type: "array", items: { type: "integer" } }, { type: "null" }],
        description:
          "Ids que devolvió buscar_productos. null si se pregunta por categoría o por lo más vendido.",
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

const PRESENTACION = ["producto_id", "producto", "es_derivado", "factor", "cantidad", "unidades_base", "importe", "costo"] as const;
const POR_CATEGORIA = [
  "categoria_id", "categoria", "producto_id", "producto", "producto_base_id", "producto_base", "es_derivado",
  "factor", "cantidad", "unidades_base", "importe", "costo",
] as const;
// Sin ganancia: se ordena por importe, y «lo que más dejó» puede no estar entre lo más vendido.
const RANKING = [
  "puesto", "producto_id", "producto", "categoria", "activo", "es_derivado", "producto_base_id", "producto_base",
  "factor", "cantidad", "unidades_base", "importe",
] as const;

/**
 * La ganancia de una fila o de un total, tal como la calculó la consulta (§3.7 y §3.8), y sus dos
 * avisos, que solo van cuando aplican: ventas sin costo registrado, que no entran en ella, y
 * pérdidas en el período, que no resta. `de` es el prefijo de las columnas.
 */
function ganancia(f: Fila | undefined, de: "" | "base_" | "categoria_" | "total_", con_perdidas: unknown = false) {
  const sin_costo = f?.[`${de}lineas_sin_costo`];
  return {
    // Sin filas no se vendió nada: cero, como los demás totales. Nula: no se sabe el costo.
    [`${de}ganancia`]: f === undefined ? "0.00" : f[`${de}ganancia`],
    ...(typeof sin_costo === "number" && sin_costo > 0 ? { [`${de}lineas_sin_costo`]: sin_costo } : {}),
    ...(con_perdidas === true ? { con_perdidas: true } : {}),
  };
}

/**
 * Las ventas de cada id pedido, por su producto base (§4.4): el modelo puede mandar el
 * `producto_id` de una presentación o el `producto_base_id`; las ventas son siempre del
 * base. `ventas_unidades_base.sql` ya trae cada base pedido con sus presentaciones, así
 * que casi siempre basta una consulta. Solo si queda algún id sin ubicar (una presentación
 * sin su base en la lista) se busca su base con `existencias.sql` y se vuelve a pedir.
 */
async function ventasPorBase(producto_ids: number[], periodo: PeriodoResuelto, contexto: Contexto) {
  const pedir = (base_ids: number[]) => contexto.consultor.consulta("ventas_unidades_base", {
    desde: periodo.desde, hasta: periodo.hasta, producto_base_ids: base_ids, producto_ids, filas: MAX_FILAS,
  });
  const baseDe = new Map<number, number>();
  const presentaciones = new Set<number>();
  const anotar = (filas: Fila[]) => {
    for (const f of filas) {
      baseDe.set(Number(f.producto_id), Number(f.producto_base_id));
      if (f.es_derivado === true) presentaciones.add(Number(f.producto_id));
    }
  };
  let filas = await pedir(producto_ids);
  anotar(filas);
  const sinUbicar = producto_ids.filter((id) => !baseDe.has(id));
  if (sinUbicar.length) {
    anotar(await contexto.consultor.consulta("existencias", {
      producto_ids: sinUbicar, categoria_ids: null, orden: null, limite: MAX_FILAS,
    }));
  }
  // Sin repetidos, en el orden pedido: [gallo, cubetazo gallo] es lo mismo que [gallo].
  const base_ids = [...new Set(producto_ids.filter((id) => baseDe.has(id)).map((id) => baseDe.get(id)!))];
  const yaPedidos = new Set(producto_ids);
  if (base_ids.some((id) => !yaPedidos.has(id))) filas = await pedir(base_ids);
  return {
    filas,
    no_existen: producto_ids.filter((id) => !baseDe.has(id)),
    hubo_presentaciones: producto_ids.some((id) => presentaciones.has(id)),
  };
}

/** Con `producto_ids`: `ventas_unidades_base.sql`, agrupado por producto base. */
async function porProductoBase(producto_ids: number[], periodo: PeriodoResuelto, contexto: Contexto,
  ajustes: Ajuste[]) {
  const { filas, no_existen, hubo_presentaciones } = await ventasPorBase(producto_ids, periodo, contexto);
  // La presentación se cambió por su base: el resultado trae el base entero, con la
  // presentación pedida en el desglose, marcada con `pedida: true`. Se avisa porque no es
  // exactamente lo pedido: la cifra que se pidió es la de esa fila, no la del base.
  if (hubo_presentaciones) ajustes.push({ parametro: "producto_ids", motivo: "presentacion_cambiada_por_su_base" });
  const pedidas = new Set(producto_ids);
  const bases = new Map<unknown, { presentaciones: Record<string, unknown>[]; [clave: string]: unknown }>();
  let mostradas = 0;
  for (const f of filas) {
    let base = bases.get(f.producto_base_id);
    if (!base) {
      // Los totales de cada base vienen en cada fila (§3.7): aunque se recorten las
      // presentaciones, el total de la base no se pierde.
      base = { producto_base_id: f.producto_base_id, producto_base: f.producto_base,
        base_unidades: f.base_unidades, base_importe: f.base_importe, base_costo: f.base_costo,
        ...ganancia(f, "base_", f.base_con_perdidas), presentaciones: [] };
      bases.set(f.producto_base_id, base);
    }
    // Una presentación pedida se muestra siempre, aunque el desglose se recorte.
    const pedida = f.es_derivado === true && pedidas.has(Number(f.producto_id));
    if (mostradas < MAX_FILAS || pedida) {
      base.presentaciones.push({
        ...columnas(f, PRESENTACION), ...ganancia(f, "", pedida && f.con_perdidas), ...(pedida ? { pedida: true } : {}),
      });
      mostradas++;
    }
  }
  return {
    modo: "por_producto_base" as const,
    productos_base: [...bases.values()],
    // Un id que no existe no devuelve nada. Todo base que existe sale, aunque no haya vendido (§3.7).
    ids_no_encontrados: no_existen,
    recortado: ((filas[0]?.total_filas as number | undefined) ?? 0) > mostradas,
  };
}

/** Con `categorias`: `categorias.sql` → `ventas_por_categoria.sql`. */
async function porCategoria(categorias: { ids: number[]; nombres: string[] }, cuantos: number,
  periodo: PeriodoResuelto, contexto: Contexto) {
  // Después de las `cuantos` primeras puede venir una fila más por categoría, para no perder
  // los totales de una cuyos productos queden fuera.
  const filas = await contexto.consultor.consulta("ventas_por_categoria", {
    desde: periodo.desde, hasta: periodo.hasta, categoria_ids: categorias.ids, limite: null, filas: cuantos,
  });
  const totales = new Map<unknown, Fila>();
  for (const f of filas) if (!totales.has(f.categoria_id)) totales.set(f.categoria_id, f);
  const primera = filas[0];
  const total_productos = (primera?.total_productos as number | undefined) ?? 0;
  return {
    modo: "por_categoria" as const,
    categorias: [...totales.values()].map((f) => ({
      ...columnas(f, [
        "categoria_id", "categoria", "categoria_cantidad", "categoria_unidades_base", "categoria_importe", "categoria_costo",
      ] as const),
      ...ganancia(f, "categoria_"),
    })),
    categorias_sin_ventas: categorias.nombres.filter((n) => ![...totales.values()].some((f) => f.categoria === n)),
    productos: filas.slice(0, cuantos).map((f) => ({ ...columnas(f, POR_CATEGORIA), ...ganancia(f, "") })),
    // Sin filas no se vendió nada (§3.8): los totales son cero, no se calculan aquí.
    total_productos,
    total_cantidad: primera?.total_cantidad ?? 0,
    total_unidades_base: primera?.total_unidades_base ?? 0,
    total_importe: primera?.total_importe ?? "0.00",
    total_costo: primera?.total_costo ?? "0.00",
    ...ganancia(primera, "total_", primera?.con_perdidas),
    recortado: total_productos > cuantos,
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

/**
 * La preparación de una llamada, sin tocar la base (A2-07): los ids, el límite y el
 * período ya validados, y lo que no aplica ya en `null`. La comparten `ejecutar` y las
 * opciones de una aclaración (`aclaracion.ts`), que no se guardan si su llamada no se va
 * a poder ejecutar. Lanza `ErrorHerramienta`.
 */
export function preparar(argumentos: Argumentos, ahora: Date) {
  const { producto_ids, categorias, orden, limite: pedido, ajustes } = ajustar(argumentos);
  // Por categoría, `null` son las 20 filas; en el ranking, 5 (CONTRATO §4.3).
  const cuantos = limite(pedido, categorias ? MAX_FILAS : 5);
  const periodo_resuelto = resolver(argumentos.periodo, ahora);
  return { producto_ids, categorias, orden, limite: pedido, cuantos, periodo_resuelto, ajustes };
}

export async function ejecutar(argumentos: Argumentos, contexto: Contexto) {
  const { producto_ids, ajustes, cuantos, periodo_resuelto, ...resto } = preparar(argumentos, contexto.ahora);

  const categorias = await idsDeCategorias(resto.categorias, contexto, { ventas: true });
  const [detalle, datos_hasta] = await Promise.all([
    producto_ids
      ? porProductoBase(producto_ids, periodo_resuelto, contexto, ajustes)
      : categorias
        ? porCategoria(categorias, cuantos, periodo_resuelto, contexto)
        : ranking(resto.orden ?? "mas", cuantos, periodo_resuelto, contexto),
    contexto.datosHasta(),
  ]);
  return conAjustes({ periodo_resuelto, ...detalle, datos_hasta }, ajustes);
}

const textos = (lista: unknown): string[] => (Array.isArray(lista) ? lista.filter((x): x is string => typeof x === "string") : []);

/**
 * Los parámetros EFECTIVOS de una llamada que respondió bien (A2-03): los que de verdad
 * usó el servidor. Lo que se ignoró queda en `null`, y las categorías son los nombres del
 * catálogo que trae el resultado, no lo que escribió el modelo.
 */
export function efectivos(argumentos: Argumentos, resultado: Record<string, unknown>): Argumentos | null {
  const { producto_ids, categorias, orden, limite: cuantos } = ajustar(argumentos);
  const { periodo } = argumentos;
  if (producto_ids) return { producto_ids, categorias: null, periodo, orden: null, limite: null };
  if (categorias === null) return { producto_ids: null, categorias: null, periodo, orden, limite: cuantos };
  const filas = Array.isArray(resultado.categorias) ? resultado.categorias : [];
  const delCatalogo = [...new Set([
    ...textos(filas.map((f) => (typeof f === "object" && f !== null ? (f as { categoria?: unknown }).categoria : undefined))),
    ...textos(resultado.categorias_sin_ventas),
  ])];
  return delCatalogo.length ? { producto_ids: null, categorias: delCatalogo, periodo, orden: null, limite: cuantos } : null;
}
