import { normalizar } from "../normalizar";
import { esCoincidenciaDirecta, intercalar, sinonimosPara, textoDeBusqueda } from "./busqueda";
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
 * Busca por nombre. Solo si no hay ninguna coincidencia directa aplica los sinónimos del
 * habla del bar, y dice cuáles usó en `sinonimos`; los productos son entonces los de esas
 * búsquedas. Si ningún sinónimo aplica, quedan las filas que haya dado la base.
 */
export async function ejecutar({ texto }: Argumentos, contexto: Contexto) {
  const buscado = textoBuscado(texto);
  const buscar = (valor: string) => contexto.consultor.consulta("buscar_productos", { texto: valor });
  const [encontradas, datos_hasta] = await Promise.all([buscar(buscado), contexto.datosHasta()]);
  const directa = encontradas.some((f) => esCoincidenciaDirecta(buscado, String(f.nombre)));
  const sinonimos = directa ? [] : sinonimosPara(texto, buscado);
  const filas = sinonimos.length
    ? intercalar(await Promise.all(sinonimos.flatMap((s) => s.busquedas).map(buscar)), (f) => f.producto_id)
    : encontradas;
  return {
    texto_buscado: buscado,
    productos: filas.map((f) => columnas(f, COLUMNAS)),
    ...(sinonimos.length ? { sinonimos } : {}),
    datos_hasta,
  };
}
