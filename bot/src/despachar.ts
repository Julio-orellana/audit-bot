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
 */
import type { Env } from "./env";
import { enviarMensaje } from "./telegram";

/** El Cron Trigger del reporte, igual que en wrangler.toml: `scheduled` lo distingue por este texto. */
export const CRON_REPORTE = "47 12 * * *";
export const URL_DESPACHO =
  "https://api.github.com/repos/Julio-orellana/audit-bot/actions/workflows/reporte-diario.yml/dispatches";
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
type EventoDespacho = "despacho_reporte" | "despacho_reporte_fallido" | "despacho_aviso_enviado" | "despacho_aviso_fallido";

function registrarDespacho(evento: EventoDespacho, datos: { intento?: number; http?: number; codigo_error?: string } = {}) {
  const linea: Record<string, string | number> = { evento };
  if (datos.intento !== undefined) linea.intento = datos.intento;
  if (datos.http !== undefined) linea.http = datos.http;
  if (datos.codigo_error !== undefined) linea.codigo_error = datos.codigo_error;
  const texto = JSON.stringify(linea);
  if (evento === "despacho_reporte") console.log(texto);
  else console.error(texto);
}

export interface OpcionesDespacho {
  /** Para las pruebas: no esperar de verdad entre intentos. */
  esperar?: (ms: number) => Promise<void>;
}

const dormir = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

/** Un intento. Devuelve el código HTTP, o `undefined` si no hubo respuesta (red o tiempo). */
async function pedirUnaVez(token: string): Promise<number | undefined> {
  try {
    const respuesta = await fetch(URL_DESPACHO, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": AGENTE,
        "content-type": "application/json",
      },
      body: JSON.stringify(CUERPO_DESPACHO),
      signal: AbortSignal.timeout(TIEMPO_DESPACHO_MS),
    });
    // El cuerpo no se lee: se descarta para liberar la conexión.
    await respuesta.body?.cancel();
    return respuesta.status;
  } catch {
    // El mensaje del error no se usa: podría traer datos de la petición.
    return undefined;
  }
}

/**
 * Pide el reporte a GitHub. `true` si GitHub lo aceptó (204). Nunca lanza.
 * Sin token configurado no se llama a GitHub y Julio recibe el aviso.
 */
export async function despacharReporte(env: Env, opciones: OpcionesDespacho = {}): Promise<boolean> {
  const esperar = opciones.esperar ?? dormir;
  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  if (token) {
    for (let intento = 1; intento <= INTENTOS; intento++) {
      const http = await pedirUnaVez(token);
      if (http === 204) {
        registrarDespacho("despacho_reporte", { intento, http });
        return true;
      }
      registrarDespacho("despacho_reporte_fallido", http === undefined ? { intento, codigo_error: "red" } : { intento, http });
      if (intento < INTENTOS) await esperar(ESPERA_REINTENTO_MS);
    }
  } else {
    registrarDespacho("despacho_reporte_fallido", { codigo_error: "sin_token" });
  }
  await avisarAJulio(env);
  return false;
}

async function avisarAJulio(env: Env): Promise<void> {
  const admin = Number(env.TELEGRAM_CHAT_ID_ADMIN);
  if (!Number.isSafeInteger(admin)) {
    registrarDespacho("despacho_aviso_fallido", { codigo_error: "config_invalida" });
    return;
  }
  try {
    const envio = await enviarMensaje(env, admin, AVISO_DESPACHO);
    if (envio.ok) registrarDespacho("despacho_aviso_enviado");
    else registrarDespacho("despacho_aviso_fallido", envio.http === undefined ? { codigo_error: "red" } : { http: envio.http });
  } catch {
    registrarDespacho("despacho_aviso_fallido", { codigo_error: "inesperado" });
  }
}
