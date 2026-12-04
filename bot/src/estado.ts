/**
 * El estado que necesita operaciones atómicas (A2-04), en dos clases de Durable Object con
 * almacenamiento SQLite:
 *
 *   `EstadoChat`    uno por chat (su nombre es el hash del chat): qué mensajes se admitieron,
 *                   cuáles terminaron, la aclaración pendiente, las notas de voz por confirmar y,
 *                   en el de Julio, las propuestas de apodos (004).
 *   `EstadoGlobal`  uno solo: los cargos del gasto diario, los PDF pedidos, el turno para cambiar
 *                   los apodos aprobados y las preguntas del modo aprendizaje (008).
 *
 * Un objeto corre en un solo lugar y atiende una operación a la vez. Cada método de aquí es
 * síncrono —lee, decide y escribe sin esperar nada—, así que dos llamadas simultáneas nunca
 * se mezclan: la segunda ve lo que escribió la primera. Los apodos aprobados están en KV y sí
 * esperan: `cambiarAprobados` los atiende en fila.
 *
 * La hora y el día llegan en cada llamada: los objetos no tienen reloj propio. Lo vencido se
 * borra al escribir. Nunca se guarda el id de un chat ni texto de la conversación, con dos
 * excepciones: lo transcrito de una nota de voz, mientras el dueño lo confirma (007 R4), y las
 * preguntas del modo aprendizaje, que llegan ya cifradas (008).
 */
import { DurableObject } from "cloudflare:workers";
import type { Apodo } from "./catalogo/proponer";
import type { Aprobados } from "./catalogo/validar";
import type { Env } from "./env";
import type { Plazo } from "./telegram";

// ------------------------------------------------------------------ plazo de las operaciones (A2-11)

/** Lo más que se espera una operación de estado, aunque quede más tiempo del mensaje. */
export const TIEMPO_ESTADO_MS = 5_000;

/** Espera una operación de estado (Durable Object o KV) sin pasar del vencimiento del mensaje. Lanza si no llegó. */
export async function aTiempo<T>(operacion: Promise<T>, plazo?: Plazo): Promise<T> {
  const ms = plazo === undefined ? TIEMPO_ESTADO_MS : Math.min(TIEMPO_ESTADO_MS, plazo.vence - (plazo.reloj ?? Date.now)());
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error("estado_tiempo")), Math.max(0, ms));
  });
  try {
    return await Promise.race([operacion, limite]);
  } finally {
    clearTimeout(temporizador);
  }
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

