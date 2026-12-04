/**
 * Una pregunta de punta a punta (003 plan §2, pasos 7, 8 y 10):
 *
 *   modelo + herramientas (por HYPERDRIVE) → guarda de cifras → texto a enviar
 *
 * Lo que sale del modelo solo se envía si ejecutó alguna herramienta (y pasa la guarda).
 * Sin ninguna, el modelo elige una intención cerrada —saludo, ayuda, solo consulta,
 * aclarar…— y el texto lo pone el servidor; cualquier otra cosa se cambia por una respuesta
 * fija (A2-16). Si todas las consultas dieron error, el texto sale del código del error. La pregunta de una aclaración con opciones también la escribe el servidor.
 *
 * y, de paso, el gasto del día, la última consulta del chat y las aclaraciones:
 *
 *   - si el mensaje es la respuesta corta a una aclaración pendiente (`aclaracion.ts`), el
 *     servidor ejecuta la opción elegida y el modelo solo redacta con los resultados;
 *   - si se acaba el tiempo con resultados en mano (que no sean solo búsquedas de
 *     productos), se responde con la plantilla y su aviso (spec R3);
 *   - si las pistas del diccionario ya dicen qué producto buscar, el servidor lo busca antes
 *     de llamar al modelo (`busquedaPrevia`) y le pasa el resultado;
 *   - si la consulta fue una sola y clara, la respuesta la arma el servidor y el modelo no
 *     redacta (`respuesta_directa.ts`);
 *   - si pidió un PDF, la conversación termina con `pedir_pdf` y todos los textos son del
 *     servidor: el modelo no puede prometer un PDF que nadie pidió (`finDePdf`).
 *
 * No envía nada a Telegram ni escribe el registro final: devuelve el texto, los datos del
 * registro y, si el texto es una aclaración, sus opciones; de enviar, registrar y activar
 * la aclaración se encarga `index.ts`. Nunca lanza.
 */
import {
  esEntreProductos, leerOpciones, opcionesElegidas, opcionesParaGuardar, separarOpciones, tomarAclaracion,
  type Opcion,
} from "./aclaracion";
import { apodosEn, buscarConApodos, leerAprobados, sinApodos } from "./catalogo/aprobados";
import { anotarNoEncontrados, terminosNoEncontrados } from "./catalogo/no_encontrados";
import type { Aprobados } from "./catalogo/validar";
import { abrirLector, type Consultor, type Lector } from "./consultas";
import type { Env } from "./env";
import { aTiempo } from "./estado";
import { ahoraEnGuatemala, datosHasta, periodoCorto } from "./formato";
import { revisarCifras } from "./guarda_cifras";
import { crearContexto, ejecutarHerramienta, herramientasPara } from "./herramientas";
import type { Resultado as PedidoPdf } from "./herramientas/pedir_pdf";
import type { PeriodoModelo } from "./herramientas/periodo";
import { pdfDeLoAnterior, pideLoAnteriorEnPdf, pideTodo, respondeFecha, respondeTodo } from "./pedido_pdf";
import {
  codigoDeError, conversar, crearAdaptador, ErrorModelo,
  type Adaptador, type Conversacion, type Ejecucion, type Limites, type Resultado,
} from "./modelo";
import { armarPlantilla, deError, sinMovimientos } from "./plantilla";
import { registrar, type Registro } from "./registro";
import { detallePedido, respuestaDirecta } from "./respuesta_directa";
import { claveUltima, dejarPdfPendiente, guardarUltima, leerUltimaConHora } from "./seguimiento";
import { buscarSinonimos, formatoPedido, pidePdf } from "./sinonimos";
import { sugerir, type Sugerencia } from "./sugerencias";
import type { Plazo } from "./telegram";
import {
  busquedasDelDiccionario, instrucciones, INTENCIONES, intencionCerrada, mensajeDeOpcionElegida, mensajeParaModelo,
  noDisponible, preguntaEntreProductos, quisoDecir, sinMarkdown, sinPalabrasProhibidas, TEXTOS,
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
  /** `false` apaga la respuesta directa: para las pruebas de lo que redacta el modelo. */
  respuestaDirecta?: boolean;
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
  /** El PDF que pidió el dueño, ya validado. Lo pide `index.ts` (`pdf.ts`), que pone también el texto. */
  pdf?: PedidoPdf;
  /** Para el modo aprendizaje (008): qué herramientas eligió el bot, sin resultados, y si el mensaje eligió una opción. */
  consultas?: { funcion: string; parametros: unknown }[];
  eligio?: boolean;
  /**
   * Lo que se guarda o se cierra sin que el dueño lo espere: la conexión, el gasto real y la
   * última consulta. Ya está en marcha; `index.ts` lo espera después de enviar. Nunca falla.
   */
  cierre: Promise<unknown>;
}

