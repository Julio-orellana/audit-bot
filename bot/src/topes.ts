/**
 * Topes de 003 R4: mensajes por chat (por día y por minuto) y gasto diario en USD.
 * Todos se cuentan por día de Guatemala, así que se reinician a la medianoche de allá.
 *
 * Claves de KV (namespace ESTADO, 003 plan §6):
 *   msj:<hash chat>:<AAAA-MM-DD>          contador del día       TTL 2 días
 *   min:<hash chat>:<AAAA-MM-DD>T<HH:MM>  contador del minuto    TTL 120 s (el mínimo de KV es 60 s)
 *   gasto:<AAAA-MM-DD>:<update_id>        millonésimas de USD    TTL 3 días
 *                                         un cargo por pregunta (primero su reserva, después su costo real);
 *                                         el gasto del día es la suma de los cargos de ese día
 *
 * KV no tiene incrementos atómicos: dos mensajes simultáneos del mismo chat pueden contar
 * uno solo. Es el riesgo residual de la auditoría A2-04, aceptado para el MVP y escrito en
 * 003 plan §6; la solución con Durable Objects está en tasks.md (sprint 2).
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

function leerNumero(texto: string | undefined, porDefecto: number, entero: boolean, positivo = false): [number, boolean] {
  const limpio = texto?.trim() ?? "";
  if (limpio !== "" && /^\d+(\.\d+)?$/.test(limpio)) {
    const valor = Number(limpio);
    if (Number.isFinite(valor) && (!entero || Number.isInteger(valor)) && (!positivo || valor > 0)) return [valor, false];
  }
  return [porDefecto, true];
}

export function leerTopes(env: Env): Topes {
  const [mensajesDia, a] = leerNumero(env.LIMITE_MENSAJES_DIA, POR_DEFECTO.mensajesDia, true);
  const [mensajesMinuto, b] = leerNumero(env.LIMITE_MENSAJES_MINUTO, POR_DEFECTO.mensajesMinuto, true);
  const [presupuestoUsd, c] = leerNumero(env.PRESUPUESTO_DIARIO_USD, POR_DEFECTO.presupuestoUsd, false);
  // Un precio en 0 dejaría el gasto sin contar: no vale, y se usa el de por defecto (A2-05).
  const [precioEntradaUsdMtok, d] = leerNumero(env.PRECIO_ENTRADA_USD_MTOK, POR_DEFECTO.precioEntradaUsdMtok, false, true);
  const [precioSalidaUsdMtok, e] = leerNumero(env.PRECIO_SALIDA_USD_MTOK, POR_DEFECTO.precioSalidaUsdMtok, false, true);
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
  /** Prefijo de los cargos de un día. */
  gastoDelDia: (dia: string) => `gasto:${dia}:`,
  /** El cargo de una pregunta: `id` es su update_id. */
  cargo: (dia: string, id: string) => `gasto:${dia}:${id}`,
};

async function leerEntero(kv: KVNamespace, clave: string): Promise<number> {
  const valor = Number(await kv.get(clave));
  return Number.isSafeInteger(valor) && valor > 0 ? valor : 0;
}

export type ResultadoMensajes =
  /** `secuencia`: cuántos mensajes del chat van hoy contando este. Sirve para saber después si llegó otro (A2-08). */
  | { permitido: true; secuencia: number }
  /** `avisar` es true solo con el primer mensaje que pasa el tope: los siguientes no reciben respuesta. */
  | { permitido: false; motivo: "dia" | "minuto"; avisar: boolean };

/** Los contadores del chat tal como estaban al llegar el mensaje. */
export interface Cupo {
  claveDia: string;
  claveMinuto: string;
  enDia: number;
  enMinuto: number;
}

/** Lee los dos contadores del chat a la vez. No escribe nada. */
export async function leerCupo(env: Env, chat: string, ahora: Date): Promise<Cupo> {
  const { dia, minuto } = momentoGuatemala(ahora);
  const claveDia = claves.mensajesDia(chat, dia);
  const claveMinuto = claves.mensajesMinuto(chat, dia, minuto);
  const [enDia, enMinuto] = await Promise.all([leerEntero(env.ESTADO, claveDia), leerEntero(env.ESTADO, claveMinuto)]);
  return { claveDia, claveMinuto, enDia, enMinuto };
}

