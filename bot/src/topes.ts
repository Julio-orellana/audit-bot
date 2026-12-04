/**
 * Topes de 003 R4: mensajes por chat (por día y por minuto) y gasto diario en USD.
 * Todos se cuentan por día de Guatemala, así que se reinician a la medianoche de allá.
 *
 * Los contadores de cada chat y los cargos del día viven en Durable Objects (`estado.ts`):
 * leer, decidir y escribir es una sola operación, así que dos mensajes simultáneos no pasan
 * por la misma plaza ni reservan el mismo saldo (A2-04).
 */
import type { Env } from "./env";
import { aTiempo, conVencimiento, estadoDelChat, estadoGlobal, type Admision } from "./estado";
import type { Plazo } from "./telegram";

export const POR_DEFECTO = {
  mensajesDia: 40,
  mensajesMinuto: 6,
  presupuestoUsd: 0.5,
  precioEntradaUsdMtok: 0.1,
  precioSalidaUsdMtok: 0.5,
  precioAudioUsdMin: 0.0045,
} as const;

/** Largo máximo de una pregunta que se le pasa al modelo, en caracteres. */
export const MAX_PREGUNTA = 1000;

const MICRO = 1_000_000;

/**
 * Precios de los modelos que conoce el bot, en USD por millón de tokens (A2-05). Para usar
 * otro modelo se agrega aquí y en wrangler.toml.
 */
export const PRECIOS: Readonly<Record<string, { entrada: number; salida: number }>> = {
  "gpt-6-luna": { entrada: 0.1, salida: 0.5 },
  "gpt-6.1-terra": { entrada: 1, salida: 5 },
  "gpt-6.2-sol": { entrada: 2, salida: 10 },
  // Hasta 100 000 tokens de entrada por petición; las del bot no llegan a la mitad.
  "claude-haiku-5-5": { entrada: 0.1, salida: 0.5 },
};

export interface Topes {
  mensajesDia: number;
  mensajesMinuto: number;
  presupuestoUsd: number;
  precioEntradaUsdMtok: number;
  precioSalidaUsdMtok: number;
  /** Lo que cuesta transcribir un minuto de una nota de voz (007 R2). */
  precioAudioUsdMin: number;
  /** Alguna variable no se pudo leer y se usó su valor por defecto. */
  configInvalida: boolean;
  /** Los precios configurados no son los de `MODELO_ID`: se cuenta con el más alto conocido. */
  precioDudoso: boolean;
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
  const [entrada, d] = leerNumero(env.PRECIO_ENTRADA_USD_MTOK, POR_DEFECTO.precioEntradaUsdMtok, false, true);
  const [salida, e] = leerNumero(env.PRECIO_SALIDA_USD_MTOK, POR_DEFECTO.precioSalidaUsdMtok, false, true);
  const [precioAudioUsdMin, f] = leerNumero(env.PRECIO_AUDIO_USD_MIN, POR_DEFECTO.precioAudioUsdMin, false, true);
  const modelo = env.MODELO_ID?.trim() ?? "";
  const suyo = Object.hasOwn(PRECIOS, modelo) ? PRECIOS[modelo]! : null;
  const precioDudoso = suyo === null || suyo.entrada !== entrada || suyo.salida !== salida;
  // «El más alto conocido» incluye el configurado: un modelo nuevo puede costar más que los de la tabla.
  const masAlto = (campo: "entrada" | "salida", configurado: number) =>
    Math.max(configurado, ...Object.values(PRECIOS).map((p) => p[campo]));
  return {
    mensajesDia, mensajesMinuto, presupuestoUsd,
    precioEntradaUsdMtok: precioDudoso ? masAlto("entrada", entrada) : entrada,
    precioSalidaUsdMtok: precioDudoso ? masAlto("salida", salida) : salida,
    precioAudioUsdMin,
    configInvalida: a || b || c || d || e || f,
    precioDudoso,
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

/**
 * Admite un mensaje del chat una sola vez y lo cuenta, en una operación (`EstadoChat.admitir`):
 * dos entregas del mismo update, o dos mensajes por la última plaza, no pasan los dos.
 */
export function admitirMensaje(env: Env, chat: string, updateId: number, ahora: Date, topes: Topes, plazo?: Plazo): Promise<Admision> {
  return conVencimiento<Admision>((vence) => estadoDelChat(env, chat).admitir({
    updateId, en: ahora.getTime(), ...momentoGuatemala(ahora), maxDia: topes.mensajesDia, maxMinuto: topes.mensajesMinuto,
  }, vence), plazo);
}

// ------------------------------------------------------------------ gasto del día (A2-04 y A2-05)

/** Lo reservado para una pregunta: el id de su cargo y su tamaño, en millonésimas de USD. */
export interface Reserva {
  id: string;
  micro: number;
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
  return estadoGlobal(env).gasto(momentoGuatemala(ahora).dia);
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

/**
 * Reserva el gasto de una pregunta ANTES de llamar al modelo (A2-05): lo que queda del
 * presupuesto, hasta `cotaMicro`. Devuelve lo reservado; 0 si ya no queda presupuesto (y
 * entonces no se escribe nada ni se llama al modelo).
 *
 * Sumar los cargos y anotar la reserva es una sola operación: dos preguntas simultáneas no
 * reservan el mismo saldo. Cada pregunta tiene su cargo (`id`), y repetirlo no lo cuenta dos veces.
 *
 * La reserva lleva su vencimiento y se confirma al recibirla (A5-08). Si la espera se acaba
 * antes, el objeto no la anota; y si la anotó pero su respuesta se perdió, nadie la confirma y
 * deja de contar sola (`EstadoGlobal.reservar`). Si es la confirmación la que no llega, la
 * pregunta sigue: al liquidarla queda anotado lo que costó.
 */
export async function reservarGasto(
  env: Env, ahora: Date, topes: Topes, id: string, cotaMicro: number, plazo?: Plazo,
): Promise<number> {
  const presupuesto = Math.round(topes.presupuestoUsd * MICRO);
  const { dia } = momentoGuatemala(ahora);
  const global = estadoGlobal(env);
  const micro = await conVencimiento<number>((vence) => global.reservar(dia, id, Math.ceil(cotaMicro), presupuesto, vence), plazo);
  if (micro > 0) await aTiempo<boolean>(global.confirmar(dia, id), plazo).catch(() => false);
  return micro;
}

/**
 * Cambia la reserva de una pregunta por lo que de verdad costó. Si esta escritura falla, la
 * reserva (que es mayor) se queda como cargo: el gasto registrado nunca queda por debajo.
 */
export function liquidarGasto(env: Env, ahora: Date, id: string, usd: number, plazo?: Plazo): Promise<void> {
  return fijarCargo(env, ahora, id, Math.ceil(Math.max(0, usd) * MICRO), plazo);
}

/** Deja el cargo `id` en `micro` millonésimas de USD; con 0, lo borra. */
export async function fijarCargo(env: Env, ahora: Date, id: string, micro: number, plazo?: Plazo): Promise<void> {
  await aTiempo<void>(estadoGlobal(env).cargar(momentoGuatemala(ahora).dia, id, Math.max(0, Math.ceil(micro))), plazo);
}

/** Anota un cargo suelto, con un id propio. */
export async function sumarGasto(env: Env, ahora: Date, usd: number): Promise<void> {
  await liquidarGasto(env, ahora, crypto.randomUUID(), usd);
}
