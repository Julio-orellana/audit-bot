/**
 * El bucle de una pregunta (003-T9, plan §2 paso 7): modelo → herramientas → modelo…
 *
 * - Hasta 3 rondas de herramientas; en cada ronda el modelo puede pedir varias a la
 *   vez y se ejecutan en paralelo. Agotadas las 3, la petición siguiente va con las
 *   herramientas cerradas y el modelo tiene que redactar con lo que ya tiene.
 * - 15 s por petición al modelo y 25 s para todo, contados desde que llegó el mensaje
 *   (`vence`). Cloudflare corta `waitUntil` a los 30 s: los 5 de diferencia son para
 *   enviar la respuesta.
 * - Con `presupuesto` (A2-05), ninguna petición sale si lo reservado para la pregunta no
 *   alcanza para su entrada, y su tope de salida se baja a lo que queda. Una petición que
 *   falla sin que el proveedor diga cuánto cobró cuenta por su cota, no por cero.
 * - Nunca lanza: una falla sale en `error`, con los tokens ya gastados en `uso` y, en
 *   `ejecuciones`, las herramientas que sí alcanzaron a responder: con ellas quien llama
 *   puede armar una respuesta aunque el modelo no haya terminado (spec R3).
 * - `iniciales`: llamadas que decide el servidor (la opción que eligió el dueño en una
 *   aclaración). Se ejecutan antes de la primera petición y el modelo solo redacta.
 * - `previas`: búsquedas que el servidor YA hizo con las pistas del diccionario (ronda 0).
 *   Sus resultados van en el mensaje; aquí solo se suman a `ejecuciones`, para que cuenten
 *   como resultados de herramienta (guarda de cifras, aclaraciones). No gastan rondas: el
 *   modelo sigue con sus 3.
 */
import type { Definicion } from "../herramientas/comun.ts";
import {
  cotaTokensEntrada, ErrorModelo, SIN_USO,
  type Adaptador, type CodigoModelo, type Mensaje, type ResultadoLlamada, type Solicitud, type Uso,
} from "./tipos.ts";

export interface Limites {
  /** Rondas de herramientas por pregunta. */
  rondas: number;
  /** Tiempo límite de cada petición al modelo. */
  porLlamadaMs: number;
  /** Presupuesto de todo el proceso; lo usa quien calcula `vence`. */
  totalMs: number;
  /** Tope de tokens de salida de cada petición (spec R2). Incluye el razonamiento del modelo. */
  maxTokensSalida: number;
  /** Llamadas que se ejecutan en una ronda; las demás reciben un error sin ejecutarse. */
  llamadasPorRonda: number;
}

export const LIMITES: Limites = Object.freeze({
  rondas: 3,
  porLlamadaMs: 15_000,
  totalMs: 25_000,
  maxTokensSalida: 4096,
  llamadasPorRonda: 8,
});

/** Lo que devuelve una herramienta: un objeto de datos o `{ error: { codigo, … } }`. */
export type Resultado = Record<string, unknown>;

export interface Ejecucion {
  /** 1, 2 o 3; 0 si la hizo el servidor antes de llamar al modelo (búsqueda previa). */
  ronda: number;
  nombre: string;
  argumentos: unknown;
  resultado: Resultado;
  duracionMs: number;
}

/**
 * `tiempo_total`: se acabó el presupuesto de 25 s. `herramienta`: una herramienta falló sin
 * remedio. `presupuesto`: lo reservado para la pregunta no alcanza para otra petición (A2-05).
 */
export type CodigoConversacion = CodigoModelo | "tiempo_total" | "herramienta" | "presupuesto";

/**
 * Lo que la pregunta puede gastar (A2-05), en millonésimas de USD: tokens × precio por
 * millón de tokens da directamente millonésimas.
 */
export interface Presupuesto {
  /** Lo reservado para toda la pregunta al admitirla. */
  reservaMicro: number;
  precioEntradaUsdMtok: number;
  precioSalidaUsdMtok: number;
}

/** Con menos tokens de salida que estos no vale la pena pedir: la respuesta saldría cortada. */
export const MIN_TOKENS_SALIDA = 512;

export interface Conversacion {
  /** La respuesta redactada por el modelo; vacía si hubo `error` o si no escribió nada. */
  texto: string;
  ejecuciones: Ejecucion[];
  /** Rondas de herramientas que se ejecutaron. */
  rondas: number;
  /** Peticiones hechas al proveedor (incluida la que falló). */
  peticiones: number;
  uso: Uso;
  /** Lo que tardó cada petición al proveedor, en orden (también la que falló). */
  peticionesMs: number[];
  error?: CodigoConversacion;
  /** Código HTTP del proveedor, con `modelo_http`. */
  http?: number;
  /** Código de la herramienta que cortó la conversación, con `herramienta`. */
  errorHerramienta?: string;
}

/** Llamadas que decide el servidor, no el modelo. */
export interface Iniciales {
  llamadas: readonly { nombre: string; argumentos: unknown }[];
  /** El mensaje de usuario que recibe el modelo, con los resultados ya dentro. */
  mensaje(ejecuciones: readonly Ejecucion[]): string;
}

