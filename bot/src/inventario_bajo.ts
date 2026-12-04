/**
 * Aviso automático de inventario bajo (006). Lo corre el Cron Trigger de [env.produccion]
 * (`scheduled` en index.ts). Aquí no hay modelo, y tampoco cuentas: la referencia vigente de
 * cada producto, lo que queda, el porcentaje y el nivel (agotado, bajo o normal) salen de
 * `db/consultas/inventario_bajo.sql` (CONTRATO §3.20). Este archivo escribe el texto con una
 * plantilla y lleva el estado de entrega: qué aviso le llegó a quién.
 *
 * La base no recibe escrituras (R7). El estado vive en KV, en dos claves fijas:
 *
 *   inventario:estado   `EstadoInventario`: desde cuándo cuentan las cargas, el cursor, los lotes
 *                       ya vistos de la ventana, la carga vigente de cada producto y, por carga,
 *                       umbral y destinatario, cómo quedó su aviso.
 *   inventario:envio    `Tanda`: lo que se va a enviar, escrito ANTES de enviarlo.
 *
 * Una revisión hace 2 lecturas y, como mucho, 2 escrituras de KV, haya 0 o 500 productos: no usa
 * `list` ni una clave por producto (auditoría A4b-05). El diseño y sus límites: 006 `plan.md` §2.
 *
 * Entrega (A4b-04). Cada aviso se lleva por carga (lote), umbral y destinatario:
 *   - `entregado`: Telegram lo confirmó (`ok: true`). No se repite.
 *   - `pendiente`: Telegram lo rechazó o no hubo tiempo de enviarlo. Se reintenta en la revisión
 *     siguiente, solo a ese destinatario.
 *   - `incierta`: la petición salió y la respuesta no llegó, o la revisión se cortó después de
 *     apuntar el envío y antes de guardar el resultado. Pudo llegar: NO se repite, y Julio recibe
 *     un texto fijo. Telegram no ofrece una clave de idempotencia para `sendMessage`.
 *   - sin marca: todavía no se intentó.
 */
import { abrirLector, ErrorBase, type CodigoBase, type Fila, type Lector } from "./consultas";
import { chatsAutorizados } from "./destinatarios";
import type { Env } from "./env";
import { ahoraEnGuatemala, diaCorto, entero } from "./formato";
import { hashChat, registrar, type CodigoError } from "./registro";
import { enviarMensaje, LIMITE_MENSAJE } from "./telegram";

export const CLAVE_ESTADO = "inventario:estado";
export const CLAVE_ENVIO = "inventario:envio";
export const VERSION_ESTADO = 2;
/** Mensajes de aviso que salen en una revisión, entre todos los destinatarios. Lo que no quepa sale en la siguiente. */
export const MAX_ENVIOS_POR_REVISION = 30;
/**
 * Cuánto hacia atrás cuentan las cargas cuando la revisión empieza sin estado: la primera
 * después de desplegar, o si el guardado no se entiende (R2; decisión de Julio, 3/12/2026).
 */
export const ATRAS_AL_EMPEZAR_MS = 24 * 60 * 60 * 1000;

export const AVISO_FALLA =
  "No pude completar la revisión del inventario. Lo intento otra vez en la próxima revisión. " +
  "Si este mensaje se repite, revise los registros del Worker.";
export const AVISO_INCOMPLETO =
  "Telegram rechazó un aviso de inventario para algún destinatario. Lo intento otra vez en cada revisión, " +
  "solo para quien falta. Revise que nadie haya bloqueado al bot.";
export const AVISO_INCIERTO =
  "No pude confirmar si un aviso de inventario le llegó a algún destinatario. No lo repito, para no mandarlo " +
  "dos veces. Revise los registros del Worker.";
export const AVISO_REINICIO =
  "El estado de los avisos de inventario no se pudo leer y empezó de nuevo con las cargas del último día: " +
  "algún aviso de esas cargas puede repetirse. Revise los registros del Worker.";

/** Los dos umbrales de una carga. */
export type Nivel = "agotado" | "bajo";
export type Entrega = "entregado" | "pendiente" | "incierta";

/** La carga vigente de un producto base, tal como salió de la consulta, y cómo van sus avisos. */
export interface ProductoSeguido {
  lote_id: number;
  /** Cuándo ocurrió la carga: el texto de SQL, con microsegundos. Nunca pasa por `Date` (A4b-03). */
  lote_ocurrido: string;
  cargado: number;
  referencia: number;
  /** Por umbral y por destinatario (el hash del chat, nunca su id). */
  entregas?: Partial<Record<Nivel, Record<string, Entrega>>>;
}