/** Tiempo para cerrar la conexión al terminar; si una consulta quedó colgada, no se la espera. */
const CIERRE_MS = 1_000;

/**
 * Las fechas ya escritas como se dicen, para que el modelo las copie en lugar de
 * convertirlas: `periodo_corto` («ayer», «el lunes 30») y, solo si el período incluye hoy,
 * `datos_hasta_texto` («7:30 p. m.»). Con uno ya cerrado no hace falta decir hasta qué hora.
 */
export function conFechasEscritas(resultado: Resultado, hoy: string): Resultado {
  const periodo_corto = periodoCorto(resultado.periodo_resuelto, hoy);
  const datos_hasta_texto = datosHasta(resultado, hoy);
  return {
    ...resultado, ...(periodo_corto === null ? {} : { periodo_corto }),
    ...(datos_hasta_texto === null ? {} : { datos_hasta_texto }),
  };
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

/** Lo más que se espera por los nombres parecidos; sin ellos, se contesta como antes. */
const SUGERENCIA_MS = 3_000;

/**
 * La búsqueda previa (ronda 0): si las pistas del diccionario dicen «busque «X»» y no son
 * ambiguas, el servidor ejecuta `buscar_productos(X)` antes de llamar al modelo. Devuelve
 * las que respondieron sin error; lo que falle o no llegue a tiempo se omite y el modelo
 * busca solo. Si el dueño nombra algo que el diccionario no conoce, no se busca nada. Los
 * `apodos` aprobados que dice la pregunta (004 R7) se buscan igual que los del diccionario.
 */
export async function busquedaPrevia(
  pregunta: string,
  ejecutar: (nombre: string, argumentos: unknown) => Promise<Resultado>,
  ms: number,
  reloj: () => number = Date.now,
  apodos: readonly string[] = [],
): Promise<Ejecucion[]> {
  const textos = apodos.length === 0 ? busquedasDelDiccionario(pregunta) : [...apodos, ...busquedasDelDiccionario(sinApodos(pregunta, apodos))];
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

/**
 * La pregunta acota las categorías y no queda claro cómo (A5-09, `herramientas/categorias.ts`):
 * el servidor pregunta en lugar de consultar. Devuelve el error de esa llamada, si lo hubo.
 */
export function categoriaDudosa(ejecuciones: readonly Ejecucion[]): Resultado | null {
  const dudosa = ejecuciones.find((e) => codigoDeError(e.resultado) === "categoria_dudosa");
  return dudosa === undefined ? null : dudosa.resultado.error as Resultado;
}

/** ¿El diccionario ya ve que habrá que consultar la base? Un saludo no la toca. */
function hablaDeDatos(pregunta: string): boolean {
  return buscarSinonimos(pregunta).some((c) => c.clase === "producto" || (c.clase === "intencion" && c.entrada.funcion !== null));
}

/** Lo que el modelo puede corregir en la ronda siguiente; con lo demás se le contesta al dueño. */
const PDF_CORREGIBLE: ReadonlySet<string> = new Set([
  "argumentos_invalidos", "ids_invalidos", "categoria_desconocida", "periodo_invalido", "fecha_invalida", "demasiadas_llamadas",
]);

/**
 * Cómo termina un pedido de PDF con lo ejecutado hasta aquí: el pedido listo, o el texto y
 * la función del registro si no se puede. `null`: no pidió ninguno, o el modelo lo puede corregir.
 */
export function finDePdf(ejecuciones: readonly Ejecucion[]): { pdf: PedidoPdf } | { texto: string; funcion: string } | null {
  const pedidos = ejecuciones.filter((e) => e.nombre === "pedir_pdf");
  // Uno por mensaje: si el modelo pidió varios, vale el primero y la confirmación dice cuál es.
  const listo = pedidos.find((e) => codigoDeError(e.resultado) === undefined);
  if (listo !== undefined) return { pdf: listo.resultado as unknown as PedidoPdf };
  const error = pedidos.at(-1)?.resultado.error as Record<string, unknown> | undefined;
  if (error === undefined || PDF_CORREGIBLE.has(String(error.codigo))) return null;
  const texto = error.codigo === "periodo_demasiado_largo" ? TEXTOS.pdfMuyLargo
    : error.codigo === "demasiados_productos" || error.codigo === "demasiadas_categorias" ? TEXTOS.pdfMuchasCosas
    : deError(error) ?? TEXTOS.pdfRepetir;
  return { texto, funcion: "pdf_rechazado" };
}

type ParametrosPdf = { producto_ids: number[] | null; categorias: string[] | null; periodo: PeriodoModelo };

const PEDIDO_COMPLETO = { texto: TEXTOS.pdfRepetir as string, funcion: "pdf_repetir" };

/** El PDF pendiente, si la respuesta le da justo lo que le falta. */
function completarPdf(respuesta: string, pendiente: ParametrosPdf): ParametrosPdf | null {
  if (pendiente.periodo !== null) return respondeTodo(respuesta) ? pendiente : null;
  const periodo = respondeFecha(respuesta);
  return periodo && { ...pendiente, periodo };
}

/**
 * Los errores de una conversación en la que NINGUNA consulta respondió; vacío si alguna sí.
 * `buscar_productos` es un paso intermedio: solo cuenta cuando no se consultó nada más.
 */
function errores(ejecuciones: readonly Ejecucion[]): Resultado[] {
  const consultas = ejecuciones.filter((e) => e.nombre !== "buscar_productos");
  const revisadas = consultas.length > 0 ? consultas : ejecuciones;
  return revisadas.every((e) => codigoDeError(e.resultado) !== undefined) ? revisadas.map((e) => e.resultado.error as Resultado) : [];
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
  /** `trabajo`: hasta cuándo se consulta (25 s). `entrega`: hasta cuándo se puede cerrar lo que el dueño no espera. */
  { trabajo, entrega }: { trabajo: Plazo; entrega: Plazo },
  topes: Topes,
  /** Lo reservado para esta pregunta al admitirla (`reservarGasto`): aquí se liquida. */
  reserva: Reserva,
  opciones: OpcionesPregunta = {},
): Promise<RespuestaPregunta> {
  const { vence } = trabajo;
  const fallaDeKv = () => registrar({ evento: "error", chat, codigo_error: "kv" });
  const fallaDeEstado = () => registrar({ evento: "error", chat, codigo_error: "estado" });
  let adaptador: Adaptador;
  try {
    adaptador = crearAdaptador(env);
  } catch (error) {
    const codigo = error instanceof ErrorModelo ? error.codigo : "modelo_config";
    // No se llamó al modelo: la reserva se suelta.
    await liquidarGasto(env, ahora, reserva.id, 0, trabajo).catch(fallaDeEstado);
    return { texto: TEXTOS.falla, registro: { evento: "error", funcion: "modelo", codigo_error: codigo }, cierre: Promise.resolve() };
  }

  // La base se abre solo si el modelo pide una herramienta: un saludo o un pedido de
  // escritura no la tocan. Un lector por mensaje, cerrado al terminar (plan §7).
  let lector: Promise<Lector> | null = null;
  const consultor: Consultor = {
    async consulta(nombre, valores) {
      lector ??= abrirLector(env.HYPERDRIVE.connectionString, { plazo: trabajo });
      return (await lector).consulta(nombre, valores);
    },
  };
  const contexto = crearContexto(consultor, ahora, pregunta);

  const reloj = opciones.reloj ?? Date.now;
  const hoy = ahoraEnGuatemala(ahora).dia;

  // Si la pregunta habla de datos, la conexión se abre ya, mientras el modelo decide qué
  // consultar: abrirla, verificarla y leer `corte.sql` no hacen esperar a la primera consulta.
  const loAnteriorEnPdf = pideLoAnteriorEnPdf(pregunta);
  if (opciones.busquedaPrevia !== false && !loAnteriorEnPdf && hablaDeDatos(pregunta)) void contexto.datosHasta().catch(() => undefined);

  // ¿Es la respuesta corta a una aclaración pendiente? Leerla la gasta: si el mensaje no
  // elige una opción, va como pregunta nueva y la aclaración ya no existe.
  const [pendientes, ultima, aprobados] = await Promise.all([
    tomarAclaracion(env, chat, ahora, trabajo).catch(() => {
      fallaDeEstado();
      return null;
    }),
    aTiempo(leerUltimaConHora(env, chat, ahora), trabajo).catch(() => null),
    // Una sola vez por mensaje, para todas las búsquedas.
    leerAprobados(env, trabajo).catch((): Aprobados => {
      fallaDeEstado();
      return {};
    }),
  ]);
  const ultimas = ultima?.consultas ?? [];
  const elegidas = pendientes === null ? null : opcionesElegidas(pregunta, pendientes);
  if (elegidas !== null) {
    const funcion = elegidas.length === 1 ? elegidas[0]!.herramienta : elegidas.length === 2 ? "las_dos" : "todas";
    registrar({ evento: "aclaracion_elegida", chat, funcion });
  }

  // Un PDF al que le falta la fecha (R10), o el producto (lo preguntaba una versión anterior):
  // «ayer» o «todo» lo resuelve el servidor; lo demás, el modelo con esa consulta.
  const pdfPendiente = elegidas === null ? ultimas.find((c) => c.funcion === "pedir_pdf") : undefined;
  const delPendiente = pdfPendiente && completarPdf(pregunta, pdfPendiente.parametros as ParametrosPdf);
  /** Deja el PDF pendiente y lo confirma ANTES de preguntar (A4b-11). Si no se pudo, se pide el pedido completo. */
  const preguntarPorPdf = async (parametros: unknown, texto: string, funcion: string) => {
    try {
      await aTiempo(dejarPdfPendiente(env, chat, parametros, ahora), trabajo);
      return { texto, funcion };
    } catch {
      fallaDeKv();
      return PEDIDO_COMPLETO;
    }
  };
  /** Ya se le preguntó una vez: se olvida el pendiente. */
  const olvidarPdf = async () => {
    await aTiempo(env.ESTADO.delete(claveUltima(chat)), trabajo).catch(fallaDeKv);
    return PEDIDO_COMPLETO;
  };

  // «en pdf», después de una respuesta: el PDF de esa consulta (R10). Sin fecha, se pregunta.
  let deLoAnterior: ParametrosPdf | null = null;
  if (loAnteriorEnPdf && elegidas === null) {
    deLoAnterior = ultima === null || pdfPendiente !== undefined ? null : pdfDeLoAnterior(ultimas, ultima.en);
    if (!deLoAnterior?.periodo) {
      const { texto, funcion } = deLoAnterior !== null ? await preguntarPorPdf(deLoAnterior, TEXTOS.pdfDeQueFecha, "pdf_de_que_fecha")
        : pdfPendiente !== undefined ? await olvidarPdf() : PEDIDO_COMPLETO;
      return { texto, registro: { evento: "mensaje", funcion }, cierre: liquidarGasto(env, ahora, reserva.id, 0, entrega).catch(fallaDeEstado) };
    }
  }
  const pdfListo = deLoAnterior ?? delPendiente;
  /** Las llamadas que decide el servidor, sin el modelo. */
  const delServidor = elegidas?.map((o) => ({ nombre: o.herramienta as string, argumentos: o.parametros as unknown }))
    ?? (pdfListo ? [{ nombre: "pedir_pdf", argumentos: pdfListo as unknown }] : null);

  let conversacion: Conversacion;
  /** El texto del modelo sin el bloque de opciones: lo único que puede llegar al dueño. */
  let texto = "";
  /** Las opciones de una aclaración nueva, ya validadas. `undefined`: el modelo no mandó bloque. */
  let aclaracion: Opcion[] | null | undefined;
  /** Lo que nombró no existe: los nombres parecidos. */
  let sugerencia: Sugerencia | null = null;
  let msPrevia = 0;
  /** ¿El modelo puede pedir un PDF en este mensaje? */
  let ofrecePdf = false;
  /** El cierre de la conexión: se empieza al terminar de consultar y no se espera para contestar. */
  let cerrada: Promise<unknown> = Promise.resolve();
  try {
    // Con una opción elegida el modelo no recibe el texto del dueño ni la consulta anterior:
    // solo las consultas que ejecutó el servidor y sus resultados.
    const anteriores = elegidas === null ? ultimas : [];
    const herramientas = herramientasPara(elegidas === null ? pregunta : "", anteriores);
    ofrecePdf = herramientas.some((h) => h.name === "pedir_pdf");
    // «todo», «general» o «el reporte» no son un producto: el modelo no puede elegir unos por su cuenta.
    const pdfDeTodo = ofrecePdf && pideTodo(pregunta);
    const ejecutar = async (nombre: string, argumentos: unknown) =>
      conFechasEscritas(nombre === "buscar_productos" ? await buscarConApodos(argumentos, aprobados, contexto) : (await ejecutarHerramienta(
        // Sin ofrecerla, no existe: un nombre inventado no pide un PDF.
        nombre === "pedir_pdf" && !ofrecePdf ? "" : nombre,
        nombre === "pedir_pdf" && pdfDeTodo ? { ...(argumentos as object), producto_ids: null, categorias: null } : argumentos,
        contexto,
      )) as Resultado, hoy);
    const antesDeBuscar = reloj();
    const previas = delServidor === null && opciones.busquedaPrevia !== false
      ? await busquedaPrevia(pregunta, ejecutar, Math.min(BUSQUEDA_PREVIA_MS, vence - reloj()), reloj, apodosEn(pregunta, aprobados))
      : [];
    msPrevia = reloj() - antesDeBuscar;
    const hechas = previas.map((e) => ({ funcion: e.nombre, parametros: e.argumentos, resultado: e.resultado }));
    conversacion = await conversar({
      adaptador,
      instrucciones: instrucciones(ahora),
      mensaje: delServidor === null ? mensajeParaModelo(pregunta, anteriores, hechas) : "",
      previas,
      ...(delServidor === null ? {} : {
        iniciales: {
          llamadas: delServidor,
          mensaje: (ejecuciones) => mensajeDeOpcionElegida(
            ejecuciones.map((e) => ({ funcion: e.nombre, parametros: e.argumentos, resultado: e.resultado })),
          ),
        },
      }),
      herramientas,
      ejecutar,
      redactar: (ejecuciones) => {
        // Con el PDF decidido, la conversación termina: el texto se pone abajo.
        if (finDePdf(ejecuciones) !== null) return "";
        // No queda claro qué categorías abarca la pregunta: el modelo no puede corregirlo. Pregunta el servidor.
        if (categoriaDudosa(ejecuciones) !== null) return "";
        return opciones.respuestaDirecta === false ? null
          : respuestaDirecta(elegidas === null ? pregunta : null, ejecuciones, hoy);
      },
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
    if (elegidas === null && !aclaracion && !ofrecePdf && conversacion.error === undefined) {
      sugerencia = await oNada(sugerir(pregunta, conversacion.ejecuciones, contexto), Math.min(SUGERENCIA_MS, vence - reloj()));
    }
  } finally {
    if (lector !== null) {
      const cierre = (lector as Promise<Lector>).then((l) => l.cerrar()).catch(() => undefined);
      cerrada = oNada(cierre, CIERRE_MS);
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
  const tareas: Promise<unknown>[] = [cerrada, liquidarGasto(env, ahora, reserva.id, costo, entrega).catch(fallaDeEstado)];

  // 004 R9: lo que buscó y no existe, solo el término. El dueño no lo espera.
  const noEncontrados = terminosNoEncontrados(conversacion.ejecuciones);
  if (noEncontrados.length > 0) tareas.push(aTiempo(anotarNoEncontrados(env, noEncontrados, ahora), entrega).catch(fallaDeKv));

  const registro: Registro = {
    evento: "mensaje",
    funcion: funcionPrincipal(conversacion),
    tokens_entrada: conversacion.uso.entrada,
    tokens_salida: conversacion.uso.salida,
    costo_usd: costo,
    rondas: conversacion.rondas,
    peticiones: conversacion.peticiones,
    ms_busqueda_previa: msPrevia,
    ms_modelo: conversacion.peticionesMs,
    ms_herramientas: conversacion.ejecuciones.map((e) => e.duracionMs),
  };

  const antesDeRevisar = reloj();
  const respuesta = await redactarRespuesta();
  return {
    ...respuesta, registro: { ...respuesta.registro, ms_guarda: reloj() - antesDeRevisar }, cierre: Promise.all(tareas),
    consultas: conversacion.ejecuciones.map((e) => ({ funcion: e.nombre, parametros: e.argumentos })), eligio: elegidas !== null,
  };

  /** Con la conversación terminada: qué se le contesta al dueño. Solo espera si hay que insistir por un PDF. */
  async function redactarRespuesta(): Promise<Omit<RespuestaPregunta, "cierre">> {
    const resultados = conversacion.ejecuciones.map((e) => ({ nombre: e.nombre, resultado: e.resultado }));
    const detalle = detallePedido(pregunta);
    const recordar = () => void tareas.push(aTiempo(guardarUltima(env, chat, conversacion.ejecuciones, ahora), entrega).catch(fallaDeKv));
    /** Lo que pidió el modelo; sin la búsqueda previa del servidor (ronda 0). */
    const propias = conversacion.ejecuciones.filter((e) => e.ronda > 0);

    if (conversacion.error !== undefined) {
      // Fuera de tiempo con datos en mano: la plantilla con lo ya consultado, con su período,
      // «datos hasta» y el aviso de que puede faltar información. Sin datos, o si solo se
      // alcanzó a buscar productos, `armarPlantilla` da `null` y sale la falla fija (spec R3).
      const plantilla = FUERA_DE_TIEMPO.has(conversacion.error)
        ? armarPlantilla(resultados, hoy, { ...detalle, fueraDeTiempo: true })
        : null;
      if (plantilla !== null) {
        registrar({ evento: "fuera_de_tiempo_plantilla", chat, funcion: registro.funcion! });
        recordar();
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

    // ---- No quedó claro qué categorías abarca la pregunta (A5-09): se pregunta antes de consultar.
    // Lo que se haya consultado con otra llamada no se envía: la respuesta sería a medias.
    const dudosa = categoriaDudosa(conversacion.ejecuciones);
    if (dudosa !== null) {
      return { texto: sinPalabrasProhibidas(deError(dudosa) ?? TEXTOS.repetir), registro: { ...registro, funcion: "aclarar" } };
    }

    // Contestó a un PDF pendiente y no se entendió (ni pidió el PDF, ni consultó datos, ni dio un
    // precio): se le insiste UNA vez; a la segunda se olvida el pendiente y se le pide completo.
    if (pdfPendiente !== undefined && !aclaracion && !/[0-9]/.test(texto)
      && !conversacion.ejecuciones.some((e) => e.nombre !== "buscar_productos" && codigoDeError(e.resultado) === undefined)
      && finDePdf(conversacion.ejecuciones) === null) {
      const intencion = intencionCerrada(textoVisible(texto));
      if (intencion === null || intencion === "ACLARAR" || intencion === "NO_DISPONIBLE" || intencion === "SIN_DATO") {
        const { texto, funcion } = pdfPendiente.insistido ? await olvidarPdf()
          : await preguntarPorPdf(pdfPendiente.parametros, TEXTOS.pdfDeQue, "pdf_de_que");
        return { texto, registro: { ...registro, funcion } };
      }
    }

    // Una pregunta en la que el modelo no pidió nada (un saludo, «anotá…») no reemplaza la
    // consulta anterior, aunque el servidor haya buscado antes. Si contesta solo con la
    // búsqueda previa (un precio), se recuerda abajo, cuando su texto pasa la guarda.
    if (propias.length > 0) recordar();

    // ---- PDF a pedido: el texto es siempre del servidor.
    const fin = finDePdf(conversacion.ejecuciones);
    if (fin !== null) {
      return "pdf" in fin ? { texto: "", registro, pdf: fin.pdf } : { texto: fin.texto, registro: { ...registro, funcion: fin.funcion } };
    }
    // Pidió un PDF y el modelo terminó sin pedirlo: lo que haya redactado («ya se lo preparo»)
    // no se envía. Si consultó datos, van con la plantilla; si no, se le pide el pedido completo.
    // Las demás intenciones cerradas (un saludo, «solo consulto») siguen su camino.
    if (ofrecePdf && (pidePdf(pregunta) || /\bpdf\b/i.test(texto))) {
      const intencion = intencionCerrada(textoVisible(texto));
      if (intencion === null || intencion === "ACLARAR" || intencion === "NO_DISPONIBLE") {
        const datos = resultados.filter((r) => r.nombre !== "buscar_productos");
        const plantilla = armarPlantilla(datos, hoy, detalle);
        return { texto: plantilla === null ? TEXTOS.pdfRepetir : sinPalabrasProhibidas(plantilla), registro: { ...registro, funcion: "pdf_repetir" } };
      }
    }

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

    // ---- Lo que nombró no existe. Un «solo consulto» o un saludo siguen su camino.
    const intencion = intencionCerrada(visible);
    if (sugerencia !== null && (intencion === null || intencion === "ACLARAR")) {
      const { nombres, opciones } = sugerencia;
      return {
        texto: sinPalabrasProhibidas(quisoDecir(nombres, opciones !== null)), registro: { ...registro, funcion: "aclarar" },
        ...(opciones === null ? {} : { aclaracion: opciones }),
      };
    }

    // ---- Todas las consultas dieron error (A2-16): no hay ningún dato, así que el modelo no
    // redacta. El texto sale del código del error; el último es el que el modelo no pudo corregir.
    const fallidas = errores(conversacion.ejecuciones);
    const delError = fallidas.map(deError).findLast((t) => t !== null);
    if (delError) return { texto: sinPalabrasProhibidas(delError), registro };

    // ---- Intención cerrada (A2-16): el modelo eligió una clave y el texto es del servidor.
    // Una clave nunca se envía tal cual, se haya consultado o no.
    if (intencion !== null) {
      const { texto: clave, funcion } = INTENCIONES[intencion];
      const formato = intencion === "NO_DISPONIBLE" ? formatoPedido(pregunta) : null;
      return { texto: formato === null ? TEXTOS[clave] : noDisponible(formato), registro: { ...registro, funcion } };
    }

    // Un error sin texto propio (argumentos que el modelo armó mal): que el dueño lo pregunte de nuevo.
    if (fallidas.length > 0) return { texto: TEXTOS.repetir, registro };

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
      recordar();
    }

    const deRespaldo = () => armarPlantilla(resultados, hoy, detalle) ?? TEXTOS.sinDato;

    // Un día sin movimientos: lo dice el servidor, no un «ganó Q0» del modelo.
    if (resultados.some((r) => sinMovimientos(r.nombre, r.resultado, hoy) !== null)) {
      return { texto: sinPalabrasProhibidas(deRespaldo()), registro };
    }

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
}
