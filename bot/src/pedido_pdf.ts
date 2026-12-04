/**
 * Lo que el servidor entiende por sí solo de un PDF a pedido (005), sin modelo:
 *   - «todo», «todos los productos», «general»… es un pedido sin producto ni categoría (R8);
 *   - «¿ya está mi pdf?» pregunta por uno ya pedido: no pide otro (R9);
 *   - «mándamelo en pdf» pide el de la consulta anterior, con su período (R10).
 *
 * Sin la base ni KV. El banco lo carga con Node: rutas con `.ts`.
 */
import { resolver, type PeriodoModelo } from "./herramientas/periodo.ts";
import {
  buscarProductoOCategoria, buscarSinonimos, ESTADO_DE_UN_PDF, palabrasDe, palabrasSinEntender, palabrasSueltas, pideQueLoManden,
} from "./sinonimos.ts";
import type { ConsultaAnterior } from "./textos";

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
  ESTADO_DE_UN_PDF,
  /\ben que (?:estado )?(?:va|anda|esta|quedo)\b/,
  /\b(?:esta|sigue) (?:listo|pendiente|en (?:proceso|camino|preparacion))\b/,
  /\bya (?:(?:se|me|lo) )+(?:mando|mandaron|envio|enviaron|hizo|genero|preparo|pidio)\b/,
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

// ------------------------------------------------------------------ «en pdf», después de una respuesta (R10)

const EN_PDF = /\b(?:(?:en|a) (?:(?:un|formato|archivo|documento) )*|\w+l[oa]s? )pdf\b/;
/** «pásalo», «mándemelo», «convertirlo», «hágalo»… */
const VERBO_DE_PEDIR =
  /^(?:(?:mand|pas|envi|gener|prepar|arm|sac|saqu|convert|conviert)[aei]r?s?|(?:hag|hac|haz|pon|pong|d)[ae]?r?)(?:me|nos)?(?:l[oa]s?)?$/;
const ACOMPANA_EN_PDF: ReadonlySet<string> = new Set([
  "pdf", "en", "a", "y", "un", "formato", "archivo", "documento", "eso", "esa", "ese", "esto", "lo", "la", "los", "las", "el", "mismo", "misma",
  "me", "ahora", "tambien", "mejor", "si", "ok", "por", "favor", "porfa", "gracias", "puede", "puedes", "podes", "podria", "quiero", "quisiera",
  "necesito", "ser", "bueno",
]);

/** «en pdf», «mándamelo en pdf», «¿y en pdf?»: el mensaje entero pide en PDF lo que se acaba de contestar. */
export function pideLoAnteriorEnPdf(texto: string): boolean {
  const t = palabrasDe(texto).join(" ").replace(/\btodo (?=es[oa]\b)/, "");
  return EN_PDF.test(t) && t.split(" ").every((p) => ACOMPANA_EN_PDF.has(p) || VERBO_DE_PEDIR.test(p));
}

type DelPdf = { producto_ids: number[] | null; categorias: string[] | null; periodo: PeriodoModelo };

const SIN_PARTES = { n: null, dia_semana: null, mes: null, anio: null, desde: null, hasta: null };
const fecha = (iso: string) => {
  const [anio, mes, dia] = iso.split("-").map(Number) as [number, number, number];
  return { dia, mes, anio };
};

/** El período de una consulta, o `null` si no tiene (una búsqueda de precio, o existencias junto a otra consulta). */
function periodoDe({ funcion, parametros }: ConsultaAnterior): PeriodoModelo | undefined {
  if (funcion === "ventas" || funcion === "resumen" || funcion === "perdidas") return (parametros as { periodo: PeriodoModelo }).periodo;
  // Lo que muestra `pendientes_revision`: los últimos 7 días.
  return funcion === "pendientes_revision" ? { tipo: "ultimos_n_dias", ...SIN_PARTES, n: 7 } : undefined;
}

/**
 * El PDF de la consulta anterior: sus productos o categorías y sus mismos días, resueltos con la
 * hora en que se hizo (`en`): «ayer» sigue siendo el mismo día después de medianoche. Con
 * `periodo` en `null` falta la fecha. `null`: eran cosas que no caben en un solo PDF.
 */
export function pdfDeLoAnterior(anteriores: readonly ConsultaAnterior[], en: Date): DelPdf | null {
  const filtros = anteriores.map((a) => a.parametros as Partial<DelPdf>);
  // Si una era de todo el negocio, el PDF también.
  const deTodo = filtros.some((f) => !f.producto_ids?.length && !f.categorias?.length);
  const producto_ids = deTodo ? [] : [...new Set(filtros.flatMap((f) => f.producto_ids ?? []))];
  const categorias = deTodo ? [] : [...new Set(filtros.flatMap((f) => f.categorias ?? []))];
  if (producto_ids.length > 0 && categorias.length > 0) return null;

  const conPeriodo = anteriores.map(periodoDe).filter((p) => p !== undefined);
  // Las existencias son de hoy.
  if (conPeriodo.length === 0 && anteriores.some((a) => a.funcion === "existencias")) conPeriodo.push({ tipo: "hoy", ...SIN_PARTES });
  const dias = new Map(conPeriodo.map((p) => resolver(p, en)).map((r) => [`${r.desde} ${r.hasta}`, r]));
  const unico = dias.size === 1 ? [...dias.values()][0]! : null;
  return {
    producto_ids: producto_ids.length > 0 ? producto_ids : null,
    categorias: categorias.length > 0 ? categorias : null,
    periodo: unico && { tipo: "rango", ...SIN_PARTES, desde: fecha(unico.desde), hasta: fecha(unico.hasta) },
  };
}

/** Contesta «¿de qué fecha quiere el PDF?» con una fecha del diccionario y nada más («de ayer»). */
export function respondeFecha(texto: string): PeriodoModelo {
  const [c, ...mas] = buscarSinonimos(texto);
  if (c?.clase !== "periodo" || mas.length > 0 || c.entrada.soloSinOtraFecha || c.entrada.periodo.tipo === "futuro") return null;
  // «la semana antepasada» no tiene período propio: la resuelve el modelo.
  if (/\b(?:otra|antepasada)\b/.test(c.frase) || !palabrasSueltas(texto).every((p) => RELLENO.has(p))) return null;
  return { ...SIN_PARTES, ...c.entrada.periodo } as PeriodoModelo;
}