export interface EstadoInventario {
  v: typeof VERSION_ESTADO;
  /** Desde cuándo cuentan las cargas (R2): 24 horas antes de la primera revisión. No cambia. */
  inicio: string;
  /** El `creado_en` más reciente ya leído, como lo escribe SQL. */
  cursor: string;
  /** El día de Guatemala de la última revisión completa. */
  completa: string;
  /** Los lotes de la ventana de solapamiento que ya se tomaron en cuenta (A4b-02). */
  vistos: number[];
  /** La última tanda de envíos cuyo resultado quedó guardado aquí. */
  tanda: string | null;
  /** Por id de producto base. */
  productos: Record<string, ProductoSeguido>;
}

interface Aviso {
  producto_id: number;
  lote_id: number;
  nivel: Nivel;
}

/** Lo que se apunta antes de enviar: si después no consta el resultado, esos avisos quedan inciertos. */
interface Tanda {
  tanda: string;
  envios: { destinatario: string; avisos: Aviso[] }[];
}

/** Una fila de `inventario_bajo.sql` (CONTRATO §3.20). */
interface FilaInventario extends Fila {
  producto_id: number;
  producto: string;
  activo: boolean;
  lote_id: number;
  lote_ocurrido: string;
  cargado: number;
  /** `AAAA-MM-DD`, en la zona de `reportes.info()`. */
  cargado_dia: string;
  referencia: number;
  existencias: number;
  porcentaje: number | null;
  nivel: Nivel | "normal";
  rearmar: boolean;
  cursor: string;
  vistos: number[];
}

export interface OpcionesRevision {
  ahora?: Date;
  /** Para las pruebas: otra forma de leer la base. */
  abrir?: (cadena: string) => Promise<Pick<Lector, "consulta" | "cerrar">>;
}

/** Por qué falló una revisión, además de los códigos de la base. */
type CodigoRevision = "kv" | "config_invalida";

class ErrorRevision extends Error {
  readonly codigo: CodigoRevision;
  constructor(codigo: CodigoRevision) {
    super(codigo);
    this.codigo = codigo;
  }
}

// ------------------------------------------------------------------ KV

/** Una operación de KV. Su falla sale con un código cerrado, sin el mensaje. */
async function kv<T>(operacion: () => Promise<T>): Promise<T> {
  try {
    return await operacion();
  } catch {
    throw new ErrorRevision("kv");
  }
}

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === "object" && valor !== null && !Array.isArray(valor);
const esEntero = (valor: unknown): valor is number => Number.isSafeInteger(valor);

function esProducto(valor: unknown): valor is ProductoSeguido {
  return esObjeto(valor) && esEntero(valor.lote_id) && typeof valor.lote_ocurrido === "string"
    && esEntero(valor.cargado) && esEntero(valor.referencia)
    && (valor.entregas === undefined || esObjeto(valor.entregas));
}

/** El estado guardado; `null` si no hay, `"invalido"` si no es de este formato. */
function leerEstado(crudo: string | null): EstadoInventario | null | "invalido" {
  if (crudo === null) return null;
  try {
    const e = JSON.parse(crudo) as unknown;
    const bien = esObjeto(e) && e.v === VERSION_ESTADO && typeof e.inicio === "string" && typeof e.cursor === "string"
      && typeof e.completa === "string" && Array.isArray(e.vistos) && e.vistos.every(esEntero)
      && (e.tanda === null || typeof e.tanda === "string")
      && esObjeto(e.productos) && Object.entries(e.productos).every(([id, p]) => /^[1-9]\d*$/.test(id) && esProducto(p));
    return bien ? (e as unknown as EstadoInventario) : "invalido";
  } catch {
    return "invalido";
  }
}

/** La tanda apuntada; `null` si no hay o no se entiende (entonces no hay nada que reconciliar). */
function leerTanda(crudo: string | null): Tanda | null {
  if (crudo === null) return null;
  try {
    const t = JSON.parse(crudo) as unknown;
    const bien = esObjeto(t) && typeof t.tanda === "string" && Array.isArray(t.envios) && t.envios.every((e) =>
      esObjeto(e) && typeof e.destinatario === "string" && Array.isArray(e.avisos) && e.avisos.every((a) =>
        esObjeto(a) && esEntero(a.producto_id) && esEntero(a.lote_id) && (a.nivel === "agotado" || a.nivel === "bajo")));
    return bien ? (t as unknown as Tanda) : null;
  } catch {
    return null;
  }
}

