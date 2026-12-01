/**
 * Guarda de cifras (003-T10, spec R1, plan §5, CA-5).
 *
 * Antes de enviar una respuesta redactada por el modelo se extraen TODAS sus cifras
 * —dinero, cantidades, porcentajes, días, fechas y horas, en cifras o en palabras— y cada
 * una se busca en lo único que puede respaldarla, SEGÚN SU TIPO:
 *
 *   - una cifra con «Q» (o seguida de «quetzales»): solo en los campos de dinero de los resultados;
 *   - una cantidad: solo en los campos de cantidad;
 *   - un porcentaje («15%», «15 por ciento»): solo en los campos de porcentaje;
 *   - una fecha o una hora: solo en los campos de fecha (el período resuelto, `datos_hasta`
 *     y las fechas de las filas, como la del último conteo);
 *   - «N días»: en los días que abarca un período resuelto o en un campo de cantidad.
 *
 * Qué tipo tiene cada campo está en un solo lugar: `campos.ts`. Un campo sin tipo no
 * respalda nada. Los textos de la base (nombres, motivos, etiquetas) respaldan las cifras
 * que traen escritas, cada una con el tipo con que está escrita. El resultado de una
 * herramienta que dio error no respalda nada: sus límites («de 1 a 20») y los nombres que
 * repite son datos de la validación, no del negocio (A2-01).
 *
 * LA PREGUNTA DEL DUEÑO (A2-01, decisión de Julio del 29/11/2026). Un número que escribió
 * el dueño solo respalda ESE MISMO dato, con su tipo: «los 5 más vendidos» si pidió «el
 * top cinco», «Q1,000» si preguntó «¿ya llegamos a Q1,000?». Nunca cambia de tipo (un «3»
 * de la pregunta no respalda «Q3») y nunca vale como lo que se vendió, lo que queda, lo que
 * se ganó o lo que se perdió: si la respuesta lo afirma así («se vendieron 40», «quedan
 * 40», «Q1,000 de ganancia») y los resultados no lo traen, queda sin respaldo. Esa última
 * parte mira las palabras pegadas a la cifra (`afirmaUnDato`): es una red para las formas
 * directas, no un lector de frases.
 *
 * Si una sola cifra no tiene respaldo, la respuesta del modelo NO se envía: quien llama
 * responde con la plantilla de `plantilla.ts`, armada solo con los resultados.
 *
 * Los números se comparan por valor, no por cómo están escritos: «Q1,234.50» y
 * «1234.5 quetzales» son la misma cifra; «11:48 p. m.» respalda «23:48». El signo no
 * cuenta («bajó Q50» contra una diferencia de −50). Una fecha se compara entera: «18 de
 * octubre» no la respalda un 18 de noviembre.
 *
 * Lo que la guarda NO hace: comprobar que una cifra de los RESULTADOS esté junto al concepto
 * correcto (que «Q146» sea la ganancia y no el costo). Eso lo miden las instrucciones y el banco.
 */
import { tipoDeCampo, type TipoCampo } from "./campos";
import { instanteEnGuatemala } from "./formato";

/**
 * Una cifra normalizada, con su tipo:
 *   `q:<número>` dinero · `c:<número>` cantidad · `p:<número>` porcentaje · `d:<número>` días ·
 *   `h:<hora>:<minutos>` · `f:<año>-<mes>-<día>` (con `*` en lo que no se escribió).
 */
export type Cifra = string;

type TipoNumero = "q" | "c" | "p" | "d";

// ------------------------------------------------------------------ normalización

/** `"0575.00"` → `"575"`, `"0.50"` → `"0.5"`, `"00"` → `"0"`. Sin pasar por `number`. */
export function numeroCanonico(texto: string): string {
  let [entero = "", fraccion = ""] = texto.split(".");
  entero = entero.replace(/^0+(?=\d)/, "");
  fraccion = fraccion.replace(/0+$/, "");
  return fraccion ? `${entero || "0"}.${fraccion}` : entero || "0";
}

const numero = (tipo: TipoNumero, texto: string): Cifra => `${tipo}:${numeroCanonico(texto)}`;
const hora = (h: number, minutos: string): Cifra => `h:${h}:${minutos}`;
const fecha = (anio?: number, mes?: number, dia?: number): Cifra => `f:${anio ?? "*"}-${mes ?? "*"}-${dia ?? "*"}`;

