/**
 * `POST /interno/proponer` (004-T6). Lo llama el flujo diario, todos los días, con los ids de los
 * productos nuevos: `{ "ids": [12, 15] }`, o `[]` si no hay. También revisa las palabras no
 * encontradas (R9). Si no hay nada que proponer, no escribe ni gasta. El secreto lo comprueba `index.ts`.
 *
 * Trabaja dentro de la petición, que no tiene el límite de 30 s de `waitUntil`. Contesta
 * `{ "faltan": [...] }` con los ids que no alcanzó a empezar: quien llama los vuelve a mandar.
 * Con 503, `faltan` son los que no quedaron entregados.
 *
 * Cada propuesta queda en KV como pendiente y Julio recibe un texto. NADA se aprueba aquí:
 * los botones son de 004-T7. Lleva nombres de productos, así que sale solo si el chat de
 * administrador está también en TELEGRAM_CHAT_IDS (`destinatarios.ts`).
 */
import { abrirLector, ErrorBase } from "../consultas";
import { avisarAJulio } from "../despachar";
import { chatsAutorizados } from "../destinatarios";
import type { Env } from "../env";
import { crearContexto } from "../herramientas";
import { registrar } from "../registro";
import { enviarMensaje } from "../telegram";
import { olvidarTerminos, terminosRepetidos } from "./no_encontrados";
import { proponer, type Advertencia, type Apodo, type SinPropuesta } from "./proponer";
import { motivoDeRechazo, type Aprobados, type Producto } from "./validar";

export const RUTA_PROPONER = "/interno/proponer";
export const ENCABEZADO_INTERNO = "X-Interno-Secreto";
export const CLAVE_APROBADOS = "sinonimos:aprobados";
export const PREFIJO_PROPUESTA = "propuesta:";
const TTL_PROPUESTA_S = 7 * 86_400;
const MAX_IDS = 1_000;
const MAX_TERMINOS = 20;
/** Pasado este tiempo no se empieza otro producto: cada uno puede tardar un minuto. */
const EMPEZAR_ANTES_DE_MS = 40_000;

/** Lo que L2 muestra con botones. Sin `producto`, son palabras no encontradas: Julio dirá de cuál son. */
export interface PropuestaGuardada {
  v: 1;
  estado: "pendiente";
  creada: number;
  producto: { id: number; nombre: string } | null;
  apodos: Apodo[];
}

// ------------------------------------------------------------------ textos para Julio

export const SIN_BOTONES = "La aprobación con botones llega en la siguiente versión.";
export const ADMIN_SIN_DATOS =
  "No propuse apodos para los productos nuevos: este chat no está en TELEGRAM_CHAT_IDS, la lista de los que reciben datos del negocio.";

const ADVERTENCIAS: Record<Advertencia, string> = {
  prueba_fallida: "en la prueba, el bot no llegó a este producto",
  sin_probar: "no se pudo probar",
  en_banco: "ya aparece en otras preguntas que el bot contesta",
};
const MOTIVOS: Record<SinPropuesta, string> = {
  presupuesto: "se acabó el presupuesto de hoy para propuestas",
  falla: "el modelo no contestó bien",
  sin_apodos: "ningún apodo pasó las reglas",
};

const limpio = (nombre: string) => nombre.replace(/\s+/g, " ").trim();
const renglon = ({ apodo, advertencias }: Apodo) =>
  `• ${apodo}${advertencias.length ? ` (revisar: ${advertencias.map((a) => ADVERTENCIAS[a]).join("; ")})` : ""}`;

export const textoPropuesta = (producto: Producto, apodos: readonly Apodo[]) =>
  [`Producto nuevo: "${limpio(producto.nombre)}" (${limpio(producto.categoria)})`, "Apodos propuestos:", ...apodos.map(renglon), "", SIN_BOTONES].join("\n");
export const textoPalabras = (apodos: readonly Apodo[]) =>
  ["Palabras que le preguntaron al bot 2 veces o más y no encontró:", ...apodos.map(renglon), "", SIN_BOTONES].join("\n");
export const textoSinPropuesta = (lista: readonly { nombre: string; motivo: SinPropuesta }[]) =>
  ["No hay apodos propuestos para:", ...lista.map((x) => `• "${limpio(x.nombre)}": ${MOTIVOS[x.motivo]}.`), "El bot los encuentra por su nombre."].join("\n");

// ------------------------------------------------------------------ trabajo

/** El cuerpo trae solo ids; cualquier otra cosa no se acepta. */
function leerIds(cuerpo: unknown): number[] | null {
  if (typeof cuerpo !== "object" || cuerpo === null || Object.keys(cuerpo).join() !== "ids") return null;
  const { ids } = cuerpo as { ids: unknown };
  const validos = Array.isArray(ids) && ids.length <= MAX_IDS && ids.every((id) => Number.isSafeInteger(id) && id >= 1);
  return validos ? [...new Set(ids as number[])] : null;
}

