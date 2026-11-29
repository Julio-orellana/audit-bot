/**
 * Guarda de cifras (003-T10, spec R1, plan §5, CA-5).
 *
 * Antes de enviar una respuesta redactada por el modelo se extraen TODOS sus números
 * —dinero, cantidades, porcentajes, días, años y horas, en cifras o en palabras— y cada
 * uno se busca en lo único que puede respaldarlo:
 *
 *   - los resultados de las herramientas de esa conversación (ahí van el período
 *     resuelto y `datos_hasta`);
 *   - la pregunta del dueño.
 *
 * Si uno solo no aparece, la respuesta del modelo NO se envía: quien llama responde
 * con la plantilla de `plantilla.ts`, armada solo con los resultados.
 *
 * Los números se comparan por valor, no por cómo están escritos: «Q1,234.50»,
 * «1234.5» y «1,234.50» son la misma cifra; «11:48 p. m.» respalda «23:48». El signo
 * no cuenta («bajó Q50» contra una diferencia de −50).
 *
 * Lo que la guarda NO hace: comprobar que la cifra esté junto al concepto correcto
 * (que «Q146» sea la ganancia y no el costo). Eso lo miden las instrucciones y el banco.
 */

/** Una cifra normalizada: `n:<número>` o `h:<hora>:<minutos>`. */
export type Cifra = string;

// ------------------------------------------------------------------ normalización

/** `"0575.00"` → `"575"`, `"0.50"` → `"0.5"`, `"00"` → `"0"`. Sin pasar por `number`. */
export function numeroCanonico(texto: string): string {
  let [entero = "", fraccion = ""] = texto.split(".");
  entero = entero.replace(/^0+(?=\d)/, "");
  fraccion = fraccion.replace(/0+$/, "");
  return fraccion ? `${entero || "0"}.${fraccion}` : entero || "0";
}

const numero = (texto: string): Cifra => `n:${numeroCanonico(texto)}`;
const hora = (h: number, minutos: string): Cifra => `h:${h}:${minutos}`;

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

