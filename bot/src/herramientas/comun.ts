/**
 * Piezas comunes de las herramientas del modelo (CONTRATO §4).
 */
import { ErrorBase, type CodigoBase, type Consultor, type Fila, type NombreConsulta, type Valores } from "../consultas";
import { normalizar, sinPlural } from "../normalizar";

/** El subconjunto de JSON Schema que admiten los dos proveedores en modo estricto (§4.1). */
export interface Esquema {
  type?: "object" | "array" | "string" | "integer" | "null";
  description?: string;
  enum?: readonly string[];
  anyOf?: readonly Esquema[];
  properties?: Readonly<Record<string, Esquema>>;
  required?: readonly string[];
  additionalProperties?: false;
  items?: Esquema;
}

/** Lo que se le entrega al modelo: `parameters` (OpenAI) o `input_schema` (Anthropic). */
export interface Definicion {
  name: string;
  description: string;
  strict: true;
  parameters: Esquema;
}

/** Códigos cerrados de error. El modelo los lee; nunca llevan el mensaje de la base. */
export const CODIGOS_ERROR = [
  "herramienta_desconocida",
  "argumentos_invalidos",
  // fechas.ts
  "periodo_invalido", "fecha_invalida", "rango_invertido", "fecha_futura", "periodo_demasiado_largo",
  // validación del servidor (§4.4)
  "texto_muy_corto", "texto_muy_largo",
  "ids_invalidos", "demasiados_productos", "demasiadas_categorias", "categoria_desconocida",
  "productos_y_categorias", "orden_no_aplica", "limite_no_aplica", "limite_fuera_de_rango",
  // consultas.ts
  "base_no_disponible", "base_rol_incorrecto", "base_version_incompatible", "base_tiempo_agotado", "base_error",
  "error_interno",
] as const satisfies readonly (string | CodigoBase)[];

export type CodigoError = (typeof CODIGOS_ERROR)[number];

/** Datos seguros que acompañan a un error: límites, nombres del catálogo, el campo. */
export type DetalleError = Record<string, string | number | readonly string[]>;

export class ErrorHerramienta extends Error {
  override name = "ErrorHerramienta";
  constructor(readonly codigo: CodigoError, readonly detalle: DetalleError = {}) {
    super(codigo);
  }
}

export interface ResultadoError {
  error: { codigo: CodigoError } & DetalleError;
}

// ------------------------------------------------------------------ validación del esquema

function tipoDe(valor: unknown): string {
  if (valor === null) return "null";
  if (Array.isArray(valor)) return "array";
  if (Number.isInteger(valor)) return "integer";
  return typeof valor;
}

/**
 * Comprueba `valor` contra el esquema. Devuelve la ruta del primer problema o `null`.
 * El modo estricto del proveedor ya lo garantiza; esto es la defensa del servidor.
 */
export function errorDeEsquema(esquema: Esquema, valor: unknown, ruta = "$"): string | null {
  if (esquema.anyOf) {
    return esquema.anyOf.some((opcion) => errorDeEsquema(opcion, valor, ruta) === null) ? null : ruta;
  }
  if (esquema.type && tipoDe(valor) !== esquema.type) return ruta;
  if (esquema.enum && !esquema.enum.includes(valor as string)) return ruta;
  if (esquema.type === "array" && esquema.items) {
    const lista = valor as unknown[];
    for (let i = 0; i < lista.length; i++) {
      const error = errorDeEsquema(esquema.items, lista[i], `${ruta}[${i}]`);
      if (error) return error;
    }
  }
  if (esquema.type === "object") {
    const objeto = valor as Record<string, unknown>;
    if (Object.getPrototypeOf(objeto) !== Object.prototype && Object.getPrototypeOf(objeto) !== null) return ruta;
    const propiedades = esquema.properties ?? {};
    for (const clave of Object.keys(objeto)) {
      if (!Object.hasOwn(propiedades, clave)) return `${ruta}.${clave}`;
    }
    for (const clave of esquema.required ?? []) {
      if (!Object.hasOwn(objeto, clave)) return `${ruta}.${clave}`;
    }
    for (const [clave, sub] of Object.entries(propiedades)) {
      if (Object.hasOwn(objeto, clave)) {
        const error = errorDeEsquema(sub, objeto[clave], `${ruta}.${clave}`);
        if (error) return error;
      }
    }
  }
  return null;
}

// ------------------------------------------------------------------ contexto de una conversación

/** Lo que recibe cada herramienta: la base y la hora del mensaje. */
export interface Contexto {
  consultor: Consultor;
  ahora: Date;
  /** `corte.sql`, una vez por contexto. */
  datosHasta(): Promise<string | null>;
  /** `categorias.sql`, una vez por contexto. */
  categorias(): Promise<CategoriaCatalogo[]>;
}

export interface CategoriaCatalogo {
  categoria_id: number;
  categoria: string;
  categoria_busqueda: string;
}

