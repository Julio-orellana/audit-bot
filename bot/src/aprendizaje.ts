/**
 * Modo aprendizaje (008): durante la prueba, y con permiso de los dueños, guarda las preguntas que
 * salieron mal o que el bot no pudo contestar. Es la excepción a la regla de no guardar el texto
 * de las conversaciones.
 *
 *   respuesta enviada → ¿salió mal? → cifrada en `EstadoGlobal` → copia para Julio → se borra sola
 *
 * Nunca guarda la respuesta del bot, cifras, el audio ni el chat id. Al objeto solo le llegan bytes
 * cifrados. Si algo falla aquí, el dueño no lo nota.
 */
import { PALABRAS_CLAVE } from "./aclaracion";
import { adminConDatos } from "./destinatarios";
import type { Env } from "./env";
import { aTiempo, conVencimiento, estadoDelChat, estadoGlobal, VIGENCIA_VOZ_MS, type PreguntaCifrada } from "./estado";
import { ahoraEnGuatemala, fechaCorta } from "./formato";
import type { Turno } from "./index";
import { sinPlural } from "./normalizar";
import type { RespuestaPregunta } from "./pregunta";
import { registrar } from "./registro";
import { buscarSinonimos, palabrasDe } from "./sinonimos";
import { cerrarBotones, comillasRectas, enviarArchivo, enviarMensaje, type Boton, type Plazo } from "./telegram";
import { TEXTOS } from "./textos";

const DIA_MS = 86_400_000;
export const VIGENCIA_MS = 7 * DIA_MS;
/** Lo que queda después de `APRENDIZAJE_HASTA`, para que Julio alcance a pedir la copia. */
const GRACIA_MS = 2 * DIA_MS;
/** Para reconocer una pregunta repetida con otras palabras. */
export const REPETIDA_MS = 60_000;
const TIEMPO_COPIA_MS = 25_000;

// ------------------------------------------------------------------ textos

export const TEXTOS_APRENDIZAJE = {
  aviso: "Durante la prueba, guardo las preguntas que no entendí o que no pude contestar, para mejorar. Se borran solas en 7 días.",
  vacia: "No hay preguntas guardadas.",
  apagado: "El modo aprendizaje está apagado.",
  noEnviado: "No pude enviarle el archivo. Escriba /aprendizaje otra vez.",
  confirmar: "¿Borro todas las preguntas guardadas?",
  borrar: "🗑️ Borrar todo",
  cancelar: "Cancelar",
  borrado: "Listo, borré todas las preguntas guardadas.",
  cancelado: "No borré nada.",
} as const;
export const textoEncendido = (hasta: string) => `El modo aprendizaje está encendido hasta el ${fechaCorta(hasta)}.`;
export const textoCopia = (cuantas: number) => `Preguntas guardadas: ${cuantas}. Borre este archivo cuando termine: no se borra solo.`;

/** Los casos que se guardan, en el orden de la copia. */
export const CASOS = {
  no_entendida: "No las entendí",
  sin_dato: "Contesté que no tengo ese dato",
  aclaracion: "Pregunté cuál y no eligió",
  sugerencia: "Sugerí nombres y no eligió",
  error: "Terminaron en error",
  voz: "Notas de voz corregidas",
  repetida: "Repetidas con otras palabras",
} as const;
export type Caso = keyof typeof CASOS;

// ------------------------------------------------------------------ encendido

/**
 * Cuándo termina el día de `APRENDIZAJE_HASTA` en Guatemala, que no cambia de hora. `null`: apagado.
 * Una fecha que no existe (30 de febrero) también lo deja apagado: `Date.parse` la corre al mes
 * siguiente, y el modo quedaría encendido días que nadie eligió.
 */
function fin(env: Env): number | null {
  const hasta = env.APRENDIZAJE_HASTA?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta) || secreto(env) === null) return null;
  const medianoche = Date.parse(`${hasta}T00:00:00-06:00`);
  if (Number.isNaN(medianoche) || new Date(medianoche - 6 * 3_600_000).toISOString().slice(0, 10) !== hasta) return null;
  return medianoche + DIA_MS;
}

const encendido = (env: Env, ahora: Date) => ahora.getTime() < (fin(env) ?? 0);

/** El saludo y la ayuda, con el aviso a los dueños mientras está encendido. */
export const conAviso = (env: Env, texto: string, ahora: Date) =>
  ((texto === TEXTOS.saludo || texto === TEXTOS.ayuda) && encendido(env, ahora) ? `${texto}\n\n${TEXTOS_APRENDIZAJE.aviso}` : texto);

// ------------------------------------------------------------------ cifrado

