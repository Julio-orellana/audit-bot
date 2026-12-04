/**
 * La aprobación de apodos (004 R6 y R7). Nada se aprueba sin un toque o un mensaje de Julio:
 *
 *   propuesta con botones → Aprobar, Elegir o Rechazar → `sinonimos:aprobados` → la siguiente pregunta
 *
 * Solo desde el chat de administrador, y solo si está en TELEGRAM_CHAT_IDS. La propuesta vive en
 * el objeto de ese chat (`estado.ts`), que gasta su código una sola vez. Los botones llevan el
 * código y una acción, nunca un nombre.
 */
import { abrirLector, type Lector } from "../consultas";
import { adminConDatos } from "../destinatarios";
import type { Env } from "../env";
import {
  aTiempo, conVencimiento, DIAS_ARCHIVO, diaDeGuatemala, estadoDelChat, estadoGlobal,
  type OpcionesPropuesta, type Propuesta, type PropuestaAnotada,
} from "../estado";
import type { Turno } from "../index";
import { hashChat, registrar } from "../registro";
import { cerrarBotones, comillasRectas, contestarBoton, enviarMensaje, type Boton, type Filas, type Plazo } from "../telegram";
import { enviarRespaldo, leerAprobados } from "./aprobados";
import type { Advertencia, Apodo } from "./proponer";
import { clave, motivoDeRechazo, normalizarApodo, type Motivo, type Producto } from "./validar";

export const PREFIJO_BOTON = "apodo:";
const DATOS = /^apodo:(aprobar|elegir|marcar|desmarcar|guardar|rechazar|producto)(\d{0,2}):([0-9a-f]{32})$/;
const COMANDO = /^\s*(agregar|quitar)\s*:\s*(\S.*)$/is;
const MAX_PARECIDOS = 5;
export const DIAS_RECORDATORIO = 3;
export { DIAS_ARCHIVO };
const TIEMPO_REVISION_MS = 25_000;

// ------------------------------------------------------------------ textos para Julio

export const TEXTOS_APODOS = {
  aprobar: "✅ Aprobar",
  elegir: "✏️ Elegir",
  rechazar: "❌ Rechazar",
  guardar: "💾 Guardar",
  ninguno: "❌ Ninguno",
  ayuda: 'Aprobar guarda los que no dicen "revisar". Con Elegir marca cuáles guardar; para sumar otro, escriba "agregar: " y el apodo.',
  conAdvertencia: "Estos hay que revisarlos. Marque los que quiera guardar:",
  cerrada: "Esta propuesta ya se cerró.",
  rechazada: "Listo, no guardé nada de esa propuesta.",
  marqueUno: "Marque al menos uno, o toque Rechazar.",
  noGuardado: "No pude guardarlo. Toque el botón otra vez.",
  sinEleccion: "Para agregar un apodo, primero toque Elegir en la propuesta de su producto.",
  recordatorio: `Le recuerdo esta propuesta. Si no la contesta, se archiva a los ${DIAS_ARCHIVO} días de enviada y no se guarda nada.`,
} as const;

const ADVERTENCIAS: Record<Advertencia, string> = {
  prueba_fallida: "en la prueba, el bot no llegó a este producto",
  sin_probar: "no se pudo probar",
  en_banco: "ya aparece en otras preguntas que el bot contesta",
};
const MOTIVOS: Record<Motivo, string> = {
  corto: "es muy corto",
  largo: "es muy largo",
  generico: "es una palabra general",
  diccionario: "ya es un apodo",
  categoria: "es el nombre de una categoría",
  producto: "se confunde con el nombre de un producto",
  compuesto: "junta los nombres de varios productos o categorías",
};

/** Un nombre del catálogo, como va en un mensaje o en un botón. */
export const limpio = (nombre: string) => comillasRectas(nombre).replace(/\s+/g, " ").trim();
const citados = (apodos: readonly string[]) => apodos.map((a) => `"${a}"`).join(", ");
const renglon = ({ apodo, advertencias }: Apodo) =>
  `• ${apodo}${advertencias.length ? ` (revisar: ${advertencias.map((a) => ADVERTENCIAS[a]).join("; ")})` : ""}`;

