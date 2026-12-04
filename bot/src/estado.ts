/**
 * El estado que necesita operaciones atómicas (A2-04), en dos clases de Durable Object con
 * almacenamiento SQLite:
 *
 *   `EstadoChat`    uno por chat (su nombre es el hash del chat): qué mensajes se admitieron,
 *                   cuáles terminaron, la aclaración pendiente, las notas de voz por confirmar y,
 *                   en el de Julio, las propuestas de apodos (004).
 *   `EstadoGlobal`  uno solo: los cargos del gasto diario, los PDF pedidos y los que el flujo ya
 *                   reclamó, el turno para cambiar los apodos aprobados y las preguntas del modo
 *                   aprendizaje (008).
 *
 * Un objeto corre en un solo lugar y atiende una operación a la vez. Cada método de aquí es
 * síncrono —lee, decide y escribe sin esperar nada—, así que dos llamadas simultáneas nunca
 * se mezclan: la segunda ve lo que escribió la primera. Los apodos aprobados están en KV y sí
 * esperan: `cambiarAprobados` los atiende en fila.
 *
 * La hora y el día de los datos llegan en cada llamada. El reloj del objeto se usa solo para
 * tres cosas: no aplicar un efecto que llega después de su plazo (`vigente`), soltar una reserva
 * que nadie confirmó (`reservar`) y las alarmas. Lo vencido se borra al escribir. Nunca se guarda
 * el id de un chat ni texto de la conversación, con dos excepciones: lo transcrito de una nota de
 * voz, mientras el dueño lo confirma (007 R4), y las preguntas del modo aprendizaje, que llegan
 * ya cifradas (008).
 */
import { DurableObject } from "cloudflare:workers";
import type { Apodo } from "./catalogo/proponer";
import { clave, type Aprobados } from "./catalogo/validar";
import type { Env } from "./env";
import type { Plazo } from "./telegram";

// ------------------------------------------------------------------ plazo de las operaciones (A2-11)

/** Lo más que se espera una operación de estado, aunque quede más tiempo del mensaje. */
export const TIEMPO_ESTADO_MS = 5_000;

/** Los milisegundos que se espera una operación de estado con este plazo. */
function espera(plazo?: Plazo): number {
  return Math.max(0, plazo === undefined ? TIEMPO_ESTADO_MS : Math.min(TIEMPO_ESTADO_MS, plazo.vence - (plazo.reloj ?? Date.now)()));
}

async function carrera<T>(operacion: () => Promise<T>, ms: number): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error("estado_tiempo")), ms);
  });
  try {
    return await Promise.race([operacion(), limite]);
  } finally {
    clearTimeout(temporizador);
  }
}

/**
 * Espera una operación de estado (Durable Object o KV) sin pasar del vencimiento del mensaje. Lanza
 * si no llegó. Es para leer, o para lo que conviene que se aplique aunque llegue tarde (liquidar un
 * gasto, anotar una entrega). Lo que no debe aplicarse tarde va con `conVencimiento`.
 */
export function aTiempo<T>(operacion: Promise<T>, plazo?: Plazo): Promise<T> {
  return carrera(() => operacion, espera(plazo));
}

/**
 * Como `aTiempo`, para una operación que CAMBIA algo y cuyo efecto no sirve si llega tarde (A5-08).
 * Dejar de esperar no detiene la operación: podría aplicarse cuando quien la pidió ya siguió sin
 * ella. Por eso la operación recibe el instante en que vence esta espera y se lo entrega al
 * objeto, que no aplica nada pasado ese instante (`vigente`). Sin tiempo, ni se llama.
 */
export function conVencimiento<T>(operacion: (vence: number) => Promise<T>, plazo?: Plazo): Promise<T> {
  const ms = espera(plazo);
  if (ms <= 0) return Promise.reject(new Error("estado_tiempo"));
  // El plazo puede venir de un reloj simulado: al objeto le llega en el reloj de verdad.
  return carrera(() => operacion(Date.now() + ms), ms);
}

/**
 * Dentro de un objeto: un efecto que llega después de su plazo no se aplica (A5-08). Quien lo
 * pidió dejó de esperarlo en ese instante y ya contestó sin él. Sin `vence` no hay plazo.
 */
function vigente(vence: number | undefined): void {
  if (vence !== undefined && Date.now() > vence) throw new Error("estado_tarde");
}

// ------------------------------------------------------------------ un objeto por chat

/** Telegram reintenta un update durante horas como mucho; 24 h cubre de sobra. */
const RECORDAR_MENSAJE_MS = 86_400_000;
/**
 * Un mensaje admitido que no terminó en este tiempo quedó abandonado: Cloudflare corta el
 * trabajo a los 30 s. Si Telegram lo vuelve a entregar, se retoma.
 */
export const ABANDONADO_MS = 60_000;
/** Cuántas veces se intenta un mismo mensaje, contando la primera. */
const MAX_INTENTOS = 2;

/**
 * Lo que se sabe de la respuesta a un mensaje (A5-07):
 *   - `confirmada`: Telegram confirmó que la entregó;
 *   - `rechazada`: Telegram contestó que NO la entregó, y nada de ella llegó al chat;
 *   - `incierta`: se empezó a enviar y no consta ni lo uno ni lo otro. Pudo llegar.
 * Solo una rechazada se retoma si Telegram vuelve a entregar el mensaje, y una sola vez: lo
 * incierto no se reenvía a ciegas.
 */
