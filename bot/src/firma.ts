/**
 * La firma del PDF a pedido (005 plan §1.1). Calcula lo mismo que `reporte/firma.py`: si
 * algo cambia allá, cambia aquí. Los vectores de prueba son los del plan.
 *
 * El repositorio es público y las entradas del flujo se ven: el chat no viaja. Viaja
 * `destino_ref`, que solo se puede resolver con el secreto.
 */

/** Las entradas que se firman, en orden alfabético: el orden del mensaje. */
export const ENTRADAS = ["categorias", "desde", "destino_ref", "emitido", "hasta", "productos"] as const;
export type Entradas = Record<(typeof ENTRADAS)[number], string>;

/** Menos caracteres que estos no es un secreto: `reporte/firma.py` tampoco lo acepta. */
export const SECRETO_MINIMO = 32;
const LARGO_REF = 22;

const codificador = new TextEncoder();

/** `PDF_FIRMA_SECRETO` sin espacios ni saltos en los extremos, o `null` si falta o es muy corto. */
export function secretoDeFirma(valor: string | undefined): string | null {
  const secreto = valor?.trim() ?? "";
  return [...secreto].length >= SECRETO_MINIMO ? secreto : null;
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

/** La firma de las seis entradas: una línea `clave=valor` por entrada, también las vacías, sin salto final. */
export function firmar(secreto: string, entradas: Entradas): Promise<string> {
  return hmac(secreto, ENTRADAS.map((clave) => `${clave}=${entradas[clave]}`).join("\n"));
}

/** La hora del pedido como la espera el flujo: UTC, al segundo y con «Z» (`2026-12-02T15:04:05Z`). */
export function escribirEmitido(instante: Date): string {
  return `${instante.toISOString().slice(0, 19)}Z`;
}
