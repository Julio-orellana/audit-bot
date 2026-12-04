/**
 * Notas de voz (007): el dueño pregunta hablando y confirma lo que el bot entendió.
 *
 *   nota → transcripción → Entendí: "…" con dos botones → la pregunta, o el texto para corregirlo
 *
 * El texto espera en el objeto del chat (`estado.ts`), 10 minutos y para un solo toque. Aquí no
 * se contesta ninguna pregunta: con «Correcto», `index.ts` sigue igual que con una escrita.
 */
import { aprenderVoz } from "./aprendizaje";
import { leerAprobados } from "./catalogo/aprobados";
import { abrirLector } from "./consultas";
import type { Env } from "./env";
import { aTiempo, estadoDelChat, type AccionVoz, type NotaTomada } from "./estado";
import type { Turno } from "./index";
import { ErrorModelo } from "./modelo";
import { registrar } from "./registro";
import { bajarArchivo, cerrarBotones, comillasRectas, mostrarEscribiendo, type AudioRecibido, type Boton, type Plazo } from "./telegram";
import { entendi, TEXTOS } from "./textos";
import { liquidarGasto, MAX_PREGUNTA, reservarGasto } from "./topes";
import { nombreDeAudio, palabrasClave, transcribir } from "./transcripcion";

export const MAX_SEGUNDOS = 60;
/** Un minuto de voz pesa menos de 1 MB; uno de música, hasta 2.5 MB. */
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
/** Lo que acepta un botón de copiar (`copy_text`). */
export const MAX_COPIAR = 256;

const DATOS = /^voz:(ok|no):([0-9a-f]{16}):([0-9a-f]{16})$/;

// ------------------------------------------------------------------ palabras clave

export const CLAVE_CATALOGO = "voz:catalogo";
const TTL_CATALOGO_S = 86_400;
const ESPERA_CATALOGO_MS = 3_000;

/** Los nombres de productos y categorías activos. Se leen de la base una vez al día: lo demás sale de KV. */
async function leerCatalogo(env: Env, plazo: Plazo): Promise<string[]> {
  const guardado = await env.ESTADO.get<string[]>(CLAVE_CATALOGO, "json");
  if (guardado !== null) return guardado;
  const lector = await abrirLector(env.HYPERDRIVE.connectionString, { plazo });
  try {
    const filas = await lector.consulta("existencias", { producto_ids: null, categoria_ids: null, orden: null, limite: null });
    const nombres = [...new Set(filas.filter((f) => f.activo).flatMap((f) => [String(f.producto), String(f.categoria)]))];
    await env.ESTADO.put(CLAVE_CATALOGO, JSON.stringify(nombres), { expirationTtl: TTL_CATALOGO_S });
    return nombres;
  } finally {
    void lector.cerrar().catch(() => undefined);
  }
}

/** Los nombres del catálogo y los apodos aprobados. Lo que no llegue a tiempo no va. */
async function pistas({ env, reloj }: Turno): Promise<string[]> {
  const plazo = { vence: reloj() + ESPERA_CATALOGO_MS, reloj };
  const listas = await Promise.all([
    aTiempo(leerCatalogo(env, plazo), plazo).catch(() => []),
    leerAprobados(env, plazo).then(Object.keys).catch(() => []),
  ]);
  return palabrasClave(listas.flat());
}

// ------------------------------------------------------------------ la nota

/** El texto de la nota, o `null` si no se entendió. Deja en el gasto del día lo que costó. */
async function escuchar(turno: Turno, audio: AudioRecibido, cargo: string): Promise<string | null> {
  const { env, chat, ahora, trabajo, plazo, reloj, topes } = turno;
  const cobrar = (segundos: number) => liquidarGasto(env, ahora, cargo, (segundos / 60) * topes.precioAudioUsdMin, plazo)
    .catch(() => registrar({ evento: "error", chat, codigo_error: "estado" }));

  const [archivo, palabras] = await Promise.all([bajarArchivo(env, audio.file_id, MAX_AUDIO_BYTES, trabajo), pistas(turno)]);
  const nombre = archivo && nombreDeAudio(archivo.ruta);
  if (!archivo || !nombre) {
    registrar({ evento: "error", chat, funcion: "voz_no_entendida", codigo_error: "telegram_red" });
    await cobrar(0);
    return null;
  }
  try {
    const senal = AbortSignal.timeout(Math.max(0, Math.floor(trabajo.vence - reloj())));
    const { texto, segundos } = await transcribir(env.OPENAI_API_KEY, { bytes: archivo.bytes, nombre }, palabras, senal);
    await cobrar(segundos ?? Math.max(1, audio.duration));
    return comillasRectas(texto) || null;
  } catch (error) {
    if (!(error instanceof ErrorModelo)) throw error;
    registrar({ evento: "error", chat, funcion: "voz_no_entendida", codigo_error: error.codigo, http: error.http });
    // Si la API pudo haber cobrado, se queda la reserva: un minuto entero.
    if (error.usoConocido) await cobrar(0);
    return null;
  }
}

