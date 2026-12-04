/**
 * Disparo puntual del reporte diario (002, 2/12/2026).
 *
 * GitHub atrasa sus horarios hasta un día entero. Cloudflare sí respeta los Cron Triggers:
 * a las 6:47 a. m. de Guatemala (`47 12 * * *` en UTC, solo en [env.produccion] de
 * wrangler.toml) este manejador le pide a GitHub que corra `reporte-diario.yml` con
 * `workflow_dispatch`, tipo `auto` y destino `duenos`. Los horarios de GitHub se quedan de
 * respaldo: la idempotencia del flujo (`reporte/idempotencia.py`) evita los duplicados y,
 * sin fecha, revisa también los dos días anteriores, así que un disparo perdido no deja hueco.
 *
 * Si GitHub no contesta 204, se reintenta una vez; si tampoco, Julio recibe por Telegram
 * (TELEGRAM_CHAT_ID_ADMIN) un texto fijo. El token (GITHUB_DISPATCH_TOKEN: fine-grained, solo
 * este repositorio, Actions: write) y el cuerpo de la respuesta de GitHub nunca van al
 * registro ni al aviso: del intento solo sale el código de estado.
 *
 * `pdf.ts` (005) lanza `pdf-a-pedido.yml` con la misma lógica (`despachar`), con esperas
 * cortas: hay un dueño esperando la respuesta.
 */
import type { Env } from "./env";
import { enviarMensaje, type Plazo } from "./telegram";

/** El Cron Trigger del reporte, igual que en wrangler.toml: `scheduled` lo distingue por este texto. */
export const CRON_REPORTE = "47 12 * * *";
export const URL_DESPACHO =
  "https://api.github.com/repos/Julio-orellana/audit-bot/actions/workflows/reporte-diario.yml/dispatches";
export const URL_DESPACHO_PDF =
  "https://api.github.com/repos/Julio-orellana/audit-bot/actions/workflows/pdf-a-pedido.yml/dispatches";
export const CUERPO_DESPACHO = { ref: "main", inputs: { tipo: "auto", destino: "duenos" } } as const;
/** GitHub rechaza las peticiones sin User-Agent; este no dice nada de quién lo usa. */
export const AGENTE = "aylupita-reportes-bot";
export const INTENTOS = 2;
export const ESPERA_REINTENTO_MS = 30_000;
export const TIEMPO_DESPACHO_MS = 15_000;

export const AVISO_DESPACHO =
  "No pude pedirle a GitHub el reporte diario de esta mañana (lo intenté dos veces). " +
  "Los horarios de GitHub quedan de respaldo y el siguiente envío manda lo que falte. " +
  "Revise el token GITHUB_DISPATCH_TOKEN del Worker y la pestaña Actions del repositorio.";

/** Lo único que se registra: un evento cerrado, el número de intento y, si hubo respuesta, su código. */
type EventoDespacho =
  | "despacho_reporte" | "despacho_reporte_fallido" | "despacho_pdf" | "despacho_pdf_fallido"
  | "despacho_aviso_enviado" | "despacho_aviso_fallido";

function registrarDespacho(evento: EventoDespacho, datos: { intento?: number; http?: number; codigo_error?: string } = {}) {
  const linea: Record<string, string | number> = { evento };
  if (datos.intento !== undefined) linea.intento = datos.intento;
  if (datos.http !== undefined) linea.http = datos.http;
  if (datos.codigo_error !== undefined) linea.codigo_error = datos.codigo_error;
  const texto = JSON.stringify(linea);
  if (evento.endsWith("_fallido")) console.error(texto);
  else console.log(texto);
}

export interface OpcionesDespacho {
  /** Para las pruebas: no esperar de verdad entre intentos. */
  esperar?: (ms: number) => Promise<void>;
}

const dormir = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

/** Un intento. Devuelve el código HTTP, o `undefined` si no hubo respuesta (red o tiempo). */
async function pedirUnaVez(url: string, token: string, cuerpo: unknown, tiempoMs: number): Promise<number | undefined> {
  try {
    const respuesta = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": AGENTE,
        "content-type": "application/json",
      },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(tiempoMs),
    });
    // El cuerpo no se lee: se descarta para liberar la conexión.
    await respuesta.body?.cancel();
    return respuesta.status;
  } catch {
    // El mensaje del error no se usa: podría traer datos de la petición.
    return undefined;
  }
}