/** Guarda la propuesta como pendiente, con un código al azar, y se la manda a Julio. Si no le llega, no queda guardada. */
async function entregar(env: Env, admin: number, producto: Producto | null, apodos: Apodo[], texto: string, ahora: Date): Promise<boolean> {
  const codigo = crypto.randomUUID().replaceAll("-", "");
  const guardada: PropuestaGuardada = {
    v: 1, estado: "pendiente", creada: ahora.getTime(), producto: producto && { id: producto.id, nombre: producto.nombre }, apodos,
  };
  await env.ESTADO.put(PREFIJO_PROPUESTA + codigo, JSON.stringify(guardada), { expirationTtl: TTL_PROPUESTA_S });
  const envio = await enviarMensaje(env, admin, texto);
  if (envio.ok) return true;
  registrar({ evento: "envio_fallido", codigo_error: envio.http === undefined ? "telegram_red" : "telegram_http", http: envio.http });
  await env.ESTADO.delete(PREFIJO_PROPUESTA + codigo);
  return false;
}

/** Las propuestas que siguen en KV: ni sus productos ni sus apodos se proponen otra vez. */
async function propuestasGuardadas(env: Env): Promise<PropuestaGuardada[]> {
  const { keys } = await env.ESTADO.list({ prefix: PREFIJO_PROPUESTA });
  const valores = await Promise.all(keys.map((k) => env.ESTADO.get<PropuestaGuardada>(k.name, "json")));
  return valores.filter((v) => v !== null);
}

/** Devuelve los ids que no alcanzó a empezar. Quita de `pendientes` cada producto entregado. */
async function proponerTodos(env: Env, pendientes: Set<number>, ahora: Date): Promise<number[]> {
  const admin = env.TELEGRAM_CHAT_ID_ADMIN.trim();
  if (!chatsAutorizados(env).has(admin)) {
    if (pendientes.size > 0) await avisarAJulio(env, ADMIN_SIN_DATOS);
    return [];
  }
  const inicio = Date.now();
  const [guardadas, contados] = await Promise.all([propuestasGuardadas(env), terminosRepetidos(env)]);
  const conPropuesta = new Set(guardadas.map((g) => g.producto?.id));
  const yaPropuestos = new Set(guardadas.flatMap((g) => g.apodos.map((a) => a.apodo)));
  const ids = [...pendientes].filter((id) => !conPropuesta.has(id));
  const repetidos = contados.filter((t) => !yaPropuestos.has(t));
  if (ids.length === 0 && repetidos.length === 0) return [];

  const lector = await abrirLector(env.HYPERDRIVE.connectionString, { tiempoConexionMs: 15_000 });
  try {
    // Sin filtros, `existencias` trae el catálogo entero; las existencias no se usan.
    const filas = await lector.consulta("existencias", { producto_ids: null, categoria_ids: null, orden: null, limite: null });
    const catalogo = filas.map((f): Producto => ({
      id: Number(f.producto_id), nombre: String(f.producto), categoria: String(f.categoria), activo: f.activo === true,
      base: f.es_derivado === true ? String(f.producto_base) : null, factor: Number(f.factor),
    }));
    const aprobados = await env.ESTADO.get<Aprobados>(CLAVE_APROBADOS, "json");
    // Lo que ya es de alguien o ya se encuentra por su nombre no se propone.
    const terminos = repetidos.filter((t) => motivoDeRechazo(t, null, catalogo, aprobados ?? {}) === null).slice(0, MAX_TERMINOS);
    const datos = { catalogo, aprobados: aprobados ?? {}, terminos, contexto: crearContexto(lector, ahora), ahora };

    const usados = new Set<string>();
    const sinPropuesta: { nombre: string; motivo: SinPropuesta }[] = [];
    const nuevos = catalogo.filter((p) => ids.includes(p.id) && p.activo);
    let faltan: number[] = [];
    for (const [i, producto] of nuevos.entries()) {
      if (Date.now() - inicio > EMPEZAR_ANTES_DE_MS) {
        faltan = nuevos.slice(i).map((p) => p.id);
        break;
      }
      const apodos = await proponer(env, producto, datos);
      if (typeof apodos === "string") sinPropuesta.push({ nombre: producto.nombre, motivo: apodos });
      else {
        if (!await entregar(env, Number(admin), producto, apodos, textoPropuesta(producto, apodos), ahora)) throw new Error("envio");
        pendientes.delete(producto.id);
        for (const { apodo } of apodos) usados.add(apodo);
      }
    }
    if (sinPropuesta.length > 0) await enviarMensaje(env, Number(admin), textoSinPropuesta(sinPropuesta));

    // R9: las palabras que ningún producto nuevo se llevó, al final de todo.
    const sueltas = faltan.length > 0 ? [] : terminos.filter((t) => !usados.has(t)).map((apodo): Apodo => ({ apodo, advertencias: [] }));
    const entregadas = sueltas.length > 0 && await entregar(env, Number(admin), null, sueltas, textoPalabras(sueltas), ahora);
    await olvidarTerminos(env, terminos.filter((t) => usados.has(t) || entregadas));
    return faltan;
  } finally {
    await lector.cerrar();
  }
}

/** Lo que contesta el endpoint, con el secreto ya comprobado. El cuerpo nunca lleva nombres. */
export async function atenderProponer(env: Env, cuerpo: unknown, ahora = new Date()): Promise<Response> {
  const ids = leerIds(cuerpo);
  if (ids === null) return new Response(null, { status: 400 });
  const pendientes = new Set(ids);
  try {
    return Response.json({ faltan: await proponerTodos(env, pendientes, ahora) });
  } catch (error) {
    registrar({ evento: "propuesta_fallida", codigo_error: error instanceof ErrorBase ? error.codigo : "inesperado" });
    return Response.json({ faltan: [...pendientes] }, { status: 503 });
  }
}
