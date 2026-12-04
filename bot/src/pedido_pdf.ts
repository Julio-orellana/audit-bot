/**
 * Lo que el servidor entiende por sí solo de un PDF a pedido (005), sin modelo:
 *   - «todo», «todos los productos», «general»… es un pedido sin producto ni categoría (R8);
 *   - «¿ya está mi pdf?» pregunta por uno ya pedido: no pide otro (R9).
 *
 * Sin la base ni KV. El banco lo carga con Node: rutas con `.ts`.
 */
import { buscarProductoOCategoria, buscarSinonimos, palabrasDe, palabrasSinEntender, palabrasSueltas, pideQueLoManden } from "./sinonimos.ts";

/** Con una de estas palabras, y sin nombrar nada más, el PDF es de todo el negocio. */
const TODO: ReadonlySet<string> = new Set([
  "todo", "todos", "toda", "todas", "general", "completo", "completa", "entero", "entera", "reporte",
]);
/** «eso», «el mismo»: hablan de algo que ya se dijo, y lo sabe el modelo. */
const DE_ANTES = /\b(?:es[eao]s?|mism[oa]s?|anterior)\b/;
/** Lo que puede acompañar a «todo» en una respuesta corta: «de todos los productos, por favor». */
const RELLENO: ReadonlySet<string> = new Set([
  "el", "la", "lo", "los", "las", "un", "uno", "de", "del", "en", "con", "y", "si", "pues", "por", "favor", "porfa", "gracias",
  "producto", "productos", "categoria", "categorias", "cosas", "negocio", "bar", "pdf", "quiero", "dame", "deme", "mandame", "mandeme",
]);

/** ¿Contesta «todo» a «¿de qué producto o categoría?»? El mensaje entero, para no confundirlo con otra pregunta. */
export function respondeTodo(texto: string): boolean {
  const lista = palabrasDe(texto);
  return lista.some((p) => TODO.has(p)) && lista.every((p) => TODO.has(p) || RELLENO.has(p));
}

/**
 * ¿Contesta con un producto o una categoría y nada más («de cervezas»)? Con un PDF pendiente es un
 * pedido de PDF. «¿cuántas cervezas hay?» o «borrá las cervezas» dicen otra cosa.
 */
export function respondeDeQue(texto: string): boolean {
  return buscarProductoOCategoria(texto).length > 0 && buscarSinonimos(texto, ["intencion"]).length === 0
    && palabrasSueltas(texto).every((p) => RELLENO.has(p));
}

/** En un pedido de PDF: ¿dice que es de todo y no nombra ningún producto ni categoría? */
export function pideTodo(texto: string): boolean {
  const lista = palabrasDe(texto);
  return lista.some((p) => TODO.has(p)) && !DE_ANTES.test(lista.join(" ")) && buscarProductoOCategoria(texto).length === 0
    && palabrasSinEntender(texto).every((p) => TODO.has(p) || RELLENO.has(p));
}

/** Preguntas que, con la palabra «PDF», son por uno ya pedido. */
const POR_UNO_PEDIDO = [
  /\bcuanto (?:tiempo|rato|(?:se |le )?(?:tarda|demora))\b/,
  /\bcuanto (?:le )?falta (?:para|al?|el|mi|su)\b/,
  /\bya (?:casi )?(?:esta|estara|estuvo|salio|llego|viene|termino|(?:lo |me lo )?(?:tiene|tienes|tenes))\b/,
  /\bque (?:paso|pasa|hubo|onda) con (?:(?:lo de|el|mi|su|ese) ?)*(?:reporte en |archivo )?pdf\b/,
  /\bno (?:me |nos )?(?:(?:ha|han) (?:llegado|venido)|llega|llego|viene|vino|aparece)\b/,
  /\bdonde (?:esta|quedo|anda)\b/,
  /\bcomo va (?:el|mi|su) pdf\b/,
];
/** «¿a qué hora llega el PDF?», «¿y el reporte?»: sin uno en preparación, hablan del de cada mañana. */
const QUIZAS = [/\b(?:a que hora|cuando) (?:me )?(?:sale|llega|viene|esta|estara)\b/, /^y (?:el|mi) (?:pdf|reporte)$/];
/** Sin decir «PDF», solo si es el mensaje entero. */
const SOLO_ESO = /^(?:ya esta(?: listo)?|(?:todavia |aun )?no (?:me )?(?:ha llegado|llega|llego)(?: nada| todavia| aun)?)$/;
const QUIZAS_SOLO_ESO =
  /^(?:(?:en )?cuanto (?:tiempo|falta|(?:se )?tarda)|que paso|ya casi|ya viene|ya llega|(?:a que hora|cuando) llega)$/;
/** El reporte de cada mañana no es uno pedido. */
const EL_DE_CADA_MANANA = /\b(?:diario|cada manana|todos los dias|todas las mananas)\b/;

/**
 * ¿Pregunta por un PDF que ya pidió? `siempre`: se contesta haya o no uno en preparación.
 * `en_curso`: solo si lo hay; si no, es una pregunta como cualquiera. `null`: no pregunta eso.
 */
export function preguntaPorSuPdf(texto: string): "siempre" | "en_curso" | null {
  const t = palabrasDe(texto).join(" ");
  if (pideQueLoManden(texto) || EL_DE_CADA_MANANA.test(t)) return null;
  if (SOLO_ESO.test(t)) return "siempre";
  const porUnoPedido = POR_UNO_PEDIDO.some((r) => r.test(t));
  if (/\bpdf\b/.test(t) && porUnoPedido) return "siempre";
  if (QUIZAS_SOLO_ESO.test(t)) return "en_curso";
  return /\b(?:pdf|reporte)\b/.test(t) && (porUnoPedido || QUIZAS.some((r) => r.test(t))) ? "en_curso" : null;
}