export interface Despacho {
  url: string;
  evento: "despacho_reporte" | "despacho_pdf";
  /** Se arma en cada intento: el pedido de PDF lleva la hora y su firma. */
  cuerpo: () => unknown;
  esperaMs: number;
  tiempoMs: number;
  /** Si no se sabe si GitHub aceptó el pedido, no se repite: saldría dos veces (A4b-09). El reporte diario sí: es idempotente. */
  sinRepetir?: true;
  /** Hasta cuándo se puede intentar; un intento no recibe más tiempo del que queda. */
  plazo?: Plazo;
  esperar?: (ms: number) => Promise<void>;
}

/** `incierto`: no llegó la respuesta, y GitHub pudo haber aceptado el pedido. */
export type ResultadoDespacho = "aceptado" | "rechazado" | "incierto";

/** 502 y 504 los contesta un intermediario: tampoco dicen si GitHub recibió el pedido. */
const sinRespuesta = (http: number | undefined) => http === undefined || http === 502 || http === 504;

/**
 * Le pide a GitHub que corra un flujo, hasta `INTENTOS` veces; solo un 204 es un sí. Sin token
 * configurado no se llama a GitHub.
 */
export async function despachar(env: Env, despacho: Despacho): Promise<ResultadoDespacho> {
  const { url, evento, plazo } = despacho;
  const fallido = `${evento}_fallido` as const;
  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    registrarDespacho(fallido, { codigo_error: "sin_token" });
    return "rechazado";
  }
  const queda = () => (plazo === undefined ? Infinity : plazo.vence - (plazo.reloj ?? Date.now)());
  for (let intento = 1; intento <= INTENTOS; intento++) {
    const tiempo = Math.floor(Math.min(despacho.tiempoMs, queda()));
    if (tiempo <= 0) {
      registrarDespacho(fallido, { intento, codigo_error: "sin_tiempo" });
      return "rechazado";
    }
    const http = await pedirUnaVez(url, token, await despacho.cuerpo(), tiempo);
    if (http === 204) {
      registrarDespacho(evento, { intento, http });
      return "aceptado";
    }
    registrarDespacho(fallido, http === undefined ? { intento, codigo_error: "red" } : { intento, http });
    if (despacho.sinRepetir && sinRespuesta(http)) return "incierto";
    if (intento < INTENTOS) await (despacho.esperar ?? dormir)(despacho.esperaMs);
  }
  return "rechazado";
}

/** Pide el reporte diario a GitHub. `true` si GitHub lo aceptó; si no, Julio recibe el aviso. Nunca lanza. */
export async function despacharReporte(env: Env, opciones: OpcionesDespacho = {}): Promise<boolean> {
  const aceptado = await despachar(env, {
    url: URL_DESPACHO, evento: "despacho_reporte", cuerpo: () => CUERPO_DESPACHO,
    esperaMs: ESPERA_REINTENTO_MS, tiempoMs: TIEMPO_DESPACHO_MS, ...opciones,
  }) === "aceptado";
  if (!aceptado) await avisarAJulio(env, AVISO_DESPACHO);
  return aceptado;
}

/** Le manda a Julio un texto fijo. `true` si Telegram lo aceptó. Nunca lanza. */
export async function avisarAJulio(env: Env, aviso: string, plazo?: Plazo): Promise<boolean> {
  const admin = Number(env.TELEGRAM_CHAT_ID_ADMIN);
  if (!Number.isSafeInteger(admin)) {
    registrarDespacho("despacho_aviso_fallido", { codigo_error: "config_invalida" });
    return false;
  }
  try {
    const envio = await enviarMensaje(env, admin, aviso, plazo);
    if (envio.ok) registrarDespacho("despacho_aviso_enviado");
    else registrarDespacho("despacho_aviso_fallido", envio.http === undefined ? { codigo_error: "red" } : { http: envio.http });
    return envio.ok;
  } catch {
    registrarDespacho("despacho_aviso_fallido", { codigo_error: "inesperado" });
    return false;
  }
}
