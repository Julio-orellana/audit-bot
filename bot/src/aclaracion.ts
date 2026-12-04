/**
 * Aclaraciones estructuradas (decisión de Julio sobre el PR #12, plan §6). Hay dos clases:
 *
 *   - «¿cuántos se vendieron o cuántos quedan?»: dos opciones, una de ventas y una de
 *     existencias, que el dueño nombra con las palabras clave de abajo;
 *
 *       <opciones>[{"herramienta":"ventas","parametros":{…}},{"herramienta":"existencias","parametros":{…}}]</opciones>
 *
 *   - «¿Gallo o Gallo lata?»: de 2 a 4 opciones de la misma herramienta, una por producto,
 *     cada una con el `producto_id` que devolvió buscar_productos en ESA conversación. El
 *     dueño la nombra con palabras del nombre del producto («la lata») o con «normal».
 *
 *       <opciones>[{"herramienta":"existencias","parametros":{…},"producto_id":1},{…,"producto_id":2}]</opciones>
 *
 * El servidor quita el bloque del texto (el dueño nunca lo ve), lo valida y guarda las
 * opciones 10 minutos en el objeto del chat (`estado.ts`). Si el siguiente mensaje del
 * chat es corto y nombra una sola opción con las palabras clave de abajo, el servidor
 * ejecuta esa llamada sin pasarle el texto al modelo.
 *
 * Ahí queda SOLO la herramienta y sus parámetros: ids, valores enumerados, números y
 * nombres de categoría tal como están en el catálogo; en una aclaración entre productos,
 * además el `producto_id` y el nombre normalizado de cada uno, tomado de los resultados de
 * buscar_productos (dato del catálogo). Nunca el texto del dueño ni el de la respuesta.
 * Las palabras clave no se guardan: están aquí, fijas.
 */
import type { Env } from "./env";
import { aTiempo, conVencimiento, estadoDelChat } from "./estado";
import { HERRAMIENTAS, type Contexto } from "./herramientas";
import { errorDeEsquema, idsDeCategorias, type Definicion } from "./herramientas/comun";
import * as existencias from "./herramientas/existencias";
import * as ventas from "./herramientas/ventas";
import { normalizar, sinPlural } from "./normalizar";
import type { Plazo } from "./telegram";

export const VIGENCIA_ACLARACION_MS = 10 * 60_000;
/** Un mensaje más largo que esto no es la respuesta a una aclaración: va como pregunta nueva. */
export const MAX_PALABRAS = 4;
/** Opciones de «vendido o lo que queda»: dos. */
export const MAX_OPCIONES = 2;
/** Opciones de una aclaración entre productos: de 2 a 4. */
export const MAX_OPCIONES_PRODUCTO = 4;
/** Tope del valor guardado; cuatro llamadas completas ocupan unos 1200 caracteres. */
const MAX_CARACTERES = 4000;

/**
 * Las herramientas que pueden ser una opción y las palabras con que el dueño las nombra.
 * Una palabra del mensaje coincide si EMPIEZA con una de estas («vend» cubre «vendidos»,
 * «vendieron» y «vendió»). Van sin tildes y en minúsculas, como se compara.
 */
export const PALABRAS_CLAVE = {
  ventas: ["vend", "venta", "salier", "salio"],
  existencias: ["qued", "hay", "bodega", "existencia", "inventario"],
} as const satisfies Record<string, readonly string[]>;

/**
 * Con estas frases se piden todas las opciones. Las que dicen un número valen solo si hay
 * ese número de opciones: «los dos» con tres productos no dice cuáles.
 */
export const FRASES_DE_TODAS = [
  "los dos", "las dos", "ambos", "ambas", "los tres", "las tres", "los cuatro", "las cuatro", "todos", "todas",
] as const;

const CUANTAS: Readonly<Record<string, number>> = {
  "los dos": 2, "las dos": 2, ambos: 2, ambas: 2, "los tres": 3, "las tres": 3, "los cuatro": 4, "las cuatro": 4,
};

