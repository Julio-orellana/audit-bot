/**
 * La interfaz común de los dos proveedores del modelo (003-T9, spec R2).
 *
 * Un `Adaptador` hace UNA petición al proveedor con la conversación completa y
 * devuelve un `Turno`. No guarda estado: las rondas, los tiempos límite y el costo
 * los lleva `conversar.ts`, igual para OpenAI y para Anthropic.
 *
 * Todo `modelo/` lo carga también el banco con Node solo (`npm run banco`): los `import`
 * llevan `.ts` y no se usa sintaxis de TypeScript que genere código (propiedades de
 * parámetro, `enum`, `namespace`).
 */
import type { Definicion } from "../herramientas/comun.ts";

export type Proveedor = "openai" | "anthropic";

/** Una llamada a herramienta que pidió el modelo. */
export interface Llamada {
  /** `call_id` (OpenAI) o `tool_use.id` (Anthropic): une la llamada con su resultado. */
  id: string;
  nombre: string;
  /** Los argumentos ya leídos del JSON. `null` si el proveedor mandó algo que no es JSON. */
  argumentos: unknown;
}

export interface ResultadoLlamada {
  id: string;
  nombre: string;
  /** El resultado de la herramienta, como JSON en texto. */
  contenido: string;
  /** La herramienta devolvió `{ error: … }`. */
  esError: boolean;
}

export type Mensaje =
  | { rol: "usuario"; texto: string }
  | {
      rol: "asistente";
      texto: string;
      llamadas: readonly Llamada[];
      /**
       * Lo que devolvió el proveedor, tal cual (`output` de OpenAI o `content` de Anthropic).
       * Se reenvía sin tocar: ahí van los elementos de razonamiento, que los dos
       * proveedores piden devolver junto con los resultados de las herramientas.
       * Sin `crudo` (historial reconstruido), el adaptador arma el turno con `texto` y `llamadas`.
       */
      crudo?: unknown;
    }
  | { rol: "resultados"; resultados: readonly ResultadoLlamada[] };

export interface Solicitud {
  instrucciones: string;
  mensajes: readonly Mensaje[];
  herramientas: readonly Definicion[];
  /** `false` en la petición final: el modelo ya no puede pedir herramientas y tiene que redactar. */
  permitirHerramientas: boolean;
  /** `false`: como mucho una llamada por turno (lo usa el banco, que compara una sola). */
  paralelas: boolean;
  /** Tope de tokens de salida de esta petición (spec R2). */
  maxTokensSalida: number;
}

/** Tokens que informa el proveedor en `usage`. */
export interface Uso {
  entrada: number;
  salida: number;
}

export const SIN_USO: Uso = Object.freeze({ entrada: 0, salida: 0 });

export interface Turno {
  texto: string;
  llamadas: Llamada[];
  uso: Uso;
  /** Para reenviarlo en el `Mensaje` de asistente. */
  crudo: unknown;
}

export interface Adaptador {
  readonly proveedor: Proveedor;
  /** `MODELO_ID`. */
  readonly modelo: string;
  /** Una petición. Lanza `ErrorModelo`; nunca otra cosa. */
  pedir(solicitud: Solicitud, senal: AbortSignal): Promise<Turno>;
}

/** Códigos cerrados de las fallas del modelo. Van al registro; nunca llevan texto. */
export const CODIGOS_MODELO = [
  "modelo_config",      // proveedor desconocido, falta MODELO_ID o falta la clave
  "modelo_tiempo",      // pasó el tiempo límite de la petición o el presupuesto total
  "modelo_red",         // fetch falló antes de tener respuesta
  "modelo_http",        // el proveedor contestó con un código que no es 2xx
  "modelo_respuesta",   // 2xx, pero el cuerpo no tiene la forma esperada
  "modelo_incompleto",  // se cortó por el tope de tokens de salida
  "modelo_rechazo",     // el proveedor se negó a contestar
  "modelo_rondas",      // siguió pidiendo herramientas con las herramientas ya cerradas
] as const;

export type CodigoModelo = (typeof CODIGOS_MODELO)[number];

/**
 * Los campos `type`, `code` y `param` del error que devolvió el proveedor: identificadores
 * cortos («invalid_request_error», «input[3]»), nunca su `message`, que puede repetir la
 * entrada. Lo que no parece un identificador se descarta.
 */
export interface DetalleProveedor {
  tipo?: string;
  codigo?: string;
  param?: string;
}

const IDENTIFICADOR = /^[A-Za-z0-9_.:\[\]-]{1,80}$/;

