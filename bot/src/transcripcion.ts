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

async function pedir(clave: string, audio: Audio, palabras: readonly string[], senal: AbortSignal): Promise<Response> {
  const formulario = new FormData();
  formulario.append("model", MODELO_TRANSCRIPCION);
  formulario.append("file", new Blob([audio.bytes]), audio.nombre);
  formulario.append("languages[]", "es");
  for (const palabra of palabras) formulario.append("keywords[]", palabra);
  return fetch(URL_TRANSCRIPCION, { method: "POST", headers: { authorization: `Bearer ${clave}` }, body: formulario, signal: senal });
}

/** Transcribe un audio. Lanza `ErrorModelo`; con `usoConocido` en `false`, la API pudo haber cobrado. */
export async function transcribir(
  clave: string | undefined, audio: Audio, palabras: readonly string[], senal: AbortSignal,
): Promise<Transcripcion> {
  if (!clave?.trim()) throw new ErrorModelo("modelo_config");
  let respuesta: Response;
  let json: unknown;
  try {
    respuesta = await pedir(clave.trim(), audio, palabras, senal);
    // La documentación no dice cuántas palabras clave caben: si no las acepta, se va sin ellas.
    if (respuesta.status === 400 && palabras.length > 0) {
      await respuesta.body?.cancel();
      respuesta = await pedir(clave.trim(), audio, [], senal);
    }
    json = await respuesta.json().catch(() => null);
  } catch {
    throw new ErrorModelo(senal.aborted ? "modelo_tiempo" : "modelo_red", undefined, null);
  }
  if (!respuesta.ok) throw new ErrorModelo("modelo_http", respuesta.status);
  if (!esObjeto(json) || typeof json.text !== "string") throw new ErrorModelo("modelo_respuesta", respuesta.status, null);
  const texto = json.text.replace(/\s+/g, " ").trim();
  const uso = esObjeto(json.usage) ? json.usage : {};
  return {
    // Un audio sin voz puede volver como «…» o «.».
    texto: /[\p{L}\p{N}]/u.test(texto) ? texto : "",
    segundos: typeof uso.seconds === "number" && uso.seconds > 0 ? uso.seconds : null,
  };
}
