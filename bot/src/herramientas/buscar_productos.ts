import { normalizar } from "../normalizar";
import { intercalar, nombreCoincide, sinonimosPara, soloDirectas, textoDeBusqueda } from "./busqueda";
import { columnas, ErrorHerramienta, type Contexto, type Definicion } from "./comun";

export const definicion = {
  name: "buscar_productos",
  description:
    "Busca productos del bar por nombre. Devuelve hasta 10 con su id, categoría, precio actual, si es una " +
    "presentación de otro producto y cuál es su producto base. Úsala antes de `ventas` o `existencias` cuando " +
    "el dueño nombra un producto, y para preguntas de precio.",
  strict: true,
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["texto"],
    properties: {
      texto: {
        type: "string",
        description: "Nombre o parte del nombre, como lo escribió el dueño o como lo traduce el diccionario.",
      },
    },
  },
} as const satisfies Definicion;

export interface Argumentos {
  texto: string;
}

const COLUMNAS = [
  "producto_id", "nombre", "categoria", "activo", "es_derivado", "producto_base_id", "producto_base",
  "factor", "precio_venta_actual", "coincidencia",
] as const;

/** §4.4: texto normalizado (§1.3) y sin la «s» final; de 2 a 60 caracteres. */
export function textoBuscado(texto: string): string {
  const normalizado = normalizar(texto);
  if (normalizado.length < 2) throw new ErrorHerramienta("texto_muy_corto", { minimo: 2 });
  if (normalizado.length > 60) throw new ErrorHerramienta("texto_muy_largo", { maximo: 60 });
  return textoDeBusqueda(texto);
}

/**
 * Busca por nombre (§4.6). Si alguna fila de la base es coincidencia directa, devuelve
 * solo las directas. Si ninguna lo es, aplica los sinónimos del habla del bar y dice cuáles
 * usó en `sinonimos`; los productos son entonces los de esas búsquedas. Si ningún sinónimo
 * aplica, quedan las filas que haya dado la base.
 *
 * Cada fila dice en `nombre_coincide` si es lo que se nombró (`exacto`) o solo se le parece
 * (`parcial`: «Michelada gallo» o «Gallo litro» al buscar «gallo»), para que el modelo no
 * agregue productos que el dueño no nombró.
 */
export async function ejecutar({ texto }: Argumentos, contexto: Contexto) {
  const buscado = textoBuscado(texto);
  const buscar = (valor: string) => contexto.consultor.consulta("buscar_productos", { texto: valor });
  const [encontradas, datos_hasta] = await Promise.all([buscar(buscado), contexto.datosHasta()]);
  const directas = soloDirectas(buscado, encontradas, (f) => String(f.nombre));
  const sinonimos = directas.length ? [] : sinonimosPara(texto, buscado);
  const filas = directas.length ? directas
    : sinonimos.length
      ? intercalar(await Promise.all(sinonimos.flatMap((s) => s.busquedas).map(buscar)), (f) => f.producto_id)
      : encontradas;
  const buscados = [buscado, ...sinonimos.flatMap((s) => s.busquedas)];
  return {
    texto_buscado: buscado,
    productos: filas.map((f) => ({ ...columnas(f, COLUMNAS), nombre_coincide: nombreCoincide(String(f.nombre), buscados) })),
    ...(sinonimos.length ? { sinonimos } : {}),
    datos_hasta,
  };
}

/** Cuántos productos devuelve como mucho la búsqueda (`buscar_productos.sql`). */
const MAX_ENCONTRADOS = 10;

/**
 * Lo que se recuerda de una búsqueda para el seguimiento (A2-03): los ids de los productos
 * que encontró. El texto buscado NO: lo escribe el modelo con palabras del dueño.
 */
export function efectivos(_argumentos: Argumentos, resultado: Record<string, unknown>): { producto_ids: number[] } | null {
  const productos = Array.isArray(resultado.productos) ? resultado.productos : [];
  const producto_ids = [...new Set(productos
    .map((p) => (typeof p === "object" && p !== null ? (p as { producto_id?: unknown }).producto_id : undefined))
    .filter((id): id is number => Number.isSafeInteger(id) && (id as number) >= 1))].slice(0, MAX_ENCONTRADOS);
  return producto_ids.length ? { producto_ids } : null;
}
