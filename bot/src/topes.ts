/**
 * Topes de 003 R4: mensajes por chat (por día y por minuto) y gasto diario en USD.
 * Todos se cuentan por día de Guatemala, así que se reinician a la medianoche de allá.
 *
 * Claves de KV (namespace ESTADO, 003 plan §6):
 *   msj:<hash chat>:<AAAA-MM-DD>          contador del día       TTL 2 días
 *   min:<hash chat>:<AAAA-MM-DD>T<HH:MM>  contador del minuto    TTL 120 s (el mínimo de KV es 60 s)
 *   gasto:<AAAA-MM-DD>                    millonésimas de USD    TTL 3 días
 *
 * KV no tiene incrementos atómicos: dos mensajes simultáneos pueden contar uno solo.
 * A esta escala, en el peor caso el tope se pasa por un mensaje (003 plan §6).
 */
import type { Env } from "./env";

export const POR_DEFECTO = {
  mensajesDia: 40,
  mensajesMinuto: 6,
  presupuestoUsd: 0.5,
  precioEntradaUsdMtok: 0.1,
  precioSalidaUsdMtok: 0.5,
} as const;

const TTL_DIA_S = 2 * 86_400;
const TTL_MINUTO_S = 120;
const TTL_GASTO_S = 3 * 86_400;
const MICRO = 1_000_000;

export interface Topes {
  mensajesDia: number;
  mensajesMinuto: number;
  presupuestoUsd: number;
  precioEntradaUsdMtok: number;
  precioSalidaUsdMtok: number;
  /** Alguna variable no se pudo leer y se usó su valor por defecto. */
  configInvalida: boolean;
}

function leerNumero(texto: string | undefined, porDefecto: number, entero: boolean): [number, boolean] {
  const limpio = texto?.trim() ?? "";
  if (limpio !== "" && /^\d+(\.\d+)?$/.test(limpio)) {
    const valor = Number(limpio);
    if (Number.isFinite(valor) && (!entero || Number.isInteger(valor))) return [valor, false];
  }
  return [porDefecto, true];
}

export function leerTopes(env: Env): Topes {
  const [mensajesDia, a] = leerNumero(env.LIMITE_MENSAJES_DIA, POR_DEFECTO.mensajesDia, true);
  const [mensajesMinuto, b] = leerNumero(env.LIMITE_MENSAJES_MINUTO, POR_DEFECTO.mensajesMinuto, true);
  const [presupuestoUsd, c] = leerNumero(env.PRESUPUESTO_DIARIO_USD, POR_DEFECTO.presupuestoUsd, false);
  const [precioEntradaUsdMtok, d] = leerNumero(env.PRECIO_ENTRADA_USD_MTOK, POR_DEFECTO.precioEntradaUsdMtok, false);
  const [precioSalidaUsdMtok, e] = leerNumero(env.PRECIO_SALIDA_USD_MTOK, POR_DEFECTO.precioSalidaUsdMtok, false);
  return {
    mensajesDia, mensajesMinuto, presupuestoUsd, precioEntradaUsdMtok, precioSalidaUsdMtok,
    configInvalida: a || b || c || d || e,
  };
}

const relojGuatemala = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Guatemala", calendar: "gregory", numberingSystem: "latn",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** Día (`AAAA-MM-DD`) y minuto (`HH:MM`) en Guatemala. */
export function momentoGuatemala(ahora: Date): { dia: string; minuto: string } {
  const p: Record<string, string> = {};
  for (const { type, value } of relojGuatemala.formatToParts(ahora)) p[type] = value;
  return { dia: `${p.year}-${p.month}-${p.day}`, minuto: `${p.hour}:${p.minute}` };
}

export const claves = {
  mensajesDia: (chat: string, dia: string) => `msj:${chat}:${dia}`,
  mensajesMinuto: (chat: string, dia: string, minuto: string) => `min:${chat}:${dia}T${minuto}`,
  gasto: (dia: string) => `gasto:${dia}`,
};

async function leerEntero(kv: KVNamespace, clave: string): Promise<number> {
  const valor = Number(await kv.get(clave));
  return Number.isSafeInteger(valor) && valor > 0 ? valor : 0;
}

export type ResultadoMensajes =
  | { permitido: true }
  /** `avisar` es true solo con el primer mensaje que pasa el tope: los siguientes no reciben respuesta. */
  | { permitido: false; motivo: "dia" | "minuto"; avisar: boolean };

/**
 * Cuenta un mensaje del chat y dice si se puede atender.
 * Pasado el tope del día ya no se escribe en KV, para que un chat insistente
 * no gaste las escrituras diarias del plan gratuito.
 */
export async function contarMensaje(env: Env, chat: string, ahora: Date, topes = leerTopes(env)): Promise<ResultadoMensajes> {
  const { dia, minuto } = momentoGuatemala(ahora);
  const claveDia = claves.mensajesDia(chat, dia);
  const claveMinuto = claves.mensajesMinuto(chat, dia, minuto);
  const [enDia, enMinuto] = await Promise.all([leerEntero(env.ESTADO, claveDia), leerEntero(env.ESTADO, claveMinuto)]);

  if (enDia > topes.mensajesDia) return { permitido: false, motivo: "dia", avisar: false };
  await env.ESTADO.put(claveDia, String(enDia + 1), { expirationTtl: TTL_DIA_S });
  if (enDia + 1 > topes.mensajesDia) return { permitido: false, motivo: "dia", avisar: true };

  if (enMinuto > topes.mensajesMinuto) return { permitido: false, motivo: "minuto", avisar: false };
  await env.ESTADO.put(claveMinuto, String(enMinuto + 1), { expirationTtl: TTL_MINUTO_S });
  if (enMinuto + 1 > topes.mensajesMinuto) return { permitido: false, motivo: "minuto", avisar: true };

  return { permitido: true };
}

/** Gasto acumulado del día de Guatemala, en USD. */
export async function gastoDelDia(env: Env, ahora: Date): Promise<number> {
  return (await leerEntero(env.ESTADO, claves.gasto(momentoGuatemala(ahora).dia))) / MICRO;
}

/** False cuando el gasto del día ya llegó al presupuesto: entonces no se llama al modelo. */
export async function hayPresupuesto(env: Env, ahora: Date, topes = leerTopes(env)): Promise<boolean> {
  const gastado = await leerEntero(env.ESTADO, claves.gasto(momentoGuatemala(ahora).dia));
  return gastado < Math.round(topes.presupuestoUsd * MICRO);
}

/** Costo en USD de una llamada al modelo, con los tokens que informa el proveedor. */
export function costoUsd(tokensEntrada: number, tokensSalida: number, topes: Topes): number {
  const entrada = Math.max(0, tokensEntrada) * topes.precioEntradaUsdMtok;
  const salida = Math.max(0, tokensSalida) * topes.precioSalidaUsdMtok;
  return (entrada + salida) / MICRO;
}

/**
 * Suma un costo al gasto del día. Se guarda en millonésimas de USD (entero) para
 * no acumular errores de coma flotante. Hasta que exista el modelo (003-T9) nadie
 * la llama y el gasto queda en 0.
 */
export async function sumarGasto(env: Env, ahora: Date, usd: number): Promise<void> {
  const micro = Math.ceil(Math.max(0, usd) * MICRO);
  if (micro === 0) return;
  const clave = claves.gasto(momentoGuatemala(ahora).dia);
  const actual = await leerEntero(env.ESTADO, clave);
  await env.ESTADO.put(clave, String(actual + micro), { expirationTtl: TTL_GASTO_S });
}
