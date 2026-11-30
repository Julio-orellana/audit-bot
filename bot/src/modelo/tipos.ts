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
 * Falla de una petición al modelo. Solo lleva el código, el HTTP y los tokens ya
 * gastados: el mensaje del proveedor puede repetir la pregunta del dueño y la
 * excepción de `fetch` puede traer encabezados, así que ninguno sale de aquí.
 */
export class ErrorModelo extends Error {
  override name = "ErrorModelo";
  readonly codigo: CodigoModelo;
  /** Código HTTP del proveedor, con `modelo_http`. */
  readonly http: number | undefined;
  /** Tokens que el proveedor sí cobró antes de la falla (p. ej. una respuesta cortada). */
  readonly uso: Uso;

  constructor(codigo: CodigoModelo, http?: number, uso: Uso = SIN_USO) {
    super(codigo);
    this.codigo = codigo;
    this.http = http;
    this.uso = uso;
  }
}

/** Entero no negativo de un campo de `usage`; cualquier otra cosa cuenta 0. */
export function tokens(valor: unknown): number {
  return typeof valor === "number" && Number.isFinite(valor) && valor > 0 ? Math.round(valor) : 0;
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
    throw new ErrorModelo(senal.aborted ? "modelo_tiempo" : "modelo_red");
  }
  let json: unknown = null;
  try {
    json = JSON.parse(texto);
  } catch {
    if (respuesta.ok) throw new ErrorModelo("modelo_respuesta", respuesta.status);
  }
  return { http: respuesta.status, ok: respuesta.ok, json };
}