/** Una hora respalda su forma de 24 h y la de 12 h: 23:48 → «23:48» y «11:48». */
function variantesDeHora(h: number, minutos: string): Cifra[] {
  return [...new Set([hora(h, minutos), hora(h % 12 || 12, minutos)])];
}

// ------------------------------------------------------------------ números en palabras

const UNIDADES: Record<string, number> = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
};
const DIECES: Record<string, number> = {
  cero: 0, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22,
  veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28,
  veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
};
const CIENTOS: Record<string, number> = {
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600,
  seiscientas: 600, setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800,
  novecientos: 900, novecientas: 900,
};
const MULTIPLOS: Record<string, number> = { mil: 1000, millon: 1_000_000, millones: 1_000_000 };
/** «un», «uno» y «una» solos son artículos; solo cuentan dentro de un número («treinta y un»). */
const ARTICULOS = new Set(["un", "uno", "una"]);

/**
 * Palabras que dicen una cantidad o un cálculo sin escribir un número («el doble»,
 * «una docena»). No hay con qué respaldarlas: su sola presencia bloquea la respuesta.
 */
const CANTIDAD_SIN_NUMERO = /\b(?:doble|triple|mitad|tercio|tercios|docena|docenas|decena|decenas|centenar|centenares|millar|millares)\b/g;

type Palabra = { valor: number; clase: "unidad" | "diez" | "ciento" | "multiplo"; articulo: boolean };

function comoPalabra(texto: string): Palabra | null {
  if (Object.hasOwn(UNIDADES, texto)) return { valor: UNIDADES[texto]!, clase: "unidad", articulo: ARTICULOS.has(texto) };
  if (Object.hasOwn(DIECES, texto)) return { valor: DIECES[texto]!, clase: "diez", articulo: false };
  if (Object.hasOwn(CIENTOS, texto)) return { valor: CIENTOS[texto]!, clase: "ciento", articulo: false };
  if (Object.hasOwn(MULTIPLOS, texto)) return { valor: MULTIPLOS[texto]!, clase: "multiplo", articulo: false };
  return null;
}

/** ¿Se puede agregar `p` a lo que ya se lleva del grupo (`actual`, de 0 a 999)? */
function cabe(p: Palabra, actual: number, trasY: boolean): boolean {
  if (trasY) {
    // «treinta y uno»: «y» solo une una decena redonda (30 a 90) con una unidad.
    const decenas = actual % 100;
    return p.clase === "unidad" && decenas >= 30 && decenas % 10 === 0;
  }
  if (p.clase === "multiplo") return true;
  if (p.clase === "ciento") return actual === 0;
  // «ciento veinte», «ciento uno», «mil dos»: lo anterior tiene que terminar en 00.
  return actual % 100 === 0;
}

const SOLO_ESPACIOS = /^ +$/;

export interface NumeroEnPalabras {
  valor: number;
  /** Dónde empieza y dónde termina en el texto. */
  inicio: number;
  fin: number;
}

/** Los números escritos con palabras en un texto ya en minúsculas y sin tildes, con su lugar. */
export function numerosEnPalabrasConLugar(texto: string): NumeroEnPalabras[] {
  const palabras = [...texto.matchAll(/[a-zñ]+/g)].map((m) => ({
    texto: m[0], inicio: m.index, fin: m.index + m[0].length, numero: comoPalabra(m[0]),
  }));
  const pegada = (i: number) => i > 0 && SOLO_ESPACIOS.test(texto.slice(palabras[i - 1]!.fin, palabras[i]!.inicio));

  const encontrados: NumeroEnPalabras[] = [];
  let total = 0;
  let actual = 0;
  let cuantas = 0;
  let soloArticulo = false;
  let inicio = 0;
  let fin = 0;
  const cerrar = () => {
    if (cuantas > 0 && !soloArticulo) encontrados.push({ valor: total + actual, inicio, fin });
    total = actual = cuantas = 0;
    soloArticulo = false;
  };
  const agregar = (p: Palabra, i: number) => {
    if (p.clase === "multiplo") {
      total += (actual || 1) * p.valor;
      actual = 0;
    } else {
      actual += p.valor;
    }
    if (cuantas === 0) inicio = palabras[i]!.inicio;
    fin = palabras[i]!.fin;
    soloArticulo = cuantas === 0 && p.articulo;
    cuantas++;
  };

  for (let i = 0; i < palabras.length; i++) {
    const p = palabras[i]!.numero;
    if (cuantas > 0) {
      if (p && pegada(i) && cabe(p, actual, false)) {
        agregar(p, i);
        continue;
      }
      const siguiente = palabras[i + 1]?.numero;
      if (palabras[i]!.texto === "y" && pegada(i) && siguiente && pegada(i + 1) && cabe(siguiente, actual, true)) {
        agregar(siguiente, i + 1);
        i++;
        continue;
      }
      cerrar();
    }
    if (p) agregar(p, i);
  }
  cerrar();
  return encontrados;
}

