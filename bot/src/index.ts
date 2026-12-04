/**
 * Webhook de Telegram (003-T7).
 *
 *   POST /telegram
 *     1. Secreto: X-Telegram-Bot-Api-Secret-Token contra TELEGRAM_WEBHOOK_SECRET, en tiempo constante → si no, 401.
 *        El cuerpo se lee con un tope de bytes (`MAX_CUERPO_BYTES`) antes de interpretarlo.
 *     2. Solo chats privados y de la lista de dueños (TELEGRAM_CHAT_IDS) → si no, 200 sin hacer nada.
 *        TELEGRAM_CHAT_ID_ADMIN no da acceso: ese chat solo recibe avisos técnicos de texto fijo.
 *     3. 200 inmediato; el resto corre en ctx.waitUntil (003 plan §2):
 *        admisión: duplicado por update_id (24 h) y topes del chat, en una sola operación
 *        atómica (`estado.ts`); con el cupo ya cerrado no se escribe nada → «escribiendo…» →
 *        ¿respuesta a una aclaración pendiente? (10 min) → modelo con
 *        herramientas → guarda de cifras → envío (partido si pasa de 4096) → gasto y registro.
 *        Si se acaba el tiempo con resultados en mano (no solo de buscar_productos), se
 *        envía la plantilla con ellos y un aviso de que puede faltar información.
 *   POST /interno/proponer: lo llama el flujo diario con los productos nuevos (004, catalogo/interno.ts).
 *   POST /interno/reclamar-pdf: lo llama el flujo del PDF a pedido antes de leer la base (005, pdf.ts).
 *   Las dos rutas internas piden INTERNO_SECRETO en X-Interno-Secreto; sin él, 401.
 *   Cualquier otra ruta o método → 404.
 *
 * Julio aprueba los apodos con botones, "agregar:" y "quitar:" (004, catalogo/aprobar.ts).
 *
 * Una nota de voz se transcribe y espera a que el dueño toque un botón (007, voz.ts); el toque
 * llega como `callback_query` a esta misma ruta.
 *
 * Los comandos, los demás mensajes que no son texto y los pedidos de archivos (Excel, gráficas)
 * reciben un texto fijo, sin modelo. El PDF sí se genera: lo pide `pdf.ts` (005).
 * Todo lo de una pregunta está en pregunta.ts.
 *
 * Con el modo aprendizaje encendido, lo que salió mal se guarda cifrado después de contestar (008, aprendizaje.ts).
 *
 * Cron Triggers (solo en [env.produccion]): `scheduled` pide a GitHub el reporte diario en PDF
 * (002, despachar.ts) y revisa las propuestas de apodos, o revisa el inventario (006, inventario_bajo.ts).
 */
import { guardarAclaracion, type Opcion } from "./aclaracion";
import {
  aprender, atenderBotonAprendizaje, atenderComandoAprendizaje, conAviso, copiaDelUltimoDia, PREFIJO_APRENDIZAJE,
} from "./aprendizaje";
import { atenderBotonApodo, atenderComandoApodo, PREFIJO_BOTON, revisarApodos } from "./catalogo/aprobar";
import { atenderProponer, ENCABEZADO_INTERNO, RUTA_PROPONER } from "./catalogo/interno";
import { CRON_REPORTE, despacharReporte } from "./despachar";
import { chatsAutorizados } from "./destinatarios";
import type { Env } from "./env";
import { aTiempo, estadoDelChat, type Entrega } from "./estado";
import { revisarInventario } from "./inventario_bajo";
import { LIMITES } from "./modelo";
import { atenderReclamo, estadoDelPdf, pedirPdf, RUTA_RECLAMO } from "./pdf";
import { responderPregunta, type OpcionesPregunta } from "./pregunta";
import { hashChat, registrar, type Evento, type Registro } from "./registro";
import { formatoPedido } from "./sinonimos";
import { enviarMensaje, esUpdate, leerBytes, mostrarEscribiendo, type Boton, type Mensaje, type Plazo, type ResultadoEnvio } from "./telegram";
import { noDisponible, TEXTOS } from "./textos";
import { admitirMensaje, cotaDePregunta, leerTopes, MAX_PREGUNTA, reservarGasto, type Topes } from "./topes";
import { atenderBoton, atenderNota } from "./voz";

// Las clases de los Durable Objects salen del archivo principal del Worker (wrangler.toml).
export { EstadoChat, EstadoGlobal } from "./estado";

