/**
 * Aviso automático de inventario bajo (006). Lo corre el Cron Trigger de [env.produccion]
 * (`scheduled` en index.ts). Las cifras salen de `reportes` y el texto es una plantilla: aquí
 * no hay modelo.
 *
 * Cada carga de un producto base deja una referencia: lo que había justo después de ella.
 * Desde ahí los dueños reciben, una sola vez por carga, INVENTARIO BAJO (queda el 20 % o
 * menos) y AGOTADO (0 o menos).
 *
 * La base no recibe escrituras (R7). El estado vive en KV:
 *   inventario:cursor          el `siguiente_desde` del último lote revisado: texto, con microsegundos
 *   inventario:prod:<base_id>  EstadoProducto
 *
 * El cursor se guarda al final y solo si todo salió bien. Repetir una revisión que falló no
 * suma dos veces un lote: cada producto recuerda el último que aplicó (`ultimo_lote`).
 */
import { abrirLector, ErrorBase, type Fila, type Lector } from "./consultas";
import type { Env } from "./env";
import { ahoraEnGuatemala, diaCorto, entero } from "./formato";
import { enviarMensaje } from "./telegram";

export const CLAVE_CURSOR = "inventario:cursor";
export const PREFIJO_PRODUCTO = "inventario:prod:";

export const AVISO_FALLA =
  "No pude completar la revisión del inventario. Lo intento otra vez en la próxima revisión. " +
  "Si este mensaje se repite, revise los registros del Worker.";
export const AVISO_INCOMPLETO =
  "Un aviso de inventario no les llegó a todos los destinatarios y no se va a repetir. " +
  "Revise los registros del Worker y que nadie haya bloqueado al bot.";

export interface EstadoProducto {
  /** El lote de referencia: el más reciente por (`ocurrido_en`, `lote_id`). */
  lote_id: number;
  /** Instante ISO en UTC. */
  ocurrido_en: string;
  cargado: number;
  referencia: number;
  avisado20: boolean;
  avisado0: boolean;
  /** El lote más nuevo que ya se tomó en cuenta, sea o no el de referencia. */
  ultimo_lote: number;
}

interface Lote extends Fila {
  lote_id: number;
  producto_id: number;
  producto_base_id: number;
  cantidad_base: number;
  ocurrido_en: Date;
  existencias_despues: number;
  siguiente_desde: string;
}

interface Existencia extends Fila {
  producto_id: number;
  producto: string;
  activo: boolean;
  /** Nulo si el producto pasó a ser una presentación de otro. */
  existencias: number | null;
}

export interface OpcionesRevision {
  ahora?: Date;
  /** Para las pruebas: otra forma de leer la base. */
  abrir?: (cadena: string) => Promise<Pick<Lector, "consulta" | "cerrar">>;
}

type Conteos = Record<"lotes" | "productos" | "avisos", number>;

class ErrorEntrega extends Error {
  readonly parcial: boolean;
  constructor(parcial: boolean) {
    super(parcial ? "aviso_incompleto" : "aviso_no_enviado");
    this.parcial = parcial;
  }
}

// ------------------------------------------------------------------ referencia

/**
 * Pone al día las referencias con los lotes nuevos. Devuelve los productos con un lote
 * atrasado: uno que pasó antes que el de referencia y llegó después.
 */
