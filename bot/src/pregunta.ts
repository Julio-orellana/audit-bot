/**
 * Una pregunta de punta a punta (003 plan §2, pasos 7, 8 y 10):
 *
 *   modelo + herramientas (por HYPERDRIVE) → guarda de cifras → texto a enviar
 *
 * y, de paso, el gasto del día y la última consulta del chat. No envía nada a Telegram
 * ni escribe el registro final: devuelve el texto y los datos del registro, y de eso se
 * encarga `index.ts`. Nunca lanza.
 */
import { abrirLector, type Consultor, type Lector } from "./consultas";
import type { Env } from "./env";
import { ahoraEnGuatemala, horaYDia } from "./formato";
import { revisarCifras } from "./guarda_cifras";
import { crearContexto, ejecutarHerramienta, HERRAMIENTAS } from "./herramientas";
import {
  codigoDeError, conversar, crearAdaptador, ErrorModelo,
  type Adaptador, type Conversacion, type Limites, type Resultado,
} from "./modelo";
import { armarPlantilla } from "./plantilla";
import { registrar, type Registro } from "./registro";
import { guardarUltima, leerUltima } from "./seguimiento";
import { esSoloConsulta, instrucciones, mensajeParaModelo, sinMarkdown, sinPalabrasProhibidas, TEXTOS } from "./textos";
import { costoUsd, sumarGasto, type Topes } from "./topes";

/**
 * Errores de herramienta que no se le muestran al modelo: la base no responde o hay
 * un error interno. Ahí corresponde la respuesta fija de falla (spec §3), sin gastar
 * otra petición para que el modelo la redacte.
 */
export const ERRORES_FATALES: ReadonlySet<string> = new Set([
  "base_no_disponible", "base_rol_incorrecto", "base_version_incompatible", "base_tiempo_agotado", "base_error",
  "error_interno",
]);

export interface OpcionesPregunta {
  limites?: Partial<Limites>;
  reloj?: () => number;
}

export interface RespuestaPregunta {
  /** Lo que se le envía al dueño. */
  texto: string;
  /** El registro técnico de la pregunta, sin el chat ni la duración (los pone `index.ts`). */
  registro: Registro;
}

/** Tiempo para cerrar la conexión al terminar; si una consulta quedó colgada, no se la espera. */
const CIERRE_MS = 1_000;

/**
 * Junto a `datos_hasta` (un instante ISO) se agrega la misma hora ya escrita como en
 * el PDF, para que el modelo la copie en lugar de convertirla: «11:48 p. m. del
 * miércoles 18 de noviembre».
 */
export function conTextoDeCorte(resultado: Resultado): Resultado {
  const texto = horaYDia(resultado.datos_hasta);
  return texto === null ? resultado : { ...resultado, datos_hasta_texto: texto };
}

/** La herramienta con datos que respondió la pregunta (la última), para el registro. */
function funcionPrincipal(conversacion: Conversacion): string {
  const nombres = conversacion.ejecuciones.map((e) => e.nombre);
  return nombres.findLast((n) => n !== "buscar_productos") ?? nombres.at(-1) ?? "sin_herramienta";
}