/**
 * En una aclaración entre productos, estas palabras eligen el producto «normal»: el que
 * no tiene más palabras que los otros («gallo normal», «la sola» → Gallo, no Gallo lata).
 * Si alguna está en el nombre de una opción («Gallo normal»), cuenta como parte del nombre.
 */
export const PALABRAS_NORMAL = ["normal", "normales", "sola", "solas", "solo", "solos", "sencillo", "sencilla", "regular"] as const;

/**
 * Palabras que pueden acompañar a una palabra clave sin cambiar lo que se pide («los que
 * quedan», «cuántos se vendieron»). Cualquier otra palabra («ayer», «corona», «no») dice
 * algo más que la opción: el mensaje va entonces como pregunta nueva, con el modelo.
 */
const RELLENO: ReadonlySet<string> = new Set([
  "y", "e", "a", "en", "de", "del", "el", "la", "lo", "los", "las", "que", "se", "me", "nos", "le",
  "cuantos", "cuantas", "cuanto", "cuanta", "cual", "cuales", "si", "pues", "por", "favor", "porfa",
  "solo", "ya", "son", "cosas", "quiero", "ver", "dime", "digame",
]);

/**
 * En una aclaración entre productos, «solo» no es relleno sin más (abajo, `SOLO`); «un»,
 * «una», «nomás» y «solamente», sí: «la lata nomás» es «la lata».
 */
const RELLENO_PRODUCTO: ReadonlySet<string> = new Set([
  ...RELLENO, "un", "una", "uno", "unos", "unas", "esa", "ese", "esos", "esas", "nomas", "solamente",
].filter((p) => !(PALABRAS_NORMAL as readonly string[]).includes(p)));

/**
 * «solo» y «sola» tienen dos lecturas. Junto a otra palabra que nombra UNA opción son
 * relleno: «solo la lata» y «la lata sola» piden Gallo lata. Por sí solas («solo», «la
 * sola»), o junto a un nombre que no distingue («solo gallo»), piden «el normal».
 */
const SOLO: ReadonlySet<string> = new Set(["solo", "sola"]);

export type HerramientaOpcion = keyof typeof PALABRAS_CLAVE;

/** Una opción: la llamada que se ejecuta si el dueño la elige. */
export interface Opcion {
  herramienta: HerramientaOpcion;
  parametros: Record<string, unknown>;
  /** Solo entre productos: el id que devolvió buscar_productos en esa conversación. */
  producto_id?: number;
  /** En lugar de `producto_id`, si la opción es una categoría entera: su nombre en el catálogo. */
  categoria?: string;
  /** Solo entre productos, y solo en lo guardado: su nombre normalizado, del catálogo. */
  nombre?: string;
}

/** Un nombre como se guarda y se compara: las palabras normalizadas, separadas por un espacio. */
const NOMBRE_GUARDADO = /^[a-z0-9]+(?: [a-z0-9]+)*$/;
const MAX_NOMBRE = 80;

/** ¿El dueño elige por el nombre? Cada opción es un producto o una categoría. */
export const esEntreProductos = (opciones: readonly Opcion[]) =>
  opciones.length > 0 && (opciones[0]!.producto_id ?? opciones[0]!.categoria) !== undefined;

interface Guardado {
  /** Cuándo se guardó, en milisegundos: la edad se comprueba al leer. */
  en: number;
  opciones: Opcion[];
}

const esOpcion = (nombre: unknown): nombre is HerramientaOpcion =>
  typeof nombre === "string" && Object.hasOwn(PALABRAS_CLAVE, nombre);

const definicionDe = (herramienta: HerramientaOpcion): Definicion => HERRAMIENTAS.find((h) => h.name === herramienta)!;

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === "object" && valor !== null && !Array.isArray(valor);

// ------------------------------------------------------------------ el bloque del modelo

const BLOQUE = /<opciones>([\s\S]*?)<\/opciones>/i;
/** También un bloque sin cerrar: lo que venga después de `<opciones>` nunca se le envía al dueño. */
const BLOQUES = /<opciones>[\s\S]*?(?:<\/opciones>|$)/gi;
const CERCAS = /^```(?:json)?\s*|\s*```$/g;