export function crearContexto(consultor: Consultor, ahora = new Date()): Contexto {
  let corte: Promise<string | null> | null = null;
  let catalogo: Promise<CategoriaCatalogo[]> | null = null;
  return {
    consultor,
    ahora,
    datosHasta() {
      corte ??= consultor.consulta("corte").then(([fila]) => horaGuatemala(fila?.ultimo_en_servidor));
      return corte;
    },
    categorias() {
      catalogo ??= consultor.consulta<Fila & CategoriaCatalogo>("categorias").then((filas) =>
        filas.map(({ categoria_id, categoria, categoria_busqueda }) => ({ categoria_id, categoria, categoria_busqueda })),
      );
      return catalogo;
    },
  };
}

// ------------------------------------------------------------------ formato de las filas

const PARTES_GUATEMALA = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Guatemala", calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  timeZoneName: "longOffset",
});

/** Un instante como hora de Guatemala con su desfase: `2026-11-18T23:48:00-06:00`. */
export function horaGuatemala(valor: unknown): string | null {
  if (!(valor instanceof Date) || Number.isNaN(valor.getTime())) return null;
  const p = Object.fromEntries(PARTES_GUATEMALA.formatToParts(valor).map((x) => [x.type, x.value]));
  const desfase = p.timeZoneName === "GMT" ? "+00:00" : String(p.timeZoneName).replace("GMT", "");
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${desfase}`;
}

/** Copia solo las columnas pedidas y pasa cada instante a hora de Guatemala. */
export function columnas<C extends string>(fila: Fila, nombres: readonly C[]): Record<C, unknown> {
  const salida = {} as Record<C, unknown>;
  for (const nombre of nombres) {
    const valor = fila[nombre];
    salida[nombre] = valor instanceof Date ? horaGuatemala(valor) : valor;
  }
  return salida;
}

/** Máximo de filas que devuelve una herramienta (§4.1). */
export const MAX_FILAS = 20;

// ------------------------------------------------------------------ validaciones comunes

export function limite(valor: number | null, porDefecto: number, maximo = MAX_FILAS): number {
  if (valor === null) return porDefecto;
  if (!Number.isSafeInteger(valor) || valor < 1 || valor > maximo) {
    throw new ErrorHerramienta("limite_fuera_de_rango", { minimo: 1, maximo });
  }
  return valor;
}

/** Ids únicos y válidos, en el orden dado. Una lista vacía cuenta como `null`. */
export function ids(valor: number[] | null, maximo: number): number[] | null {
  if (valor === null || valor.length === 0) return null;
  if (!valor.every((id) => Number.isSafeInteger(id) && id >= 1)) throw new ErrorHerramienta("ids_invalidos");
  const unicos = [...new Set(valor)];
  if (unicos.length > maximo) throw new ErrorHerramienta("demasiados_productos", { maximo });
  return unicos;
}

/**
 * Nombres de categoría → ids, con `categorias.sql` (§4.4). Compara normalizado (§1.3) y,
 * si no coincide, sin la «s» final («Cerveza» encuentra «Cervezas»). Una que no existe
 * devuelve error con los nombres válidos. Una lista vacía cuenta como `null`.
 */
export async function idsDeCategorias(
  valor: string[] | null,
  contexto: Contexto,
  maximo = 10,
): Promise<{ ids: number[]; nombres: string[] } | null> {
  if (valor === null || valor.length === 0) return null;
  const pedidas = [...new Set(valor.map(normalizar))];
  if (pedidas.length > maximo) throw new ErrorHerramienta("demasiadas_categorias", { maximo });
  const catalogo = await contexto.categorias();
  const idsEncontrados = new Set<number>();
  const nombres = new Set<string>();
  const desconocidas: string[] = [];
  for (const pedida of pedidas) {
    let coinciden = catalogo.filter((c) => c.categoria_busqueda === pedida);
    if (coinciden.length === 0) {
      coinciden = catalogo.filter((c) => sinPlural(c.categoria_busqueda) === sinPlural(pedida));
    }
    if (coinciden.length === 0) desconocidas.push(pedida);
    for (const c of coinciden) {
      idsEncontrados.add(c.categoria_id);
      nombres.add(c.categoria);
    }
  }
  if (desconocidas.length) {
    throw new ErrorHerramienta("categoria_desconocida", {
      desconocidas,
      validas: [...new Set(catalogo.map((c) => c.categoria))],
    });
  }
  return { ids: [...idsEncontrados], nombres: [...nombres] };
}

/** Convierte cualquier falla en un error con código cerrado. */
export function aResultadoError(error: unknown): ResultadoError {
  if (error instanceof ErrorHerramienta) return { error: { ...error.detalle, codigo: error.codigo } };
  if (error instanceof ErrorBase) return { error: { codigo: error.codigo } };
  return { error: { codigo: "error_interno" } };
}

export type { Consultor, NombreConsulta, Valores, Fila };