/** Los números escritos con palabras en un texto ya en minúsculas y sin tildes. */
export function numerosEnPalabras(texto: string): number[] {
  return numerosEnPalabrasConLugar(texto).map((n) => n.valor);
}

// ------------------------------------------------------------------ extracción

const TILDES: Record<string, string> = { á: "a", é: "e", í: "i", ó: "o", ú: "u", ü: "u" };

/**
 * Fracciones, superíndices, números en círculo y romanos de un solo signo («½», «²», «①», «Ⅳ»).
 * Se marcan antes de normalizar: la forma compatible los convertiría en dígitos sueltos.
 */
const SIGNO_NUMERICO = /[\p{No}\p{Nl}]/gu;
const MARCA = "\u{e000}";

/** Para analizar: forma compatible (dígitos de ancho completo → ASCII), minúsculas y sin tildes. */
function paraAnalizar(texto: string): string {
  return texto
    .replace(SIGNO_NUMERICO, MARCA)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[áéíóúü]/g, (letra) => TILDES[letra]!)
    .replace(/[−‒–—]/g, "-");
}

const MESES: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};
const MES = Object.keys(MESES).join("|");
const SEMANA = "lunes|martes|miercoles|jueves|viernes|sabado|domingo";

const INSTANTE = /(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?/g;
const FECHA_ISO = /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/g;
/** «18/11/2026», «18/11/26» y «18/11». */
const FECHA_BARRAS = /(?<![\d/.,])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g;
/** «18-11-2026». Sin el año no es una fecha: «2-3» puede ser cualquier cosa. */
const FECHA_GUIONES = /(?<![\d.,-])(\d{1,2})-(\d{1,2})-(\d{4})(?![\d-])/g;
const HORA = /(?<![\d:.,])(\d{1,2}):(\d{2})(?::\d{2})?(?![\d:])/g;
/**
 * «18 de noviembre», «18 de noviembre de 2026» y, pegados delante, los días que comparten
 * el mes: «16 al domingo 22 de noviembre», «16 y 17 de noviembre», «16, 17 y 18 de noviembre».
 * Solo esas formas: un número suelto antes de una fecha («67, el miércoles 18…») sigue
 * siendo una cantidad.
 */
const FECHA_LARGA = new RegExp(
  `(?<![\\d.,:])((?:(?:\\d{1,2}\\s*,\\s*)*\\d{1,2}\\s+y\\s+|\\d{1,2}\\s+al\\s+(?:(?:${SEMANA})\\s+)?)?)` +
  `(\\d{1,2})\\s+de\\s+(${MES})\\b(?:\\s+del?\\s+(\\d{4})(?!\\d))?`, "g");
/** «del 1 al 15», sin mes. */
const RANGO_DE_DIAS = /\bdel\s+(\d{1,2})\s+al\s+(\d{1,2})(?!\d|[.,:]\d)/g;
/** «el lunes 16» y «el día 18», sin mes. */
const DIA_SUELTO = new RegExp(`\\b(?:${SEMANA}|dia)\\s+(\\d{1,2})(?!\\d|[.,:]\\d)`, "g");
const MES_Y_ANIO = new RegExp(`\\b(${MES})\\s+del?\\s+(\\d{4})(?!\\d)`, "g");
/** «en 2026», «el año 2026». Un «de 2026» suelto no: puede ser una cantidad. */
const ANIO = /\b(?:en|ano)\s+((?:19|20)\d{2})(?!\d|[.,:]\d)/g;
/** Miles con coma y decimales con punto, como el PDF (`1,234.50`); o un decimal con coma (`12,5`). */
const NUMERO = /\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+,\d{1,2}(?![\d,])|\d+(?:\.\d+)?/g;
/** Dígitos de otras escrituras (no se convierten a ASCII) y los signos marcados arriba. */
const DIGITO_RARO = /[\p{N}\u{e000}]/gu;

const diaValido = (dia: number) => dia >= 1 && dia <= 31;
const mesValido = (mes: number) => mes >= 1 && mes <= 12;

/**
 * El tipo de un número por lo que tiene pegado: «Q» delante o «quetzales» detrás es
 * dinero; «%» o «por ciento», porcentaje; «días», días. Lo demás es una cantidad.
 */
function tipoPorContexto(texto: string, inicio: number, fin: number): TipoNumero {
  let i = inicio - 1;
  while (i >= 0 && (texto[i] === " " || texto[i] === "-" || texto[i] === "+")) i--;
  if (i >= 0 && texto[i] === "q" && !(i > 0 && /[a-zñ0-9]/.test(texto[i - 1]!))) return "q";
  const despues = texto.slice(fin, fin + 16);
  if (/^\s*quetzal(?:es)?\b/.test(despues)) return "q";
  if (/^\s*(?:%|por ciento\b)/.test(despues)) return "p";
  if (/^\s*dias?\b/.test(despues)) return "d";
  return "c";
}

export interface Extraccion {
  /** En el orden en que aparecen en el texto. */
  cifras: Cifra[];
  /** Dónde está cada cifra de `cifras` en `analizado`: `[inicio, fin]`. */
  lugares: [number, number][];
  /** El texto tal como se analizó (minúsculas, sin tildes): a él se refieren los `lugares`. */
  analizado: string;
  /** Cantidades que no se pueden normalizar («el doble», dígitos de otra escritura). */
  sinValor: number;
}

/**
 * Todas las cifras de un texto libre, cada una con su tipo. Se usa igual para la
 * respuesta del modelo, para la pregunta y para los textos de los resultados (nombres
 * de producto, etiquetas, motivos): así lo que se copia tal cual siempre coincide.
 */
export function extraerCifras(texto: string): Extraccion {
  const original = paraAnalizar(texto);
  let resto = original;
  const encontradas: { lugar: number; fin: number; cifra: Cifra }[] = [];
  /** Busca `patron` en lo que queda. Lo que `usar` acepta se borra para los pasos siguientes. */
  const pasar = (patron: RegExp, usar: (m: RegExpExecArray) => Cifra[] | null) => {
    const tramos: [number, number][] = [];
    for (const m of resto.matchAll(patron)) {
      const cifras = usar(m);
      if (cifras === null) continue;
      for (const cifra of cifras) encontradas.push({ lugar: m.index, fin: m.index + m[0].length, cifra });
      tramos.push([m.index, m.index + m[0].length]);
    }
    for (const [a, b] of tramos) resto = resto.slice(0, a) + " ".repeat(b - a) + resto.slice(b);
  };
  const unDia = (anio: number | undefined, mes: number | undefined, dia: number): Cifra[] | null =>
    diaValido(dia) && (mes === undefined || mesValido(mes)) ? [fecha(anio, mes, dia)] : null;

  // 1. Fechas y horas. El desfase de un instante («-06:00») no es una cifra.
  pasar(INSTANTE, (m) => {
    const dia = unDia(Number(m[1]), Number(m[2]), Number(m[3]));
    return dia && [...dia, ...variantesDeHora(Number(m[4]), m[5]!)];
  });
  pasar(FECHA_ISO, (m) => unDia(Number(m[1]), Number(m[2]), Number(m[3])));
  pasar(FECHA_BARRAS, (m) => {
    const anio = m[3] === undefined ? undefined : m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return unDia(anio, Number(m[2]), Number(m[1]));
  });
  pasar(FECHA_GUIONES, (m) => unDia(Number(m[3]), Number(m[2]), Number(m[1])));
  pasar(HORA, (m) => variantesDeHora(Number(m[1]), m[2]!));
  pasar(FECHA_LARGA, (m) => {
    const mes = MESES[m[3]!]!;
    const anio = m[4] === undefined ? undefined : Number(m[4]);
    const dias = [...[...m[1]!.matchAll(/\d{1,2}/g)].map((d) => Number(d[0])), Number(m[2])];
    return dias.every(diaValido) ? dias.map((dia) => fecha(anio, mes, dia)) : null;
  });
  pasar(RANGO_DE_DIAS, (m) => {
    const dias = [Number(m[1]), Number(m[2])];
    return dias.every(diaValido) ? dias.map((dia) => fecha(undefined, undefined, dia)) : null;
  });
  pasar(DIA_SUELTO, (m) => unDia(undefined, undefined, Number(m[1])));
  pasar(MES_Y_ANIO, (m) => [fecha(Number(m[2]), MESES[m[1]!]!)]);
  pasar(ANIO, (m) => [fecha(Number(m[1]))]);

  // 2. Números en cifras, con el tipo que les da lo que tienen pegado.
  pasar(NUMERO, (m) => {
    const decimalConComa = /^\d+,\d{1,2}$/.test(m[0]);
    const valor = decimalConComa ? m[0].replace(",", ".") : m[0].replace(/,/g, "");
    return [numero(tipoPorContexto(original, m.index, m.index + m[0].length), valor)];
  });

  // 3. Lo que quede con valor numérico y no sea ASCII no se sabe leer: cuenta como sin respaldo.
  let sinValor = (resto.match(DIGITO_RARO) ?? []).length;

  // 4. Números en palabras («quince», «treinta y dos»). «por ciento» es el signo %, no un cien.
  pasar(/\bpor ciento\b/g, () => []);
  sinValor += (resto.match(CANTIDAD_SIN_NUMERO) ?? []).length;
  for (const n of numerosEnPalabrasConLugar(resto)) {
    encontradas.push({ lugar: n.inicio, fin: n.fin, cifra: numero(tipoPorContexto(original, n.inicio, n.fin), String(n.valor)) });
  }

  encontradas.sort((a, b) => a.lugar - b.lugar);
  return {
    cifras: encontradas.map((e) => e.cifra), lugares: encontradas.map((e) => [e.lugar, e.fin]), analizado: original, sinValor,
  };
}

// ------------------------------------------------------------------ respaldo

interface FechaParcial {
  anio?: number;
  mes?: number;
  dia?: number;
}

function partesDeFecha(cifra: Cifra): FechaParcial {
  const [anio, mes, dia] = cifra.slice(2).split("-").map((parte) => (parte === "*" ? undefined : Number(parte)));
  return {
    ...(anio === undefined ? {} : { anio }), ...(mes === undefined ? {} : { mes }), ...(dia === undefined ? {} : { dia }),
  };
}

/** Lo que puede respaldar una cifra, separado por tipo. */
export interface Respaldo {
  dinero: Set<string>;
  cantidad: Set<string>;
  porcentaje: Set<string>;
  /** Cuántos días abarca cada período resuelto (lo calcula el servidor con sus propias fechas). */
  dias: Set<string>;
  /** Horas, como `h:<hora>:<minutos>`. */
  horas: Set<Cifra>;
  fechas: FechaParcial[];
  /**
   * Las cifras que escribió el dueño en la pregunta, CON su tipo (`q:1000`, `c:5`, `d:3`,
   * `h:7:00`): cada una respalda solo la misma cifra de la respuesta.
   */
  pregunta: Set<Cifra>;
  /** El día, el mes y el año de las fechas de la pregunta, y sus números sueltos («el 15»): solo respaldan fechas. */
  fechasDeLaPregunta: Set<string>;
}

const NUMERO_EXACTO = /^-?(\d+(?:\.\d+)?)$/;
const FECHA_EXACTA = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANTE_SIN_DESFASE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;
const MS_POR_DIA = 86_400_000;

function diasDelPeriodo(desde: unknown, hasta: unknown): number | null {
  if (typeof desde !== "string" || typeof hasta !== "string") return null;
  const a = FECHA_EXACTA.exec(desde);
  const b = FECHA_EXACTA.exec(hasta);
  if (!a || !b) return null;
  const dias = (Date.UTC(+b[1]!, +b[2]! - 1, +b[3]!) - Date.UTC(+a[1]!, +a[2]! - 1, +a[3]!)) / MS_POR_DIA + 1;
  return Number.isInteger(dias) && dias >= 1 ? dias : null;
}

/** El valor de un campo numérico (dinero como texto `'575.00'`, cantidades como número), sin signo. */
function valorNumerico(valor: unknown): string | null {
  if (typeof valor === "number") return Number.isFinite(valor) ? numeroCanonico(String(Math.abs(valor))) : null;
  const partes = typeof valor === "string" ? NUMERO_EXACTO.exec(valor.trim()) : null;
  return partes ? numeroCanonico(partes[1]!) : null;
}

function agregarCifra(cifra: Cifra, respaldo: Respaldo): void {
  const valor = cifra.slice(2);
  switch (cifra[0]) {
    case "q": respaldo.dinero.add(valor); break;
    case "c": respaldo.cantidad.add(valor); break;
    case "p": respaldo.porcentaje.add(valor); break;
    case "d": respaldo.dias.add(valor); break;
    case "h": respaldo.horas.add(cifra); break;
    case "f": respaldo.fechas.push(partesDeFecha(cifra)); break;
  }
}

/** Un campo de fecha: un día (`2026-11-18`) o un instante, que se lee en hora de Guatemala. */
function agregarFecha(valor: string, respaldo: Respaldo): void {
  const dia = FECHA_EXACTA.exec(valor);
  if (dia) {
    respaldo.fechas.push({ anio: +dia[1]!, mes: +dia[2]!, dia: +dia[3]! });
    return;
  }
  const local = instanteEnGuatemala(valor);
  if (local) {
    const [anio, mes, diaDelMes] = local.dia.split("-").map(Number) as [number, number, number];
    respaldo.fechas.push({ anio, mes, dia: diaDelMes });
    for (const variante of variantesDeHora(local.hora, local.minutos)) respaldo.horas.add(variante);
    return;
  }
  // Sin desfase no hay cómo convertirlo: vale como está escrito.
  const partes = INSTANTE_SIN_DESFASE.exec(valor);
  if (!partes) return;
  respaldo.fechas.push({ anio: +partes[1]!, mes: +partes[2]!, dia: +partes[3]! });
  for (const variante of variantesDeHora(+partes[4]!, partes[5]!)) respaldo.horas.add(variante);
}

/**
 * Recorre un resultado y anota lo que respalda cada campo según su tipo (`campos.ts`).
 * Un campo sin tipo no se lee; su nombre queda en `sinTipo`.
 */
function recorrer(valor: unknown, tipo: TipoCampo, respaldo: Respaldo, sinTipo: Set<string>, profundidad = 0): void {
  if (profundidad > 12 || valor === null || valor === undefined) return;
  if (Array.isArray(valor)) {
    for (const elemento of valor) recorrer(elemento, tipo, respaldo, sinTipo, profundidad + 1);
    return;
  }
  if (typeof valor === "object") {
    const objeto = valor as Record<string, unknown>;
    if (tipo === "texto") {
      for (const hijo of Object.values(objeto)) recorrer(hijo, "texto", respaldo, sinTipo, profundidad + 1);
      return;
    }
    // Un objeto solo se abre si es un grupo o una medida (`vendio: { actual, anterior… }`).
    if (tipo !== "grupo" && tipo !== "dinero" && tipo !== "cantidad") return;
    // Un período resuelto respalda también cuántos días abarca («los últimos 7 días»).
    const dias = tipo === "grupo" ? diasDelPeriodo(objeto.desde, objeto.hasta) : null;
    if (dias !== null) respaldo.dias.add(String(dias));
    for (const [clave, hijo] of Object.entries(objeto)) {
      const tipoDelHijo = tipoDeCampo(clave, tipo);
      if (tipoDelHijo === undefined) sinTipo.add(clave);
      else recorrer(hijo, tipoDelHijo, respaldo, sinTipo, profundidad + 1);
    }
    return;
  }
  switch (tipo) {
    case "dinero": case "cantidad": case "porcentaje": {
      const numerico = valorNumerico(valor);
      if (numerico !== null) respaldo[tipo].add(numerico);
      break;
    }
    case "fecha":
      if (typeof valor === "string") agregarFecha(valor, respaldo);
      break;
    // Un texto suelto dentro de un grupo es un nombre del catálogo (`categorias: ["Cervezas"]`).
    case "texto": case "grupo":
      if (typeof valor === "string") for (const cifra of extraerCifras(valor).cifras) agregarCifra(cifra, respaldo);
      break;
  }
}

export interface Fuentes {
  /** Los resultados de las herramientas de esta conversación, tal como los vio el modelo. */
  resultados: readonly unknown[];
  /** El texto de la pregunta del dueño. */
  pregunta: string;
}

const esError = (resultado: unknown): boolean =>
  typeof resultado === "object" && resultado !== null && !Array.isArray(resultado)
  && typeof (resultado as { error?: unknown }).error === "object" && (resultado as { error?: unknown }).error !== null;

function respaldoVacio(): Respaldo {
  return {
    dinero: new Set(), cantidad: new Set(), porcentaje: new Set(), dias: new Set(), horas: new Set(),
    fechas: [], pregunta: new Set(), fechasDeLaPregunta: new Set(),
  };
}

/** Todo lo que puede respaldar una cifra de la respuesta, por tipo. */
export function cifrasConRespaldo(fuentes: Fuentes): Respaldo {
  const respaldo = respaldoVacio();
  const sinTipo = new Set<string>();
  for (const resultado of fuentes.resultados) {
    // Un resultado de error no respalda nada, traiga lo que traiga (A2-01).
    if (esError(resultado)) continue;
    recorrer(resultado, "grupo", respaldo, sinTipo);
  }
  for (const cifra of extraerCifras(fuentes.pregunta).cifras) {
    if (cifra[0] === "f") {
      for (const parte of Object.values(partesDeFecha(cifra))) respaldo.fechasDeLaPregunta.add(String(parte));
      continue;
    }
    respaldo.pregunta.add(cifra);
    // «¿y el 15?»: un número suelto de la pregunta puede ser el día o el año de una fecha.
    if (cifra[0] === "c") respaldo.fechasDeLaPregunta.add(cifra.slice(2));
  }
  return respaldo;
}

/** Los campos de un resultado que no tienen tipo en `campos.ts` (para las pruebas). */
export function camposSinTipo(resultado: unknown): string[] {
  const sinTipo = new Set<string>();
  recorrer(resultado, "grupo", respaldoVacio(), sinTipo);
  return [...sinTipo].sort();
}

// ---- una cifra de la pregunta no vale como dato del negocio (A2-01)

/** Dónde termina una frase: de ahí para atrás (o para adelante) ya no se mira. */
const CORTE_DE_FRASE = /[.;,\n()?!¿¡]/;
/** Hasta tres palabras antes de la cifra: «se vendieron», «quedan», «ganancia de», «total de». */
const MEDIDA_ANTES = /^(?:vend|venta|qued|existencia|inventario|bodega|ganancia|gano$|ganaron$|gana$|ganan$|perdi|cost|importe|total|ingres|entro$|entraron$|salio$|salieron$|llev|suma)/;
/** Justo antes de la cifra: «hay 40», «son 40», «van Q1,000». */
const VERBO_PEGADO = /^(?:hay|habia|son|es|fue|fueron|era|eran|va|van|vamos|tiene|tienen|tenemos)$/;
/** Después de la cifra: «40 vendidos», «40 Gallos vendidos», «Q300 de ganancia», «40 en bodega». */
const MEDIDA_DESPUES = /^(?:vendid|ganancia|perdid|costo|existencia|inventario|bodega|disponible|restante)/;
/** Entre la cifra y su medida: «40 unidades vendidas», «Q300 de ganancia». */
const SIN_PESO = new Set(["de", "en", "unidades", "unidad", "quetzales", "quetzal", "por", "ciento"]);

const palabrasDe = (texto: string) => texto.match(/[a-zñ]+/g) ?? [];

/**
 * ¿La respuesta da esta cifra como un dato del negocio? Mira solo las palabras pegadas a
 * ella, dentro de su frase: «se vendieron 40», «quedan 40», «Q300 de ganancia». «Los 5 más
 * vendidos» no lo es: ahí el 5 dice cuántos renglones hay, no cuánto se vendió.
 */
export function afirmaUnDato(analizado: string, inicio: number, fin: number): boolean {
  let desde = inicio;
  while (desde > 0 && !CORTE_DE_FRASE.test(analizado[desde - 1]!)) desde--;
  const antes = palabrasDe(analizado.slice(desde, inicio));
  // La «Q» pegada a la cifra es su tipo, no una palabra.
  if (antes.at(-1) === "q") antes.pop();
  if (antes.length > 0 && VERBO_PEGADO.test(antes.at(-1)!)) return true;
  if (antes.slice(-3).some((palabra) => MEDIDA_ANTES.test(palabra))) return true;

  let hasta = fin;
  while (hasta < analizado.length && !CORTE_DE_FRASE.test(analizado[hasta]!)) hasta++;
  const despues = palabrasDe(analizado.slice(fin, hasta)).filter((palabra) => !SIN_PESO.has(palabra));
  // «Los 5 más vendidos», «los 3 menos vendidos»: cuántos renglones, no cuánto se vendió.
  if (despues[0] === "mas" || despues[0] === "menos") return false;
  return despues.slice(0, 2).some((palabra) => MEDIDA_DESPUES.test(palabra));
}

/**
 * `afirmada`: la respuesta da la cifra como un dato del negocio (`afirmaUnDato`). Entonces
 * solo la respaldan los resultados, nunca la pregunta.
 */
function tieneRespaldo(cifra: Cifra, respaldo: Respaldo, afirmada: boolean): boolean {
  const valor = cifra.slice(2);
  const enLaPregunta = !afirmada && respaldo.pregunta.has(cifra);
  switch (cifra[0]) {
    case "q": return respaldo.dinero.has(valor) || enLaPregunta;
    case "c": return respaldo.cantidad.has(valor) || enLaPregunta;
    case "p": return respaldo.porcentaje.has(valor) || enLaPregunta;
    // «Los últimos 7 días»: el dueño pudo escribir «7 días» o solo «7».
    case "d": return respaldo.dias.has(valor) || respaldo.cantidad.has(valor)
      || respaldo.pregunta.has(cifra) || respaldo.pregunta.has(`c:${valor}`);
    case "h": return respaldo.horas.has(cifra) || respaldo.pregunta.has(cifra);
    case "f": {
      const { anio, mes, dia } = partesDeFecha(cifra);
      const igual = (escrito: number | undefined, deLaFuente: number | undefined) => escrito === undefined || escrito === deLaFuente;
      if (respaldo.fechas.some((f) => igual(anio, f.anio) && igual(mes, f.mes) && igual(dia, f.dia))) return true;
      // Contra la pregunta, por valor: el día y el año que escribió el dueño (el mes puede ir con nombre).
      const escritos = [dia, anio].filter((parte) => parte !== undefined);
      return escritos.length > 0 && escritos.every((parte) => respaldo.fechasDeLaPregunta.has(String(parte)));
    }
    default: return false;
  }
}

/**
 * La única cifra fija del bot: la hora del reporte («el PDF llega cada mañana a las
 * 7:00», banco C09). Se quita de la respuesta antes de revisarla, solo con esa forma:
 * un «7» en cualquier otro lugar sigue necesitando respaldo.
 */
const HORA_DEL_REPORTE = /\ba las 7(?::00)?(?!\d|:\d)(?:\s*(?:a\.\s?m\.|am\b|de la mañana))?/g;
/** El número de una lista («1. Gallo…») ordena renglones: no es una cifra del negocio. */
const NUMERO_DE_LISTA = /^([ \t]*)\d{1,2}[.)][ \t]+(?=\S)/gm;

export interface Revision {
  ok: boolean;
  /** Cuántas cifras tenía la respuesta. */
  total: number;
  /**
   * Las cifras sin respaldo, normalizadas. Son para las pruebas y para decidir:
   * NUNCA van al registro (son parte del texto de la respuesta).
   */
  sinRespaldo: Cifra[];
}

/** Revisa la respuesta del modelo contra sus fuentes. No modifica nada. */
export function revisarCifras(respuesta: string, fuentes: Fuentes): Revision {
  const respaldo = cifrasConRespaldo(fuentes);
  const texto = paraAnalizar(respuesta).replace(HORA_DEL_REPORTE, " ").replace(NUMERO_DE_LISTA, "$1");
  const { cifras, lugares, analizado, sinValor } = extraerCifras(texto);
  const sinRespaldo = cifras.filter((cifra, i) =>
    !tieneRespaldo(cifra, respaldo, "qcp".includes(cifra[0]!) && afirmaUnDato(analizado, lugares[i]![0], lugares[i]![1])));
  for (let i = 0; i < sinValor; i++) sinRespaldo.push("sin_valor");
  return { ok: sinRespaldo.length === 0, total: cifras.length + sinValor, sinRespaldo };
}