export interface TextoConOpciones {
  /** El texto del modelo sin el bloque: lo que se le envía al dueño. */
  texto: string;
  /** El JSON del bloque, sin leer todavía; `null` si el modelo no puso ninguno. */
  bloque: string | null;
}

/** Separa el bloque `<opciones>` del texto que va al dueño. */
export function separarOpciones(textoDelModelo: string): TextoConOpciones {
  const bloque = BLOQUE.exec(textoDelModelo)?.[1]?.trim().replace(CERCAS, "") ?? null;
  const hayBloque = /<opciones>/i.test(textoDelModelo);
  return { texto: textoDelModelo.replace(BLOQUES, "").trim(), bloque: hayBloque ? bloque ?? "" : null };
}

/**
 * Lee el bloque y comprueba su forma, sin tocar la base. `null` si algo no cumple.
 *
 *   - «vendido o lo que queda»: exactamente dos opciones `{ herramienta, parametros }`, de
 *     herramientas distintas que tengan palabras clave;
 *   - entre productos: de 2 a 4 opciones `{ herramienta, parametros, producto_id }`, todas
 *     de la misma herramienta y de productos distintos, y cada una pide solo su producto
 *     (`producto_ids` = `[producto_id]`, sin categorías). En lugar de `producto_id` puede llevar
 *     `categoria`, con sus `categorias` y sin productos. Que el id haya salido en esa
 *     conversación lo comprueba `opcionesParaGuardar`.
 *
 * Lo guardado puede tener una sola opción entre productos (`minimo` = 1): «¿Quiso decir Gallo?».
 *
 * En las dos, `parametros` debe cumplir el esquema estricto de su herramienta (todas las
 * propiedades, ninguna de más), y no se mezclan las dos clases.
 */
export function leerOpciones(bloque: string, minimo = 2): Opcion[] | null {
  let json: unknown;
  try {
    json = JSON.parse(bloque);
  } catch {
    return null;
  }
  if (!Array.isArray(json) || json.length === 0) return null;
  const entreProductos = esObjeto(json[0]) && (Object.hasOwn(json[0], "producto_id") || Object.hasOwn(json[0], "categoria"));
  if (entreProductos ? json.length < minimo || json.length > MAX_OPCIONES_PRODUCTO : json.length !== MAX_OPCIONES) return null;
  const opciones: Opcion[] = [];
  for (const elemento of json) {
    if (!esObjeto(elemento) || Object.keys(elemento).length !== (entreProductos ? 3 : 2)) return null;
    const { herramienta, parametros, producto_id, categoria } = elemento;
    if (!esOpcion(herramienta) || !esObjeto(parametros)) return null;
    if (errorDeEsquema(definicionDe(herramienta).parameters, parametros) !== null) return null;
    if (!entreProductos) {
      if (opciones.some((o) => o.herramienta === herramienta)) return null;
      opciones.push({ herramienta, parametros });
      continue;
    }
    if (typeof categoria === "string") {
      const pedidas = parametros.categorias;
      if (opciones.some((o) => o.herramienta !== herramienta || o.categoria === categoria)) return null;
      if (!Array.isArray(pedidas) || !pedidas.includes(categoria) || parametros.producto_ids !== null) return null;
      opciones.push({ herramienta, parametros, categoria });
      continue;
    }
    if (!Number.isSafeInteger(producto_id) || (producto_id as number) < 1) return null;
    if (opciones.some((o) => o.herramienta !== herramienta || o.producto_id === producto_id)) return null;
    const ids = parametros.producto_ids;
    if (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== producto_id || parametros.categorias !== null) return null;
    opciones.push({ herramienta, parametros, producto_id: producto_id as number });
  }
  return opciones;
}

/**
 * La opción tal como se va a ejecutar, o `null` si no se puede (A2-07). Usa la MISMA
 * preparación que la herramienta (`preparar`: ids, límite y período) y deja en `null` lo
 * que el servidor ignoraría; los nombres de categoría se cambian por los del catálogo
 * (`categorias.sql`). Así nunca queda guardada una llamada que vaya a fallar ni un texto que
 * no sea del catálogo.
 */
