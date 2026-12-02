/**
 * Una pregunta de punta a punta (003 plan §2, pasos 7, 8 y 10):
 *
 *   modelo + herramientas (por HYPERDRIVE) → guarda de cifras → texto a enviar
 *
 * Lo que sale del modelo solo se envía si ejecutó alguna herramienta (y pasa la guarda).
 * Sin ninguna, el modelo elige una intención cerrada —saludo, ayuda, solo consulta,
 * aclarar…— y el texto lo pone el servidor; cualquier otra cosa se cambia por una respuesta
 * fija (A2-16). La pregunta de una aclaración con opciones también la escribe el servidor.
 *
 * y, de paso, el gasto del día, la última consulta del chat y las aclaraciones:
 *
 *   - si el mensaje es la respuesta corta a una aclaración pendiente (`aclaracion.ts`), el
 *     servidor ejecuta la opción elegida y el modelo solo redacta con los resultados;
 *   - si se acaba el tiempo con resultados en mano (que no sean solo búsquedas de
 *     productos), se responde con la plantilla y su aviso (spec R3);
 *   - si las pistas del diccionario ya dicen qué producto buscar, el servidor lo busca antes
 *     de llamar al modelo (`busquedaPrevia`) y le pasa el resultado.
 *
 * No envía nada a Telegram ni escribe el registro final: devuelve el texto, los datos del
 * registro y, si el texto es una aclaración, sus opciones; de enviar, registrar y activar
 * la aclaración se encarga `index.ts`. Nunca lanza.
 */
import {
  esEntreProductos, leerOpciones, opcionesElegidas, opcionesParaGuardar, separarOpciones, tomarAclaracion,
  type Opcion,
} from "./aclaracion";
import { abrirLector, type Consultor, type Lector } from "./consultas";
import type { Env } from "./env";
import { ahoraEnGuatemala, horaYDia } from "./formato";
import { revisarCifras } from "./guarda_cifras";
import { crearContexto, ejecutarHerramienta, HERRAMIENTAS } from "./herramientas";
import {
  codigoDeError, conversar, crearAdaptador, ErrorModelo,
  type Adaptador, type Conversacion, type Ejecucion, type Limites, type Resultado,
} from "./modelo";
import { armarPlantilla } from "./plantilla";
import { registrar, type Registro } from "./registro";
import { guardarUltima, leerUltima } from "./seguimiento";
import {
  busquedasDelDiccionario, instrucciones, INTENCIONES, intencionCerrada, mensajeDeOpcionElegida, mensajeParaModelo,
  preguntaEntreProductos, sinMarkdown, sinPalabrasProhibidas, TEXTOS,
} from "./textos";
import { costoUsd, liquidarGasto, type Reserva, type Topes } from "./topes";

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
  /** `false` apaga la búsqueda previa: para las pruebas que siguen el camino en que busca el modelo. */
  busquedaPrevia?: boolean;
}