export const textoPropuesta = (producto: Producto, apodos: readonly Apodo[]) =>
  [`Producto nuevo: "${limpio(producto.nombre)}" (${limpio(producto.categoria)})`, "Apodos propuestos:", ...apodos.map(renglon), "", TEXTOS_APODOS.ayuda].join("\n");
export const textoPalabra = (palabra: string) => `Le preguntaron al bot por "${palabra}" 2 veces o más y no lo encontró. ¿De qué producto es?`;
export const textoGuardado = (apodos: readonly string[], nombre: string) =>
  `Listo. El bot ya entiende ${citados(apodos)} como "${limpio(nombre)}". Para deshacerlo, escriba "quitar: ${apodos[0]}".`;
export const textoNoVale = (apodo: string, motivo: Motivo) => `No guardé "${apodo}": ${MOTIVOS[motivo]}.`;
export const textoSinProducto = (nombre: string) => `No guardé nada: "${limpio(nombre)}" ya no está en el catálogo.`;
export const textoAgregado = (apodo: string) => `Agregué "${apodo}" a la propuesta. Toque Guardar cuando termine.`;
export const textoQuitado = (apodos: readonly string[]) => `Listo, quité ${citados(apodos)}. El bot ya no lo usa.`;
export const textoNoEstaba = (apodo: string) => `"${apodo}" no está entre los apodos aprobados.`;

// ------------------------------------------------------------------ la propuesta

export async function leerCatalogo(lector: Lector): Promise<Producto[]> {
  // Sin filtros, `existencias` trae el catálogo entero; las existencias no se usan.
  const filas = await lector.consulta("existencias", { producto_ids: null, categoria_ids: null, orden: null, limite: null });
  return filas.map((f): Producto => ({
    id: Number(f.producto_id), nombre: String(f.producto), categoria: String(f.categoria), activo: f.activo === true,
    base: f.es_derivado === true ? String(f.producto_base) : null, factor: Number(f.factor),
  }));
}

/** De 0 a 1: cuántos pares de letras seguidas comparten. */
function parecido(a: string, b: string): number {
  const pares = (t: string) => new Set([...t].slice(1).map((letra, i) => t[i]! + letra));
  const [x, y] = [pares(a), pares(b)];
  return (2 * [...x].filter((p) => y.has(p)).length) / Math.max(1, x.size + y.size);
}

/** Los productos activos cuyo nombre, o una palabra de él, más se parece a la que no se encontró. */
export function masParecidos(palabra: string, catalogo: readonly Producto[]): Propuesta["parecidos"] {
  const buscada = clave(palabra);
  return catalogo.filter((p) => p.activo)
    .map((p) => ({ id: p.id, nombre: p.nombre, puntos: Math.max(...[clave(p.nombre), ...clave(p.nombre).split(" ")].map((n) => parecido(buscada, n))) }))
    .sort((a, b) => b.puntos - a.puntos || a.nombre.localeCompare(b.nombre))
    .slice(0, MAX_PARECIDOS).map(({ id, nombre }) => ({ id, nombre }));
}

export function botonesDe(codigo: string, propuesta: Propuesta, eligiendo = false): Filas {
  const boton = (text: string, accion: string) => ({ text, callback_data: `${PREFIJO_BOTON}${accion}:${codigo}` });
  const rechazar = boton(TEXTOS_APODOS.rechazar, "rechazar");
  if (propuesta.producto === null) {
    return [...propuesta.parecidos.map((p, i) => [boton(limpio(p.nombre), `producto${i}`)]), [boton(TEXTOS_APODOS.ninguno, "rechazar")]];
  }
  if (!eligiendo) return [[boton(TEXTOS_APODOS.aprobar, "aprobar"), boton(TEXTOS_APODOS.elegir, "elegir"), rechazar]];
  return [
    // El botón dice cómo queda, no que cambie: un toque repetido por Telegram no lo deshace.
    ...propuesta.apodos.map((a, i) => [boton(`${a.marcado ? "✅" : "⬜"} ${a.apodo}`, `${a.marcado ? "desmarcar" : "marcar"}${i}`)]),
    [boton(TEXTOS_APODOS.guardar, "guardar"), rechazar],
  ];
}