async function opcionEjecutable(opcion: Opcion, general: Contexto): Promise<Opcion | null> {
  // Una categoría lleva ya su grupo: el dueño puede elegirla con un «sí», que no lo nombra.
  const contexto = opcion.categoria === undefined ? general : { ...general, pregunta: opcion.categoria };
  try {
    if (opcion.herramienta === "ventas") {
      const argumentos = opcion.parametros as unknown as ventas.Argumentos;
      const { producto_ids, categorias, orden, limite } = ventas.preparar(argumentos, contexto.ahora);
      const delCatalogo = await idsDeCategorias(categorias, contexto, { ventas: true });
      return {
        ...opcion,
        parametros: { producto_ids, categorias: delCatalogo?.nombres ?? null, periodo: argumentos.periodo, orden, limite },
      };
    }
    const argumentos = opcion.parametros as unknown as existencias.Argumentos;
    const { producto_ids } = existencias.preparar(argumentos);
    const delCatalogo = await idsDeCategorias(argumentos.categorias, contexto);
    return {
      ...opcion,
      parametros: {
        producto_ids, categorias: delCatalogo?.nombres ?? null, orden: argumentos.orden,
        limite: argumentos.orden === null ? null : argumentos.limite,
      },
    };
  } catch {
    return null;
  }
}

const mismosIds = (a: unknown, b: unknown) => {
  const [x, y] = [a, b].map((ids) => (Array.isArray(ids) ? [...ids].sort((m, n) => m - n).join(",") : null));
  return x === y;
};

/**
 * Deja en cada opción solo lo que se puede guardar, o `null` si la aclaración no se puede
 * ofrecer. Cada opción tiene que ser ejecutable (`opcionEjecutable`) y todas tienen que
 * hablar de lo mismo (A2-07):
 *
 *   - «vendido o lo que queda»: las dos, de los mismos productos, o las dos por categoría;
 *   - entre productos: lo mismo en todo (período, orden) salvo el producto.
 *
 * Entre productos, `encontrados` son los productos que devolvió buscar_productos en esta
 * conversación (id → nombre). Si una opción trae un id que no salió ahí, no se guarda; si
 * salió, se le agrega su nombre normalizado, que es con lo que se compara la respuesta.
 */
export async function opcionesParaGuardar(
  opciones: readonly Opcion[],
  contexto: Contexto,
  encontrados: ReadonlyMap<number, string> = new Map(),
): Promise<Opcion[] | null> {
  const limpias: Opcion[] = [];
  for (const opcion of opciones) {
    const ejecutable = await opcionEjecutable(opcion, contexto);
    if (ejecutable === null) return null;
    limpias.push(ejecutable);
  }
  if (!esEntreProductos(opciones)) {
    const [a, b] = limpias as [Opcion, Opcion];
    if (!mismosIds(a.parametros.producto_ids, b.parametros.producto_ids)) return null;
    if ((a.parametros.categorias === null) !== (b.parametros.categorias === null)) return null;
    return limpias;
  }
  const sinProducto = ({ producto_ids: _ids, categorias: _categorias, ...resto }: Record<string, unknown>) => JSON.stringify(resto);
  if (limpias.some((o) => sinProducto(o.parametros) !== sinProducto(limpias[0]!.parametros))) return null;
  for (const opcion of limpias) {
    const { categoria } = opcion;
    // La categoría, con el nombre exacto del catálogo: nada de lo que escribió el modelo.
    if (categoria !== undefined && !(opcion.parametros.categorias as string[]).includes(categoria)) return null;
    const nombre = categoria ?? encontrados.get(opcion.producto_id!);
    if (nombre === undefined) return null;
    const guardado = palabrasDe(nombre).join(" ");
    if (!NOMBRE_GUARDADO.test(guardado) || guardado.length > MAX_NOMBRE) return null;
    opcion.nombre = guardado;
  }
  return limpias;
}

// ------------------------------------------------------------------ guardar y tomar