export type Entrega = "confirmada" | "rechazada" | "incierta";
/** `terminado` en la tabla `mensajes`: 0 es sin respuesta todavía. El 1 es también el «terminado» de antes de A5-07. */
const TERMINADO: Record<Entrega, number> = { incierta: 1, rechazada: 2, confirmada: 3 };

export interface MensajeNuevo {
  updateId: number;
  /** Cuándo llegó, en milisegundos. */
  en: number;
  /** Día y minuto de Guatemala. */
  dia: string;
  minuto: string;
  maxDia: number;
  maxMinuto: number;
}

export type Admision =
  /** `intento` es 2 si retoma un mensaje abandonado. */
  | { tipo: "admitido"; intento: number }
  | { tipo: "duplicado" }
  /** `avisar` es true solo con el primer mensaje que pasa el tope: los siguientes no reciben respuesta. */
  | { tipo: "tope"; motivo: "dia" | "minuto"; avisar: boolean };

/** Cuánto espera el texto de una nota de voz a que el dueño lo confirme (007 R4). */
export const VIGENCIA_VOZ_MS = 10 * 60_000;

/** Los botones de una nota de voz: «Correcto» y «Corregir». */
export type AccionVoz = "ok" | "no";

/** Qué pasó al tocar un botón de una nota de voz. */
export type NotaTomada =
  | { tipo: "texto"; texto: string }
  /** Ya se tocó un botón de esta nota: `con` dice cuál. */
  | { tipo: "usada"; con: AccionVoz }
  | { tipo: "vencida" }
  /** Telegram volvió a entregar el mismo toque. */
  | { tipo: "duplicado" };

/** Una propuesta de apodos (004 R6), con lo que Julio lleva marcado. */
export interface Propuesta {
  /** El mensaje con que se le mandó: el recordatorio lo repite. */
  texto: string;
  /** `null`: es una palabra no encontrada, y Julio elige el producto entre `parecidos`. */
  producto: { id: number; nombre: string } | null;
  parecidos: { id: number; nombre: string }[];
  apodos: (Apodo & { marcado: boolean })[];
}

export interface PropuestaGuardada extends Propuesta {
  codigo: string;
  creada: number;
  abierta: boolean;
  recordada: boolean;
}

const DIA_MS = 86_400_000;
/** Una propuesta cerrada se recuerda este tiempo desde que se cerró, para no proponer otra vez lo que Julio rechazó. */
export const RECORDAR_PROPUESTA_MS = 90 * DIA_MS;
/** Los días que una propuesta espera abierta; al cumplirlos se archiva sin guardar nada (004 R6). */
export const DIAS_ARCHIVO = 7;

/** El número del día de Guatemala, que no cambia de hora (UTC−6). */
export const diaDeGuatemala = (ms: number) => Math.floor((ms - 6 * 3_600_000) / DIA_MS);
/** ¿La propuesta ya cumplió sus días? Se cuentan días de Guatemala: llega unos minutos después de la revisión de la mañana. */
export const propuestaVencida = (creada: number, ahora: number) => diaDeGuatemala(ahora) - diaDeGuatemala(creada) >= DIAS_ARCHIVO;

/** Cómo se guarda una propuesta nueva. */
export interface OpcionesPropuesta {
  /** Es la que recibe `agregar:`. */
  eligiendo?: boolean;
  /**
   * No se guarda si ya hay una que se recuerda de lo mismo (A5-06): del mismo producto o, si es
   * una palabra no encontrada, con ese apodo.
   */
  unica?: boolean;
  /** Cuántas propuestas de palabras no encontradas caben en un día de Guatemala (A5-06). */
  maxPalabras?: number;
}

/** `repetida` y `cupo`: no se guardó, y no hay que enviarla. */
export type PropuestaAnotada = "guardada" | "repetida" | "cupo";

/**
 * Agrega a la tabla de propuestas la columna `cerrada` (A5-05): cuándo se aprobó, se rechazó o se
 * archivó. `CREATE TABLE IF NOT EXISTS` no cambia una tabla que ya existe.
 */
export function migrarPropuestas(sql: SqlStorage): void {
  const columnas = sql.exec<{ name: string }>("PRAGMA table_info(propuestas)").toArray().map((c) => c.name);
  if (!columnas.includes("cerrada")) sql.exec("ALTER TABLE propuestas ADD COLUMN cerrada INTEGER");
}