/** `repetida` y `cupo`: no se guardó ni se envió (A5-06). `no_entregada`: Telegram no la recibió y se borró. */
export type Entregada = "entregada" | "no_entregada" | Exclude<PropuestaAnotada, "guardada">;

/** Guarda la propuesta con un código al azar y se la manda a Julio. Si no le llega, no queda guardada. */
export async function entregar(
  env: Env, admin: number, propuesta: Omit<Propuesta, "apodos"> & { apodos: readonly Apodo[] }, ahora: Date,
  { plazo, ...opciones }: OpcionesPropuesta & { plazo?: Plazo } = {},
): Promise<Entregada> {
  const codigo = crypto.randomUUID().replaceAll("-", "");
  const guardada: Propuesta = { ...propuesta, apodos: propuesta.apodos.map((a) => ({ ...a, marcado: a.advertencias.length === 0 })) };
  const estado = estadoDelChat(env, await hashChat(admin, env.TELEGRAM_WEBHOOK_SECRET));
  const anotada = await conVencimiento<PropuestaAnotada>((vence) => estado.guardarPropuesta(codigo, guardada, ahora.getTime(), opciones, vence), plazo);
  if (anotada !== "guardada") return anotada;
  const botones = { reply_markup: { inline_keyboard: botonesDe(codigo, guardada, opciones.eligiendo) } };
  const envio = await enviarMensaje(env, admin, propuesta.texto, plazo, botones);
  if (envio.ok) return "entregada";
  registrar({ evento: "envio_fallido", codigo_error: envio.http === undefined ? "telegram_red" : "telegram_http", http: envio.http });
  await aTiempo<void>(estado.borrarPropuesta(codigo), plazo);
  return "no_entregada";
}

// ------------------------------------------------------------------ guardar

/** El catálogo y los apodos de ahora: pudieron cambiar desde la propuesta. */
async function datosDeHoy({ env, trabajo }: Turno) {
  const lector = await abrirLector(env.HYPERDRIVE.connectionString, { plazo: trabajo });
  try {
    const [catalogo, aprobados] = await Promise.all([leerCatalogo(lector), leerAprobados(env, trabajo)]);
    return { catalogo, aprobados };
  } finally {
    void lector.cerrar().catch(() => undefined);
  }
}

/**
 * Cambia los apodos aprobados y devuelve los que no se guardaron porque ya son de otro producto.
 * Esa comprobación es del objeto global, en la misma operación que escribe (A5-10).
 */
async function cambiarAprobados({ env, ahora, trabajo }: Turno, cambio: Record<string, number | null>): Promise<string[]> {
  const global = estadoGlobal(env);
  return conVencimiento<string[]>(async (vence) => (await global.cambiarAprobados(cambio, ahora.getTime(), vence)).conflictos, trabajo);
}

/** Guarda los que siguen pasando las reglas. Devuelve lo que se le contesta a Julio. */
async function guardar(turno: Turno, { id, nombre }: { id: number; nombre: string }, apodos: readonly string[]): Promise<string> {
  const { catalogo, aprobados } = await datosDeHoy(turno);
  const producto = catalogo.find((p) => p.id === id);
  if (producto === undefined) return textoSinProducto(nombre);
  const revisados = apodos.map((apodo) => ({ apodo, motivo: motivoDeRechazo(apodo, producto, catalogo, aprobados) }));
  const buenos = revisados.filter((r) => r.motivo === null).map((r) => r.apodo);
  // Entre la lectura de arriba y esta escritura otra aprobación pudo llevarse el apodo: vale la que llegó primero.
  const ocupados = buenos.length > 0 ? await cambiarAprobados(turno, Object.fromEntries(buenos.map((a) => [a, id]))) : [];
  const guardados = buenos.filter((a) => !ocupados.includes(a));
  return [
    ...(guardados.length > 0 ? [textoGuardado(guardados, producto.nombre)] : []),
    ...revisados.flatMap((r) => (r.motivo === null ? [] : [textoNoVale(r.apodo, r.motivo)])),
    ...ocupados.map((apodo) => textoNoVale(apodo, "diccionario")),
  ].join("\n");
}

