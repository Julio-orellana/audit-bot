/**
 * `pedir_pdf` (005 T7): qué PDF quiere el dueño. No consulta cifras ni envía nada: valida
 * con las reglas de `ventas`, resuelve el período a fechas y pone los nombres del catálogo.
 * El pedido lo hace después el servidor (`pdf.ts`), y el PDF lo arma y lo manda el flujo
 * `pdf-a-pedido.yml`.
 *
 * No está en CONTRATO §4: no lee ninguna consulta nueva y su resultado no lleva cifras.
 */
import { conAjustes, ErrorHerramienta, ids, idsDeCategorias, type Contexto, type Definicion } from "./comun";
import { ajustesDePeriodo, ESQUEMA_PERIODO, resolver, type PeriodoModelo } from "./periodo";

/** Los topes de `reporte/a_pedido.py`. */
export const MAX_PRODUCTOS = 5;
export const MAX_CATEGORIAS = 3;
export const MAX_DIAS = 92;

export const definicion = {
  name: "pedir_pdf",
  description:
    "Pide un PDF, que le llega al dueño al chat en uno o dos minutos. Solo si el dueño dijo PDF. Una sola llamada " +
    "por mensaje, con todo lo que nombró. Sin productos ni categorías es el reporte de todo el negocio.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["producto_ids", "categorias", "periodo"],
    properties: {
      producto_ids: {
        anyOf: [{ type: "array", items: { type: "integer" } }, { type: "null" }],
        description: "De 1 a 5 ids que devolvió buscar_productos. null si pidió por categoría o no nombró ninguno.",
      },
      categorias: {
        anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }],
        description:
          "De 1 a 3 nombres de categoría tal como están en el catálogo. null si pidió por productos o no nombró ninguna. " +
          "Nunca junto con producto_ids.",
      },
      periodo: ESQUEMA_PERIODO,
    },
  },
} as const satisfies Definicion;

export interface Argumentos {
  producto_ids: number[] | null;
  categorias: string[] | null;
  periodo: PeriodoModelo;
}

export interface Resultado {
  periodo_resuelto: { desde: string; hasta: string; etiqueta: string };
  /** Los productos base, como en `ventas`: es lo que muestra el PDF. */
  productos: { producto_id: number; producto: string }[];
  /** Las categorías del catálogo: los ids y los nombres. */
  categoria_ids: number[];
  categorias: string[];
  /** Varios días sin producto ni categoría: no hay PDF de eso y hay que preguntar de qué lo quiere. */
  falta_producto: boolean;
}

const DIA_MS = 86_400_000;
const dias = (desde: string, hasta: string) => Math.round((Date.parse(hasta) - Date.parse(desde)) / DIA_MS) + 1;

/** El producto base de cada id, sin repetidos y en el orden pedido: [gallo, cubetazo gallo] es gallo. */
async function productosBase(producto_ids: number[], contexto: Contexto): Promise<Resultado["productos"]> {
  const filas = await contexto.consultor.consulta("existencias", {
    producto_ids, categoria_ids: null, orden: null, limite: null,
  });
  const porId = new Map(filas.map((f) => [Number(f.producto_id), f]));
  const bases = new Map<number, string>();
  for (const id of producto_ids) {
    const fila = porId.get(id);
    if (fila === undefined) throw new ErrorHerramienta("ids_invalidos");
    bases.set(Number(fila.producto_base_id), String(fila.producto_base));
  }
  return [...bases].map(([producto_id, producto]) => ({ producto_id, producto }));
}

export async function ejecutar(argumentos: Argumentos, contexto: Contexto) {
  const producto_ids = ids(argumentos.producto_ids, MAX_PRODUCTOS);
  // `ventas` ignora las categorías si hay productos. Aquí saldría un PDF de menos cosas que
  // las pedidas: se devuelve el error para que el modelo corrija la llamada.
  if (producto_ids !== null && argumentos.categorias?.length) throw new ErrorHerramienta("argumentos_invalidos", { campo: "$.categorias" });
  const periodo_resuelto = resolver(argumentos.periodo, contexto.ahora);
  const cuantos = dias(periodo_resuelto.desde, periodo_resuelto.hasta);
  if (cuantos > MAX_DIAS) throw new ErrorHerramienta("periodo_demasiado_largo", { maximo: MAX_DIAS });

  const categorias = await idsDeCategorias(argumentos.categorias, contexto, { ventas: true });
  if (categorias !== null && categorias.ids.length > MAX_CATEGORIAS) {
    throw new ErrorHerramienta("demasiadas_categorias", { maximo: MAX_CATEGORIAS });
  }
  const productos = producto_ids === null ? [] : await productosBase(producto_ids, contexto);
  return conAjustes({
    periodo_resuelto, productos,
    categoria_ids: categorias?.ids ?? [], categorias: categorias?.nombres ?? [],
    // `a_pedido.py` reenvía el reporte diario de un día; de varios, necesita saber de qué.
    falta_producto: productos.length === 0 && categorias === null && cuantos > 1,
  } satisfies Resultado, ajustesDePeriodo(argumentos.periodo));
}

/**
 * Para el seguimiento solo se recuerda el pedido al que le falta de qué es: así «de gallos»
 * contesta «¿de qué producto o categoría?» con el mismo período. Uno ya pedido no se
 * recuerda: «¿y ayer?» no debe pedir otro PDF.
 */
export function efectivos({ periodo }: Argumentos, resultado: Record<string, unknown>): Argumentos | null {
  return resultado.falta_producto === true ? { producto_ids: null, categorias: null, periodo } : null;
}