/** Los números escritos con palabras en un texto ya en minúsculas y sin tildes. */
export function numerosEnPalabras(texto: string): number[] {
  const palabras = [...texto.matchAll(/[a-zñ]+/g)].map((m) => ({
    texto: m[0], inicio: m.index, fin: m.index + m[0].length, numero: comoPalabra(m[0]),
  }));
  const pegada = (i: number) => i > 0 && SOLO_ESPACIOS.test(texto.slice(palabras[i - 1]!.fin, palabras[i]!.inicio));

  const encontrados: number[] = [];
  let total = 0;
  let actual = 0;
  let cuantas = 0;
  let soloArticulo = false;
  const cerrar = () => {
    if (cuantas > 0 && !soloArticulo) encontrados.push(total + actual);
    total = actual = cuantas = 0;
    soloArticulo = false;
  };
  const agregar = (p: Palabra) => {
    if (p.clase === "multiplo") {
      total += (actual || 1) * p.valor;
      actual = 0;
    } else {
      actual += p.valor;
    }
    soloArticulo = cuantas === 0 && p.articulo;
    cuantas++;
  };

  for (let i = 0; i < palabras.length; i++) {
    const p = palabras[i]!.numero;
    if (cuantas > 0) {
      if (p && pegada(i) && cabe(p, actual, false)) {
        agregar(p);
        continue;
      }
      const siguiente = palabras[i + 1]?.numero;
      if (palabras[i]!.texto === "y" && pegada(i) && siguiente && pegada(i + 1) && cabe(siguiente, actual, true)) {
        agregar(siguiente);
        i++;
        continue;
      }
      cerrar();
    }
    if (p) agregar(p);
  }
  cerrar();
  return encontrados;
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

const INSTANTE = /(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?/g;
const HORA = /(?<![\d:.,])(\d{1,2}):(\d{2})(?::\d{2})?(?![\d:])/g;
/** Miles con coma y decimales con punto, como el PDF (`1,234.50`); o un decimal con coma (`12,5`). */
const NUMERO = /\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+,\d{1,2}(?![\d,])|\d+(?:\.\d+)?/g;
/** Dígitos de otras escrituras (no se convierten a ASCII) y los signos marcados arriba. */
const DIGITO_RARO = /[\p{N}\u{e000}]/gu;

export interface Extraccion {
  cifras: Cifra[];
  /** Cantidades que no se pueden normalizar («el doble», dígitos de otra escritura). */
  sinValor: number;
}

/**
 * Todas las cifras de un texto libre. Se usa igual para la respuesta del modelo y
 * para los textos de los resultados (nombres de producto, etiquetas, motivos).
 */
export function extraerCifras(texto: string): Extraccion {
  const cifras: Cifra[] = [];
  let resto = paraAnalizar(texto);
  const quitar = (patron: RegExp, usar: (...grupos: string[]) => void) => {
    resto = resto.replace(patron, (...partes) => {
      usar(...(partes as string[]));
      return " ";
    });
  };

  // 1. Instantes ISO de los resultados: fecha, y la hora en 24 h y en 12 h.
  //    El desfase («-06:00») no es una cifra.
  quitar(INSTANTE, (_todo, anio, mes, dia, h, minutos) => {
    cifras.push(numero(anio!), numero(mes!), numero(dia!), ...variantesDeHora(Number(h), minutos!));
  });
  // 2. Horas sueltas: «2:15 a. m.», «23:48».
  quitar(HORA, (_todo, h, minutos) => {
    cifras.push(...variantesDeHora(Number(h), minutos!));
  });
  // 3. Números en cifras.
  quitar(NUMERO, (todo) => {
    const decimalConComa = /^\d+,\d{1,2}$/.test(todo!);
    cifras.push(numero(decimalConComa ? todo!.replace(",", ".") : todo!.replace(/,/g, "")));
  });
  // 4. Lo que quede con valor numérico y no sea ASCII no se sabe leer: cuenta como sin respaldo.
  let sinValor = (resto.match(DIGITO_RARO) ?? []).length;
  // 5. Números en palabras («quince», «treinta y dos»). «por ciento» es el signo %.
  resto = resto.replace(/\bpor ciento\b/g, " ");
  sinValor += (resto.match(CANTIDAD_SIN_NUMERO) ?? []).length;
  for (const valor of numerosEnPalabras(resto)) cifras.push(numero(String(valor)));

  return { cifras, sinValor };
}

// ------------------------------------------------------------------ respaldo

/**
 * Claves cuyos números son internos, no cifras del negocio: un `producto_id` 17 no
 * respalda «17 cervezas». `referencia` es `correccion:<id>`; `orden` y `prioridad` son la
 * posición y el tipo de un elemento de «Para revisar» (1, 2, 3…), que respaldarían
 * cualquier cantidad pequeña.
 */
const CLAVE_INTERNA = /(?:^|_)ids?(?:_|$)|^referencia$|^prioridad$|^orden$/;
const FECHA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_POR_DIA = 86_400_000;

function diasDelPeriodo(desde: unknown, hasta: unknown): number | null {
  if (typeof desde !== "string" || typeof hasta !== "string") return null;
  const a = FECHA_ISO.exec(desde);
  const b = FECHA_ISO.exec(hasta);
  if (!a || !b) return null;
  const dias = (Date.UTC(+b[1]!, +b[2]! - 1, +b[3]!) - Date.UTC(+a[1]!, +a[2]! - 1, +a[3]!)) / MS_POR_DIA + 1;
  return Number.isInteger(dias) && dias >= 1 ? dias : null;
}

function recorrer(valor: unknown, respaldo: Set<Cifra>, profundidad = 0): void {
  if (profundidad > 12) return;
  if (typeof valor === "number") {
    if (Number.isFinite(valor)) respaldo.add(numero(String(Math.abs(valor))));
  } else if (typeof valor === "string") {
    for (const cifra of extraerCifras(valor).cifras) respaldo.add(cifra);
  } else if (Array.isArray(valor)) {
    for (const elemento of valor) recorrer(elemento, respaldo, profundidad + 1);
  } else if (typeof valor === "object" && valor !== null) {
    const objeto = valor as Record<string, unknown>;
    // Un período resuelto respalda también cuántos días abarca («los últimos 7 días»):
    // lo calcula el servidor con las fechas que él mismo resolvió.
    const dias = diasDelPeriodo(objeto.desde, objeto.hasta);
    if (dias !== null) respaldo.add(numero(String(dias)));
    for (const [clave, hijo] of Object.entries(objeto)) {
      if (!CLAVE_INTERNA.test(clave)) recorrer(hijo, respaldo, profundidad + 1);
    }
  }
}

export interface Fuentes {
  /** Los resultados de las herramientas de esta conversación, tal como los vio el modelo. */
  resultados: readonly unknown[];
  /** El texto de la pregunta del dueño. */
  pregunta: string;
}

/** Todo lo que puede respaldar una cifra de la respuesta. */
export function cifrasConRespaldo(fuentes: Fuentes): Set<Cifra> {
  const respaldo = new Set<Cifra>();
  for (const resultado of fuentes.resultados) recorrer(resultado, respaldo);
  for (const cifra of extraerCifras(fuentes.pregunta).cifras) respaldo.add(cifra);
  return respaldo;
}

/**
 * La única cifra fija del bot: la hora del reporte («el PDF llega cada mañana a las
 * 7:00», banco C09). Se quita de la respuesta antes de revisarla, solo con esa forma:
 * un «7» en cualquier otro lugar sigue necesitando respaldo.
 */
const HORA_DEL_REPORTE = /\ba las 7(?::00)?(?!\d|:\d)(?:\s*(?:a\.\s?m\.|am\b|de la mañana))?/g;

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
  const { cifras, sinValor } = extraerCifras(paraAnalizar(respuesta).replace(HORA_DEL_REPORTE, " "));
  const sinRespaldo = cifras.filter((cifra) => !respaldo.has(cifra));
  for (let i = 0; i < sinValor; i++) sinRespaldo.push("sin_valor");
  return { ok: sinRespaldo.length === 0, total: cifras.length + sinValor, sinRespaldo };
}