/**
 * El estado con que empieza una revisión que no encontró ninguno. `completa` vacía hace que esa
 * revisión sea completa. `tanda` nula: si había una tanda apuntada, no se sabe si sus avisos
 * llegaron, así que quedan inciertos y no se repiten (por ejemplo, si la primera revisión se
 * cortó después de enviar y antes de guardar).
 */
function estadoInicial(ahora: Date): EstadoInventario {
  const inicio = new Date(ahora.getTime() - ATRAS_AL_EMPEZAR_MS).toISOString();
  return { v: VERSION_ESTADO, inicio, cursor: inicio, completa: "", vistos: [], tanda: null, productos: {} };
}

// ------------------------------------------------------------------ estado de entrega

const entregaDe = (producto: ProductoSeguido | undefined, nivel: Nivel, destinatario: string) =>
  producto?.entregas?.[nivel]?.[destinatario];

/** Ya no hay que enviarlo: consta, o pudo llegar y no se duplica. */
const cerrada = (entrega: Entrega | undefined) => entrega === "entregado" || entrega === "incierta";

function marcar(producto: ProductoSeguido, nivel: Nivel, destinatario: string, entrega: Entrega): void {
  producto.entregas = { ...producto.entregas, [nivel]: { ...producto.entregas?.[nivel], [destinatario]: entrega } };
}

/**
 * ¿Hay que mandarle a este destinatario el aviso que le toca al producto? El nivel lo da la
 * consulta. Con el producto agotado sale solo AGOTADO; y si ya salió, el de INVENTARIO BAJO de esa
 * carga no sale después.
 */
function porEnviar(fila: FilaInventario, producto: ProductoSeguido, destinatario: string): fila is FilaInventario & { nivel: Nivel } {
  if (!fila.activo || fila.nivel === "normal") return false;
  if (cerrada(entregaDe(producto, "agotado", destinatario))) return false;
  return fila.nivel === "agotado" || !cerrada(entregaDe(producto, "bajo", destinatario));
}

// ------------------------------------------------------------------ mensaje

function renglonBajo(fila: FilaInventario): string {
  // El porcentaje llega redondeado de la consulta: 0 con unidades todavía es «menos de 1».
  const porcentaje = fila.porcentaje === null ? null : fila.porcentaje === 0 ? "menos de 1" : entero(fila.porcentaje);
  const de = `${fila.existencias === 1 ? "queda" : "quedan"} ${entero(fila.existencias)} de ${entero(fila.referencia)}`;
  return `${fila.producto}: ${de}${porcentaje === null ? "" : ` (${porcentaje} %)`}.`;
}

function renglonAgotado(fila: FilaInventario, hoy: string): string {
  const cuando = diaCorto(fila.cargado_dia, hoy);
  const carga = `${fila.cargado === 1 ? "se cargó" : "se cargaron"} ${entero(fila.cargado)}${cuando === null ? "" : ` ${cuando}`}`;
  return `${fila.producto}: ya no quedan unidades (${carga}).`;
}

/** Un mensaje con un renglón por producto. */
function armarMensaje(agotados: readonly string[], bajos: readonly string[]): string {
  const partes: string[] = [];
  if (agotados.length > 0) partes.push(["⛔ AGOTADO", ...agotados].join("\n"));
  if (bajos.length > 0) partes.push(["⚠️ INVENTARIO BAJO", ...bajos].join("\n"));
  return partes.join("\n\n") + (partes.length > 1 ? "\n\n" : "\n") + "Recomiendo comprar más mercancía.";
}

interface Mensaje {
  texto: string;
  avisos: Aviso[];
}

/**
 * Los mensajes de un destinatario: primero los agotados y después los bajos, en el orden de la
 * consulta. Normalmente es uno solo. Cada mensaje cabe en UN mensaje de Telegram, para que su
 * entrega se confirme entera o no se confirme: si no cabe todo, sigue en otro.
 */
function armarMensajes(filas: readonly (FilaInventario & { nivel: Nivel })[], hoy: string): Mensaje[] {
  const mensajes: Mensaje[] = [];
  let agotados: string[] = [];
  let bajos: string[] = [];
  let avisos: Aviso[] = [];
  const cerrar = () => {
    if (avisos.length > 0) mensajes.push({ texto: armarMensaje(agotados, bajos), avisos });
    agotados = [];
    bajos = [];
    avisos = [];
  };
  const ordenadas = [...filas.filter((f) => f.nivel === "agotado"), ...filas.filter((f) => f.nivel === "bajo")];
  for (const fila of ordenadas) {
    const renglon = fila.nivel === "agotado" ? renglonAgotado(fila, hoy) : renglonBajo(fila);
    const conEste = fila.nivel === "agotado" ? armarMensaje([...agotados, renglon], bajos) : armarMensaje(agotados, [...bajos, renglon]);
    if (conEste.length > LIMITE_MENSAJE) cerrar();
    (fila.nivel === "agotado" ? agotados : bajos).push(renglon);
    avisos.push({ producto_id: fila.producto_id, lote_id: fila.lote_id, nivel: fila.nivel });
  }
  cerrar();
  return mensajes;
}