/**
 * ¿El cupo ya estaba cerrado y el aviso ya se dio? Entonces el mensaje se descarta SIN
 * ESCRIBIR NADA en KV (A2-15): ni contadores ni la marca del update. Un chat que insiste
 * después de agotar su cupo no gasta las escrituras del plan, y el estado que deja un chat
 * queda acotado por su tope del día y del minuto.
 */
export function cupoCerrado(cupo: Cupo, topes: Topes): "dia" | "minuto" | null {
  if (cupo.enDia > topes.mensajesDia) return "dia";
  if (cupo.enMinuto > topes.mensajesMinuto) return "minuto";
  return null;
}

/**
 * Cuenta el mensaje (con el cupo todavía abierto) y dice si se puede atender. Los dos
 * contadores se escriben a la vez, en una sola ida a KV después de la lectura: es lo más
 * corta que puede ser la ventana entre leer y escribir sin una operación atómica (A2-04).
 */
export async function anotarMensaje(env: Env, cupo: Cupo, topes: Topes): Promise<ResultadoMensajes> {
  await Promise.all([
    env.ESTADO.put(cupo.claveDia, String(cupo.enDia + 1), { expirationTtl: TTL_DIA_S }),
    env.ESTADO.put(cupo.claveMinuto, String(cupo.enMinuto + 1), { expirationTtl: TTL_MINUTO_S }),
  ]);
  if (cupo.enDia + 1 > topes.mensajesDia) return { permitido: false, motivo: "dia", avisar: true };
  if (cupo.enMinuto + 1 > topes.mensajesMinuto) return { permitido: false, motivo: "minuto", avisar: true };
  return { permitido: true, secuencia: cupo.enDia + 1 };
}

/** Lee, decide y cuenta un mensaje del chat: `leerCupo` → `cupoCerrado` → `anotarMensaje`. */
export async function contarMensaje(env: Env, chat: string, ahora: Date, topes = leerTopes(env)): Promise<ResultadoMensajes> {
  const cupo = await leerCupo(env, chat, ahora);
  const cerrado = cupoCerrado(cupo, topes);
  if (cerrado !== null) return { permitido: false, motivo: cerrado, avisar: false };
  return anotarMensaje(env, cupo, topes);
}

/** Cuántos mensajes del chat van hoy (el mismo número que `secuencia`). */
export async function mensajesDelDia(env: Env, chat: string, ahora: Date): Promise<number> {
  return leerEntero(env.ESTADO, claves.mensajesDia(chat, momentoGuatemala(ahora).dia));
}

// ------------------------------------------------------------------ gasto del día (A2-04 y A2-05)

/** Lo reservado para una pregunta: el cargo `gasto:<día>:<id>` y su tamaño, en millonésimas de USD. */
export interface Reserva {
  id: string;
  micro: number;
}

interface MetaCargo {
  micro?: unknown;
}

/**
 * Entrada que se le cuenta a cada petición al reservar. Es una cota de trabajo (las
 * instrucciones y las herramientas ocupan unos 15 000 bytes): dentro de la pregunta,
 * `conversar` comprueba la cota real de cada petición contra lo reservado.
 */
export const ENTRADA_RESERVADA_TOKENS = 30_000;

/** Lo más que se reserva para una pregunta: todas sus peticiones, a entrada reservada y salida máxima. */
export function cotaDePregunta(topes: Topes, limites: { rondas: number; maxTokensSalida: number }): number {
  const porPeticion = ENTRADA_RESERVADA_TOKENS * topes.precioEntradaUsdMtok + limites.maxTokensSalida * topes.precioSalidaUsdMtok;
  return Math.ceil((limites.rondas + 1) * porPeticion);
}

