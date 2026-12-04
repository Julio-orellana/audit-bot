/**
 * Errores de las herramientas, con códigos cerrados. Va aparte de `comun.ts` para que
 * `periodo.ts` se pueda cargar sin la base de datos: el banco lo importa con Node, que no
 * lee los .sql ni acepta sintaxis de TypeScript que genere código. Por lo mismo, aquí los
 * `import` son solo de tipos y las clases no usan propiedades de parámetro.
 */
import type { CodigoBase } from "../consultas";

/** Códigos cerrados de error. El modelo los lee; nunca llevan el mensaje de la base. */
export const CODIGOS_ERROR = [
  "herramienta_desconocida",
  "argumentos_invalidos",
  // fechas.ts
  "periodo_invalido", "fecha_invalida", "rango_invertido", "fecha_futura", "periodo_demasiado_largo",
  // validación del servidor (§4.4)
  "texto_muy_corto", "texto_muy_largo",
  "ids_invalidos", "demasiados_productos", "demasiadas_categorias", "categoria_desconocida",
  // La pregunta acota las categorías y no queda claro cómo (A5-09): el servidor pregunta en lugar de consultar.
  "categoria_dudosa",
  "limite_fuera_de_rango",
  // consultas.ts
  "base_no_disponible", "base_rol_incorrecto", "base_version_incompatible", "base_tiempo_agotado", "base_error",
  "error_interno",
] as const satisfies readonly (string | CodigoBase)[];

export type CodigoError = (typeof CODIGOS_ERROR)[number];

/** Datos seguros que acompañan a un error: límites, nombres del catálogo, el campo. */
export type DetalleError = Record<string, string | number | readonly string[]>;

export class ErrorHerramienta extends Error {
  override name = "ErrorHerramienta";
  readonly codigo: CodigoError;
  readonly detalle: DetalleError;

  constructor(codigo: CodigoError, detalle: DetalleError = {}) {
    super(codigo);
    this.codigo = codigo;
    this.detalle = detalle;
  }
}