/** Lee `{ error: { type, code, param } }` del cuerpo de un error del proveedor (OpenAI o Anthropic). */
export function detalleDelProveedor(json: unknown): DetalleProveedor | undefined {
  const error = esObjeto(json) && esObjeto(json.error) ? json.error : null;
  if (error === null) return undefined;
  const detalle: DetalleProveedor = {};
  const campo = (valor: unknown) => (typeof valor === "string" && IDENTIFICADOR.test(valor) ? valor : undefined);
  const tipo = campo(error.type);
  const codigo = campo(error.code);
  const param = campo(error.param);
  if (tipo) detalle.tipo = tipo;
  if (codigo) detalle.codigo = codigo;
  if (param) detalle.param = param;
  return Object.keys(detalle).length > 0 ? detalle : undefined;
}

/**
 * Falla de una petición al modelo. Solo lleva el código, el HTTP, los tokens ya
 * gastados y, con `modelo_http`, los identificadores del error (`DetalleProveedor`): el
 * mensaje del proveedor puede repetir la pregunta del dueño y la excepción de `fetch`
 * puede traer encabezados, así que ninguno sale de aquí.
 */
export class ErrorModelo extends Error {
  override name = "ErrorModelo";
  readonly codigo: CodigoModelo;
  /** Código HTTP del proveedor, con `modelo_http`. */
  readonly http: number | undefined;
  /** Tokens que el proveedor sí cobró antes de la falla (p. ej. una respuesta cortada). */
  readonly uso: Uso;
  /**
   * `false`: no se sabe cuánto cobró el proveedor (la petición se cortó, falló la red o la
   * respuesta no trae `usage`). Quien lleva el gasto cuenta entonces la cota de esa
   * petición, nunca cero (A2-05).
   */
  readonly usoConocido: boolean;
  /** Con `modelo_http`: `type`, `code` y `param` del error del proveedor, si los mandó. */
  readonly detalle: DetalleProveedor | undefined;

  /** `uso` en `null`: costo desconocido. */
  constructor(codigo: CodigoModelo, http?: number, uso: Uso | null = SIN_USO, detalle?: DetalleProveedor) {
    super(codigo);
    this.codigo = codigo;
    this.http = http;
    this.uso = uso ?? SIN_USO;
    this.usoConocido = uso !== null;
    this.detalle = detalle;
  }
}

/** Entero no negativo de un campo de `usage`; cualquier otra cosa cuenta 0. */
export function tokens(valor: unknown): number {
  return typeof valor === "number" && Number.isFinite(valor) && valor > 0 ? Math.round(valor) : 0;
}

/** Un campo obligatorio de `usage`: `null` si no es un número de tokens (el costo no se da por cero, A2-05). */
export function tokensInformados(valor: unknown): number | null {
  return typeof valor === "number" && Number.isFinite(valor) && valor >= 0 ? Math.round(valor) : null;
}

const codificador = new TextEncoder();
/** Lo que agrega el proveedor al armar la petición (marcas de cada mensaje y de las herramientas). */
const MARGEN_TOKENS = 256;

/**
 * Cota superior de los tokens de entrada de una petición (A2-05): los bytes UTF-8 de todo
 * lo que se envía. Un token nunca ocupa menos de un byte, así que el proveedor no puede
 * contar más tokens que esto; lo normal es que cuente unas 3 o 4 veces menos.
 */
export function cotaTokensEntrada(solicitud: Pick<Solicitud, "instrucciones" | "mensajes" | "herramientas">): number {
  const enviado = JSON.stringify([solicitud.instrucciones, solicitud.mensajes, solicitud.herramientas]);
  return codificador.encode(enviado).length + MARGEN_TOKENS;
}

export function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/** Argumentos de una llamada: el JSON leído, o `null` si no se pudo leer. */
export function leerArgumentos(texto: unknown): unknown {
  if (typeof texto !== "string") return null;
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

/**
 * `fetch` con las fallas ya traducidas a `ErrorModelo`. El cuerpo se lee aquí para
 * que el tiempo límite cubra también la descarga.
 */
export async function pedirJson(
  url: string,
  encabezados: Record<string, string>,
  cuerpo: unknown,
  senal: AbortSignal,
): Promise<{ http: number; ok: boolean; json: unknown }> {
  let respuesta: Response;
  let texto: string;
  try {
    respuesta = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...encabezados },
      body: JSON.stringify(cuerpo),
      signal: senal,
    });
    texto = await respuesta.text();
  } catch {
    // La petición pudo llegar al proveedor y cobrarse: el costo queda como desconocido.
    throw new ErrorModelo(senal.aborted ? "modelo_tiempo" : "modelo_red", undefined, null);
  }
  let json: unknown = null;
  try {
    json = JSON.parse(texto);
  } catch {
    if (respuesta.ok) throw new ErrorModelo("modelo_respuesta", respuesta.status, null);
  }
  return { http: respuesta.status, ok: respuesta.ok, json };
}