/** Suma de los cargos del día (los liquidados y las reservas todavía abiertas), en millonésimas de USD. */
export async function gastoDelDiaMicro(env: Env, ahora: Date): Promise<number> {
  const prefix = claves.gastoDelDia(momentoGuatemala(ahora).dia);
  let total = 0;
  let cursor: string | undefined;
  do {
    const pagina = await env.ESTADO.list<MetaCargo>({ prefix, ...(cursor ? { cursor } : {}) });
    for (const clave of pagina.keys) {
      const micro = clave.metadata?.micro;
      if (typeof micro === "number" && Number.isSafeInteger(micro) && micro > 0) total += micro;
    }
    cursor = pagina.list_complete ? undefined : pagina.cursor;
  } while (cursor);
  return total;
}

/** Gasto acumulado del día de Guatemala, en USD. */
export async function gastoDelDia(env: Env, ahora: Date): Promise<number> {
  return (await gastoDelDiaMicro(env, ahora)) / MICRO;
}

/** False cuando el gasto del día ya llegó al presupuesto. */
export async function hayPresupuesto(env: Env, ahora: Date, topes = leerTopes(env)): Promise<boolean> {
  return (await gastoDelDiaMicro(env, ahora)) < Math.round(topes.presupuestoUsd * MICRO);
}

/** Costo en USD de una llamada al modelo, con los tokens que informa el proveedor. */
export function costoUsd(tokensEntrada: number, tokensSalida: number, topes: Topes): number {
  const entrada = Math.max(0, tokensEntrada) * topes.precioEntradaUsdMtok;
  const salida = Math.max(0, tokensSalida) * topes.precioSalidaUsdMtok;
  return (entrada + salida) / MICRO;
}

async function escribirCargo(env: Env, ahora: Date, id: string, micro: number): Promise<void> {
  // El importe va en los metadatos: `list` los devuelve y el total sale sin leer clave por clave.
  await env.ESTADO.put(claves.cargo(momentoGuatemala(ahora).dia, id), String(micro), {
    expirationTtl: TTL_GASTO_S, metadata: { micro } satisfies MetaCargo,
  });
}

/**
 * Reserva el gasto de una pregunta ANTES de llamar al modelo (A2-05): lo que queda del
 * presupuesto, hasta `cotaMicro`. Devuelve lo reservado; 0 si ya no queda presupuesto (y
 * entonces no se escribe nada ni se llama al modelo).
 *
 * Cada pregunta tiene su propio cargo, `gasto:<día>:<id>`, y el gasto del día es la suma de
 * todos: dos preguntas simultáneas nunca se pisan el cargo una a la otra, y repetir la
 * escritura de un mismo `id` no lo cuenta dos veces. Lo que KV no da es exclusión: dos
 * preguntas que reservan a la vez pueden no verse entre sí (riesgo residual de A2-04).
 */
export async function reservarGasto(env: Env, ahora: Date, topes: Topes, id: string, cotaMicro: number): Promise<number> {
  const saldo = Math.round(topes.presupuestoUsd * MICRO) - (await gastoDelDiaMicro(env, ahora));
  const micro = Math.min(saldo, Math.ceil(cotaMicro));
  if (!(micro > 0)) return 0;
  await escribirCargo(env, ahora, id, micro);
  return micro;
}

/**
 * Cambia la reserva de una pregunta por lo que de verdad costó. Si esta escritura falla, la
 * reserva (que es mayor) se queda como cargo: el gasto registrado nunca queda por debajo.
 */
export async function liquidarGasto(env: Env, ahora: Date, id: string, usd: number): Promise<void> {
  const micro = Math.ceil(Math.max(0, usd) * MICRO);
  if (micro === 0) await env.ESTADO.delete(claves.cargo(momentoGuatemala(ahora).dia, id));
  else await escribirCargo(env, ahora, id, micro);
}

/** Anota un cargo suelto, con un id propio. Se guarda en millonésimas de USD (entero), sin errores de coma flotante. */
export async function sumarGasto(env: Env, ahora: Date, usd: number): Promise<void> {
  const micro = Math.ceil(Math.max(0, usd) * MICRO);
  if (micro === 0) return;
  await escribirCargo(env, ahora, crypto.randomUUID(), micro);
}