/** Una propuesta cerrada se recuerda este tiempo, para no proponer otra vez lo que Julio rechazó. */
const RECORDAR_PROPUESTA_MS = 90 * 86_400_000;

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
        abierta INTEGER NOT NULL DEFAULT 1, recordada INTEGER NOT NULL DEFAULT 0, eligiendo INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
    `);
  }

  /**
   * Admite un mensaje una sola vez y lo cuenta. Con el cupo ya cerrado y el aviso ya dado no
   * escribe nada (A2-15). El que pasa el tope sí se cuenta, y con él se avisa.
   */
  admitir(m: MensajeNuevo): Admision {
    const { sql } = this.ctx.storage;
    const previo = sql.exec<{ en: number; intento: number; terminado: number }>(
      "SELECT en, intento, terminado FROM mensajes WHERE update_id = ?", m.updateId,
    ).toArray()[0];
    if (previo !== undefined) {
      const abandonado = previo.terminado === 0 && previo.intento < MAX_INTENTOS && m.en - previo.en >= ABANDONADO_MS;
      if (!abandonado) return { tipo: "duplicado" };
      // Ya se contó la primera vez: no vuelve a gastar cupo.
      sql.exec("UPDATE mensajes SET en = ?, intento = intento + 1 WHERE update_id = ?", m.en, m.updateId);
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

  /** El mensaje ya tiene respuesta: no se retoma. */
  terminar(updateId: number): void {
    this.ctx.storage.sql.exec("UPDATE mensajes SET terminado = 1 WHERE update_id = ?", updateId);
  }

  /**
   * Guarda la aclaración pendiente. Con `updateId`, solo si ese sigue siendo el último
   * mensaje del chat (A2-08): comprobarlo y guardar es una sola operación.
   */
  guardarAclaracion(valor: string, updateId: number | null): boolean {
    const { sql } = this.ctx.storage;
    const posteriores = sql.exec(
      "SELECT 1 FROM mensajes WHERE orden > (SELECT orden FROM mensajes WHERE update_id = ?) LIMIT 1", updateId,
    ).toArray();
    if (posteriores.length > 0) return false;
    sql.exec("INSERT OR REPLACE INTO aclaracion (unica, valor) VALUES (1, ?)", valor);
    return true;
  }

  /** Lee y borra la aclaración pendiente: de dos mensajes simultáneos, la recibe uno. */
  tomarAclaracion(): string | null {
    return this.ctx.storage.sql.exec<{ valor: string }>("DELETE FROM aclaracion RETURNING valor").toArray()[0]?.valor ?? null;
  }

  /** Guarda el texto de una nota de voz hasta que el dueño lo confirme. La alarma lo borra si nadie lo toca. */
  async guardarVoz(id: string, texto: string, en: number): Promise<void> {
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
  tomarVoz(id: string, accion: AccionVoz, updateId: number, en: number): NotaTomada {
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

  /** Guarda una propuesta nueva. Con `eligiendo`, es la que recibe `agregar:`. */
  guardarPropuesta(codigo: string, propuesta: Propuesta, creada: number, eligiendo = false): void {
    const { sql } = this.ctx.storage;
    sql.exec("DELETE FROM propuestas WHERE creada < ?", creada - RECORDAR_PROPUESTA_MS);
    sql.exec(
      "INSERT INTO propuestas (codigo, creada, valor, eligiendo) VALUES (?, ?, ?, ?)",
      codigo, creada, JSON.stringify(propuesta), eligiendo ? creada : 0,
    );
  }

  /** No se pudo entregar: como si no se hubiera propuesto. */
  borrarPropuesta(codigo: string): void {
    this.ctx.storage.sql.exec("DELETE FROM propuestas WHERE codigo = ?", codigo);
  }

  /** Las abiertas y las cerradas que todavía se recuerdan. */
  propuestas(): PropuestaGuardada[] {
    return this.ctx.storage.sql.exec<{ codigo: string; creada: number; valor: string; abierta: number; recordada: number }>(
      "SELECT codigo, creada, valor, abierta, recordada FROM propuestas ORDER BY creada",
    ).toArray().map(({ valor, ...f }) => ({ ...JSON.parse(valor) as Propuesta, ...f, abierta: f.abierta === 1, recordada: f.recordada === 1 }));
  }

  /**
   * Julio está eligiendo en esta propuesta. Con `cambio`, marca o desmarca un apodo (por su lugar
   * en la lista) o agrega uno nuevo (por su texto). `null` si ya se cerró.
   */
  elegir(codigo: string, en: number, cambio?: { apodo: number | string; marcado: boolean }): Propuesta | null {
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

  /** La última propuesta abierta en la que Julio tocó Elegir: la que recibe `agregar:`. */
  enEleccion(): { codigo: string; producto: Propuesta["producto"] } | null {
    const fila = this.ctx.storage.sql.exec<{ codigo: string; valor: string }>(
      "SELECT codigo, valor FROM propuestas WHERE abierta = 1 AND eligiendo > 0 ORDER BY eligiendo DESC LIMIT 1",
    ).toArray()[0];
    return fila === undefined ? null : { codigo: fila.codigo, producto: (JSON.parse(fila.valor) as Propuesta).producto };
  }

  /** Gasta el código: de dos toques simultáneos, la propuesta la recibe uno. `null` si ya se cerró. */
  cerrarPropuesta(codigo: string): Propuesta | null {
    const fila = this.ctx.storage.sql.exec<{ valor: string }>(
      "UPDATE propuestas SET abierta = 0 WHERE codigo = ? AND abierta = 1 RETURNING valor", codigo,
    ).toArray()[0];
    return fila === undefined ? null : JSON.parse(fila.valor) as Propuesta;
  }

  /** No se pudo guardar lo que Julio eligió: el código vuelve a valer. */
  reabrirPropuesta(codigo: string): void {
    this.ctx.storage.sql.exec("UPDATE propuestas SET abierta = 1 WHERE codigo = ?", codigo);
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

/** En KV: `{ apodo: producto_id }`. Se puede restaurar con wrangler (`bot/README.md`). */
export const CLAVE_APROBADOS = "sinonimos:aprobados";
export const PREFIJO_RESPALDO = "sinonimos:respaldo:";
const TTL_RESPALDO_S = 90 * 86_400;
/** KV puede tardar un minuto en mostrar lo recién escrito: mientras, vale lo que se escribió aquí. */
const KV_AL_DIA_MS = 120_000;
/** KV acepta una escritura por segundo en la misma clave. */
const ESPERA_KV_MS = 1_100;

export class EstadoGlobal extends DurableObject<Env> {
  /** Lo último que se escribió en `CLAVE_APROBADOS`, y cuándo. */
  private escrito: { aprobados: Aprobados; en: number } | undefined;
  private cambios: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS cargos (
        dia TEXT NOT NULL, id TEXT NOT NULL, micro INTEGER NOT NULL, PRIMARY KEY (dia, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS pdf (
        id TEXT PRIMARY KEY, chat TEXT NOT NULL, dia TEXT NOT NULL, en INTEGER NOT NULL,
        nombres TEXT NOT NULL, desde TEXT NOT NULL, hasta TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS aprendizaje (
        id INTEGER PRIMARY KEY, chat TEXT NOT NULL, valor BLOB NOT NULL, vence INTEGER NOT NULL, caso INTEGER NOT NULL
      );
    `);
  }

  /** Suma de los cargos del día (liquidados y reservas abiertas), en millonésimas de USD. */
  gasto(dia: string): number {
    return this.ctx.storage.sql.exec<{ total: number }>("SELECT COALESCE(SUM(micro), 0) AS total FROM cargos WHERE dia = ?", dia).one().total;
  }

  /** Reserva lo que quede del presupuesto, hasta `cota`. 0 si ya no queda: entonces no escribe. */
  reservar(dia: string, id: string, cota: number, presupuesto: number): number {
    const micro = Math.min(presupuesto - this.gasto(dia), cota);
    if (!(micro > 0)) return 0;
    this.cargar(dia, id, micro);
    return micro;
  }

  /** Deja el cargo `id` en `micro`; con 0, lo borra. Repetirlo no lo cuenta dos veces. */
  cargar(dia: string, id: string, micro: number): void {
    const { sql } = this.ctx.storage;
    if (micro <= 0) {
      sql.exec("DELETE FROM cargos WHERE dia = ? AND id = ?", dia, id);
      return;
    }
    sql.exec("DELETE FROM cargos WHERE dia < date(?, '-2 days')", dia);
    sql.exec("INSERT OR REPLACE INTO cargos (dia, id, micro) VALUES (?, ?, ?)", dia, id, micro);
  }

  /** Anota un PDF si cabe en los tres topes. Devuelve el que lo impide, o `null` si quedó anotado. */
  anotarPdf(p: PdfPedido, topes: TopesPdf): TopePdf | null {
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

  /** El PDF en preparación del chat, si se pidió hace menos de `enCursoMs`. */
  pdfEnCurso(chat: string, ahora: number, enCursoMs: number): PdfPedido | null {
    const fila = this.ctx.storage.sql.exec<Record<keyof PdfPedido, string> & { en: number }>(
      "SELECT id, chat, dia, en, nombres, desde, hasta FROM pdf WHERE chat = ? AND en > ? ORDER BY en DESC LIMIT 1", chat, ahora - enCursoMs,
    ).toArray()[0];
    return fila === undefined ? null : { ...fila, nombres: JSON.parse(fila.nombres) as string[] };
  }

  /** Los apodos aprobados (004 R7), con el último cambio. */
  async aprobados(): Promise<Aprobados> {
    if (this.escrito !== undefined && Date.now() - this.escrito.en < KV_AL_DIA_MS) return this.escrito.aprobados;
    return await this.env.ESTADO.get<Aprobados>(CLAVE_APROBADOS, "json") ?? {};
  }

  /**
   * Guarda apodos, o los borra con `null`. Antes deja en KV la versión anterior, con la fecha (R8).
   * Los cambios van en fila: dos seguidos no se pisan.
   */
  cambiarAprobados(cambio: Readonly<Record<string, number | null>>, ahora: number): Promise<void> {
    const hecho = this.cambios.then(async () => {
      const antes = await this.aprobados();
      const despues = Object.fromEntries(Object.entries({ ...antes, ...cambio }).filter(([, id]) => id !== null)) as Aprobados;
      const { ESTADO } = this.env;
      await ESTADO.put(PREFIJO_RESPALDO + new Date(ahora).toISOString(), JSON.stringify(antes), { expirationTtl: TTL_RESPALDO_S });
      const escribir = () => ESTADO.put(CLAVE_APROBADOS, JSON.stringify(despues));
      await escribir().catch(async () => {
        await scheduler.wait(ESPERA_KV_MS);
        await escribir();
      });
      this.escrito = { aprobados: despues, en: Date.now() };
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
    chat: string, nueva: PreguntaCifrada | null, anterior: { id: number; cambio: PreguntaCifrada | null } | null,
  ): Promise<void> {
    const { sql } = this.ctx.storage;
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