export interface EntradaConversacion {
  adaptador: Adaptador;
  instrucciones: string;
  /** El mensaje de usuario completo: contexto del servidor más la pregunta del dueño. Con `iniciales` no se usa. */
  mensaje: string;
  /**
   * Si viene, el servidor ejecuta estas llamadas como ronda 1 y el modelo recibe sus
   * resultados en el mensaje de `iniciales.mensaje`. Las herramientas quedan cerradas:
   * el modelo solo redacta.
   */
  iniciales?: Iniciales;
  /** Lo que el servidor ya ejecutó antes de la primera petición (ronda 0); su resultado ya va en `mensaje`. */
  previas?: readonly Ejecucion[];
  /**
   * Después de cada ronda: si el servidor puede redactar la respuesta con lo ejecutado, su
   * texto. La conversación termina ahí, sin otra petición al modelo. `null`: sigue el modelo.
   */
  redactar?(ejecuciones: readonly Ejecucion[]): string | null;
  herramientas: readonly Definicion[];
  /** Ejecuta una herramienta. No debe lanzar (como `ejecutarHerramienta`). */
  ejecutar(nombre: string, argumentos: unknown): Promise<Resultado>;
  /** Instante (ms, como `reloj()`) en que se acaba el presupuesto total. */
  vence: number;
  limites?: Partial<Limites>;
  /** Códigos de error de herramienta que no tiene sentido mostrarle al modelo (la base no responde). */
  fatales?: ReadonlySet<string>;
  /**
   * Si viene, antes de CADA petición se comprueba que lo reservado alcance para su entrada
   * (por su cota) y se baja el tope de salida a lo que queda. Si no alcanza, la conversación
   * termina con `presupuesto` sin hacer la petición.
   */
  presupuesto?: Presupuesto;
  reloj?: () => number;
}

export function codigoDeError(resultado: Resultado): string | undefined {
  const error = resultado.error;
  if (typeof error !== "object" || error === null) return undefined;
  const codigo = (error as { codigo?: unknown }).codigo;
  return typeof codigo === "string" ? codigo : "error_interno";
}

const DEMASIADAS: Resultado = Object.freeze({ error: Object.freeze({ codigo: "demasiadas_llamadas" }) });
const INTERNO: Resultado = Object.freeze({ error: Object.freeze({ codigo: "error_interno" }) });

function sumar(a: Uso, b: Uso): Uso {
  return { entrada: a.entrada + b.entrada, salida: a.salida + b.salida };
}

/** Espera `promesa` como mucho `ms`; devuelve `null` si no llegó a tiempo. */
async function conLimite<T>(promesa: Promise<T>, ms: number): Promise<T | null> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<null>((resolver) => {
    temporizador = setTimeout(() => resolver(null), ms);
  });
  try {
    return await Promise.race([promesa, limite]);
  } finally {
    clearTimeout(temporizador);
  }
}