// ------------------------------------------------------------------ revisión

interface Resultado {
  /** La revisión empezó sin estado: leyó las cargas de las últimas 24 horas (R2). */
  primera?: true;
  /** El estado guardado no se entendía y se empezó de nuevo. */
  reinicio?: true;
  /** En esta revisión, Telegram rechazó un aviso que no venía ya rechazado. */
  pendiente?: true;
  /** En esta revisión quedó algún aviso sin confirmar. */
  incierta?: true;
}

async function revisar(env: Env, ahora: Date, abrir: NonNullable<OpcionesRevision["abrir"]>): Promise<Resultado> {
  const hoy = ahoraEnGuatemala(ahora).dia;
  const [crudoEstado, crudoEnvio] = await kv(() => Promise.all([env.ESTADO.get(CLAVE_ESTADO), env.ESTADO.get(CLAVE_ENVIO)]));
  const leido = leerEstado(crudoEstado);
  const resultado: Resultado = {};
  if (leido === null || leido === "invalido") {
    resultado.primera = true;
    if (leido === "invalido") resultado.reinicio = true;
  }
  // Sin estado, la revisión no se queda en anotar la hora: cuentan las cargas de las últimas 24
  // horas (R2) y esta misma revisión las lee todas y avisa lo que toque. El estado se guarda al
  // final, como en cualquier otra; si algo falla antes, la siguiente vuelve a empezar igual.
  const guardado = leido === null || leido === "invalido" ? estadoInicial(ahora) : leido;
  const destinatarios = await Promise.all([...chatsAutorizados(env)].map(async (id) => ({
    id: Number(id), hash: await hashChat(id, env.TELEGRAM_WEBHOOK_SECRET),
  })));
  if (destinatarios.length === 0) throw new ErrorRevision("config_invalida");

  // Una tanda apuntada cuyo resultado no se guardó: la revisión anterior se cortó entre el envío
  // y la escritura. Esos avisos pudieron llegar: quedan inciertos y no se repiten.
  const apuntada = leerTanda(crudoEnvio);
  const sinResultado = apuntada !== null && apuntada.tanda !== guardado.tanda ? apuntada : null;

  // La primera revisión de cada día es completa: vuelve a calcular todas las referencias.
  const completa = guardado.completa !== hoy;
  const seguidos = Object.entries(guardado.productos).map(([id, p]) => ({
    producto_id: Number(id), lote_id: p.lote_id, ocurrido: p.lote_ocurrido, cargado: p.cargado, referencia: p.referencia,
  }));
  let filas: FilaInventario[];
  const lector = await abrir(env.HYPERDRIVE.connectionString);
  try {
    filas = await lector.consulta<FilaInventario>("inventario_bajo", {
      inicio: guardado.inicio, cursor: guardado.cursor, completa, estado: JSON.stringify(seguidos), vistos: guardado.vistos,
    });
  } finally {
    await lector.cerrar();
  }

  // El estado nuevo es lo que dijo la consulta. Los avisos de una carga se conservan mientras
  // sea la misma carga y la consulta no pida volver a armarlos.
  const productos: Record<string, ProductoSeguido> = {};
  for (const fila of filas) {
    const previo = guardado.productos[fila.producto_id];
    const entregas = previo?.lote_id === fila.lote_id && !fila.rearmar ? previo.entregas : undefined;
    productos[fila.producto_id] = {
      lote_id: fila.lote_id, lote_ocurrido: fila.lote_ocurrido, cargado: fila.cargado, referencia: fila.referencia,
      ...(entregas !== undefined && { entregas }),
    };
  }
  // Se marca sobre el estado nuevo: el anterior pudo no llegar a guardar ni la carga.
  for (const { destinatario, avisos } of sinResultado?.envios ?? []) {
    for (const { producto_id, lote_id, nivel } of avisos) {
      const producto = productos[producto_id];
      if (producto?.lote_id !== lote_id || entregaDe(producto, nivel, destinatario) === "entregado") continue;
      marcar(producto, nivel, destinatario, "incierta");
      resultado.incierta = true;
    }
  }
  const nuevo: EstadoInventario = {
    v: VERSION_ESTADO, inicio: guardado.inicio, cursor: filas[0]?.cursor ?? guardado.cursor, completa: hoy,
    vistos: filas[0]?.vistos ?? guardado.vistos, tanda: sinResultado?.tanda ?? guardado.tanda, productos,
  };

  // Qué le falta a cada destinatario. Con muchos avisos a la vez, el resto sale en la revisión siguiente.
  const maximo = Math.max(1, Math.floor(MAX_ENVIOS_POR_REVISION / destinatarios.length));
  const plan = destinatarios.map(({ id, hash }) => ({
    id, hash, mensajes: armarMensajes(filas.filter((f) => porEnviar(f, productos[f.producto_id]!, hash)), hoy).slice(0, maximo),
  })).filter(({ mensajes }) => mensajes.length > 0);

  if (plan.length > 0) {
    // Primero se apunta lo que va a salir. Si esto falla, no se envía nada.
    nuevo.tanda = crypto.randomUUID();
    const apunte: Tanda = {
      tanda: nuevo.tanda, envios: plan.map(({ hash, mensajes }) => ({ destinatario: hash, avisos: mensajes.flatMap((m) => m.avisos) })),
    };
    await kv(() => env.ESTADO.put(CLAVE_ENVIO, JSON.stringify(apunte)));

    await Promise.all(plan.map(async ({ id, hash, mensajes }) => {
      for (const { texto, avisos } of mensajes) {
        const envio = await enviarMensaje(env, id, texto).catch(() => ({ ok: false as const, rechazado: undefined, sinTiempo: undefined }));
        const entrega: Entrega = envio.ok ? "entregado" : envio.rechazado || envio.sinTiempo ? "pendiente" : "incierta";
        for (const { producto_id, nivel } of avisos) {
          const producto = productos[producto_id]!;
          if (entrega === "incierta") resultado.incierta = true;
          // Julio se entera la primera vez que Telegram lo rechaza, no en cada reintento.
          if (entrega === "pendiente" && entregaDe(producto, nivel, hash) !== "pendiente") resultado.pendiente = true;
          marcar(producto, nivel, hash, entrega);
        }
        // Si uno no salió, los siguientes de este destinatario esperan a la próxima revisión.
        if (entrega !== "entregado") break;
      }
    }));
  }

  const texto = JSON.stringify(nuevo);
  if (texto !== crudoEstado) await kv(() => env.ESTADO.put(CLAVE_ESTADO, texto));
  return resultado;
}