const codificador = new TextEncoder();
const LARGO_IV = 12;

function secreto(env: Env): string | null {
  const valor = env.APRENDIZAJE_SECRETO?.trim() ?? "";
  return valor.length >= 32 ? valor : null;
}

async function llaveDe(valor: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", codificador.encode(valor), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: codificador.encode("modo-aprendizaje") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

async function cifrar(llave: CryptoKey, pregunta: Pregunta): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(LARGO_IV));
  const cifrado = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, llave, codificador.encode(JSON.stringify(pregunta)));
  return new Blob([iv, cifrado]).arrayBuffer();
}

/** `null` si se guardó con otro secreto. */
async function descifrar(llave: CryptoKey, valor: ArrayBuffer): Promise<Pregunta | null> {
  try {
    const claro = await crypto.subtle.decrypt({ name: "AES-GCM", iv: valor.slice(0, LARGO_IV) }, llave, valor.slice(LARGO_IV));
    return JSON.parse(new TextDecoder().decode(claro)) as Pregunta;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ qué caso es

interface Escrita {
  texto: string;
  /** Lo que eligió el bot: herramientas y parámetros, sin resultados. */
  consultas: NonNullable<RespuestaPregunta["consultas"]>;
}

/** Lo que se guarda, cifrado. */
export interface Pregunta extends Escrita {
  en: number;
  /** El principio del HMAC del chat. */
  dueno: string;
  /** `null`: se contestó bien. Solo se recuerda un minuto, por si la repite. */
  caso: Caso | null;
  /** Lo que preguntó después: la misma con otras palabras, o la nota de voz corregida. */
  despues?: Escrita;
}

/** Los textos del servidor, y lo que redacta el modelo cuando no encuentra un producto. */
const NO_ENTENDIDA = /^(?:No (?:entend|encontr|encuentro|conozco|me quedó claro)|Dígame un producto)/;
const SUGERENCIA = /^No encuentro ese nombre/;
/** `TEXTOS.sinDato` y `TEXTOS.noRegistrado`: el bot entendió la pregunta y contestó que ese dato no lo tiene. */
const SIN_DATO = /^(?:No tengo ese dato|Eso no lo registra Audit App)/;

type Respondida = Pick<RespuestaPregunta, "texto" | "registro" | "aclaracion" | "consultas" | "eligio">;

/** Por qué se guarda una pregunta, según lo que recibió el dueño. `null`: se contestó bien. */
export function casoDe({ texto, registro, aclaracion }: Respondida): Caso | null {
  if (registro.evento === "error") return "error";
  if (SUGERENCIA.test(texto)) return "sugerencia";
  if (aclaracion !== undefined) return "aclaracion";
  if (NO_ENTENDIDA.test(texto)) return "no_entendida";
  return SIN_DATO.test(texto) ? "sin_dato" : null;
}

/** Las dos nombran algo y no coinciden en nada. */
function chocan(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length > 0 && b.length > 0 && !a.some((x) => b.includes(x));
}

/** Los productos y categorías que consultó el bot. */
const buscado = ({ consultas }: Escrita) => consultas.flatMap(({ parametros }) => {
  const { producto_ids, categorias, texto } = (parametros ?? {}) as Record<string, unknown>;
  return [producto_ids, categorias, texto].flat().filter((x) => x !== null && x !== undefined);
});

/** De qué habla un texto, según el diccionario. */
const productos = (texto: string) => buscarSinonimos(texto, ["producto"]).map((c) => c.entrada.frases);
const periodos = (texto: string) => buscarSinonimos(texto, ["periodo"]).map((c) => c.entrada.frases);
/** Lo que pide: lo vendido, lo que queda… */
const pedidos = (texto: string) => [
  ...buscarSinonimos(texto, ["intencion"]).map((c) => c.clase === "intencion" && c.entrada.funcion),
  ...Object.entries(PALABRAS_CLAVE).filter(([, claves]) => palabrasDe(texto).some((p) => claves.some((c) => p.startsWith(c)))).map(([h]) => h),
];

/** ¿`b` es la pregunta `a` escrita de otra forma? Con otro producto, otro período u otro dato es otra pregunta. */
export function conOtrasPalabras(a: Escrita & { caso: Caso | null }, b: Escrita): boolean {
  const [x, y] = [a, b].map((e) => [...new Set(palabrasDe(e.texto).map(sinPlural))]) as [string[], string[]];
  const comunes = x.filter((p) => y.includes(p)).length;
  if (comunes === Math.max(x.length, y.length) || comunes * 2 < Math.min(x.length, y.length)) return false;
  // Si la primera salió mal, lo que consultó no dice de qué era.
  if (a.caso === null && chocan(buscado(a), buscado(b))) return false;
  return !([productos, periodos, pedidos] as const).some((temas) => chocan(temas(a.texto), temas(b.texto)));
}

// ------------------------------------------------------------------ guardar

/** Cifra y guarda. Nunca lanza. `decidir` recibe la última pregunta del chat, si todavía se recuerda. */
async function guardar(
  { env, chat, ahora, plazo }: Turno,
  decidir: (anterior: Pregunta | null) => { nueva?: Pregunta; anterior?: Pregunta | null },
): Promise<void> {
  const limite = fin(env);
  if (limite === null || !encendido(env, ahora)) return;
  try {
    const llave = await llaveDe(secreto(env)!);
    const fila = async (p: Pregunta): Promise<PreguntaCifrada> => ({
      valor: await cifrar(llave, p), caso: p.caso !== null,
      vence: p.caso === null ? p.en + REPETIDA_MS : Math.min(p.en + VIGENCIA_MS, limite + GRACIA_MS),
    });
    const estado = estadoGlobal(env);
    const ultima = await aTiempo<{ id: number; valor: ArrayBuffer } | null>(estado.ultimaPregunta(chat, ahora.getTime()), plazo);
    const { nueva, anterior } = decidir(ultima && await descifrar(llave, ultima.valor));
    const filaNueva = nueva ? await fila(nueva) : null;
    const cambio = ultima === null || anterior === undefined ? null : { id: ultima.id, cambio: anterior && await fila(anterior) };
    await conVencimiento<void>((vence) => estado.anotarPregunta(chat, filaNueva, cambio, vence), plazo);
  } catch {
    registrar({ evento: "error", chat, codigo_error: "estado" });
  }
}

const base = ({ chat, ahora }: Turno) => ({ en: ahora.getTime(), dueno: chat.slice(0, 6) });

/** Una pregunta ya contestada. */
export function aprender(turno: Turno, texto: string, respondida: Respondida): Promise<void> {
  const caso = casoDe(respondida);
  const escrita: Escrita = { texto, consultas: respondida.consultas ?? [] };
  return guardar(turno, (anterior) => {
    const pregunto = anterior?.caso === "aclaracion" || anterior?.caso === "sugerencia";
    // Eligió una opción. Si el bot la contestó, la aclaración quedó resuelta.
    if (respondida.eligio) return pregunto && caso === null ? { anterior: null } : {};
    const nueva: Pregunta = { ...base(turno), ...escrita, caso };
    if (anterior === null || anterior.despues !== undefined) return { nueva };

    const hace = nueva.en - anterior.en;
    const repite = conOtrasPalabras(anterior, escrita);
    // Eligió escribiendo la pregunta completa.
    if (pregunto && caso === null && repite && hace < VIGENCIA_VOZ_MS) return { nueva, anterior: null };
    const corrige = anterior.caso === "voz" && hace < VIGENCIA_VOZ_MS;
    if (!corrige && !(repite && hace < REPETIDA_MS)) return { nueva };
    return { nueva, anterior: { ...anterior, caso: anterior.caso ?? "repetida", despues: escrita } };
  });
}

/** El dueño tocó Corregir: lo transcrito. Lo que envíe corregido se agrega con `aprender`. */
export const aprenderVoz = (turno: Turno, texto: string) =>
  guardar(turno, () => ({ nueva: { ...base(turno), texto, consultas: [], caso: "voz" } }));

// ------------------------------------------------------------------ la copia para Julio

const renglones = ({ texto, consultas }: Escrita, verbo: string) =>
  [`${verbo}: "${texto}"`, ...consultas.map((c) => `  El bot eligió: ${c.funcion} ${JSON.stringify(c.parametros)}`)];

/** El texto del archivo, agrupado por caso. */
export function textoDelArchivo(preguntas: readonly Pregunta[]): string {
  const grupos = (Object.keys(CASOS) as Caso[]).flatMap((caso) => {
    const suyas = preguntas.filter((p) => p.caso === caso);
    return suyas.length === 0 ? [] : [[
      `=== ${CASOS[caso]} (${suyas.length}) ===`,
      ...suyas.map((p) => [
        `${ahoraEnGuatemala(new Date(p.en)).texto} | dueño ${p.dueno}`,
        ...renglones(p, p.caso === "voz" ? "Transcribí" : "Preguntó"),
        ...(p.despues ? renglones(p.despues, "Después escribió") : []),
      ].join("\n")),
    ].join("\n\n")];
  });
  return comillasRectas(grupos.join("\n\n\n"));
}

/** Envía el archivo. Devuelve el texto que hay que mandar en su lugar, o `null` si salió. */
async function enviarCopia(env: Env, admin: number, ahora: Date, plazo: Plazo): Promise<string | null> {
  const valor = secreto(env);
  const guardadas = await aTiempo<ArrayBuffer[]>(estadoGlobal(env).preguntasGuardadas(ahora.getTime()), plazo);
  const llave = valor === null ? null : await llaveDe(valor);
  const preguntas = llave === null ? [] : (await Promise.all(guardadas.map((v) => descifrar(llave, v)))).filter((p) => p !== null);
  if (preguntas.length === 0) {
    const estado = encendido(env, ahora) ? textoEncendido(env.APRENDIZAJE_HASTA.trim()) : TEXTOS_APRENDIZAJE.apagado;
    return `${TEXTOS_APRENDIZAJE.vacia}\n${estado}`;
  }
  const nombre = `aprendizaje-${ahoraEnGuatemala(ahora).dia}.txt`;
  const enviado = await enviarArchivo(env, admin, nombre, textoDelArchivo(preguntas), textoCopia(preguntas.length), plazo, "text/plain");
  if (enviado) return null;
  registrar({ evento: "envio_fallido", funcion: "aprendizaje" });
  return TEXTOS_APRENDIZAJE.noEnviado;
}

/**
 * Con el cron del reporte: la copia sale sola a las 6:47 del día DESPUÉS de `APRENDIZAJE_HASTA`,
 * con el último día completo (decisión de Julio, 4/12/2026). Lo guardado sigue ahí hasta el final
 * del segundo día después de la fecha: mientras, `/aprendizaje` lo manda otra vez. Nunca lanza.
 */
export async function copiaAlTerminar(env: Env, ahora = new Date()): Promise<void> {
  const admin = adminConDatos(env);
  const limite = fin(env);
  if (admin === null || limite === null || ahora.getTime() < limite || ahora.getTime() >= limite + DIA_MS) return;
  try {
    const plazo: Plazo = { vence: Date.now() + TIEMPO_COPIA_MS };
    const texto = await enviarCopia(env, admin, ahora, plazo);
    if (texto !== null) await enviarMensaje(env, admin, texto, plazo);
  } catch {
    registrar({ evento: "error", funcion: "aprendizaje", codigo_error: "inesperado" });
  }
}

// ------------------------------------------------------------------ "/aprendizaje" y sus botones

export const PREFIJO_APRENDIZAJE = "aprendizaje:";
const COMANDO = /^\s*\/aprendizaje(?:@\w+)?(?:\s+(borrar))?\s*$/i;

/** ¿Es el comando de Julio? Entonces lo atiende. De otro chat es una pregunta normal. */
export async function atenderComandoAprendizaje(turno: Turno, mensaje: string): Promise<boolean> {
  const { env, updateId, chatId, chat, ahora, plazo, contestar } = turno;
  const comando = COMANDO.exec(mensaje);
  if (comando === null || chatId !== adminConDatos(env)) return false;
  registrar({ evento: "mensaje", chat, funcion: "aprendizaje" });
  if (comando[1] !== undefined) {
    const boton = (text: string, accion: string) => ({ text, callback_data: PREFIJO_APRENDIZAJE + accion });
    await contestar(TEXTOS_APRENDIZAJE.confirmar, {
      reply_markup: { inline_keyboard: [[boton(TEXTOS_APRENDIZAJE.borrar, "borrar"), boton(TEXTOS_APRENDIZAJE.cancelar, "cancelar")]] },
    });
    return true;
  }
  const texto = await enviarCopia(env, chatId, ahora, plazo);
  if (texto !== null) await contestar(texto);
  else await aTiempo<void>(estadoDelChat(env, chat).terminar(updateId, "confirmada"), plazo);
  return true;
}

export async function atenderBotonAprendizaje(turno: Turno, boton: Boton): Promise<void> {
  const { env, chatId, chat, trabajo, plazo, contestar } = turno;
  const accion = boton.data.slice(PREFIJO_APRENDIZAJE.length);
  if (chatId !== adminConDatos(env) || (accion !== "borrar" && accion !== "cancelar")) return;
  registrar({ evento: "mensaje", chat, funcion: "aprendizaje" });
  if (accion === "borrar") await aTiempo<void>(estadoGlobal(env).borrarPreguntas(), trabajo);
  await Promise.all([
    cerrarBotones(env, boton, plazo),
    contestar(accion === "borrar" ? TEXTOS_APRENDIZAJE.borrado : TEXTOS_APRENDIZAJE.cancelado),
  ]);
}