/** Con `updateId`, se guarda solo si ese sigue siendo el último mensaje del chat (A2-08). */
export async function guardarAclaracion(
  env: Env, chat: string, opciones: readonly Opcion[], ahora: Date, updateId: number | null = null, plazo?: Plazo,
): Promise<boolean> {
  const valor = JSON.stringify({ en: ahora.getTime(), opciones: [...opciones] } satisfies Guardado);
  if (valor.length > MAX_CARACTERES) return false;
  return conVencimiento<boolean>((vence) => estadoDelChat(env, chat).guardarAclaracion(valor, updateId, vence), plazo);
}

/**
 * La aclaración pendiente del chat, si tiene menos de 10 minutos. Leerla la gasta: solo
 * vale para el siguiente mensaje, coincida o no, y de dos mensajes simultáneos la recibe
 * uno. Algo mal guardado cuenta como nada (lo guardado se vuelve a validar entero).
 */
export async function tomarAclaracion(env: Env, chat: string, ahora: Date, plazo?: Plazo): Promise<Opcion[] | null> {
  const crudo = await conVencimiento<string | null>((vence) => estadoDelChat(env, chat).tomarAclaracion(vence), plazo);
  if (crudo === null) return null;
  try {
    const guardado = JSON.parse(crudo) as Partial<Guardado>;
    const edad = ahora.getTime() - Number(guardado.en);
    if (!(edad >= 0 && edad < VIGENCIA_ACLARACION_MS) || !Array.isArray(guardado.opciones)) return null;
    // Entre productos, cada opción guardada trae además su nombre: se valida aparte y el
    // resto, como si viniera del modelo.
    const nombres = guardado.opciones.map((o) => (esObjeto(o) ? o.nombre : undefined));
    const sinNombre = guardado.opciones.map((o) => {
      if (!esObjeto(o)) return o;
      const { nombre: _nombre, ...resto } = o;
      return resto;
    });
    const opciones = leerOpciones(JSON.stringify(sinNombre), 1);
    if (opciones === null) return null;
    if (!esEntreProductos(opciones)) return nombres.every((n) => n === undefined) ? opciones : null;
    if (!nombres.every((n) => typeof n === "string" && NOMBRE_GUARDADO.test(n) && n.length <= MAX_NOMBRE)) return null;
    return opciones.map((o, i) => ({ ...o, nombre: nombres[i] as string }));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ la respuesta del dueño

/** Las palabras de un mensaje: sin tildes, en minúsculas y sin signos. */
function palabrasDe(texto: string): string[] {
  return normalizar(texto).split(/[^a-z0-9]+/).filter(Boolean);
}

/** Si `palabra` es clave de la herramienta: se ignora en una aclaración entre productos («la lata que queda»). */
const esClaveDe = (herramienta: HerramientaOpcion, palabra: string) =>
  PALABRAS_CLAVE[herramienta].some((clave) => palabra.startsWith(clave));

/** La frase de «todas» del mensaje, si la hay y vale para este número de opciones. */
function fraseDeTodas(palabras: readonly string[]): { frase: string; resto: string[] } | null {
  const junto = ` ${palabras.join(" ")} `;
  const frase = FRASES_DE_TODAS.find((f) => junto.includes(` ${f} `));
  return frase ? { frase, resto: palabrasDe(junto.replace(` ${frase} `, " ")) } : null;
}

const valeParaTodas = (frase: string, opciones: readonly Opcion[]) =>
  CUANTAS[frase] === undefined || CUANTAS[frase] === opciones.length;

/**
 * Qué opciones eligió el dueño con su mensaje, o `null` si el mensaje no es la respuesta
 * a la aclaración (y entonces va como pregunta nueva). En las dos clases el mensaje tiene
 * como mucho 4 palabras, y una frase de «todas» («los dos», «todos») elige todas las
 * opciones si no dice nada más.
 *
 * «Vendido o lo que queda»: sus palabras clave son de UNA sola opción («vendidos», «los
 * que quedan») y fuera de ellas solo lleva relleno.
 *
 * Entre productos (`opcionesDeProducto`): sus palabras, fuera de relleno y de las palabras
 * clave de la herramienta, están todas en el nombre de UNA sola opción.
 */
export function opcionesElegidas(mensaje: string, opciones: readonly Opcion[]): Opcion[] | null {
  const palabras = palabrasDe(mensaje);
  if (palabras.length === 0 || palabras.length > MAX_PALABRAS) return null;
  if (esEntreProductos(opciones)) return opcionesDeProducto(palabras, opciones);

  const todas = fraseDeTodas(palabras);
  const resto = todas ? todas.resto : palabras;

  const nombradas = new Set<HerramientaOpcion>();
  for (const palabra of resto) {
    const herramienta = (Object.keys(PALABRAS_CLAVE) as HerramientaOpcion[])
      .find((h) => PALABRAS_CLAVE[h].some((clave) => palabra.startsWith(clave)));
    if (herramienta) nombradas.add(herramienta);
    else if (!RELLENO.has(palabra)) return null;
  }

  if (todas) return nombradas.size === 0 && opciones.length === MAX_OPCIONES && valeParaTodas(todas.frase, opciones) ? [...opciones] : null;
  if (nombradas.size !== 1) return null;
  const elegida = opciones.find((o) => nombradas.has(o.herramienta));
  return elegida ? [elegida] : null;
}

/** Contestan una sugerencia de un solo nombre. */
const AFIRMA: ReadonlySet<string> = new Set(["si", "ese", "esa", "eso", "correcto", "exacto", "claro"]);

/**
 * Entre productos. Las palabras se comparan enteras y sin la «s» final («latas» → lata).
 * «normal», «sola»… eligen la opción cuyo nombre está contenido en el de todas las demás
 * (Gallo frente a Gallo lata y Gallo litro); pero «solo» junto a una palabra que ya nombra
 * una sola opción es relleno («solo la lata» → Gallo lata). Si coincide con más de una
 * opción, o con ninguna, no es la respuesta: va como pregunta nueva.
 */
function opcionesDeProducto(palabras: readonly string[], opciones: readonly Opcion[]): Opcion[] | null {
  const herramienta = opciones[0]!.herramienta;
  const ignorar = (p: string) => RELLENO_PRODUCTO.has(p) || esClaveDe(herramienta, p);
  const nombres = opciones.map((o) => new Set(sinPlural(o.nombre ?? "").split(" ").filter(Boolean)));

  // «¿Quiso decir Gallo?»: «sí», «sí, esa».
  if (opciones.length === 1 && palabras.some((p) => AFIRMA.has(p)) && palabras.every((p) => AFIRMA.has(p) || ignorar(p))) return [...opciones];

  const todas = fraseDeTodas(palabras);
  if (todas) return todas.resto.every(ignorar) && valeParaTodas(todas.frase, opciones) ? [...opciones] : null;

  const significativas = palabras.filter((p) => !ignorar(p)).map((p) => sinPlural(p));
  if (significativas.length === 0) return null;
  const enAlgunNombre = (p: string) => nombres.some((n) => n.has(p));
  const esNormal = (p: string) => (PALABRAS_NORMAL as readonly string[]).includes(p) && !enAlgunNombre(p);
  const delNombre = significativas.filter((p) => !esNormal(p));
  const conEseNombre = opciones.filter((_, i) => delNombre.every((p) => nombres[i]!.has(p)));

  // «solo la lata», «la lata sola»: si lo demás ya nombra una sola opción, «solo» es relleno.
  const soloEsRelleno = delNombre.length > 0 && significativas.filter(esNormal).every((p) => SOLO.has(p));
  if (soloEsRelleno && conEseNombre.length === 1) return [conEseNombre[0]!];

  const pideNormal = significativas.some(esNormal);
  const contenido = (a: Set<string>, b: Set<string>) => a.size < b.size && [...a].every((p) => b.has(p));
  const candidatas = conEseNombre.filter((opcion) => {
    const i = opciones.indexOf(opcion);
    return !pideNormal || nombres.every((otro, j) => j === i || contenido(nombres[i]!, otro));
  });
  return candidatas.length === 1 ? [candidatas[0]!] : null;
}