function aplicarLotes(estados: Map<number, EstadoProducto>, lotes: readonly Lote[]): Set<number> {
  const atrasados = new Set<number>();
  const nuevos = lotes
    // El lote de una presentación no suma a su base (CONTRATO §2.9), y uno de 0 no es una carga.
    .filter((l) => l.producto_id === l.producto_base_id && l.cantidad_base > 0)
    .filter((l) => l.lote_id > (estados.get(l.producto_id)?.ultimo_lote ?? 0))
    // En el orden en que pasaron: `existencias_despues` del último ya incluye a los anteriores,
    // así que un atrasado que llega junto con uno más reciente no se suma dos veces.
    .sort((a, b) => a.ocurrido_en.getTime() - b.ocurrido_en.getTime() || a.lote_id - b.lote_id);

  for (const lote of nuevos) {
    const previo = estados.get(lote.producto_id);
    const ocurrido_en = lote.ocurrido_en.toISOString();
    const ultimo_lote = Math.max(previo?.ultimo_lote ?? 0, lote.lote_id);
    const esAtrasado = previo !== undefined &&
      (ocurrido_en < previo.ocurrido_en || (ocurrido_en === previo.ocurrido_en && lote.lote_id < previo.lote_id));
    if (esAtrasado) {
      atrasados.add(lote.producto_id);
      estados.set(lote.producto_id, { ...previo, referencia: previo.referencia + lote.cantidad_base, ultimo_lote });
    } else {
      estados.set(lote.producto_id, {
        lote_id: lote.lote_id, ocurrido_en, cargado: lote.cantidad_base, referencia: lote.existencias_despues,
        avisado20: false, avisado0: false, ultimo_lote,
      });
    }
  }
  return atrasados;
}

// ------------------------------------------------------------------ mensaje

function renglonBajo(producto: string, quedan: number, referencia: number): string {
  const porcentaje = Math.round((quedan * 100) / referencia) || "menos de 1";
  return `${producto}: ${quedan === 1 ? "queda" : "quedan"} ${entero(quedan)} de ${entero(referencia)} (${porcentaje} %).`;
}

function renglonAgotado(producto: string, estado: EstadoProducto, ahora: Date): string {
  const dia = diaCorto(ahoraEnGuatemala(new Date(estado.ocurrido_en)).dia, ahoraEnGuatemala(ahora).dia);
  return `${producto}: ya no quedan unidades (${estado.cargado === 1 ? "se cargó" : "se cargaron"} ${entero(estado.cargado)} ${dia}).`;
}

/** Un solo mensaje por revisión, con un renglón por producto. `null` si no hay nada que avisar. */
function armarMensaje(agotados: readonly string[], bajos: readonly string[]): string | null {
  const partes: string[] = [];
  if (agotados.length > 0) partes.push(["⛔ AGOTADO", ...agotados].join("\n"));
  if (bajos.length > 0) partes.push(["⚠️ INVENTARIO BAJO", ...bajos].join("\n"));
  if (partes.length === 0) return null;
  return partes.join("\n\n") + (partes.length > 1 ? "\n\n" : "\n") + "Recomiendo comprar más mercancía.";
}

// ------------------------------------------------------------------ envío

const idsDeChat = (texto: string | undefined) => (texto ?? "").split(/[\s,]+/).filter((id) => /^-?\d+$/.test(id));

/** A los dueños y, con la copia encendida, a Julio. Lanza si ningún dueño lo recibió; `false` si faltó alguien. */
async function enviarATodos(env: Env, texto: string): Promise<boolean> {
  const duenos = new Set(idsDeChat(env.TELEGRAM_CHAT_IDS));
  const copia = env.ALERTAS_COPIA_ADMIN === "true" ? idsDeChat(env.TELEGRAM_CHAT_ID_ADMIN) : [];
  const envios = await Promise.all([...new Set([...duenos, ...copia])].map(async (id) => ({
    id, ok: (await enviarMensaje(env, Number(id), texto)).ok,
  })));
  if (!envios.some(({ id, ok }) => ok && duenos.has(id))) throw new ErrorEntrega(false);
  return envios.every(({ ok }) => ok);
}

// ------------------------------------------------------------------ revisión

async function leerEstados(env: Env): Promise<Map<number, EstadoProducto>> {
  const { keys } = await env.ESTADO.list({ prefix: PREFIJO_PRODUCTO });
  const estados = new Map<number, EstadoProducto>();
  await Promise.all(keys.map(async ({ name }) => {
    const estado = await env.ESTADO.get<EstadoProducto>(name, "json");
    if (estado !== null) estados.set(Number(name.slice(PREFIJO_PRODUCTO.length)), estado);
  }));
  return estados;
}