// ------------------------------------------------------------------ los botones

export async function atenderBotonApodo(turno: Turno, boton: Boton): Promise<void> {
  const { env, chatId, chat, ahora, trabajo, plazo, contestar } = turno;
  const [, accion, indice, codigo] = DATOS.exec(boton.data) ?? [];
  if (codigo === undefined || chatId !== adminConDatos(env)) return;
  registrar({ evento: "mensaje", chat, funcion: "apodos" });
  const estado = estadoDelChat(env, chat);

  if (accion === "elegir" || accion === "marcar" || accion === "desmarcar") {
    const cambio = accion === "elegir" ? undefined : { apodo: Number(indice), marcado: accion === "marcar" };
    // Cerrada o vencida: el objeto lo comprueba en la misma operación, con la hora del toque (A5-04).
    const propuesta = await conVencimiento<Propuesta | null>((vence) => estado.elegir(codigo, ahora.getTime(), cambio, vence), trabajo);
    if (propuesta === null) await cerrarBotones(env, boton, plazo, TEXTOS_APODOS.cerrada);
    else await contestarBoton(env, boton, plazo, undefined, botonesDe(codigo, propuesta, true));
    return;
  }

  const propuesta = await conVencimiento<Propuesta | null>((vence) => estado.cerrarPropuesta(codigo, ahora.getTime(), vence), trabajo);
  if (propuesta === null) return cerrarBotones(env, boton, plazo, TEXTOS_APODOS.cerrada);
  if (accion === "rechazar") {
    await Promise.all([cerrarBotones(env, boton, plazo), contestar(TEXTOS_APODOS.rechazada)]);
    return;
  }

  /** Todavía no se guardó nada: los botones siguen sirviendo. */
  const reabrir = async (aviso: string) => {
    await aTiempo<void>(estado.reabrirPropuesta(codigo), plazo);
    await contestarBoton(env, boton, plazo, aviso);
  };
  const { apodos } = propuesta;
  const porRevisar = accion === "aprobar" ? apodos.filter((a) => a.advertencias.length > 0) : [];
  const elegidos = apodos.filter((a) => (accion === "guardar" ? a.marcado : !porRevisar.includes(a))).map((a) => a.apodo);
  const producto = accion === "producto" ? propuesta.parecidos[Number(indice)] : propuesta.producto;
  if (!producto || (elegidos.length === 0 && porRevisar.length === 0)) return reabrir(TEXTOS_APODOS.marqueUno);

  let texto: string | undefined;
  try {
    if (elegidos.length > 0) texto = await guardar(turno, producto, elegidos);
  } catch {
    registrar({ evento: "error", chat, funcion: "apodos", codigo_error: "inesperado" });
    return reabrir(TEXTOS_APODOS.noGuardado);
  }
  await Promise.all([cerrarBotones(env, boton, plazo), texto !== undefined && contestar(texto)]);
  if (porRevisar.length > 0) {
    const revisar = [`"${limpio(producto.nombre)}"`, TEXTOS_APODOS.conAdvertencia, ...porRevisar.map(renglon)].join("\n");
    await entregar(env, chatId, { texto: revisar, producto, parecidos: [], apodos: porRevisar }, ahora, { eligiendo: true, plazo });
  }
}

// ------------------------------------------------------------------ "agregar:" y "quitar:"

