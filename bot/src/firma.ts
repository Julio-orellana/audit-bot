/**
 * La firma del PDF a pedido (005 plan §1.1). Calcula lo mismo que `reporte/firma.py`: si
 * algo cambia allá, cambia aquí. Los vectores de prueba son los del plan.
 *
 * El repositorio es público y las entradas del flujo se ven: el chat no viaja. Viaja
 * `destino_ref`, que solo se puede resolver con el secreto.
 */

/** Las entradas que se firman, en orden alfabético: el orden del mensaje. */
export const ENTRADAS = ["categorias", "desde", "destino_ref", "emitido", "hasta", "pedido_id", "productos"] as const;
export type Entradas = Record<(typeof ENTRADAS)[number], string>;

/** Menos caracteres que estos no es un secreto: `reporte/firma.py` tampoco lo acepta. */
export const SECRETO_MINIMO = 32;
const LARGO_REF = 22;

const codificador = new TextEncoder();

/**
 * La normalización del secreto (005 plan §1.1), la misma de `reporte/firma.py`. De los extremos se
 * recortan SOLO el espacio ASCII (U+0020) y los saltos de línea (U+000A y U+000D), que es lo que
 * deja un copiar y pegar. No se usa `trim()`: en JavaScript y en Python recorta caracteres
 * distintos (U+FEFF, U+0085…), y con ellos el mismo secreto daba dos firmas.
 */
const RECORTE = /^[ \n\r]+|[ \n\r]+$/g;

/**
 * Lo que no puede quedar en un extremo después de recortar: controles (también el tabulador),
 * espacios que no son el ASCII y caracteres que no se ven. Es una lista explícita de códigos, y no
 * una categoría de Unicode, para que los dos lenguajes decidan igual con cualquier versión.
 */
const INVISIBLES =
  "\\u0000-\\u001f\\u007f-\\u00a0\\u00ad\\u1680\\u180e\\u2000-\\u200f\\u2028-\\u202f\\u205f-\\u206f\\u3000\\ufeff\\ufff9-\\ufffb";
const EXTREMO_INVALIDO = new RegExp(`^[${INVISIBLES}]|[${INVISIBLES}]$`, "u");
/** Media pareja suelta de UTF-16: no tiene una sola escritura en UTF-8. Con «u» no coincide con un emoji completo. */
const SUSTITUTO_SUELTO = /[\ud800-\udfff]/u;

export type SecretoInvalido = "falta" | "extremos" | "codificacion" | "corto";

/** Por qué no sirve `PDF_FIRMA_SECRETO`, o el secreto ya normalizado. */
export function revisarSecreto(valor: string | undefined): { secreto: string } | { invalido: SecretoInvalido } {
  const secreto = (valor ?? "").replace(RECORTE, "");
  if (secreto === "") return { invalido: "falta" };
  if (SUSTITUTO_SUELTO.test(secreto)) return { invalido: "codificacion" };
  if (EXTREMO_INVALIDO.test(secreto)) return { invalido: "extremos" };
  return [...secreto].length >= SECRETO_MINIMO ? { secreto } : { invalido: "corto" };
}

/**
 * `PDF_FIRMA_SECRETO` normalizado, o `null` si no sirve: falta, es muy corto, o empieza o termina
 * con un carácter que no se ve y que no es de los que se recortan. Un Worker no tiene arranque:
 * se comprueba en el primer pedido, que falla con el aviso fijo a Julio y sin llamar a GitHub.
 */
export function secretoDeFirma(valor: string | undefined): string | null {
  const revisado = revisarSecreto(valor);
  return "secreto" in revisado ? revisado.secreto : null;
}

/** HMAC-SHA256 en base64url sin relleno (43 caracteres). El secreto se usa como texto. */
async function hmac(secreto: string, mensaje: string): Promise<string> {
  const clave = await crypto.subtle.importKey("raw", codificador.encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const resumen = new Uint8Array(await crypto.subtle.sign("HMAC", clave, codificador.encode(mensaje)));
  return btoa(String.fromCharCode(...resumen)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** `destino_ref`: el chat id como texto decimal, firmado y recortado. */
export async function referencia(secreto: string, chatId: number): Promise<string> {
  return (await hmac(secreto, String(chatId))).slice(0, LARGO_REF);
}

/**
 * `pedido_id` (A5-13): la identidad estable de un pedido. Sale del chat y del mensaje que lo pidió,
 * así que es la misma en cada intento de dispararlo y si el mensaje se retoma, y distinta para
 * cada mensaje. El flujo la reclama una sola vez antes de leer la base: un pedido repetido dentro
 * de la vigencia de su firma no envía otro PDF. Sin el secreto no dice nada del chat ni del mensaje.
 */
export async function identidadDelPedido(secreto: string, chatId: number, mensaje: number | string): Promise<string> {
  return (await hmac(secreto, `pedido:${chatId}:${mensaje}`)).slice(0, LARGO_REF);
}

/** La firma de las siete entradas: una línea `clave=valor` por entrada, también las vacías, sin salto final. */
export function firmar(secreto: string, entradas: Entradas): Promise<string> {
  return hmac(secreto, ENTRADAS.map((clave) => `${clave}=${entradas[clave]}`).join("\n"));
}

/** La hora del pedido como la espera el flujo: UTC, al segundo y con «Z» (`2026-12-02T15:04:05Z`). */
export function escribirEmitido(instante: Date): string {
  return `${instante.toISOString().slice(0, 19)}Z`;
}
