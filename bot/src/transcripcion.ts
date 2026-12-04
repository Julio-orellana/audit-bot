/**
 * Transcripción de una nota de voz (007 plan §2): OpenAI `gpt-transcribe` por `fetch`.
 *
 * No depende del Worker: el banco de voz la carga con Node (rutas con `.ts`). El audio y el
 * texto no se guardan ni se registran aquí, y las fallas salen como `ErrorModelo`, sin texto.
 */
import { ErrorModelo, esObjeto } from "./modelo/tipos.ts";
import { normalizar } from "./normalizar.ts";
import { SINONIMOS_PRODUCTOS } from "./sinonimos.ts";

export const URL_TRANSCRIPCION = "https://api.openai.com/v1/audio/transcriptions";
export const MODELO_TRANSCRIPCION = "gpt-transcribe";

/** Los formatos que acepta la API, por la extensión del archivo. */
const FORMATOS: ReadonlySet<string> = new Set(["flac", "mp3", "mp4", "mpeg", "mpga", "m4a", "ogg", "wav", "webm"]);

export interface Audio {
  bytes: Uint8Array<ArrayBuffer>;
  /** Con una extensión de `FORMATOS`: la API la usa para reconocer el formato. */
  nombre: string;
}

/** El nombre con que se envía un archivo, o `null` si la API no acepta su formato. Telegram manda las notas como `.oga`. */
export function nombreDeAudio(ruta: string): string | null {
  const extension = /\.([a-z0-9]+)$/i.exec(ruta)?.[1]?.toLowerCase() ?? "";
  const formato = extension === "oga" || extension === "opus" ? "ogg" : extension;
  return FORMATOS.has(formato) ? `nota.${formato}` : null;
}

/** Palabras de los pedidos que con ruido se oían como otra cosa («PDF» salió «Desde»). */
const PALABRAS_DE_COMANDO = ["PDF", "ayer", "antier", "quincena"];

/**
 * Las palabras que el dueño puede decir: las de los pedidos, los nombres del catálogo y los
 * apodos y abreviaturas del diccionario («la Quetza» va también sin el artículo). Sin repetidas y sin lo que hace que la API rechace la petición (`<`, `>` y saltos de línea).
 */
export function palabrasClave(catalogo: readonly string[]): string[] {
  const todas = [
    ...PALABRAS_DE_COMANDO,
    ...catalogo,
    ...SINONIMOS_PRODUCTOS.flatMap((e) => [...e.frases.map((f) => f.replace(/^(?:la|el|las|los) /, "")), ...(e.productos ?? []), ...(e.categorias ?? [])]),
  ];
  const unicas = new Map<string, string>();
  for (const palabra of todas) {
    const limpia = palabra.replace(/[<>\s]+/g, " ").trim();
    const clave = normalizar(limpia);
    if (clave !== "" && !unicas.has(clave)) unicas.set(clave, limpia);
  }
  return [...unicas.values()];
}

export interface Transcripcion {
  /** Vacío si no se oyó nada. */
  texto: string;
  /** La duración que cobró la API, si la informa. */
  segundos: number | null;
}

/**
 * Cómo terminó UNA petición a la API, para llevar su gasto (A5-03):
 *   - `cobrado`: contestó con el texto;
 *   - `rechazado`: contestó 4xx, es decir, que no la procesó;
 *   - `incierto`: no se sabe si la procesó (5xx, sin respuesta, se acabó el tiempo o una respuesta
 *     que no se entiende). Quien lleva el gasto la cuenta como gastada.
 */
export type Intento =
  | ({ cobro: "cobrado" } & Transcripcion)
  | { cobro: "rechazado"; error: ErrorModelo }
  | { cobro: "incierto"; error: ErrorModelo };

/** Una sola petición. Nunca lanza por una falla de la API: la devuelve en `error`, sin texto. */
export async function intentar(clave: string, audio: Audio, palabras: readonly string[], senal: AbortSignal): Promise<Intento> {
  let respuesta: Response;
  let json: unknown;
  try {
    const formulario = new FormData();
    formulario.append("model", MODELO_TRANSCRIPCION);
    formulario.append("file", new Blob([audio.bytes]), audio.nombre);
    formulario.append("languages[]", "es");
    for (const palabra of palabras) formulario.append("keywords[]", palabra);
    respuesta = await fetch(URL_TRANSCRIPCION, { method: "POST", headers: { authorization: `Bearer ${clave}` }, body: formulario, signal: senal });
    json = await respuesta.json().catch(() => null);
  } catch {
    return { cobro: "incierto", error: new ErrorModelo(senal.aborted ? "modelo_tiempo" : "modelo_red", undefined, null) };
  }
  if (!respuesta.ok) {
    const rechazado = respuesta.status >= 400 && respuesta.status < 500;
    return { cobro: rechazado ? "rechazado" : "incierto", error: new ErrorModelo("modelo_http", respuesta.status, rechazado ? undefined : null) };
  }
  if (!esObjeto(json) || typeof json.text !== "string") {
    return { cobro: "incierto", error: new ErrorModelo("modelo_respuesta", respuesta.status, null) };
  }
  const texto = json.text.replace(/\s+/g, " ").trim();
  const uso = esObjeto(json.usage) ? json.usage : {};
  return {
    cobro: "cobrado",
    // Un audio sin voz puede volver como «…» o «.».
    texto: /[\p{L}\p{N}]/u.test(texto) ? texto : "",
    segundos: typeof uso.seconds === "number" && uso.seconds > 0 ? uso.seconds : null,
  };
}

/** La documentación no dice cuántas palabras clave caben: si la API contesta 400 con ellas, se puede repetir sin ellas. */
export const repetirSinPistas = (intento: Intento, palabras: readonly string[]) =>
  intento.cobro === "rechazado" && intento.error.http === 400 && palabras.length > 0;

/**
 * Transcribe un audio, con un reintento sin palabras clave. Lanza `ErrorModelo`; con `usoConocido`
 * en `false`, la API pudo haber cobrado. Es para el banco de voz: el Worker lleva el gasto de cada
 * petición con `intentar` (`voz.ts`).
 */
export async function transcribir(
  clave: string | undefined, audio: Audio, palabras: readonly string[], senal: AbortSignal,
): Promise<Transcripcion> {
  if (!clave?.trim()) throw new ErrorModelo("modelo_config");
  let intento = await intentar(clave.trim(), audio, palabras, senal);
  if (repetirSinPistas(intento, palabras)) intento = await intentar(clave.trim(), audio, [], senal);
  if (intento.cobro !== "cobrado") throw intento.error;
  return { texto: intento.texto, segundos: intento.segundos };
}