/** ¿El mensaje es un comando de apodos de Julio? Entonces lo atiende. De otro chat es una pregunta normal. */
export async function atenderComandoApodo(turno: Turno, mensaje: string): Promise<boolean> {
  const { env, chatId, chat, ahora, trabajo, contestar } = turno;
  const [, comando, escrito] = COMANDO.exec(mensaje) ?? [];
  if (escrito === undefined || chatId !== adminConDatos(env)) return false;
  registrar({ evento: "mensaje", chat, funcion: "apodos" });
  const apodo = normalizarApodo(escrito);

  if (comando!.toLowerCase() === "quitar") {
    const suyos = Object.keys(await leerAprobados(env, trabajo)).filter((a) => clave(a) === clave(apodo));
    if (suyos.length > 0) await cambiarAprobados(turno, Object.fromEntries(suyos.map((a) => [a, null])));
    await contestar(suyos.length > 0 ? textoQuitado(suyos) : textoNoEstaba(apodo));
    return true;
  }

  const estado = estadoDelChat(env, chat);
  // Solo una propuesta abierta y vigente recibe apodos (A5-04).
  const abierta = await aTiempo<{ codigo: string; producto: Propuesta["producto"] } | null>(estado.enEleccion(ahora.getTime()), trabajo);
  if (abierta === null) {
    await contestar(TEXTOS_APODOS.sinEleccion);
    return true;
  }
  const { catalogo, aprobados } = await datosDeHoy(turno);
  const producto = catalogo.find((p) => p.id === abierta.producto?.id) ?? null;
  const motivo = motivoDeRechazo(apodo, producto, catalogo, aprobados);
  const propuesta = motivo === null
    ? await conVencimiento<Propuesta | null>((vence) => estado.elegir(abierta.codigo, ahora.getTime(), { apodo, marcado: true }, vence), trabajo)
    : null;
  if (motivo !== null) await contestar(textoNoVale(apodo, motivo));
  else if (propuesta === null) await contestar(TEXTOS_APODOS.cerrada);
  else await contestar(textoAgregado(apodo), { reply_markup: { inline_keyboard: botonesDe(abierta.codigo, propuesta, true) } });
  return true;
}

// ------------------------------------------------------------------ cada mañana (cron)

/**
 * Recuerda las propuestas de 3 días, archiva las de 7 y, los lunes, manda la copia de los apodos.
 * Cuenta días de Guatemala: la propuesta llega unos minutos después de esta revisión. Nunca lanza.
 *
 * Archivar ya no depende de que esto corra (A5-04): el objeto del chat archiva las vencidas cada
 * vez que se leen o se tocan. Aquí se leen, y con eso quedan al día.
 */
export async function revisarApodos(env: Env, ahora = new Date()): Promise<void> {
  try {
    const plazo: Plazo = { vence: Date.now() + TIEMPO_REVISION_MS };
    const admin = adminConDatos(env);
    const estado = estadoDelChat(env, await hashChat(env.TELEGRAM_CHAT_ID_ADMIN.trim(), env.TELEGRAM_WEBHOOK_SECRET));
    for (const p of await aTiempo(estado.propuestas(ahora.getTime()))) {
      const dias = diaDeGuatemala(ahora.getTime()) - diaDeGuatemala(p.creada);
      if (!p.abierta || dias < DIAS_RECORDATORIO) continue;
      if (admin !== null && !p.recordada) {
        const botones = { reply_markup: { inline_keyboard: botonesDe(p.codigo, p) } };
        const envio = await enviarMensaje(env, admin, `${TEXTOS_APODOS.recordatorio}\n\n${p.texto}`, plazo, botones);
        if (envio.ok) await aTiempo<void>(estado.anotarRecordatorio(p.codigo));
      }
    }
    if (admin !== null) await enviarRespaldo(env, admin, ahora, plazo);
  } catch {
    registrar({ evento: "error", funcion: "apodos", codigo_error: "inesperado" });
  }
}