export class EstadoChat extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS mensajes (
        update_id INTEGER PRIMARY KEY, orden INTEGER NOT NULL, en INTEGER NOT NULL,
        dia TEXT NOT NULL, minuto TEXT NOT NULL, intento INTEGER NOT NULL, terminado INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS aclaracion (unica INTEGER PRIMARY KEY CHECK (unica = 1), valor TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS voz (id TEXT PRIMARY KEY, texto TEXT NOT NULL, en INTEGER NOT NULL, usada TEXT) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS propuestas (
        codigo TEXT PRIMARY KEY, creada INTEGER NOT NULL, valor TEXT NOT NULL,
        abierta INTEGER NOT NULL DEFAULT 1, recordada INTEGER NOT NULL DEFAULT 0, eligiendo INTEGER NOT NULL DEFAULT 0,
        cerrada INTEGER
      ) WITHOUT ROWID;
    `);
    migrarPropuestas(ctx.storage.sql);
  }

  /**
   * Admite un mensaje una sola vez y lo cuenta. Con el cupo ya cerrado y el aviso ya dado no
   * escribe nada (A2-15). El que pasa el tope sí se cuenta, y con él se avisa.
   */
  admitir(m: MensajeNuevo, vence?: number): Admision {
    vigente(vence);
    const { sql } = this.ctx.storage;
    const previo = sql.exec<{ en: number; intento: number; terminado: number }>(
      "SELECT en, intento, terminado FROM mensajes WHERE update_id = ?", m.updateId,
    ).toArray()[0];
    if (previo !== undefined) {
      // Se retoma el que quedó abandonado sin respuesta y el que Telegram rechazó (A5-07). El de
      // entrega confirmada o incierta, no.
      const pendiente = previo.terminado === 0 ? m.en - previo.en >= ABANDONADO_MS : previo.terminado === TERMINADO.rechazada;
      if (!pendiente || previo.intento >= MAX_INTENTOS) return { tipo: "duplicado" };
      // Ya se contó la primera vez: no vuelve a gastar cupo.
      sql.exec("UPDATE mensajes SET en = ?, intento = intento + 1, terminado = 0 WHERE update_id = ?", m.en, m.updateId);
      return { tipo: "admitido", intento: previo.intento + 1 };
    }

    const { enDia, enMinuto } = sql.exec<{ enDia: number; enMinuto: number }>(
      "SELECT COUNT(*) AS enDia, COUNT(CASE WHEN minuto = ? THEN 1 END) AS enMinuto FROM mensajes WHERE dia = ?", m.minuto, m.dia,
    ).one();
    if (enDia > m.maxDia) return { tipo: "tope", motivo: "dia", avisar: false };
    if (enMinuto > m.maxMinuto) return { tipo: "tope", motivo: "minuto", avisar: false };

    const motivo = enDia + 1 > m.maxDia ? "dia" : enMinuto + 1 > m.maxMinuto ? "minuto" : null;
    sql.exec("DELETE FROM mensajes WHERE en < ? AND dia <> ?", m.en - RECORDAR_MENSAJE_MS, m.dia);
    sql.exec(
      `INSERT INTO mensajes (update_id, orden, en, dia, minuto, intento, terminado)
       SELECT ?, COALESCE(MAX(orden), 0) + 1, ?, ?, ?, 1, ? FROM mensajes`,
      // El aviso del tope no se retoma: ese mensaje queda terminado.
      m.updateId, m.en, m.dia, m.minuto, motivo === null ? 0 : 1,
    );
    return motivo === null ? { tipo: "admitido", intento: 1 } : { tipo: "tope", motivo, avisar: true };
  }

  /**
   * Anota qué se sabe de la respuesta del mensaje. Al empezar a enviarla queda `incierta`, y ya
   * no se retoma; después, lo que haya contestado Telegram. Una confirmada no cambia más.
   */
  terminar(updateId: number, entrega: Entrega = "incierta"): void {
    this.ctx.storage.sql.exec(
      "UPDATE mensajes SET terminado = ? WHERE update_id = ? AND terminado <> ?", TERMINADO[entrega], updateId, TERMINADO.confirmada,
    );
  }

  /**
   * Guarda la aclaración pendiente. Con `updateId`, solo si ese sigue siendo el último
   * mensaje del chat (A2-08): comprobarlo y guardar es una sola operación.
   */
  guardarAclaracion(valor: string, updateId: number | null, vence?: number): boolean {
    vigente(vence);
    const { sql } = this.ctx.storage;
    const posteriores = sql.exec(
      "SELECT 1 FROM mensajes WHERE orden > (SELECT orden FROM mensajes WHERE update_id = ?) LIMIT 1", updateId,
    ).toArray();
    if (posteriores.length > 0) return false;
    sql.exec("INSERT OR REPLACE INTO aclaracion (unica, valor) VALUES (1, ?)", valor);
    return true;
  }

  /**
   * Lee y borra la aclaración pendiente: de dos mensajes simultáneos, la recibe uno. Pasado el
   * plazo no la gasta: el mensaje ya siguió como pregunta nueva y la aclaración queda para el siguiente.
   */
  tomarAclaracion(vence?: number): string | null {
    vigente(vence);
    return this.ctx.storage.sql.exec<{ valor: string }>("DELETE FROM aclaracion RETURNING valor").toArray()[0]?.valor ?? null;
  }

  /** Guarda el texto de una nota de voz hasta que el dueño lo confirme. La alarma lo borra si nadie lo toca. */
  async guardarVoz(id: string, texto: string, en: number, vence?: number): Promise<void> {
    vigente(vence);
    this.ctx.storage.sql.exec("INSERT INTO voz (id, texto, en) VALUES (?, ?, ?)", id, texto, en);
    // Si ya hay una alarma es de una nota anterior; al sonar, se programa la de la siguiente.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(en + VIGENCIA_VOZ_MS);
  }

  /**
   * Lee y borra el texto de una nota: de dos toques simultáneos, lo recibe uno. Su id queda, sin
   * texto, hasta que vence: así el otro toque sabe con qué botón se usó. El toque queda
   * anotado como mensaje del chat, sin día ni minuto: no gasta cupo, y sirve para reconocer un
   * toque repetido y para saber cuál fue el último mensaje (`guardarAclaracion`).
   */
  tomarVoz(id: string, accion: AccionVoz, updateId: number, en: number, vence?: number): NotaTomada {
    vigente(vence);
    const { sql } = this.ctx.storage;
    if (sql.exec("SELECT 1 FROM mensajes WHERE update_id = ?", updateId).toArray().length > 0) return { tipo: "duplicado" };
    sql.exec(
      `INSERT INTO mensajes (update_id, orden, en, dia, minuto, intento, terminado)
       SELECT ?, COALESCE(MAX(orden), 0) + 1, ?, '', '', 1, 1 FROM mensajes`, updateId, en,
    );
    const nota = sql.exec<{ texto: string; en: number; usada: AccionVoz | null }>("SELECT texto, en, usada FROM voz WHERE id = ?", id).toArray()[0];
    sql.exec("UPDATE voz SET texto = '', usada = COALESCE(usada, ?) WHERE id = ?", accion, id);
    if (nota === undefined || en - nota.en >= VIGENCIA_VOZ_MS) return { tipo: "vencida" };
    return nota.usada === null ? { tipo: "texto", texto: nota.texto } : { tipo: "usada", con: nota.usada };
  }

  /** Borra las notas vencidas y, si queda alguna vigente, se vuelve a programar para ella. */
  override async alarm(): Promise<void> {
    const { sql } = this.ctx.storage;
    sql.exec("DELETE FROM voz WHERE en <= ?", Date.now() - VIGENCIA_VOZ_MS);
    const { primera } = sql.exec<{ primera: number | null }>("SELECT MIN(en) AS primera FROM voz").one();
    if (primera !== null) await this.ctx.storage.setAlarm(primera + VIGENCIA_VOZ_MS);
  }

  // ---------------------------------------------------------------- propuestas de apodos (004)

  /**
   * Antes de leer o cambiar una propuesta (A5-04 y A5-05), con la hora de quien llama: archiva las
   * abiertas que ya cumplieron sus días, aunque la revisión de la mañana no haya corrido, y borra
   * las cerradas que ya no se recuerdan. El plazo de las cerradas corre desde que se cerraron.
   */
  private ponerAlDia(ahora: number): void {
    const { sql } = this.ctx.storage;
    for (const { codigo, creada } of sql.exec<{ codigo: string; creada: number }>("SELECT codigo, creada FROM propuestas WHERE abierta = 1").toArray()) {
      if (!propuestaVencida(creada, ahora)) continue;
      // Se archivó al cumplir los días, no cuando alguien lo notó.
      sql.exec("UPDATE propuestas SET abierta = 0, cerrada = ? WHERE codigo = ?", Math.min(ahora, creada + DIAS_ARCHIVO * DIA_MS), codigo);
    }
    sql.exec("DELETE FROM propuestas WHERE abierta = 0 AND COALESCE(cerrada, creada) <= ?", ahora - RECORDAR_PROPUESTA_MS);
  }

  /**
   * Guarda una propuesta nueva. Comprobar que no está repetida, que cabe en el cupo de palabras
   * del día y guardarla es una sola operación (A5-06): de dos llamadas simultáneas con lo mismo,
   * pasa una.
   */
  guardarPropuesta(codigo: string, propuesta: Propuesta, creada: number, opciones: OpcionesPropuesta = {}, vence?: number): PropuestaAnotada {
    vigente(vence);
    this.ponerAlDia(creada);
    const { sql } = this.ctx.storage;
    const { eligiendo = false, unica = false, maxPalabras } = opciones;
    const esPalabra = propuesta.producto === null;
    if (unica || (esPalabra && maxPalabras !== undefined)) {
      const guardadas = this.propuestas();
      const suyos = new Set(propuesta.apodos.map((a) => a.apodo));
      const repetida = esPalabra
        ? guardadas.some((g) => g.apodos.some((a) => suyos.has(a.apodo)))
        : guardadas.some((g) => g.producto?.id === propuesta.producto!.id);
      if (unica && repetida) return "repetida";
      const hoy = diaDeGuatemala(creada);
      const palabrasDeHoy = guardadas.filter((g) => g.producto === null && diaDeGuatemala(g.creada) === hoy).length;
      if (esPalabra && maxPalabras !== undefined && palabrasDeHoy >= maxPalabras) return "cupo";
    }
    sql.exec(
      "INSERT INTO propuestas (codigo, creada, valor, eligiendo) VALUES (?, ?, ?, ?)",
      codigo, creada, JSON.stringify(propuesta), eligiendo ? creada : 0,
    );
    return "guardada";
  }

  /** No se pudo entregar: como si no se hubiera propuesto. */
  borrarPropuesta(codigo: string): void {
    this.ctx.storage.sql.exec("DELETE FROM propuestas WHERE codigo = ?", codigo);
  }

  /** Las abiertas y las cerradas que todavía se recuerdan. Con `ahora`, primero se ponen al día. */
  propuestas(ahora?: number): PropuestaGuardada[] {
    if (ahora !== undefined) this.ponerAlDia(ahora);
    return this.ctx.storage.sql.exec<{ codigo: string; creada: number; valor: string; abierta: number; recordada: number }>(
      "SELECT codigo, creada, valor, abierta, recordada FROM propuestas ORDER BY creada",
    ).toArray().map(({ valor, ...f }) => ({ ...JSON.parse(valor) as Propuesta, ...f, abierta: f.abierta === 1, recordada: f.recordada === 1 }));
  }

  /**
   * Julio está eligiendo en esta propuesta. Con `cambio`, marca o desmarca un apodo (por su lugar
   * en la lista) o agrega uno nuevo (por su texto). `null` si ya se cerró o venció: el vencimiento
   * se comprueba aquí mismo, con la hora del toque (A5-04).
   */
  elegir(codigo: string, en: number, cambio?: { apodo: number | string; marcado: boolean }, vence?: number): Propuesta | null {
    vigente(vence);
    this.ponerAlDia(en);
    const { sql } = this.ctx.storage;
    const fila = sql.exec<{ valor: string }>("SELECT valor FROM propuestas WHERE codigo = ? AND abierta = 1", codigo).toArray()[0];
    if (fila === undefined) return null;
    const propuesta = JSON.parse(fila.valor) as Propuesta;
    if (cambio !== undefined) {
      const { apodo, marcado } = cambio;
      const suyo = propuesta.apodos.find((a, i) => i === apodo || a.apodo === apodo);
      if (suyo !== undefined) suyo.marcado = marcado;
      else if (typeof apodo === "string") propuesta.apodos.push({ apodo, advertencias: [], marcado });
    }
    sql.exec("UPDATE propuestas SET valor = ?, eligiendo = ? WHERE codigo = ?", JSON.stringify(propuesta), en, codigo);
    return propuesta;
  }

  /** La última propuesta abierta y vigente en la que Julio tocó Elegir: la que recibe `agregar:`. */
  enEleccion(ahora: number): { codigo: string; producto: Propuesta["producto"] } | null {
    this.ponerAlDia(ahora);
    const fila = this.ctx.storage.sql.exec<{ codigo: string; valor: string }>(
      "SELECT codigo, valor FROM propuestas WHERE abierta = 1 AND eligiendo > 0 ORDER BY eligiendo DESC LIMIT 1",
    ).toArray()[0];
    return fila === undefined ? null : { codigo: fila.codigo, producto: (JSON.parse(fila.valor) as Propuesta).producto };
  }

  /**
   * Gasta el código: de dos toques simultáneos, la propuesta la recibe uno. `null` si ya se cerró
   * o venció: el vencimiento se comprueba en esta misma operación, con la hora del toque (A5-04).
   */
  cerrarPropuesta(codigo: string, ahora: number, vence?: number): Propuesta | null {
    vigente(vence);
    this.ponerAlDia(ahora);
    const fila = this.ctx.storage.sql.exec<{ valor: string }>(
      "UPDATE propuestas SET abierta = 0, cerrada = ? WHERE codigo = ? AND abierta = 1 RETURNING valor", ahora, codigo,
    ).toArray()[0];
    return fila === undefined ? null : JSON.parse(fila.valor) as Propuesta;
  }

  /** No se pudo guardar lo que Julio eligió: el código vuelve a valer, mientras no venza. */
  reabrirPropuesta(codigo: string): void {
    this.ctx.storage.sql.exec("UPDATE propuestas SET abierta = 1, cerrada = NULL WHERE codigo = ?", codigo);
  }

  /** El recordatorio ya se le envió. */
  anotarRecordatorio(codigo: string): void {
    this.ctx.storage.sql.exec("UPDATE propuestas SET recordada = 1 WHERE codigo = ?", codigo);
  }
}

// ------------------------------------------------------------------ un objeto global

/** Lo que se guarda de un PDF pedido: los nombres del catálogo y las fechas, nunca texto del chat. */
export interface PdfPedido {
  /** El update_id: un mismo mensaje no cuenta dos veces. */
  id: string;
  chat: string;
  dia: string;
  /** Cuándo se pidió, en milisegundos. */
  en: number;
  nombres: string[];
  desde: string;
  hasta: string;
}

export interface TopesPdf {
  porChat: number;
  entreTodos: number;
  enCursoMs: number;
}

export type TopePdf = "chat" | "todos" | "en_curso";

/** Una pregunta del modo aprendizaje (008). El contenido llega cifrado de `aprendizaje.ts`. */
export interface PreguntaCifrada {
  valor: ArrayBuffer;
  /** Cuándo se borra, en milisegundos. */
  vence: number;
  /** `false`: solo se recuerda para reconocer si la repite. */
  caso: boolean;
}

export const MAX_PREGUNTAS = 500;

/**
 * Cuánto espera una reserva a que la confirmen o la liquiden (A5-08). Más de lo que vive el
 * trabajo que la pidió: Cloudflare corta `waitUntil` a los 30 s.
 */
export const SIN_CONFIRMAR_MS = 60_000;

/** En KV: `{ apodo: producto_id }`. Se puede restaurar con wrangler (`bot/README.md`). */
export const CLAVE_APROBADOS = "sinonimos:aprobados";
export const PREFIJO_RESPALDO = "sinonimos:respaldo:";
const TTL_RESPALDO_S = 90 * 86_400;
/** KV puede tardar un minuto en mostrar lo recién escrito: mientras, vale lo que se escribió aquí. */
const KV_AL_DIA_MS = 120_000;
/** KV acepta una escritura por segundo en la misma clave. */
const ESPERA_KV_MS = 1_100;

/** Lo que no se guardó de un cambio de apodos. */
export interface CambioDeApodos {
  /** Apodos que ya tiene OTRO producto (A5-10): se conserva la asignación que llegó primero. */
  conflictos: string[];
}

export class EstadoGlobal extends DurableObject<Env> {
  /** Lo último que se escribió en `CLAVE_APROBADOS`, y cuándo. `null`: todavía no se ha mirado si hay algo guardado. */
  private escrito: { aprobados: Aprobados; en: number } | undefined | null = null;
  private cambios: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS cargos (
        dia TEXT NOT NULL, id TEXT NOT NULL, micro INTEGER NOT NULL, PRIMARY KEY (dia, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS reservas (
        dia TEXT NOT NULL, id TEXT NOT NULL, micro INTEGER NOT NULL, caduca INTEGER NOT NULL, PRIMARY KEY (dia, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS pdf (
        id TEXT PRIMARY KEY, chat TEXT NOT NULL, dia TEXT NOT NULL, en INTEGER NOT NULL,
        nombres TEXT NOT NULL, desde TEXT NOT NULL, hasta TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS aprendizaje (
        id INTEGER PRIMARY KEY, chat TEXT NOT NULL, valor BLOB NOT NULL, vence INTEGER NOT NULL, caso INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS apodos_escritos (unica INTEGER PRIMARY KEY CHECK (unica = 1), valor TEXT NOT NULL, en INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pdf_reclamados (
        pedido_id TEXT PRIMARY KEY, reclamante TEXT NOT NULL, caduca INTEGER NOT NULL
      ) WITHOUT ROWID;
    `);
  }

  /**
   * Suma de los cargos del día (los liquidados y las reservas abiertas), en millonésimas de USD.
   * Una reserva sin confirmar que ya caducó no cuenta.
   */
  gasto(dia: string): number {
    const { sql } = this.ctx.storage;
    const cargos = sql.exec<{ total: number }>("SELECT COALESCE(SUM(micro), 0) AS total FROM cargos WHERE dia = ?", dia).one().total;
    const reservas = sql.exec<{ total: number }>(
      "SELECT COALESCE(SUM(micro), 0) AS total FROM reservas WHERE dia = ? AND caduca > ?", dia, Date.now(),
    ).one().total;
    return cargos + reservas;
  }

  /**
   * Reserva lo que quede del presupuesto, hasta `cota`. 0 si ya no queda: entonces no escribe.
   *
   * La reserva queda SIN CONFIRMAR (A5-08): quien la pidió la confirma al recibirla (`confirmar`)
   * o la cambia por lo que costó (`cargar`). Si su respuesta se perdió, nadie hace ni lo uno ni lo
   * otro, y a los `SIN_CONFIRMAR_MS` deja de contar y se borra. Pasado `vence` no se anota.
   */
  reservar(dia: string, id: string, cota: number, presupuesto: number, vence?: number): number {
    vigente(vence);
    const { sql } = this.ctx.storage;
    const ahora = Date.now();
    sql.exec("DELETE FROM reservas WHERE caduca <= ?", ahora);
    // Repetirla no la cuenta dos veces.
    sql.exec("DELETE FROM reservas WHERE dia = ? AND id = ?", dia, id);
    sql.exec("DELETE FROM cargos WHERE dia = ? AND id = ?", dia, id);
    const micro = Math.min(presupuesto - this.gasto(dia), cota);
    if (!(micro > 0)) return 0;
    sql.exec("INSERT INTO reservas (dia, id, micro, caduca) VALUES (?, ?, ?, ?)", dia, id, micro, ahora + SIN_CONFIRMAR_MS);
    return micro;
  }

  /** Quien pidió la reserva la recibió: queda como cargo hasta que se liquide. `false` si ya no estaba. */
  confirmar(dia: string, id: string): boolean {
    const { sql } = this.ctx.storage;
    const fila = sql.exec<{ micro: number }>("DELETE FROM reservas WHERE dia = ? AND id = ? RETURNING micro", dia, id).toArray()[0];
    if (fila === undefined) return false;
    this.cargar(dia, id, fila.micro);
    return true;
  }

  /** Deja el cargo `id` en `micro`; con 0, lo borra. Repetirlo no lo cuenta dos veces. Cierra su reserva, confirmada o no. */
  cargar(dia: string, id: string, micro: number): void {
    const { sql } = this.ctx.storage;
    sql.exec("DELETE FROM reservas WHERE dia = ? AND id = ?", dia, id);
    if (micro <= 0) {
      sql.exec("DELETE FROM cargos WHERE dia = ? AND id = ?", dia, id);
      return;
    }
    sql.exec("DELETE FROM cargos WHERE dia < date(?, '-2 days')", dia);
    sql.exec("INSERT OR REPLACE INTO cargos (dia, id, micro) VALUES (?, ?, ?)", dia, id, micro);
  }

  /** Anota un PDF si cabe en los tres topes. Devuelve el que lo impide, o `null` si quedó anotado. */
  anotarPdf(p: PdfPedido, topes: TopesPdf, vence?: number): TopePdf | null {
    vigente(vence);
    const { sql } = this.ctx.storage;
    const { total, delChat } = sql.exec<{ total: number; delChat: number }>(
      "SELECT COUNT(*) AS total, COUNT(CASE WHEN chat = ? THEN 1 END) AS delChat FROM pdf WHERE dia = ?", p.chat, p.dia,
    ).one();
    if (delChat >= topes.porChat) return "chat";
    if (total >= topes.entreTodos) return "todos";
    if (this.pdfEnCurso(p.chat, p.en, topes.enCursoMs) !== null) return "en_curso";
    sql.exec("DELETE FROM pdf WHERE dia < date(?, '-1 day')", p.dia);
    sql.exec(
      "INSERT OR REPLACE INTO pdf (id, chat, dia, en, nombres, desde, hasta) VALUES (?, ?, ?, ?, ?, ?, ?)",
      p.id, p.chat, p.dia, p.en, JSON.stringify(p.nombres), p.desde, p.hasta,
    );
    return null;
  }

  /** GitHub no aceptó el pedido: no cuenta ni queda en preparación. */
  soltarPdf(id: string): void {
    this.ctx.storage.sql.exec("DELETE FROM pdf WHERE id = ?", id);
  }

  /**
   * El flujo reclama un pedido de PDF antes de generarlo (A5-13). `true` para el primero que llega
   * con ese `pedidoId`, y para él mismo si repite el reclamo; `false` para cualquier otro: de dos
   * ejecuciones del mismo pedido firmado, sigue una. Se guarda hasta `caduca`, cuando su firma ya
   * no sirve; lo caducado se borra aquí.
   */
  reclamarPdf(pedidoId: string, reclamante: string, caduca: number, vence?: number): boolean {
    vigente(vence);
    const { sql } = this.ctx.storage;
    sql.exec("DELETE FROM pdf_reclamados WHERE caduca <= ?", Date.now());
    sql.exec("INSERT OR IGNORE INTO pdf_reclamados (pedido_id, reclamante, caduca) VALUES (?, ?, ?)", pedidoId, reclamante, caduca);
    return sql.exec<{ reclamante: string }>("SELECT reclamante FROM pdf_reclamados WHERE pedido_id = ?", pedidoId).one().reclamante === reclamante;
  }

  /** El PDF en preparación del chat, si se pidió hace menos de `enCursoMs`. */
  pdfEnCurso(chat: string, ahora: number, enCursoMs: number): PdfPedido | null {
    const fila = this.ctx.storage.sql.exec<Record<keyof PdfPedido, string> & { en: number }>(
      "SELECT id, chat, dia, en, nombres, desde, hasta FROM pdf WHERE chat = ? AND en > ? ORDER BY en DESC LIMIT 1", chat, ahora - enCursoMs,
    ).toArray()[0];
    return fila === undefined ? null : { ...fila, nombres: JSON.parse(fila.nombres) as string[] };
  }

  /**
   * Los apodos aprobados (004 R7), con el último cambio. Lo recién escrito vale aunque KV todavía
   * no lo muestre y aunque el objeto se haya reiniciado: queda también en su almacenamiento.
   */
  async aprobados(): Promise<Aprobados> {
    if (this.escrito === null) {
      const fila = this.ctx.storage.sql.exec<{ valor: string; en: number }>("SELECT valor, en FROM apodos_escritos").toArray()[0];
      this.escrito = fila === undefined ? undefined : { aprobados: JSON.parse(fila.valor) as Aprobados, en: fila.en };
    }
    if (this.escrito !== undefined && Date.now() - this.escrito.en < KV_AL_DIA_MS) return this.escrito.aprobados;
    return await this.env.ESTADO.get<Aprobados>(CLAVE_APROBADOS, "json") ?? {};
  }

  /**
   * Guarda apodos, o los borra con `null`. Los cambios van en fila: dos seguidos no se pisan.
   *
   * La exclusividad se comprueba aquí, en el mismo turno que escribe (A5-10): un apodo que ya
   * tiene otro producto —comparado como lo compara el diccionario, sin tildes ni plurales— no se
   * guarda y vuelve en `conflictos`. Así, de dos aprobaciones simultáneas del mismo apodo queda
   * la que llegó primero y la otra se entera.
   *
   * Antes de escribir deja en KV la versión anterior (R8), 90 días, con la fecha y un
   * identificador propio: dos cambios en el mismo milisegundo son dos versiones (A5-11). Si no
   * cambia nada, no escribe. Pasado `vence` no hace nada (A5-08).
   */
  cambiarAprobados(cambio: Readonly<Record<string, number | null>>, ahora: number, vence?: number): Promise<CambioDeApodos> {
    const hecho = this.cambios.then(async (): Promise<CambioDeApodos> => {
      vigente(vence);
      const antes = await this.aprobados();
      const despues: Record<string, number> = { ...antes };
      for (const [apodo, id] of Object.entries(cambio)) if (id === null) delete despues[apodo];
      const duenos = new Map(Object.entries(despues).map(([apodo, id]) => [clave(apodo), id]));
      const conflictos: string[] = [];
      for (const [apodo, id] of Object.entries(cambio)) {
        if (id === null) continue;
        const dueno = duenos.get(clave(apodo));
        if (dueno === undefined) {
          despues[apodo] = id;
          duenos.set(clave(apodo), id);
        } else if (dueno !== id) conflictos.push(apodo);
        // Si ya era de este producto, con esta escritura o con otra, no hay nada que cambiar.
      }
      const igual = Object.keys(antes).length === Object.keys(despues).length && Object.entries(despues).every(([a, id]) => antes[a] === id);
      if (igual) return { conflictos };

      const { ESTADO } = this.env;
      await ESTADO.put(
        `${PREFIJO_RESPALDO}${new Date(ahora).toISOString()}:${crypto.randomUUID()}`, JSON.stringify(antes), { expirationTtl: TTL_RESPALDO_S },
      );
      const escribir = () => ESTADO.put(CLAVE_APROBADOS, JSON.stringify(despues));
      await escribir().catch(async () => {
        await scheduler.wait(ESPERA_KV_MS);
        await escribir();
      });
      this.escrito = { aprobados: despues, en: Date.now() };
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO apodos_escritos (unica, valor, en) VALUES (1, ?, ?)", JSON.stringify(despues), this.escrito.en,
      );
      return { conflictos };
    });
    this.cambios = hecho.catch(() => undefined);
    return hecho;
  }

  // ---------------------------------------------------------------- modo aprendizaje (008)

  /** La última pregunta de un chat que todavía se recuerda. */
  ultimaPregunta(chat: string, ahora: number): { id: number; valor: ArrayBuffer } | null {
    return this.ctx.storage.sql.exec<{ id: number; valor: ArrayBuffer }>(
      "SELECT id, valor FROM aprendizaje WHERE chat = ? AND vence > ? ORDER BY id DESC LIMIT 1", chat, ahora,
    ).toArray()[0] ?? null;
  }

  /** Cambia la anterior del chat (o la borra, con `cambio: null`) y guarda la nueva. Pasadas 500, descarta las más viejas. */
  async anotarPregunta(
    chat: string, nueva: PreguntaCifrada | null, anterior: { id: number; cambio: PreguntaCifrada | null } | null, vence?: number,
  ): Promise<void> {
    vigente(vence);
    const { sql } = this.ctx.storage;
    // Lo vencido se borra también aquí, por si la alarma no llegó a programarse.
    sql.exec("DELETE FROM aprendizaje WHERE vence <= ?", Date.now());
    if (anterior?.cambio) {
      const { valor, vence, caso } = anterior.cambio;
      sql.exec("UPDATE aprendizaje SET valor = ?, vence = ?, caso = ? WHERE id = ? AND chat = ?", valor, vence, caso ? 1 : 0, anterior.id, chat);
    } else if (anterior) {
      sql.exec("DELETE FROM aprendizaje WHERE id = ? AND chat = ?", anterior.id, chat);
    }
    sql.exec("DELETE FROM aprendizaje WHERE chat = ? AND caso = 0", chat);
    if (nueva) {
      sql.exec("INSERT INTO aprendizaje (chat, valor, vence, caso) VALUES (?, ?, ?, ?)", chat, nueva.valor, nueva.vence, nueva.caso ? 1 : 0);
    }
    sql.exec(
      "DELETE FROM aprendizaje WHERE caso = 1 AND id <= (SELECT id FROM aprendizaje WHERE caso = 1 ORDER BY id DESC LIMIT 1 OFFSET ?)",
      MAX_PREGUNTAS,
    );
    await this.programarBorrado();
  }

  preguntasGuardadas(ahora: number): ArrayBuffer[] {
    return this.ctx.storage.sql.exec<{ valor: ArrayBuffer }>(
      "SELECT valor FROM aprendizaje WHERE caso = 1 AND vence > ? ORDER BY id", ahora,
    ).toArray().map((f) => f.valor);
  }

  async borrarPreguntas(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM aprendizaje");
    await this.programarBorrado();
  }

  /** Borra las preguntas vencidas. Es lo único que usa la alarma de este objeto. */
  override async alarm(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM aprendizaje WHERE vence <= ?", Date.now());
    await this.programarBorrado();
  }

  private async programarBorrado(): Promise<void> {
    const { primera } = this.ctx.storage.sql.exec<{ primera: number | null }>("SELECT MIN(vence) AS primera FROM aprendizaje").one();
    if (primera === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(primera);
  }
}

// ------------------------------------------------------------------ cómo se llega a cada objeto

/** El objeto de un chat. `chat` es su hash (`hashChat`), nunca el id. */
export const estadoDelChat = (env: Env, chat: string) => env.CHATS.getByName(chat);
export const estadoGlobal = (env: Env) => env.GLOBAL.getByName("global");