export async function responderPregunta(
  env: Env,
  chat: string,
  pregunta: string,
  ahora: Date,
  /** Instante (ms) en que se acaba el presupuesto total de 25 s. */
  vence: number,
  topes: Topes,
  opciones: OpcionesPregunta = {},
): Promise<RespuestaPregunta> {
  let adaptador: Adaptador;
  try {
    adaptador = crearAdaptador(env);
  } catch (error) {
    const codigo = error instanceof ErrorModelo ? error.codigo : "modelo_config";
    return { texto: TEXTOS.falla, registro: { evento: "error", funcion: "modelo", codigo_error: codigo } };
  }

  // La base se abre solo si el modelo pide una herramienta: un saludo o un pedido de
  // escritura no la tocan. Un lector por mensaje, cerrado al terminar (plan §7).
  let lector: Promise<Lector> | null = null;
  const consultor: Consultor = {
    async consulta(nombre, valores) {
      lector ??= abrirLector(env.HYPERDRIVE.connectionString);
      return (await lector).consulta(nombre, valores);
    },
  };
  const contexto = crearContexto(consultor, ahora);

  let conversacion: Conversacion;
  try {
    const anteriores = await leerUltima(env, chat, ahora).catch(() => []);
    conversacion = await conversar({
      adaptador,
      instrucciones: instrucciones(ahora),
      mensaje: mensajeParaModelo(pregunta, anteriores),
      herramientas: HERRAMIENTAS,
      ejecutar: async (nombre, argumentos) =>
        conTextoDeCorte((await ejecutarHerramienta(nombre, argumentos, contexto)) as Resultado),
      vence,
      fatales: ERRORES_FATALES,
      ...(opciones.limites ? { limites: opciones.limites } : {}),
      ...(opciones.reloj ? { reloj: opciones.reloj } : {}),
    });
  } finally {
    if (lector !== null) {
      const cierre = (lector as Promise<Lector>).then((l) => l.cerrar()).catch(() => undefined);
      await Promise.race([cierre, new Promise((resolver) => setTimeout(resolver, CIERRE_MS))]);
    }
  }

  // Una línea por herramienta: función, duración y, si falló, su código cerrado.
  for (const e of conversacion.ejecuciones) {
    const error = codigoDeError(e.resultado);
    registrar({
      evento: "herramienta", chat, funcion: e.nombre, duracion_ms: e.duracionMs,
      ...(error === undefined ? {} : { error_herramienta: error }),
    });
  }

  // El gasto se suma siempre, también si la pregunta terminó en falla: los tokens ya se cobraron.
  const costo = costoUsd(conversacion.uso.entrada, conversacion.uso.salida, topes);
  await sumarGasto(env, ahora, costo).catch(() => registrar({ evento: "error", chat, codigo_error: "kv" }));

  const registro: Registro = {
    evento: "mensaje",
    funcion: funcionPrincipal(conversacion),
    tokens_entrada: conversacion.uso.entrada,
    tokens_salida: conversacion.uso.salida,
    costo_usd: costo,
    rondas: conversacion.rondas,
    peticiones: conversacion.peticiones,
  };

  if (conversacion.error !== undefined) {
    return {
      texto: TEXTOS.falla,
      registro: {
        ...registro, evento: "error", codigo_error: conversacion.error,
        ...(conversacion.http === undefined ? {} : { http: conversacion.http }),
        ...(conversacion.errorHerramienta === undefined ? {} : { error_herramienta: conversacion.errorHerramienta }),
      },
    };
  }

  await guardarUltima(env, chat, conversacion.ejecuciones, ahora)
    .catch(() => registrar({ evento: "error", chat, codigo_error: "kv" }));

  // Pedido de escritura: la respuesta fija, letra por letra (spec §3, CA-6).
  if (conversacion.ejecuciones.length === 0 && esSoloConsulta(conversacion.texto)) {
    return { texto: TEXTOS.soloConsulta, registro: { ...registro, funcion: "solo_consulta" } };
  }

  const resultados = conversacion.ejecuciones.map((e) => ({ nombre: e.nombre, resultado: e.resultado }));
  const deRespaldo = () => armarPlantilla(resultados, ahoraEnGuatemala(ahora).dia) ?? TEXTOS.sinDato;

  // El modelo no escribió nada: con resultados, la plantilla; sin ellos, no hay qué decir.
  if (conversacion.texto === "") {
    if (resultados.length === 0) {
      return { texto: TEXTOS.falla, registro: { ...registro, evento: "error", codigo_error: "modelo_respuesta" } };
    }
    return { texto: sinPalabrasProhibidas(deRespaldo()), registro: { ...registro, codigo_error: "modelo_respuesta" } };
  }

  // Guarda de cifras (R1): cada número de la respuesta tiene que estar en los
  // resultados o en la pregunta. Si no, el texto del modelo no se envía.
  const revision = revisarCifras(conversacion.texto, { resultados: resultados.map((r) => r.resultado), pregunta });
  if (!revision.ok) {
    registrar({ evento: "cifra_sin_respaldo", chat, funcion: registro.funcion! });
    return { texto: sinPalabrasProhibidas(deRespaldo()), registro };
  }
  return { texto: sinPalabrasProhibidas(sinMarkdown(conversacion.texto)), registro };
}