/** Una nota recién admitida: la transcribe y le pide al dueño que confirme. */
export async function atenderNota(turno: Turno, audio: AudioRecibido, cargo: string): Promise<void> {
  const { env, chatId, chat, ahora, trabajo, topes, contestar } = turno;
  const terminar = async (texto: string, funcion: string, extra?: Record<string, unknown>) => {
    await contestar(texto, extra);
    registrar({ evento: "mensaje", chat, funcion, duracion_ms: turno.reloj() - turno.inicio });
  };
  if (audio.duration > MAX_SEGUNDOS) return terminar(TEXTOS.vozLarga, "voz_larga");

  // Se reserva un minuto entero antes de transcribir; después se cobra lo que duró.
  const minuto = Math.ceil(topes.precioAudioUsdMin * 1_000_000);
  const reservado = await reservarGasto(env, ahora, topes, cargo, minuto, trabajo);
  if (reservado < minuto) {
    await liquidarGasto(env, ahora, cargo, 0, trabajo);
    registrar({ evento: "tope_gasto", chat, funcion: "tope" });
    return terminar(TEXTOS.topeDia, "tope");
  }

  const dejarDeEscribir = await mostrarEscribiendo(env, chatId, chat, turno.ctx);
  const texto = await escuchar(turno, audio, cargo).finally(dejarDeEscribir);
  if (texto === null) return terminar(TEXTOS.vozNoEntendida, "voz_no_entendida");
  if (texto.length > MAX_PREGUNTA) return terminar(TEXTOS.muyLargo, "muy_largo");

  const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await aTiempo<void>(estadoDelChat(env, chat).guardarVoz(id, texto, ahora.getTime()), trabajo);
  const boton = (text: string, accion: "ok" | "no") => ({ text, callback_data: `voz:${accion}:${id}:${chat}` });
  return terminar(entendi(texto), "voz_entendi", {
    reply_markup: { inline_keyboard: [[boton(TEXTOS.botonCorrecto, "ok"), boton(TEXTOS.botonCorregir, "no")]] },
  });
}

// ------------------------------------------------------------------ los botones

/**
 * El dueño tocó un botón. Devuelve la pregunta que hay que contestar si fue «Correcto»; con lo
 * demás, `null`: ya se hizo todo. Un botón que no es de una nota de este chat no hace nada (R5).
 */
export async function atenderBoton(turno: Turno, boton: Boton): Promise<string | null> {
  const { env, updateId, chat, ahora, trabajo, plazo, contestar } = turno;
  const [, accion, id, dueno] = DATOS.exec(boton.data) ?? [];
  if (id === undefined || dueno !== chat) return null;

  const nota = await aTiempo<NotaTomada>(estadoDelChat(env, chat).tomarVoz(id, accion as AccionVoz, updateId, ahora.getTime()), trabajo);
  if (nota.tipo === "duplicado") {
    registrar({ evento: "duplicado", chat });
    return null;
  }
  if (nota.tipo !== "texto") {
    const aviso = nota.tipo === "vencida" ? TEXTOS.vozVencida : nota.con === "ok" ? TEXTOS.vozUsada : TEXTOS.vozCorregir;
    await cerrarBotones(env, boton, plazo, aviso);
    registrar({ evento: "mensaje", chat, funcion: nota.tipo === "usada" ? "voz_usada" : "voz_vencida" });
    return null;
  }
  // Los botones se quitan sin hacer esperar a la respuesta.
  const cerrados = cerrarBotones(env, boton, plazo);
  turno.ctx?.waitUntil(cerrados);
  if (accion === "ok") return nota.texto;

  await contestar(`${nota.texto}\n\n${TEXTOS.vozCorregir}`, nota.texto.length <= MAX_COPIAR
    ? { reply_markup: { inline_keyboard: [[{ text: TEXTOS.botonCopiar, copy_text: { text: nota.texto } }]] } }
    // Más largo no cabe en un botón: en letra de código, se copia al tocarlo.
    : { entities: [{ type: "code", offset: 0, length: nota.texto.length }] });
  registrar({ evento: "mensaje", chat, funcion: "voz_corregir" });
  await aprenderVoz(turno, nota.texto);
  return null;
}