/** `null` en la primera ejecución: solo cuentan las cargas que lleguen desde ahora (R2). */
async function revisar(env: Env, ahora: Date, abrir: NonNullable<OpcionesRevision["abrir"]>): Promise<Conteos | null> {
  const cursor = await env.ESTADO.get(CLAVE_CURSOR);
  if (cursor === null) {
    await env.ESTADO.put(CLAVE_CURSOR, ahora.toISOString());
    return null;
  }
  const estados = await leerEstados(env);
  const antes = new Map(estados);

  let lotes: Lote[];
  let atrasados: Set<number>;
  let existencias: Existencia[] = [];
  const lector = await abrir(env.HYPERDRIVE.connectionString);
  try {
    lotes = await lector.consulta<Lote>("compras_desde", { desde: cursor });
    atrasados = aplicarLotes(estados, lotes);
    const armados = [...estados].filter(([id, e]) => !e.avisado0 || atrasados.has(id)).map(([id]) => id);
    if (armados.length > 0) {
      existencias = await lector.consulta<Existencia>("existencias", {
        producto_ids: armados, categoria_ids: null, orden: null, limite: null,
      });
    }
  } finally {
    await lector.cerrar();
  }

  const agotados: string[] = [];
  const bajos: string[] = [];
  for (const { producto_id, producto, activo, existencias: quedan } of existencias) {
    if (quedan === null) continue;
    let estado = estados.get(producto_id)!;
    const agotado = quedan <= 0;
    const bajo = agotado || quedan * 5 <= estado.referencia;
    // El lote atrasado dejó el producto por encima del umbral: los dos avisos vuelven a estar listos.
    if (atrasados.has(producto_id) && !bajo) estado = { ...estado, avisado20: false, avisado0: false };
    if (activo && agotado && !estado.avisado0) {
      agotados.push(renglonAgotado(producto, estado, ahora));
      estado = { ...estado, avisado20: true, avisado0: true };
    } else if (activo && bajo && !agotado && !estado.avisado20) {
      bajos.push(renglonBajo(producto, quedan, estado.referencia));
      estado = { ...estado, avisado20: true };
    }
    estados.set(producto_id, estado);
  }

  const mensaje = armarMensaje(agotados, bajos);
  const completo = mensaje === null || await enviarATodos(env, mensaje);
  // Lo que ya recibió algún dueño queda marcado aunque falte otro: no se repite (R3).
  await Promise.all([...estados].filter(([id, e]) => e !== antes.get(id))
    .map(([id, e]) => env.ESTADO.put(`${PREFIJO_PRODUCTO}${id}`, JSON.stringify(e))));
  if (!completo) throw new ErrorEntrega(true);

  const siguiente = lotes.at(-1)?.siguiente_desde;
  if (siguiente !== undefined) await env.ESTADO.put(CLAVE_CURSOR, siguiente);
  return { lotes: lotes.length, productos: existencias.length, avisos: agotados.length + bajos.length };
}

/** Una revisión de punta a punta. Nunca lanza. El registro solo lleva tiempos, conteos y códigos cerrados. */
export async function revisarInventario(env: Env, opciones: OpcionesRevision = {}): Promise<void> {
  const inicio = Date.now();
  // Neon puede estar dormido y aquí nadie espera la respuesta: más tiempo que en una pregunta.
  const abrir = opciones.abrir ?? ((cadena: string) => abrirLector(cadena, { tiempoConexionMs: 15_000 }));
  try {
    const conteos = await revisar(env, opciones.ahora ?? new Date(), abrir);
    const evento = conteos === null ? "inventario_inicio" : "inventario_revisado";
    console.log(JSON.stringify({ evento, duracion_ms: Date.now() - inicio, ...conteos }));
  } catch (error) {
    const codigo_error = error instanceof ErrorBase ? error.codigo : error instanceof ErrorEntrega ? error.message : "inesperado";
    console.error(JSON.stringify({ evento: "inventario_fallido", duracion_ms: Date.now() - inicio, codigo_error }));
    const aviso = error instanceof ErrorEntrega && error.parcial ? AVISO_INCOMPLETO : AVISO_FALLA;
    const envio = await enviarMensaje(env, Number(env.TELEGRAM_CHAT_ID_ADMIN), aviso);
    if (!envio.ok) console.error(JSON.stringify({ evento: "inventario_falla_sin_aviso", http: envio.http }));
  }
}