export const RUTA_WEBHOOK = "/telegram";
export const ENCABEZADO_SECRETO = "X-Telegram-Bot-Api-Secret-Token";
export { chatsAutorizados, MAX_PREGUNTA };

const codificador = new TextEncoder();

async function resumen(texto: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", codificador.encode(texto));
}

/**
 * Compara en tiempo constante. Se comparan los SHA-256 de los dos valores para
 * que también el largo quede oculto (timingSafeEqual exige largos iguales).
 */
export async function secretoValido(recibido: string | null, esperado: string | undefined): Promise<boolean> {
  if (!esperado || recibido === null) return false;
  const [a, b] = await Promise.all([resumen(recibido), resumen(esperado)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const vacia = (status: number) => new Response(null, { status });

/**
 * Tope del cuerpo de un update (A2-09). Un mensaje de texto de Telegram tiene como mucho
 * 4096 caracteres; con todo escapado, sus entidades y un mensaje citado no llega a 128 KB.
 */
export const MAX_CUERPO_BYTES = 128 * 1024;

/**
 * El cuerpo como JSON, o `undefined` si no se puede usar. El tamaño se limita ANTES de
 * interpretar nada: si el encabezado declara más del tope, el cuerpo ni se lee; y al
 * leerlo se cuentan los bytes de verdad, por si el encabezado falta o miente.
 */
export async function leerCuerpo(request: Request): Promise<unknown> {
  const declarado = request.headers.get("content-length");
  if (declarado !== null && !(/^\d{1,9}$/.test(declarado) && Number(declarado) <= MAX_CUERPO_BYTES)) return undefined;
  try {
    const bytes = await leerBytes(request.body, MAX_CUERPO_BYTES);
    if (bytes === null) return undefined;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

async function registrarChat(evento: Evento, chatId: number, env: Env): Promise<void> {
  registrar({ evento, chat: await hashChat(chatId, env.TELEGRAM_WEBHOOK_SECRET) });
}

const COMANDO = /^\/(start|ayuda|help)(?:@\w+)?(?:\s|$)/i;

/** Lo que se contesta sin modelo: mensajes que no son texto, comandos y pedidos de archivos. `null` si es una pregunta. */
function respuestaFija(texto: string | undefined): { funcion: string; texto: string } | null {
  if (texto === undefined) return { funcion: "solo_texto", texto: TEXTOS.soloTexto };
  const comando = COMANDO.exec(texto.trim())?.[1]?.toLowerCase();
  if (comando === "start") return { funcion: "start", texto: TEXTOS.saludo };
  if (comando) return { funcion: "ayuda", texto: TEXTOS.ayuda };
  // Una pregunta de verdad es corta: lo demás no se le entrega al modelo (A2-09).
  if (texto.length > MAX_PREGUNTA) return { funcion: "muy_largo", texto: TEXTOS.muyLargo };
  // «hacé un excel», «graficame las ventas»: no está en el plan. Sin datos ni herramientas.
  const formato = formatoPedido(texto);
  if (formato !== null) return { funcion: "no_disponible", texto: noDisponible(formato) };
  return null;
}

/**
 * Cloudflare cancela lo pendiente en `waitUntil` a los 30 s del 200. El envío a Telegram
 * tiene que terminar antes: su plazo vence a los 29 s de haber llegado el mensaje (A2-11).
 */
export const PLAZO_ENTREGA_MS = 29_000;

async function responder(
  env: Env, chatId: number, texto: string, chat: string, plazo: Plazo, extra?: Record<string, unknown>,
): Promise<ResultadoEnvio> {
  const envio = await enviarMensaje(env, chatId, texto, plazo, extra);
  if (!envio.ok) {
    registrar({
      evento: "envio_fallido", chat,
      codigo_error: envio.sinTiempo ? "telegram_tiempo" : envio.http === undefined ? "telegram_red" : "telegram_http",
      http: envio.http,
    });
  }
  return envio;
}

/**
 * Qué se sabe de una respuesta (A5-07). Es `rechazada` solo si Telegram contestó que no la entregó
 * y nada de ella llegó al chat. Sin tiempo para enviarla tampoco se retoma: queda como `incierta`.
 */
export function entregaDe(envio: ResultadoEnvio): Entrega {
  if (envio.ok) return "confirmada";
  return envio.rechazado && !envio.parcial ? "rechazada" : "incierta";
}

/** Lo que se sabe de todas las respuestas de un mensaje: con una que llegó, o que pudo llegar, ya no es un rechazo. */
function juntar(antes: Entrega | undefined, esta: Entrega): Entrega {
  if (antes === "confirmada" || esta === "confirmada") return "confirmada";
  return antes === "incierta" || esta === "incierta" ? "incierta" : "rechazada";
}

/**
 * Activa una aclaración (A2-08). Se llama solo cuando su pregunta YA se le entregó al
 * dueño: una pregunta que nunca vio no puede quedar esperando su «vendidos». Y solo si
 * este sigue siendo el último mensaje del chat: si mientras se contestaba llegó otro,
 * la respuesta corta siguiente sería a ese otro.
 */
async function activarAclaracion(
  env: Env, chat: string, opciones: Opcion[], ahora: Date, updateId: number, plazo: Plazo,
): Promise<boolean> {
  try {
    return await guardarAclaracion(env, chat, opciones, ahora, updateId, plazo);
  } catch {
    registrar({ evento: "error", chat, codigo_error: "estado" });
    return false;
  }
}

/** Lo común de atender un update: quién es, hasta cuándo hay tiempo y cómo se le contesta. */
export interface Turno {
  env: Env;
  updateId: number;
  chatId: number;
  /** El hash del chat. */
  chat: string;
  ahora: Date;
  opciones: OpcionesPregunta;
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined;
  reloj: () => number;
  inicio: number;
  /**
   * Un solo vencimiento por mensaje (A2-11), en dos tramos: hasta `trabajo` se consulta el
   * estado, la base y el modelo; lo que queda hasta `plazo` es para enviar, aunque sea el
   * texto de respaldo.
   */
  trabajo: Plazo;
  plazo: Plazo;
  topes: Topes;
  /**
   * Envía la respuesta y, a la vez, anota que el mensaje ya la tiene: si vuelve a llegar, no se
   * retoma. Después anota cómo le fue (A5-07): solo si Telegram la rechazó se puede retomar, una vez.
   */
  contestar(texto: string, extra?: Record<string, unknown>): Promise<boolean>;
}

/** Corre `atender` con su turno. Nunca lanza: una falla queda en el registro y el dueño recibe el texto fijo. */
async function conTurno(
  env: Env, updateId: number, chatId: number, ahora: Date, opciones: OpcionesPregunta,
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined, atender: (turno: Turno) => Promise<void>,
): Promise<void> {
  const reloj = opciones.reloj ?? Date.now;
  const inicio = reloj();
  const trabajo: Plazo = { vence: inicio + { ...LIMITES, ...opciones.limites }.totalMs, reloj };
  const plazo: Plazo = { vence: inicio + PLAZO_ENTREGA_MS, reloj };
  let chat: string | undefined;
  /** Lo que se sabe de las respuestas de este mensaje, y lo que ya tiene anotado su objeto. */
  let entrega: Entrega | undefined;
  let anotada: Entrega | undefined;
  const anotar = async (valor: Entrega) => {
    try {
      await aTiempo<void>(estadoDelChat(env, chat!).terminar(updateId, valor), plazo);
      anotada = valor;
    } catch {
      registrar({ evento: "error", chat: chat!, codigo_error: "estado" });
    }
  };
  const contestar = async (texto: string, extra?: Record<string, unknown>): Promise<boolean> => {
    // Mientras sale, consta como incierta: si el trabajo se corta aquí, el mensaje no se retoma.
    const [envio] = await Promise.all([
      responder(env, chatId, texto, chat!, plazo, extra),
      entrega === undefined || entrega === "rechazada" ? anotar("incierta") : undefined,
    ]);
    entrega = juntar(entrega, entregaDe(envio));
    if (entrega !== anotada) await anotar(entrega);
    return envio.ok;
  };
  try {
    chat = await hashChat(chatId, env.TELEGRAM_WEBHOOK_SECRET);
    await atender({ env, updateId, chatId, chat, ahora, opciones, ctx, reloj, inicio, trabajo, plazo, topes: leerTopes(env), contestar });
  } catch {
    registrar({ evento: "error", chat, codigo_error: "inesperado", duracion_ms: reloj() - inicio });
    if (chat) await contestar(TEXTOS.falla).catch(() => undefined);
  }
}

/**
 * Todo lo que pasa después del 200 con un mensaje. Nunca lanza: los errores quedan en el registro.
 * `opciones` es para las pruebas (límites de tiempo cortos y reloj simulado).
 * `ctx` es para lo que nadie espera: «escribiendo…» y quitar los botones.
 */
export function procesar(
  env: Env, updateId: number, mensaje: Mensaje, ahora = new Date(), opciones: OpcionesPregunta = {},
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<void> {
  return conTurno(env, updateId, mensaje.chat.id, ahora, opciones, ctx, async (turno) => {
    const { chatId, chat, topes, trabajo, plazo } = turno;
    // Admisión (A2-04 y A2-15): reconocer el update, contar el mensaje y decidir si cabe es
    // una sola operación del objeto del chat. Antes no se llama a Telegram ni al modelo.
    const admision = await admitirMensaje(env, chat, updateId, ahora, topes, trabajo);
    if (admision.tipo === "duplicado") {
      registrar({ evento: "duplicado", chat });
      return;
    }
    if (topes.configInvalida) registrar({ evento: "error", codigo_error: "config_invalida" });
    if (topes.precioDudoso) registrar({ evento: "error", codigo_error: "precio_modelo" });
    if (admision.tipo === "tope") {
      registrar({ evento: admision.motivo === "dia" ? "tope_mensajes_dia" : "tope_mensajes_minuto", chat });
      if (admision.avisar) await responder(env, chatId, admision.motivo === "dia" ? TEXTOS.topeDia : TEXTOS.topeMinuto, chat, plazo);
      return;
    }
    // Un mensaje retomado lleva otro cargo: lo que gastó el primer intento sigue contando.
    const cargo = admision.intento === 1 ? String(updateId) : `${updateId}-${admision.intento}`;
    const audio = mensaje.voice ?? mensaje.audio;
    await (audio === undefined ? contestarTexto(turno, mensaje.text, cargo) : atenderNota(turno, audio, cargo));
  });
}

/**
 * El toque de un botón: de una propuesta de apodos (004), o de una nota de voz (007). «Correcto»
 * contesta la pregunta igual que si la hubieran escrito.
 */
export function procesarBoton(
  env: Env, updateId: number, boton: Boton, ahora = new Date(), opciones: OpcionesPregunta = {},
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<void> {
  return conTurno(env, updateId, boton.message.chat.id, ahora, opciones, ctx, async (turno) => {
    if (boton.data.startsWith(PREFIJO_BOTON)) return atenderBotonApodo(turno, boton);
    if (boton.data.startsWith(PREFIJO_APRENDIZAJE)) return atenderBotonAprendizaje(turno, boton);
    const pregunta = await atenderBoton(turno, boton);
    if (pregunta !== null) await contestarTexto(turno, pregunta, String(updateId));
  });
}

/** Contesta un mensaje ya admitido. `cargo` es el id de su gasto. */
async function contestarTexto(turno: Turno, mensaje: string | undefined, cargo: string): Promise<void> {
  const { env, updateId, chatId, chat, ahora, opciones, ctx, reloj, inicio, trabajo, plazo, topes, contestar } = turno;
  if (mensaje !== undefined && (await atenderComandoApodo(turno, mensaje) || await atenderComandoAprendizaje(turno, mensaje))) return;
  // «¿ya está mi pdf?» tampoco pasa por el modelo: no pide otro.
  const fija = respuestaFija(mensaje) ?? await estadoDelPdf(env, chat, mensaje!, ahora, trabajo);
  if (fija !== null) {
    await contestar(conAviso(env, fija.texto, ahora));
    registrar({ evento: "mensaje", chat, funcion: fija.funcion, duracion_ms: reloj() - inicio });
    return;
  }

  // Es una pregunta: se va a llamar al modelo. Antes se RESERVA su gasto (A2-05): lo que
  // queda del presupuesto del día, hasta la cota de una pregunta. Sin saldo, no se llama.
  const reserva = { id: cargo, micro: 0 };
  reserva.micro = await reservarGasto(env, ahora, topes, reserva.id, cotaDePregunta(topes, { ...LIMITES, ...opciones.limites }), trabajo);
  if (reserva.micro === 0) {
    await contestar(TEXTOS.topeDia);
    registrar({ evento: "tope_gasto", chat, funcion: "tope", duracion_ms: reloj() - inicio });
    return;
  }

  const msAdmision = reloj() - inicio;
  // «escribiendo…»: el primero se espera (800 ms como mucho) antes de consultar; después se repite hasta enviar.
  const dejarDeEscribir = await mostrarEscribiendo(env, chatId, chat, ctx);
  try {
    const respuesta = await responderPregunta(
      env, chat, mensaje!, ahora, { trabajo, entrega: plazo }, topes, reserva, opciones,
    );
    const { registro, aclaracion, pdf, cierre } = respuesta;
    const delPdf = pdf && await pedirPdf(env, { chatId, chat, id: reserva.id, mensaje: updateId, pedido: pdf, ahora, plazo });
    // Al empezar a responder: se detiene la repetición y se cancelan los que sigan en vuelo (A4b-15).
    dejarDeEscribir();
    const antesDeEnviar = reloj();
    const texto = delPdf?.texto ?? respuesta.texto;
    const entregado = await contestar(conAviso(env, texto, ahora));
    const listo = reloj();
    if (aclaracion !== undefined) {
      const guardada = entregado && await activarAclaracion(env, chat, aclaracion, ahora, updateId, plazo);
      registrar({ evento: guardada ? "aclaracion_guardada" : "aclaracion_no_entregada", chat, funcion: registro.funcion });
    }
    // `duracion_ms` es lo que esperó el dueño: hasta que su respuesta quedó enviada.
    const linea: Registro = {
      ...registro, ...(delPdf && { funcion: delPdf.funcion }), chat, duracion_ms: listo - inicio, ms_admision: msAdmision, ms_envio: listo - antesDeEnviar,
    };
    registrar(linea);
    await Promise.all([cierre, aprender(turno, mensaje!, { ...respuesta, texto })]);
  } finally {
    dejarDeEscribir();
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && (pathname === RUTA_PROPONER || pathname === RUTA_RECLAMO)) {
      if (!(await secretoValido(request.headers.get(ENCABEZADO_INTERNO), env.INTERNO_SECRETO?.trim()))) {
        registrar({ evento: "secreto_invalido" });
        return vacia(401);
      }
      const cuerpo = await leerCuerpo(request);
      return pathname === RUTA_PROPONER ? atenderProponer(env, cuerpo) : atenderReclamo(env, cuerpo);
    }
    if (request.method !== "POST" || pathname !== RUTA_WEBHOOK) return vacia(404);

    if (!(await secretoValido(request.headers.get(ENCABEZADO_SECRETO), env.TELEGRAM_WEBHOOK_SECRET))) {
      registrar({ evento: "secreto_invalido" });
      return vacia(401);
    }

    // Con el secreto correcto el cuerpo viene de Telegram; si algo no se entiende se
    // contesta 200 igual, para que Telegram no lo reintente sin fin.
    const cuerpo = await leerCuerpo(request);
    if (!esUpdate(cuerpo)) {
      registrar({ evento: "update_invalido" });
      return vacia(200);
    }
    const { update_id, message: mensaje, callback_query: boton } = cuerpo;
    const chat = (mensaje ?? boton?.message)?.chat;
    if (!chat) {
      registrar({ evento: "update_ignorado" });
      return vacia(200);
    }
    if (chat.type !== "private") {
      ctx.waitUntil(registrarChat("no_privado", chat.id, env));
      return vacia(200);
    }
    if (!chatsAutorizados(env).has(String(chat.id))) {
      ctx.waitUntil(registrarChat("no_autorizado", chat.id, env));
      return vacia(200);
    }

    // `ctx` es para que los «escribiendo…» que nadie espera no se corten.
    ctx.waitUntil(mensaje ? procesar(env, update_id, mensaje, new Date(), {}, ctx) : procesarBoton(env, update_id, boton!, new Date(), {}, ctx));
    return vacia(200);
  },

  /** El cron del reporte lo despacha, revisa las propuestas de apodos y manda la copia del modo aprendizaje; cualquier otro revisa el inventario. Nunca lanza. */
  async scheduled(controlador, env, ctx): Promise<void> {
    if (controlador.cron !== CRON_REPORTE) return ctx.waitUntil(revisarInventario(env));
    ctx.waitUntil(despacharReporte(env));
    ctx.waitUntil(revisarApodos(env));
    ctx.waitUntil(copiaDelUltimoDia(env));
  },
} satisfies ExportedHandler<Env>;
