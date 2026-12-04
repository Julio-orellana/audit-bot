/**
 * `POST /interno/proponer` (004-T6). Lo llama el flujo diario, todos los días, con los ids de los
 * productos nuevos: `{ "ids": [12, 15] }`, o `[]` si no hay. También revisa las palabras no
 * encontradas (R9). Si no hay nada que proponer, no escribe ni gasta. El secreto lo comprueba `index.ts`.
 *
 * Trabaja dentro de la petición, que no tiene el límite de 30 s de `waitUntil`. Contesta
 * `{ "faltan": [...], "pendientes": [...] }`:
 *   - `faltan`: los ids que no alcanzó a empezar. Quien llama los vuelve a mandar enseguida.
 *   - `pendientes`: los que tuvieron una falla pasajera (A5-12): el modelo no contestó o se acabó
 *     el presupuesto de hoy. Quien llama los guarda y los manda en su siguiente ejecución.
 * Con 503, `faltan` son los que no quedaron entregados.
 *
 * Cada propuesta le llega a Julio con botones (`aprobar.ts`). NADA se aprueba aquí. Lleva nombres
 * de productos, así que sale solo si el chat de administrador está también en TELEGRAM_CHAT_IDS
 * (`destinatarios.ts`).
 */
import { abrirLector, ErrorBase } from "../consultas";
import { avisarAJulio } from "../despachar";
import { adminConDatos } from "../destinatarios";
import type { Env } from "../env";
import { aTiempo, estadoDelChat, type PropuestaGuardada } from "../estado";
import { crearContexto } from "../herramientas";
import { hashChat, registrar } from "../registro";
import { enviarMensaje } from "../telegram";
import { leerAprobados } from "./aprobados";
import { entregar, leerCatalogo, limpio, masParecidos, textoPalabra, textoPropuesta } from "./aprobar";
import { olvidarTerminos, terminosRepetidos } from "./no_encontrados";
import { proponer, type Fallida } from "./proponer";
import { motivoDeRechazo } from "./validar";

export const RUTA_PROPONER = "/interno/proponer";
export const ENCABEZADO_INTERNO = "X-Interno-Secreto";
const MAX_IDS = 1_000;
const MAX_TERMINOS = 20;
/**
 * Cada palabra va en su mensaje: las demás esperan al día siguiente. El cupo es por día de
 * Guatemala y lo lleva el objeto del chat de administrador, que además no deja pasar dos veces
 * la misma palabra (A5-06): no importa cuántas veces se llame a este endpoint.
 */
export const MAX_PALABRAS_AL_DIA = 5;
/** Pasado este tiempo no se empieza otro producto: cada uno puede tardar un minuto. */
const EMPEZAR_ANTES_DE_MS = 40_000;

// ------------------------------------------------------------------ textos para Julio

export const ADMIN_SIN_DATOS =
  "No propuse apodos para los productos nuevos: este chat no está en TELEGRAM_CHAT_IDS, la lista de los que reciben datos del negocio.";

const MOTIVOS: Record<Fallida["motivo"], string> = {
  presupuesto: "se acabó el presupuesto de hoy para propuestas",
  falla: "el modelo no contestó bien",
  sin_apodos: "ningún apodo pasó las reglas",
};
const OTRA_VEZ = "Lo intento otra vez en la próxima revisión";

export const textoSinPropuesta = (lista: readonly ({ nombre: string } & Fallida)[]) => [
  "No hay apodos propuestos para:",
  ...lista.map((x) => `• "${limpio(x.nombre)}": ${MOTIVOS[x.motivo]}.${x.pendiente ? ` ${OTRA_VEZ}.` : ""}`),
  "El bot los encuentra por su nombre.",
].join("\n");

// ------------------------------------------------------------------ trabajo

/** El cuerpo trae solo ids; cualquier otra cosa no se acepta. */
function leerIds(cuerpo: unknown): number[] | null {
  if (typeof cuerpo !== "object" || cuerpo === null || Object.keys(cuerpo).join() !== "ids") return null;
  const { ids } = cuerpo as { ids: unknown };
  const validos = Array.isArray(ids) && ids.length <= MAX_IDS && ids.every((id) => Number.isSafeInteger(id) && id >= 1);
  return validos ? [...new Set(ids as number[])] : null;
}

/**
 * Las propuestas que todavía se recuerdan: ni sus productos ni sus apodos se proponen otra vez.
 * Al leerlas, el objeto archiva las vencidas y borra las que se cerraron hace más de 90 días
 * (A5-05): una propuesta vieja no impide proponer de nuevo.
 */
const propuestasGuardadas = async (env: Env, admin: number, ahora: Date): Promise<PropuestaGuardada[]> =>
  aTiempo(estadoDelChat(env, await hashChat(admin, env.TELEGRAM_WEBHOOK_SECRET)).propuestas(ahora.getTime()));