/** Un texto fijo para Julio, sin datos del negocio. Nunca lanza. */
async function avisarAJulio(env: Env, aviso: string): Promise<void> {
  const envio = await enviarMensaje(env, Number(env.TELEGRAM_CHAT_ID_ADMIN), aviso).catch(() => ({ ok: false as const, http: undefined }));
  if (!envio.ok) registrar({ evento: "inventario_falla_sin_aviso", codigo_error: envio.http === undefined ? "telegram_red" : "telegram_http", http: envio.http });
}

/**
 * Una revisión de punta a punta. Nunca lanza. El registro lleva el evento, la duración y la
 * causa, con códigos cerrados: ni conteos de lotes, de productos o de avisos, ni nombres (A4b-12).
 */
export async function revisarInventario(env: Env, opciones: OpcionesRevision = {}): Promise<void> {
  const inicio = Date.now();
  // Neon puede estar dormido y aquí nadie espera la respuesta: más tiempo que en una pregunta.
  const abrir = opciones.abrir ?? ((cadena: string) => abrirLector(cadena, { tiempoConexionMs: 15_000 }));
  try {
    const { primera, reinicio, pendiente, incierta } = await revisar(env, opciones.ahora ?? new Date(), abrir);
    const causa: CodigoError | undefined = reinicio ? "estado_invalido" : incierta ? "aviso_incierto" : pendiente ? "aviso_pendiente" : undefined;
    registrar({ evento: primera ? "inventario_inicio" : "inventario_revisado", duracion_ms: Date.now() - inicio, ...(causa && { codigo_error: causa }) });
    if (reinicio) await avisarAJulio(env, AVISO_REINICIO);
    if (incierta) await avisarAJulio(env, AVISO_INCIERTO);
    if (pendiente) await avisarAJulio(env, AVISO_INCOMPLETO);
  } catch (error) {
    const codigo_error: CodigoBase | CodigoRevision | "inesperado" =
      error instanceof ErrorBase ? error.codigo : error instanceof ErrorRevision ? error.codigo : "inesperado";
    registrar({ evento: "inventario_fallido", duracion_ms: Date.now() - inicio, codigo_error });
    await avisarAJulio(env, AVISO_FALLA);
  }
}