export interface RespuestaPregunta {
  /** Lo que se le envía al dueño. */
  texto: string;
  /** El registro técnico de la pregunta, sin el chat ni la duración (los pone `index.ts`). */
  registro: Registro;
  /**
   * Las opciones de una aclaración, ya validadas, cuando `texto` es esa pregunta. Aquí NO
   * se guardan: las activa `index.ts` solo después de entregarle la pregunta al dueño (A2-08).
   */
  aclaracion?: Opcion[];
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

/**
 * Fallas en las que el modelo no llegó a redactar pero puede haber datos en mano: los 15 s
 * de una petición, los 25 s de todo el proceso, o lo reservado para la pregunta (A2-05).
 */
const FUERA_DE_TIEMPO: ReadonlySet<string> = new Set(["modelo_tiempo", "tiempo_total", "presupuesto"]);

/** Espera `promesa` como mucho `ms`; devuelve `null` si no llegó a tiempo o si falló. */
async function oNada<T>(promesa: Promise<T>, ms: number): Promise<T | null> {
  if (ms <= 0) return null;
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<null>((resolver) => {
    temporizador = setTimeout(() => resolver(null), ms);
  });
  try {
    return await Promise.race([promesa.catch(() => null), limite]);
  } finally {
    clearTimeout(temporizador);
  }
}

/**
 * Los productos que devolvió buscar_productos en esta conversación (id → nombre del
 * catálogo): solo esos pueden ser opciones de una aclaración entre productos.
 */
export function productosEncontrados(conversacion: Pick<Conversacion, "ejecuciones">): Map<number, string> {
  const encontrados = new Map<number, string>();
  for (const e of conversacion.ejecuciones) {
    if (e.nombre !== "buscar_productos" || codigoDeError(e.resultado) !== undefined) continue;
    const productos = Array.isArray(e.resultado.productos) ? e.resultado.productos : [];
    for (const p of productos as Record<string, unknown>[]) {
      if (Number.isSafeInteger(p?.producto_id) && typeof p.nombre === "string") encontrados.set(p.producto_id as number, p.nombre);
    }
  }
  return encontrados;
}

/**
 * El texto del modelo tal como lo vería el dueño: sin las marcas de markdown (Telegram
 * las mostraría escritas) y sin las palabras que el PDF no usa. Es el único texto del
 * modelo que se revisa y el único que se envía.
 */
export function textoVisible(textoDelModelo: string): string {
  return sinPalabrasProhibidas(sinMarkdown(textoDelModelo));
}

/** Lo más que se espera la búsqueda previa; si no alcanza, el modelo busca como antes. */
export const BUSQUEDA_PREVIA_MS = 3_000;

/**
 * La búsqueda previa (ronda 0): si las pistas del diccionario dicen «busque «X»» y no son
 * ambiguas, el servidor ejecuta `buscar_productos(X)` antes de llamar al modelo. Devuelve
 * las que respondieron sin error; lo que falle o no llegue a tiempo se omite y el modelo
 * busca solo. Si el dueño nombra algo que el diccionario no conoce, no se busca nada.
 */
export async function busquedaPrevia(
  pregunta: string,
  ejecutar: (nombre: string, argumentos: unknown) => Promise<Resultado>,
  ms: number,
  reloj: () => number = Date.now,
): Promise<Ejecucion[]> {
  const textos = busquedasDelDiccionario(pregunta);
  if (textos.length === 0 || ms <= 0) return [];
  const una = async (texto: string): Promise<Ejecucion> => {
    const inicio = reloj();
    const argumentos = { texto };
    const resultado = await ejecutar("buscar_productos", argumentos).catch((): Resultado => ({ error: { codigo: "error_interno" } }));
    return { ronda: 0, nombre: "buscar_productos", argumentos, resultado, duracionMs: reloj() - inicio };
  };
  const hechas = await oNada(Promise.all(textos.map(una)), ms);
  return (hechas ?? []).filter((e) => codigoDeError(e.resultado) === undefined);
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
  /** Lo reservado para esta pregunta al admitirla (`reservarGasto`): aquí se liquida. */
  reserva: Reserva,
  opciones: OpcionesPregunta = {},
): Promise<RespuestaPregunta> {
  const fallaDeKv = () => registrar({ evento: "error", chat, codigo_error: "kv" });
  let adaptador: Adaptador;
  try {
    adaptador = crearAdaptador(env);
  } catch (error) {
    const codigo = error instanceof ErrorModelo ? error.codigo : "modelo_config";
    // No se llamó al modelo: la reserva se suelta.
    await liquidarGasto(env, ahora, reserva.id, 0).catch(fallaDeKv);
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

  const reloj = opciones.reloj ?? Date.now;

  // ¿Es la respuesta corta a una aclaración pendiente? Leerla la gasta: si el mensaje no
  // elige una opción, va como pregunta nueva y la aclaración ya no existe.
  const pendientes = await tomarAclaracion(env, chat, ahora).catch(() => {
    fallaDeKv();
    return null;
  });
  const elegidas = pendientes === null ? null : opcionesElegidas(pregunta, pendientes);
  if (elegidas !== null) {
    const funcion = elegidas.length === 1 ? elegidas[0]!.herramienta : elegidas.length === 2 ? "las_dos" : "todas";
    registrar({ evento: "aclaracion_elegida", chat, funcion });
  }

  let conversacion: Conversacion;
  /** El texto del modelo sin el bloque de opciones: lo único que puede llegar al dueño. */
  let texto = "";
  /** Las opciones de una aclaración nueva, ya validadas. `undefined`: el modelo no mandó bloque. */
  let aclaracion: Opcion[] | null | undefined;
  try {
    // Con una opción elegida el modelo no recibe el texto del dueño ni la consulta anterior:
    // solo las consultas que ejecutó el servidor y sus resultados.
    const anteriores = elegidas === null ? await leerUltima(env, chat, ahora).catch(() => []) : [];
    const ejecutar = async (nombre: string, argumentos: unknown) =>
      conTextoDeCorte((await ejecutarHerramienta(nombre, argumentos, contexto)) as Resultado);
    const previas = elegidas === null && opciones.busquedaPrevia !== false
      ? await busquedaPrevia(pregunta, ejecutar, Math.min(BUSQUEDA_PREVIA_MS, vence - reloj()), reloj)
      : [];
    const hechas = previas.map((e) => ({ funcion: e.nombre, parametros: e.argumentos, resultado: e.resultado }));
    conversacion = await conversar({
      adaptador,
      instrucciones: instrucciones(ahora),
      mensaje: elegidas === null ? mensajeParaModelo(pregunta, anteriores, hechas) : "",
      previas,
      ...(elegidas === null ? {} : {
        iniciales: {
          llamadas: elegidas.map((o) => ({ nombre: o.herramienta, argumentos: o.parametros })),
          mensaje: (ejecuciones) => mensajeDeOpcionElegida(
            ejecuciones.map((e) => ({ funcion: e.nombre, parametros: e.argumentos, resultado: e.resultado })),
          ),
        },
      }),
      herramientas: HERRAMIENTAS,
      ejecutar,
      vence,
      fatales: ERRORES_FATALES,
      presupuesto: {
        reservaMicro: reserva.micro,
        precioEntradaUsdMtok: topes.precioEntradaUsdMtok,
        precioSalidaUsdMtok: topes.precioSalidaUsdMtok,
      },
      ...(opciones.limites ? { limites: opciones.limites } : {}),
      ...(opciones.reloj ? { reloj: opciones.reloj } : {}),
    });

    // El bloque <opciones> se quita siempre. Solo se valida si de verdad es una aclaración
    // nueva: no es la respuesta a otra aclaración.
    const separado = separarOpciones(conversacion.texto);
    texto = separado.texto;
    if (separado.bloque !== null && elegidas === null && conversacion.error === undefined) {
      const leidas = leerOpciones(separado.bloque);
      // Los nombres de categoría se cambian por los del catálogo: necesita la base, todavía abierta.
      // Entre productos, cada producto_id tiene que haber salido en buscar_productos de esta conversación.
      aclaracion = leidas === null ? null
        : await oNada(opcionesParaGuardar(leidas, contexto, productosEncontrados(conversacion)), vence - reloj());
    }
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

  // La reserva se cambia por el costo real, también si la pregunta terminó en falla: los
  // tokens ya se cobraron. Si esta escritura falla, queda la reserva, que es mayor (A2-05).
  const costo = costoUsd(conversacion.uso.entrada, conversacion.uso.salida, topes);
  await liquidarGasto(env, ahora, reserva.id, costo).catch(fallaDeKv);

  const registro: Registro = {
    evento: "mensaje",
    funcion: funcionPrincipal(conversacion),
    tokens_entrada: conversacion.uso.entrada,
    tokens_salida: conversacion.uso.salida,
    costo_usd: costo,
    rondas: conversacion.rondas,
    peticiones: conversacion.peticiones,
  };

  const resultados = conversacion.ejecuciones.map((e) => ({ nombre: e.nombre, resultado: e.resultado }));
  const hoy = ahoraEnGuatemala(ahora).dia;
  const recordar = () => guardarUltima(env, chat, conversacion.ejecuciones, ahora).catch(fallaDeKv);
  /** Lo que pidió el modelo; sin la búsqueda previa del servidor (ronda 0). */
  const propias = conversacion.ejecuciones.filter((e) => e.ronda > 0);

  if (conversacion.error !== undefined) {
    // Fuera de tiempo con datos en mano: la plantilla con lo ya consultado, con su período,
    // «datos hasta» y el aviso de que puede faltar información. Sin datos, o si solo se
    // alcanzó a buscar productos, `armarPlantilla` da `null` y sale la falla fija (spec R3).
    const plantilla = FUERA_DE_TIEMPO.has(conversacion.error)
      ? armarPlantilla(resultados, hoy, { fueraDeTiempo: true })
      : null;
    if (plantilla !== null) {
      registrar({ evento: "fuera_de_tiempo_plantilla", chat, funcion: registro.funcion! });
      await recordar();
      return { texto: sinPalabrasProhibidas(plantilla), registro: { ...registro, codigo_error: conversacion.error } };
    }
    // Lo reservado no alcanzó ni para empezar: es el tope de gasto del día, no una falla.
    if (conversacion.error === "presupuesto") {
      return { texto: TEXTOS.topeDia, registro: { ...registro, evento: "tope_gasto", funcion: "tope", codigo_error: "presupuesto" } };
    }
    return {
      texto: TEXTOS.falla,
      registro: {
        ...registro, evento: "error", codigo_error: conversacion.error,
        ...(conversacion.http === undefined ? {} : { http: conversacion.http }),
        ...(conversacion.errorHerramienta === undefined ? {} : { error_herramienta: conversacion.errorHerramienta }),
      },
    };
  }

  // Una pregunta en la que el modelo no pidió nada (un saludo, «anotá…») no reemplaza la
  // consulta anterior, aunque el servidor haya buscado antes. Si contesta solo con la
  // búsqueda previa (un precio), se recuerda abajo, cuando su texto pasa la guarda.
  if (propias.length > 0) await recordar();

  // Si el modelo ya consultó datos (algo más que buscar productos), su texto es una
  // respuesta y no una pregunta: el bloque se ignora y la respuesta sigue su camino.
  const hayDatos = conversacion.ejecuciones.some((e) => e.nombre !== "buscar_productos" && codigoDeError(e.resultado) === undefined);
  if (aclaracion && hayDatos) aclaracion = null;

  // ---- Aclaración con opciones válidas: la pregunta la escribe el SERVIDOR con las mismas
  // opciones que se van a guardar (A2-07 y A2-16). Del texto del modelo no sale nada.
  if (aclaracion) {
    const encontrados = productosEncontrados(conversacion);
    const delServidor = esEntreProductos(aclaracion)
      ? sinPalabrasProhibidas(preguntaEntreProductos(aclaracion.map((o) => encontrados.get(o.producto_id!) ?? o.nombre ?? "")))
      : TEXTOS.aclararVendidoOQueda;
    return { texto: delServidor, registro: { ...registro, funcion: "aclarar" }, aclaracion };
  }
  if (aclaracion === null) registrar({ evento: "aclaracion_invalida", chat, funcion: registro.funcion! });

  // Lo que de verdad se le enviaría al dueño. Se limpia UNA vez, y ese mismo texto es el
  // que revisa la guarda y el que sale: quitar las marcas de markdown puede juntar dos
  // cifras («1`2» → «12») y lo revisado no puede ser distinto de lo enviado (A2-02).
  const visible = textoVisible(texto);

  // ---- Intención cerrada (A2-16): el modelo eligió una clave y el texto es del servidor.
  // Una clave nunca se envía tal cual, se haya consultado o no.
  const intencion = intencionCerrada(visible);
  if (intencion !== null) {
    const { texto: clave, funcion } = INTENCIONES[intencion];
    return { texto: TEXTOS[clave], registro: { ...registro, funcion } };
  }

  // ---- Sin ninguna herramienta ejecutada, el modelo no tiene datos: lo que haya redactado
  // (aunque no traiga cifras: «ya no hay existencias») no se envía (A2-16). Si solo está la
  // búsqueda previa del servidor, su texto sale solo si da datos de esa búsqueda (un precio):
  // al menos una cifra, y todas respaldadas por sus resultados, no por la pregunta. Así
  // «Listo, anoté 2 gallos» sigue sin salir aunque el servidor haya buscado «gallo».
  if (propias.length === 0) {
    const revisionPrevia = conversacion.ejecuciones.length > 0 && visible !== ""
      ? revisarCifras(visible, { resultados: resultados.map((r) => r.resultado), pregunta: "" })
      : null;
    if (!(revisionPrevia?.ok && revisionPrevia.total > 0)) {
      if (visible === "") {
        return { texto: TEXTOS.falla, registro: { ...registro, evento: "error", codigo_error: "modelo_respuesta" } };
      }
      registrar({ evento: "respuesta_sin_consulta", chat, funcion: registro.funcion! });
      return { texto: TEXTOS.repetir, registro };
    }
    await recordar();
  }

  const deRespaldo = () => armarPlantilla(resultados, hoy) ?? TEXTOS.sinDato;

  // El modelo no escribió nada: la plantilla con los resultados.
  if (visible === "") {
    return { texto: sinPalabrasProhibidas(deRespaldo()), registro: { ...registro, codigo_error: "modelo_respuesta" } };
  }

  // Guarda de cifras (R1): cada cifra de la respuesta tiene que estar, con su tipo, en los
  // resultados; la pregunta solo respalda el mismo dato que escribió el dueño (A2-01). Si
  // no, el texto del modelo no se envía.
  const revision = revisarCifras(visible, { resultados: resultados.map((r) => r.resultado), pregunta });
  if (!revision.ok) {
    registrar({ evento: "cifra_sin_respaldo", chat, funcion: registro.funcion! });
    return { texto: sinPalabrasProhibidas(deRespaldo()), registro };
  }
  return { texto: visible, registro };
}