interface Resultado {
  /** Los ids que no alcanzó a empezar. */
  faltan: number[];
  /** Los que tuvieron una falla pasajera. */
  pendientes: number[];
}

/** Quita de `sinEntregar` cada producto que ya no hay que volver a mandar ahora. */
async function proponerTodos(env: Env, sinEntregar: Set<number>, ahora: Date): Promise<Resultado> {
  const admin = adminConDatos(env);
  if (admin === null) {
    if (sinEntregar.size > 0) await avisarAJulio(env, ADMIN_SIN_DATOS);
    return { faltan: [], pendientes: [] };
  }
  const inicio = Date.now();
  const [guardadas, contados] = await Promise.all([propuestasGuardadas(env, admin, ahora), terminosRepetidos(env)]);
  const conPropuesta = new Set(guardadas.map((g) => g.producto?.id));
  const yaPropuestos = new Set(guardadas.flatMap((g) => g.apodos.map((a) => a.apodo)));
  const ids = [...sinEntregar].filter((id) => !conPropuesta.has(id));
  const repetidos = contados.filter((t) => !yaPropuestos.has(t));
  if (ids.length === 0 && repetidos.length === 0) return { faltan: [], pendientes: [] };

  const lector = await abrirLector(env.HYPERDRIVE.connectionString, { tiempoConexionMs: 15_000 });
  try {
    const catalogo = await leerCatalogo(lector);
    const aprobados = await leerAprobados(env);
    // Lo que ya es de alguien o ya se encuentra por su nombre no se propone.
    const terminos = repetidos.filter((t) => motivoDeRechazo(t, null, catalogo, aprobados) === null).slice(0, MAX_TERMINOS);
    const datos = { catalogo, aprobados, terminos, contexto: crearContexto(lector, ahora), ahora };

    const usados = new Set<string>();
    const sinPropuesta: ({ nombre: string } & Fallida)[] = [];
    const nuevos = catalogo.filter((p) => ids.includes(p.id) && p.activo);
    let faltan: number[] = [];
    const pendientes: number[] = [];
    for (const [i, producto] of nuevos.entries()) {
      if (Date.now() - inicio > EMPEZAR_ANTES_DE_MS) {
        faltan = nuevos.slice(i).map((p) => p.id);
        break;
      }
      const apodos = await proponer(env, producto, datos);
      if (!Array.isArray(apodos)) {
        sinPropuesta.push({ nombre: producto.nombre, ...apodos });
        if (apodos.pendiente) pendientes.push(producto.id);
        continue;
      }
      const propuesta = { texto: textoPropuesta(producto, apodos), producto: { id: producto.id, nombre: producto.nombre }, parecidos: [], apodos };
      // `repetida`: otra llamada a este endpoint ya se la mandó.
      if (await entregar(env, admin, propuesta, ahora, { unica: true }) === "no_entregada") throw new Error("envio");
      sinEntregar.delete(producto.id);
      for (const { apodo } of apodos) usados.add(apodo);
    }
    if (sinPropuesta.length > 0) await enviarMensaje(env, admin, textoSinPropuesta(sinPropuesta));

    // R9: las palabras que ningún producto nuevo se llevó, al final de todo.
    const sueltas = faltan.length > 0 ? [] : terminos.filter((t) => !usados.has(t)).slice(0, MAX_PALABRAS_AL_DIA);
    for (const apodo of sueltas) {
      const propuesta = { texto: textoPalabra(apodo), producto: null, parecidos: masParecidos(apodo, catalogo), apodos: [{ apodo, advertencias: [] }] };
      const entregada = await entregar(env, admin, propuesta, ahora, { unica: true, maxPalabras: MAX_PALABRAS_AL_DIA });
      // Hoy ya salieron las que caben: las demás esperan a mañana.
      if (entregada === "cupo") break;
      if (entregada !== "no_entregada") usados.add(apodo);
    }
    await olvidarTerminos(env, terminos.filter((t) => usados.has(t)));
    return { faltan, pendientes };
  } finally {
    await lector.cerrar();
  }
}

/** Lo que contesta el endpoint, con el secreto ya comprobado. El cuerpo nunca lleva nombres. */
export async function atenderProponer(env: Env, cuerpo: unknown, ahora = new Date()): Promise<Response> {
  const ids = leerIds(cuerpo);
  if (ids === null) return new Response(null, { status: 400 });
  const sinEntregar = new Set(ids);
  try {
    return Response.json(await proponerTodos(env, sinEntregar, ahora));
  } catch (error) {
    registrar({ evento: "propuesta_fallida", codigo_error: error instanceof ErrorBase ? error.codigo : "inesperado" });
    return Response.json({ faltan: [...sinEntregar], pendientes: [] }, { status: 503 });
  }
}