export async function conversar(entrada: EntradaConversacion): Promise<Conversacion> {
  const limites = { ...LIMITES, ...entrada.limites };
  const reloj = entrada.reloj ?? Date.now;
  const fatales = entrada.fatales ?? new Set<string>();
  const conversacion: Conversacion = {
    texto: "", ejecuciones: [...(entrada.previas ?? [])], rondas: 0, peticiones: 0, uso: SIN_USO, peticionesMs: [],
  };
  const fallar = (error: CodigoConversacion, extra: Partial<Conversacion> = {}): Conversacion =>
    Object.assign(conversacion, { texto: "", error }, extra);

  /**
   * Una ronda de herramientas, en paralelo. Devuelve las ejecuciones en el orden de las
   * llamadas, o la conversación ya fallada si se acabó el tiempo o una herramienta falló
   * sin remedio. Lo que alcanzó a responder queda siempre en `conversacion.ejecuciones`.
   */
  const ejecutarRonda = async (llamadas: readonly { nombre: string; argumentos: unknown }[]): Promise<Ejecucion[] | Conversacion> => {
    conversacion.rondas++;
    const ronda = conversacion.rondas;
    const terminadas: Ejecucion[] = [];
    const ejecutarUna = async (llamada: { nombre: string; argumentos: unknown }, indice: number): Promise<Ejecucion> => {
      const inicio = reloj();
      let resultado: Resultado;
      if (indice >= limites.llamadasPorRonda) resultado = DEMASIADAS;
      else {
        try {
          resultado = await entrada.ejecutar(llamada.nombre, llamada.argumentos);
        } catch {
          resultado = INTERNO;
        }
      }
      const ejecucion = { ronda, nombre: llamada.nombre, argumentos: llamada.argumentos, resultado, duracionMs: reloj() - inicio };
      terminadas.push(ejecucion);
      return ejecucion;
    };
    const disponible = entrada.vence - reloj();
    const ejecuciones = disponible > 0 ? await conLimite(Promise.all(llamadas.map(ejecutarUna)), disponible) : null;
    if (ejecuciones === null) {
      // Se acabó el tiempo a media ronda: se conserva lo que sí respondió.
      conversacion.ejecuciones.push(...terminadas);
      return fallar("tiempo_total");
    }
    conversacion.ejecuciones.push(...ejecuciones);
    const fatal = ejecuciones.map((e) => codigoDeError(e.resultado)).find((c) => c !== undefined && fatales.has(c));
    return fatal === undefined ? ejecuciones : fallar("herramienta", { errorHerramienta: fatal });
  };

  /** ¿Puede contestar ya el servidor, con lo ejecutado hasta aquí? */
  const redactada = (): boolean => {
    const texto = entrada.redactar?.(conversacion.ejecuciones) ?? null;
    if (texto !== null) conversacion.texto = texto;
    return texto !== null;
  };

  let mensaje = entrada.mensaje;
  if (entrada.iniciales) {
    const ejecuciones = await ejecutarRonda(entrada.iniciales.llamadas);
    if (!Array.isArray(ejecuciones)) return ejecuciones;
    if (redactada()) return conversacion;
    mensaje = entrada.iniciales.mensaje(ejecuciones);
  }
  const mensajes: Mensaje[] = [{ rol: "usuario", texto: mensaje }];

  for (;;) {
    // ---- una petición al modelo
    const restante = entrada.vence - reloj();
    if (restante <= 0) return fallar("tiempo_total");
    const porPresupuesto = restante < limites.porLlamadaMs;
    const control = new AbortController();
    const temporizador = setTimeout(() => control.abort(), Math.min(limites.porLlamadaMs, restante));
    const permitirHerramientas = !entrada.iniciales && conversacion.rondas < limites.rondas;
    const solicitud: Solicitud = {
      instrucciones: entrada.instrucciones,
      mensajes,
      herramientas: entrada.herramientas,
      permitirHerramientas,
      paralelas: true,
      maxTokensSalida: limites.maxTokensSalida,
    };
    // Lo más que puede costar esta petición: la cota de su entrada y su tope de salida.
    const cotaEntrada = cotaTokensEntrada(solicitud);
    if (entrada.presupuesto) {
      const { reservaMicro, precioEntradaUsdMtok, precioSalidaUsdMtok } = entrada.presupuesto;
      const gastado = conversacion.uso.entrada * precioEntradaUsdMtok + conversacion.uso.salida * precioSalidaUsdMtok;
      const paraSalida = Math.floor((reservaMicro - gastado - cotaEntrada * precioEntradaUsdMtok) / precioSalidaUsdMtok);
      if (!(paraSalida >= Math.min(MIN_TOKENS_SALIDA, limites.maxTokensSalida))) {
        clearTimeout(temporizador);
        return fallar("presupuesto");
      }
      solicitud.maxTokensSalida = Math.min(limites.maxTokensSalida, paraSalida);
    }
    /** Si el proveedor no llega a decir cuánto cobró, se cuenta esto: nunca cero (A2-05). */
    const cota: Uso = { entrada: cotaEntrada, salida: solicitud.maxTokensSalida };
    let turno;
    conversacion.peticiones++;
    const pedida = reloj();
    try {
      turno = await entrada.adaptador.pedir(solicitud, control.signal);
    } catch (error) {
      if (!(error instanceof ErrorModelo)) {
        conversacion.uso = sumar(conversacion.uso, cota);
        return fallar("modelo_respuesta");
      }
      conversacion.uso = sumar(conversacion.uso, error.usoConocido ? error.uso : cota);
      // Si la petición se cortó porque ya no quedaban 15 s, lo que se acabó es el presupuesto.
      if (error.codigo === "modelo_tiempo" && porPresupuesto) return fallar("tiempo_total");
      return fallar(error.codigo, error.http === undefined ? {} : { http: error.http });
    } finally {
      clearTimeout(temporizador);
      conversacion.peticionesMs.push(reloj() - pedida);
    }
    conversacion.uso = sumar(conversacion.uso, turno.uso);

    if (turno.llamadas.length === 0) {
      conversacion.texto = turno.texto;
      return conversacion;
    }
    // Con las herramientas cerradas no debería pedir ninguna. Si escribió algo, sirve.
    if (!permitirHerramientas) {
      if (!turno.texto) return fallar("modelo_rondas");
      conversacion.texto = turno.texto;
      return conversacion;
    }

    // ---- una ronda de herramientas, en paralelo
    const ejecuciones = await ejecutarRonda(turno.llamadas);
    if (!Array.isArray(ejecuciones)) return ejecuciones;
    if (redactada()) return conversacion;

    const resultados: ResultadoLlamada[] = ejecuciones.map((e, i) => ({
      id: turno.llamadas[i]!.id,
      nombre: e.nombre,
      contenido: JSON.stringify(e.resultado),
      esError: codigoDeError(e.resultado) !== undefined,
    }));
    // El texto que acompaña a unas llamadas («déjeme revisar») no es la respuesta: se descarta.
    mensajes.push(
      { rol: "asistente", texto: turno.texto, llamadas: turno.llamadas, crudo: turno.crudo },
      { rol: "resultados", resultados },
    );
  }
}
