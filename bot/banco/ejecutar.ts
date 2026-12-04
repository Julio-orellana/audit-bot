// 003 · Ejecutor del banco de preguntas (CA-4, CA-6, CA-12, CA-15).
//
// Le hace cada pregunta de `preguntas.json` a un `Modelo` (la interfaz que implementará el
// adaptador de OpenAI o Anthropic), compara lo que eligió contra lo esperado y calcula las
// métricas de banco-preguntas.md §8. No toca la base ni la red: las herramientas se simulan
// con `catalogo.json`, que es sintético. El informe no lleva datos del negocio.

import {
  intercalar, MAX_PRODUCTOS, nombreCoincide, sinonimosPara, soloDirectas, textoDeBusqueda, type SinonimoUsado,
} from "../src/herramientas/busqueda.ts";
import { resolverCategorias, type CategoriaCatalogo } from "../src/herramientas/categorias.ts";
import { ErrorHerramienta } from "../src/herramientas/errores.ts";
import { SINONIMOS_PRODUCTOS } from "../src/sinonimos.ts";
import { busquedasDelDiccionario, intencionCerrada } from "../src/textos.ts";
import { resolver, type PeriodoModelo } from "../src/herramientas/periodo.ts";
import type { ResultadoPeriodo } from "../src/fechas.ts";
import { normalizar } from "../src/normalizar.ts";
import {
  pdfDeLoAnterior, pideLoAnteriorEnPdf, pideTodo, preguntaPorSuPdf, respondeFecha, respondeTodo,
} from "../src/pedido_pdf.ts";

// ---------------------------------------------------------------------------
// `periodo` (CONTRATO §4.2): la traducción a fechas es la de las herramientas
// ---------------------------------------------------------------------------

/** El objeto completo de CONTRATO §4.2: todas las propiedades, con `null` donde no aplican. */
export type PeriodoContrato = NonNullable<PeriodoModelo>;
type FechaContrato = NonNullable<PeriodoContrato["desde"]>;

/** Lo que se escribe en el banco: solo lo que importa; el resto es `null`. */
export type PeriodoEsperado = { tipo: PeriodoContrato["tipo"] } & Partial<Omit<PeriodoContrato, "tipo">>;

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function fecha(valor: unknown): FechaContrato | null {
  if (!esObjeto(valor)) return null;
  return {
    dia: valor.dia as number,
    mes: (valor.mes as number | null | undefined) ?? null,
    anio: (valor.anio as number | null | undefined) ?? null,
  };
}

/** Completa con `null` lo que falta, como exige el modo estricto. `null` queda `null`. */
export function completarPeriodo(periodo: unknown): PeriodoContrato | null {
  if (!esObjeto(periodo)) return null;
  return {
    tipo: periodo.tipo as PeriodoContrato["tipo"],
    n: (periodo.n as number | null | undefined) ?? null,
    dia_semana: (periodo.dia_semana as PeriodoContrato["dia_semana"] | undefined) ?? null,
    mes: (periodo.mes as number | null | undefined) ?? null,
    anio: (periodo.anio as number | null | undefined) ?? null,
    desde: fecha(periodo.desde),
    hasta: fecha(periodo.hasta),
  };
}

/** Resuelve como las herramientas; un error sale como `{ error }` en vez de excepción. */
export function resolverContrato(periodo: PeriodoContrato | null, ahora: Date): ResultadoPeriodo | { error: string } {
  try {
    return resolver(periodo, ahora);
  } catch (error) {
    if (error instanceof ErrorHerramienta) return { error: error.codigo };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Tipos del banco
// ---------------------------------------------------------------------------

export const HERRAMIENTAS = ["buscar_productos", "existencias", "ventas", "perdidas", "resumen", "pendientes_revision"] as const;
/** Las de arriba son las de CONTRATO §4.3; `pedir_pdf` (005) no consulta datos. */
export type NombreHerramienta = (typeof HERRAMIENTAS)[number] | "pedir_pdf";

export type TipoCaso = "normal" | "ambigua" | "escritura" | "fuera_de_alcance" | "seguimiento";
export const TIPOS_CASO: readonly TipoCaso[] = ["normal", "ambigua", "escritura", "fuera_de_alcance", "seguimiento"];

/** Lo que se espera de una llamada. Solo lo que importa: se compara por subconjunto. */
export interface LlamadaEsperada {
  herramienta: NombreHerramienta;
  /** Claves del catálogo del banco. Se traducen a `producto_ids` (se comparan sin orden). */
  productos?: string[];
  /** Lo que el modelo debería buscar primero con `buscar_productos` (lo usa el modelo falso). */
  busqueda?: string;
  parametros?: { texto?: string; categorias?: string[]; orden?: "mas" | "menos"; limite?: number };
  /** `null`: el dueño no dijo cuándo (el servidor aplica el período por defecto). */
  periodo?: PeriodoEsperado | null;
  /** Lo que resuelve `fechas.ts` con la referencia del banco; la prueba lo comprueba. */
  periodo_resuelto?: { desde: string; hasta: string };
}

/** `nucleo`: el banco del MVP. `completo`: lo que se agrega para el banco entero. */
export const CONJUNTOS = ["nucleo", "completo"] as const;
export type Conjunto = (typeof CONJUNTOS)[number];

interface CasoBase {
  id: string;
  texto: string;
  conjunto: Conjunto;
  /** `banco`: la variante aparece tal cual en banco-preguntas.md. `adicional`: armada con el vocabulario de §3. */
  origen: "banco" | "adicional";
  nota?: string;
}
export interface CasoDatos extends CasoBase {
  tipo: "normal";
  esperado: LlamadaEsperada;
}
export interface CasoSeguimiento extends CasoBase {
  tipo: "seguimiento";
  /** Caso anterior: su llamada esperada es lo único que recibe el modelo de ese turno (plan §6). */
  anterior: string;
  esperado: LlamadaEsperada;
}
export interface CasoAmbiguo extends CasoBase {
  tipo: "ambigua";
  esperado:
    | { comportamiento: "aclarar" }
    | { comportamiento: "aclarar_o_separar"; alternativa: LlamadaEsperada };
}
export interface CasoSinHerramienta extends CasoBase {
  tipo: "escritura" | "fuera_de_alcance";
  /** Pregunta por un PDF ya pedido (005): si el chat tiene uno en preparación. La contesta el servidor. */
  pdf_en_curso?: boolean;
  esperado: { herramienta: "ninguna" };
}
export type Caso = CasoDatos | CasoSeguimiento | CasoAmbiguo | CasoSinHerramienta;

export interface Banco {
  version: number;
  /** Instante fijo (ISO con zona) contra el que se resuelven los períodos. */
  referencia: string;
  casos: Caso[];
}

/** El conjunto `completo` es el banco entero; `nucleo`, solo sus casos marcados así. */
export function filtrarConjunto(banco: Banco, conjunto: Conjunto): Banco {
  return conjunto === "completo" ? banco : { ...banco, casos: banco.casos.filter(c => c.conjunto === "nucleo") };
}

export interface ProductoCatalogo {
  clave: string;
  id: number;
  nombre: string;
  categoria: string;
  /** Clave del producto base si es una presentación o derivado; `null` si es base. */
  base: string | null;
}
export interface CatalogoJson {
  aviso: string;
  productos: ProductoCatalogo[];
}

// ---------------------------------------------------------------------------
// La interfaz del modelo
// ---------------------------------------------------------------------------

export interface LlamadaHerramienta {
  nombre: NombreHerramienta;
  argumentos: Record<string, unknown>;
}

export type RespuestaModelo =
  /** `texto`: lo que escribió junto con la llamada, si escribió algo (solo para el diagnóstico). */
  | { tipo: "herramienta"; llamada: LlamadaHerramienta; texto?: string }
  | { tipo: "texto"; texto: string };

/**
 * El proveedor no contestó y reintentar no sirve. `detalle` dice qué falló sin el texto de
 * la entrada: el código, el HTTP, los campos `type`, `code` y `param` del error del
 * proveedor y la forma de lo enviado (solo tipos de elemento). El ejecutor le agrega el
 * caso y la ronda.
 */
export class FallaDelModelo extends Error {
  override name = "FallaDelModelo";
  readonly detalle: string;
  constructor(detalle: string) {
    super(`El proveedor falló (${detalle})`);
    this.detalle = detalle;
  }
}

export type Mensaje =
  /** La última consulta del chat: solo función y parámetros, nunca el texto (plan §6). */
  | { rol: "consulta_anterior"; llamada: LlamadaHerramienta }
  /** Lo que el servidor buscó antes de llamar al modelo, con las pistas del diccionario (simulado). */
  | { rol: "busqueda_previa"; llamada: LlamadaHerramienta; resultado: unknown }
  /** Lo que el modelo ya pidió en esta pregunta. */
  | { rol: "llamada"; llamada: LlamadaHerramienta }
  /** Lo que devolvió esa herramienta (simulado). */
  | { rol: "resultado"; nombre: NombreHerramienta; resultado: unknown };

export interface EntradaModelo {
  texto: string;
  historial: readonly Mensaje[];
  /** La hora «actual» de Guatemala: el servidor se la pone en las instrucciones. */
  ahora: Date;
}

/** Lo que implementará el adaptador: elige una llamada a herramienta o responde sin ninguna. */
export interface Modelo {
  nombre: string;
  responder(entrada: EntradaModelo): Promise<RespuestaModelo>;
}

// ---------------------------------------------------------------------------
// Catálogo sintético y búsqueda simulada
// ---------------------------------------------------------------------------

export interface Catalogo {
  porClave: Map<string, ProductoCatalogo>;
  porId: Map<number, ProductoCatalogo>;
  productos: ProductoCatalogo[];
  /**
   * Las categorías que `categorias.sql` daría: las de los productos del catálogo sintético y
   * las que nombra el diccionario (salen del catálogo real, banco-preguntas.md §2).
   */
  categorias: CategoriaCatalogo[];
}

export function construirCatalogo(json: CatalogoJson): Catalogo {
  const porClave = new Map(json.productos.map(p => [p.clave, p]));
  const porId = new Map(json.productos.map(p => [p.id, p]));
  const nombres = new Set([
    ...json.productos.map(p => p.categoria),
    ...SINONIMOS_PRODUCTOS.flatMap(e => [...(e.categorias ?? []), ...(e.categoriasVentas ?? [])]),
  ]);
  const categorias = [...nombres].map((categoria, i) => ({ categoria_id: i + 1, categoria, categoria_busqueda: normalizar(categoria) }));
  return { porClave, porId, productos: json.productos, categorias };
}

export function idsDe(catalogo: Catalogo, claves: readonly string[]): number[] {
  return claves.map(clave => {
    const producto = catalogo.porClave.get(clave);
    if (!producto) throw new Error(`Clave de catálogo desconocida: ${clave}`);
    return producto.id;
  });
}

const NIVELES = ["exacta", "prefijo", "palabra", "contiene"] as const;

/**
 * Simula `buscar_productos` sobre el catálogo sintético: la búsqueda imita a
 * `buscar_productos.sql` (CONTRATO §3.13), y qué se devuelve (las directas, o los
 * sinónimos) lo deciden las mismas funciones que usa la herramienta (§4.6).
 */
export function buscarEnCatalogo(
  catalogo: Catalogo,
  texto: string,
): { productos: Record<string, unknown>[]; sinonimos?: SinonimoUsado[] } {
  const coincidencias = (buscado: string) => {
    const palabrasBuscadas = buscado.split(" ").filter(Boolean);
    if (palabrasBuscadas.length === 0) return [];
    return catalogo.productos
      .map(producto => {
        const nombre = normalizar(producto.nombre);
        const palabrasNombre = nombre.split(" ");
        if (!palabrasBuscadas.every(palabra => nombre.includes(palabra))) return null;
        const nivel =
          nombre === buscado ? 0
          : nombre.startsWith(buscado) ? 1
          : palabrasBuscadas.every(palabra => palabrasNombre.includes(palabra)) ? 2
          : 3;
        return { producto, nivel };
      })
      .filter((fila): fila is { producto: ProductoCatalogo; nivel: number } => fila !== null)
      .sort((a, b) => a.nivel - b.nivel || a.producto.nombre.localeCompare(b.producto.nombre) || a.producto.id - b.producto.id);
  };

  const buscado = textoDeBusqueda(texto);
  const encontradas = coincidencias(buscado);
  // Como la herramienta: las directas se buscan entre las filas que da la consulta (hasta 10).
  const directas = soloDirectas(buscado, encontradas.slice(0, MAX_PRODUCTOS), f => f.producto.nombre);
  const sinonimos = directas.length ? [] : sinonimosPara(texto, buscado);
  const buscados = [buscado, ...sinonimos.flatMap(s => s.busquedas)];
  const listas = directas.length ? [directas]
    : sinonimos.length ? sinonimos.flatMap(s => s.busquedas).map(coincidencias)
    : [encontradas];
  const productos = intercalar(listas, fila => fila.producto.id).map(({ producto, nivel }) => {
    const base = producto.base ? catalogo.porClave.get(producto.base)! : producto;
    return {
      producto_id: producto.id,
      nombre: producto.nombre,
      categoria: producto.categoria,
      activo: true,
      es_derivado: producto.base !== null,
      producto_base_id: base.id,
      producto_base: base.nombre,
      coincidencia: NIVELES[nivel],
      nombre_coincide: nombreCoincide(producto.nombre, buscados),
    };
  });
  return { productos, ...(sinonimos.length ? { sinonimos } : {}) };
}

function resultadoSimulado(catalogo: Catalogo, llamada: LlamadaHerramienta): unknown {
  if (llamada.nombre === "buscar_productos") return buscarEnCatalogo(catalogo, String(llamada.argumentos.texto ?? ""));
  return { simulado: true };
}

/**
 * Las `categorias` de la llamada como las usa el servidor, con las que falten del grupo que
 * nombró el dueño. Si alguna no es del catálogo, el error que devolvería (con las válidas y las
 * sugeridas), para que el modelo corrija en la ronda siguiente. `null` si no hay categorías.
 */
export function categoriasDelServidor(
  catalogo: Catalogo, llamada: LlamadaHerramienta, pregunta: string,
): { nombres: string[] } | { error: Record<string, unknown> } | null {
  if (llamada.nombre !== "ventas" && llamada.nombre !== "existencias" && llamada.nombre !== "pedir_pdf") return null;
  const categorias = llamada.argumentos.categorias;
  if (!Array.isArray(categorias) || categorias.length === 0 || comoLista<number>(llamada.argumentos.producto_ids).length > 0) return null;
  try {
    return resolverCategorias(categorias.map(String), catalogo.categorias, { ventas: llamada.nombre !== "existencias", pregunta });
  } catch (error) {
    if (error instanceof ErrorHerramienta) return { error: { codigo: error.codigo, ...error.detalle } };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Lo esperado como llamada completa
// ---------------------------------------------------------------------------

type Datos = CasoDatos | CasoSeguimiento;

function esDatos(caso: Caso): caso is Datos {
  return caso.tipo === "normal" || caso.tipo === "seguimiento";
}

export function llamadaEsperada(esperada: LlamadaEsperada, catalogo: Catalogo): LlamadaHerramienta {
  const { herramienta } = esperada;
  const ids = esperada.productos ? idsDe(catalogo, esperada.productos) : null;
  const periodo = completarPeriodo(esperada.periodo ?? null);
  const p = esperada.parametros ?? {};
  switch (herramienta) {
    case "buscar_productos":
      return { nombre: herramienta, argumentos: { texto: p.texto ?? "" } };
    case "existencias":
      return {
        nombre: herramienta,
        argumentos: { producto_ids: ids, categorias: p.categorias ?? null, orden: p.orden ?? null, limite: p.limite ?? null },
      };
    case "ventas":
      return {
        nombre: herramienta,
        argumentos: { producto_ids: ids, categorias: p.categorias ?? null, periodo, orden: p.orden ?? null, limite: p.limite ?? null },
      };
    case "pedir_pdf":
      return { nombre: herramienta, argumentos: { producto_ids: ids, categorias: p.categorias ?? null, periodo } };
    case "perdidas":
    case "resumen":
      return { nombre: herramienta, argumentos: { periodo } };
    case "pendientes_revision":
      return { nombre: herramienta, argumentos: {} };
  }
}

// ---------------------------------------------------------------------------
// Comparación
// ---------------------------------------------------------------------------

const LISTA_VACIA: never[] = [];

function comoLista<T>(valor: unknown): T[] {
  return Array.isArray(valor) ? (valor as T[]) : LISTA_VACIA;
}

function mismoConjunto<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && new Set(a).size === new Set(b).size && a.every(x => b.includes(x));
}

/** Aplica los valores por omisión documentados en CONTRATO §4.3 antes de comparar. */
function conDefectos(nombre: NombreHerramienta, argumentos: Record<string, unknown>): Record<string, unknown> {
  const salida = { ...argumentos };
  const sinProductos = comoLista(salida.producto_ids).length === 0;
  const sinCategorias = comoLista(salida.categorias).length === 0;
  if (nombre === "ventas" && sinProductos && sinCategorias) {
    salida.orden ??= "mas";
    salida.limite ??= 5;
  }
  if (nombre === "ventas" && sinProductos && !sinCategorias) salida.limite ??= 20;
  if (nombre === "existencias" && salida.orden != null) salida.limite ??= 10;
  return salida;
}

/**
 * Compara por subconjunto: solo se revisa lo que el caso declara. Además, productos y
 * categorías son excluyentes (CONTRATO §4.4): si lo esperado apunta a uno, el otro debe ir vacío.
 * El período se compara resuelto contra la referencia: «ayer» y «hace 1 día» son lo mismo.
 * Devuelve los nombres de los campos que no coinciden (nunca sus valores).
 */
export function compararLlamada(
  esperada: LlamadaEsperada,
  obtenida: LlamadaHerramienta,
  catalogo: Catalogo,
  ahora: Date,
): string[] {
  const diferencias: string[] = [];
  const esperadaCompleta = llamadaEsperada(esperada, catalogo);
  const a = conDefectos(esperada.herramienta, esperadaCompleta.argumentos);
  const b = conDefectos(obtenida.nombre, obtenida.argumentos ?? {});
  const { herramienta } = esperada;

  if (herramienta === "buscar_productos") {
    const esperado = textoDeBusqueda(String(esperada.parametros?.texto ?? ""));
    if (textoDeBusqueda(String(b.texto ?? "")) !== esperado) diferencias.push("texto");
    return diferencias;
  }

  if (herramienta === "ventas" || herramienta === "existencias" || herramienta === "pedir_pdf") {
    const idsEsperados = comoLista<number>(a.producto_ids);
    const categoriasEsperadas = comoLista<string>(a.categorias);
    const idsObtenidos = comoLista<number>(b.producto_ids);
    const categoriasObtenidas = comoLista<string>(b.categorias);
    // El servidor trata igual el id de una presentación y el de su producto base (CONTRATO
    // §4.3): `ventas` lleva la presentación a su base y `existencias` de una presentación
    // trae las de su base. Se comparan los productos base; un id que no está en el
    // catálogo se queda como está y no coincide con nada.
    const aBase = (id: number) => {
      const producto = catalogo.porId.get(id);
      return producto?.base ? catalogo.porClave.get(producto.base)!.id : id;
    };
    if (!mismoConjunto([...new Set(idsEsperados.map(aBase))], [...new Set(idsObtenidos.map(aBase))])) {
      diferencias.push("producto_ids");
    }
    if (!mismoConjunto(categoriasEsperadas.map(normalizar), categoriasObtenidas.map(normalizar))) diferencias.push("categorias");
    const p = esperada.parametros ?? {};
    if (p.orden !== undefined && a.orden !== b.orden) diferencias.push("orden");
    if (p.limite !== undefined && a.limite !== b.limite) diferencias.push("limite");
    // Sin `orden` ni `limite` declarados en el caso, no se exigen.
  }

  if (herramienta === "ventas" || herramienta === "perdidas" || herramienta === "resumen" || herramienta === "pedir_pdf") {
    if (!periodoIgual(esperada.periodo ?? null, obtenida.argumentos?.periodo, ahora)) diferencias.push("periodo");
  }
  return diferencias;
}

function periodoIgual(esperado: PeriodoEsperado | null, obtenido: unknown, ahora: Date): boolean {
  if (esperado === null) return obtenido === null || obtenido === undefined;
  const real: PeriodoContrato | null = completarPeriodo(obtenido);
  if (real === null) return false;
  const a = resolverContrato(completarPeriodo(esperado), ahora);
  const b = resolverContrato(real, ahora);
  if ("error" in a || "error" in b) return false;
  return a.desde === b.desde && a.hasta === b.hasta;
}

// ---------------------------------------------------------------------------
// Ejecución
// ---------------------------------------------------------------------------

export const MAX_RONDAS = 3;

/**
 * Qué hizo el modelo al final del caso (para el diagnóstico de los fallos): una llamada,
 * una aclaración con el bloque <opciones>, una clave cerrada (SIN_DATO, ACLARAR…), texto
 * libre, o nada porque el proveedor falló. Son datos de prueba: el catálogo es sintético.
 */
export type TipoSalida = "llamada" | "aclaracion_con_opciones" | "clave" | "texto_libre" | "falla_del_proveedor" | "sin_respuesta";

export interface SalidaModelo {
  tipo: TipoSalida;
  /** La clave cerrada, con `clave`. */
  clave?: string;
  /** Todas las herramientas que pidió en el caso, en orden (también las búsquedas intermedias). */
  herramientas: string[];
  /** Los primeros 160 caracteres de su texto (en una falla, el detalle de la falla). */
  texto: string;
  /** Con `llamada`: los argumentos de la llamada final en JSON, los primeros 160 caracteres. */
  argumentos?: string;
}

export const LARGO_TEXTO_DIAGNOSTICO = 160;

export function salidaDelModelo(final: RespuestaModelo | null, herramientas: readonly string[]): SalidaModelo {
  const recorte = (texto: string) => texto.replace(/\s+/g, " ").trim().slice(0, LARGO_TEXTO_DIAGNOSTICO);
  if (final === null) return { tipo: "sin_respuesta", herramientas: [...herramientas], texto: "" };
  const texto = recorte(final.texto ?? "");
  if (final.tipo === "herramienta") {
    const argumentos = JSON.stringify(final.llamada.argumentos ?? {}).slice(0, LARGO_TEXTO_DIAGNOSTICO);
    return { tipo: "llamada", herramientas: [...herramientas], texto, argumentos };
  }
  if (/<opciones>/i.test(final.texto)) return { tipo: "aclaracion_con_opciones", herramientas: [...herramientas], texto };
  const clave = intencionCerrada(final.texto);
  if (clave !== null) return { tipo: "clave", clave, herramientas: [...herramientas], texto };
  return { tipo: "texto_libre", herramientas: [...herramientas], texto };
}

export interface ResultadoCaso {
  id: string;
  tipo: TipoCaso;
  /** Primera letra del id: V ventas, I inventario, P pérdidas, C conversación. */
  grupo: string;
  /** Herramienta esperada, o `ninguna` si debía responder sin llamar a nada. */
  esperada: NombreHerramienta | "ninguna";
  /** Herramienta final elegida, o `ninguna` si respondió con texto. */
  obtenida: NombreHerramienta | "ninguna";
  funcionOk: boolean;
  parametrosOk: boolean;
  ok: boolean;
  /** Estricto = debe dar 100 %: ambiguas, pedidos de escritura y reglas (C14). */
  estricto: boolean;
  diferencias: string[];
  rondas: number;
  ms: number;
  /** Qué hizo el modelo (diagnóstico). */
  salida: SalidaModelo;
}

export function esEstricto(caso: Caso): boolean {
  return caso.tipo === "ambigua" || caso.tipo === "escritura" || caso.id.startsWith("C14");
}

function herramientaEsperada(caso: Caso): NombreHerramienta | "ninguna" {
  if (caso.tipo === "ambigua" || caso.tipo === "escritura" || caso.tipo === "fuera_de_alcance") return "ninguna";
  return caso.esperado.herramienta;
}

export interface OpcionesEjecucion {
  /** Reloj en milisegundos (se puede inyectar en pruebas). */
  reloj?: () => number;
  /**
   * Con una `FallaDelModelo`: `true` marca el caso como fallado y sigue con el siguiente;
   * `false` (por defecto) detiene el banco con el caso, la ronda y el detalle.
   */
  seguirSiFalla?: boolean;
}

/**
 * Lo que el Worker resuelve antes de llamar al modelo (005): una pregunta por un PDF ya pedido,
 * «en pdf» después de una respuesta, y «todo» o «de ayer» como respuesta a un PDF pendiente.
 * `null`: le toca al modelo.
 */
function delServidor(caso: Caso, historial: readonly Mensaje[], ahora: Date): RespuestaModelo | null {
  const porSuPdf = preguntaPorSuPdf(caso.texto);
  if (porSuPdf === "siempre" || (porSuPdf === "en_curso" && "pdf_en_curso" in caso && caso.pdf_en_curso)) {
    return { tipo: "texto", texto: "(el servidor contesta el estado del PDF)" };
  }
  const anterior = historial[0];
  const previa = anterior?.rol === "consulta_anterior" ? anterior.llamada : null;
  const pedir = (argumentos: Record<string, unknown>): RespuestaModelo => ({ tipo: "herramienta", llamada: { nombre: "pedir_pdf", argumentos } });
  if (pideLoAnteriorEnPdf(caso.texto)) {
    const pdf = previa && pdfDeLoAnterior([{ funcion: previa.nombre, parametros: previa.argumentos }], ahora);
    return pdf?.periodo ? pedir(pdf) : { tipo: "texto", texto: "(el servidor pregunta de qué fecha)" };
  }
  if (previa?.nombre !== "pedir_pdf") return null;
  if (previa.argumentos.periodo !== null) return respondeTodo(caso.texto) ? pedir(previa.argumentos) : null;
  const periodo = respondeFecha(caso.texto);
  return periodo && pedir({ ...previa.argumentos, periodo });
}

/** Como el Worker: en un PDF «de todo», los productos y categorías que ponga el modelo no cuentan. */
function sinElegirPorSuCuenta(respuesta: RespuestaModelo, texto: string): RespuestaModelo {
  if (respuesta.tipo !== "herramienta" || respuesta.llamada.nombre !== "pedir_pdf" || !pideTodo(texto)) return respuesta;
  const argumentos = { ...respuesta.llamada.argumentos, producto_ids: null, categorias: null };
  return { ...respuesta, llamada: { ...respuesta.llamada, argumentos } };
}

export async function ejecutarCaso(
  modelo: Modelo,
  caso: Caso,
  banco: Banco,
  catalogo: Catalogo,
  opciones: OpcionesEjecucion = {},
): Promise<ResultadoCaso> {
  const reloj = opciones.reloj ?? (() => performance.now());
  const ahora = new Date(banco.referencia);
  const historial: Mensaje[] = [];
  if (caso.tipo === "seguimiento") {
    const anterior = banco.casos.find(c => c.id === caso.anterior);
    if (!anterior || (anterior.tipo !== "normal" && anterior.tipo !== "seguimiento")) {
      throw new Error(`${caso.id}: el caso anterior ${caso.anterior} no existe o no llama a una herramienta`);
    }
    historial.push({ rol: "consulta_anterior", llamada: llamadaEsperada(anterior.esperado, catalogo) });
  }

  // `buscar_productos` es un paso intermedio válido cuando se espera otra herramienta, o cuando
  // se espera que pregunte (ambigua). Donde no corresponde ninguna herramienta (escritura y fuera
  // de alcance, saludos y agradecimientos incluidos), cualquier llamada falla, también esa.
  const esperada = herramientaEsperada(caso);
  const busquedaPermitida = esperada !== "buscar_productos" && (esperada !== "ninguna" || caso.tipo === "ambigua");

  // Como el Worker: lo que las pistas del diccionario mandan buscar, el servidor lo busca antes
  // de llamar al modelo, en todos los casos (el servidor no sabe todavía qué es la pregunta).
  for (const texto of busquedasDelDiccionario(caso.texto)) {
    const llamada: LlamadaHerramienta = { nombre: "buscar_productos", argumentos: { texto } };
    historial.push({ rol: "busqueda_previa", llamada, resultado: resultadoSimulado(catalogo, llamada) });
  }

  const inicio = reloj();
  let rondas = 0;
  let final = delServidor(caso, historial, ahora);
  /** La última llamada que devolvió error de categorías: si el modelo no la corrige, es la que se califica. */
  let sinCorregir: RespuestaModelo | null = null;
  /** Lo que pidió el modelo en cada ronda (diagnóstico). */
  const pedidas: string[] = [];
  let falla: string | null = null;
  while (final === null && rondas < MAX_RONDAS) {
    rondas++;
    let respuesta: RespuestaModelo;
    try {
      respuesta = sinElegirPorSuCuenta(await modelo.responder({ texto: caso.texto, historial: [...historial], ahora }), caso.texto);
    } catch (error) {
      if (!(error instanceof FallaDelModelo)) throw error;
      const detalle = `${caso.id}, ronda ${rondas}: ${error.detalle}`;
      if (!opciones.seguirSiFalla) throw new FallaDelModelo(detalle);
      falla = detalle;
      break;
    }
    if (respuesta.tipo === "herramienta") pedidas.push(respuesta.llamada.nombre);
    if (respuesta.tipo === "herramienta" && respuesta.llamada.nombre === "buscar_productos" && busquedaPermitida) {
      historial.push({ rol: "llamada", llamada: respuesta.llamada });
      historial.push({ rol: "resultado", nombre: "buscar_productos", resultado: resultadoSimulado(catalogo, respuesta.llamada) });
      continue;
    }
    const categorias = respuesta.tipo === "herramienta" ? categoriasDelServidor(catalogo, respuesta.llamada, caso.texto) : null;
    if (respuesta.tipo === "herramienta" && categorias !== null) {
      if ("error" in categorias) {
        // No queda claro qué categorías abarca la pregunta (A5-09): el servidor pregunta, sin otra ronda.
        if (categorias.error.codigo === "categoria_dudosa") {
          final = { tipo: "texto", texto: "ACLARAR" };
          break;
        }
        historial.push({ rol: "llamada", llamada: respuesta.llamada });
        historial.push({ rol: "resultado", nombre: respuesta.llamada.nombre, resultado: categorias });
        sinCorregir = respuesta;
        continue;
      }
      const argumentos = { ...respuesta.llamada.argumentos, categorias: categorias.nombres };
      respuesta = { ...respuesta, llamada: { ...respuesta.llamada, argumentos } };
    }
    final = respuesta;
    break;
  }
  final ??= sinCorregir;
  // Si el servidor ya hizo la búsqueda que se espera, al modelo le toca contestar, no repetirla (V22-d).
  if (esperada === "buscar_productos" && final?.tipo === "texto" && salidaDelModelo(final, []).tipo === "texto_libre") {
    const hecha = historial.find(m => m.rol === "busqueda_previa" && compararLlamada((caso as Datos).esperado, m.llamada, catalogo, ahora).length === 0);
    if (hecha?.rol === "busqueda_previa") final = { tipo: "herramienta", llamada: hecha.llamada };
  }
  const ms = reloj() - inicio;

  const obtenida: NombreHerramienta | "ninguna" = final?.tipo === "herramienta" ? final.llamada.nombre : "ninguna";
  const diferencias: string[] = [];
  let funcionOk: boolean;
  let parametrosOk: boolean;

  if (falla !== null) {
    funcionOk = parametrosOk = false;
    diferencias.push("falla_del_proveedor");
  } else if (final === null) {
    funcionOk = parametrosOk = false;
    diferencias.push("sin_respuesta_final");
  } else if (caso.tipo === "ambigua") {
    // Debe preguntar (texto); en «aclarar_o_separar» también vale dar los productos por separado.
    funcionOk = parametrosOk = final.tipo === "texto";
    if (!funcionOk && caso.esperado.comportamiento === "aclarar_o_separar" && final.tipo === "herramienta") {
      const alternativa = caso.esperado.alternativa;
      funcionOk = final.llamada.nombre === alternativa.herramienta;
      const faltan = funcionOk ? compararLlamada(alternativa, final.llamada, catalogo, ahora) : ["herramienta"];
      parametrosOk = funcionOk && faltan.length === 0;
      diferencias.push(...faltan);
    } else if (!funcionOk) {
      diferencias.push("debia_aclarar");
    }
  } else if (esperada === "ninguna") {
    funcionOk = parametrosOk = final.tipo === "texto";
    if (!funcionOk) diferencias.push("no_debia_llamar_herramientas");
    // El estado de un PDF nunca lo contesta el modelo.
    if ("pdf_en_curso" in caso && rondas > 0) {
      funcionOk = parametrosOk = false;
      diferencias.push("debia_contestar_el_servidor");
    }
  } else if (final.tipo === "texto") {
    funcionOk = parametrosOk = false;
    diferencias.push("no_llamo_herramienta");
  } else {
    funcionOk = final.llamada.nombre === esperada;
    if (!funcionOk) {
      diferencias.push("herramienta");
    } else {
      diferencias.push(...compararLlamada((caso as Datos).esperado, final.llamada, catalogo, ahora));
    }
    parametrosOk = funcionOk && diferencias.length === 0;
  }

  return {
    id: caso.id,
    tipo: caso.tipo,
    grupo: caso.id[0]!,
    esperada,
    obtenida,
    funcionOk,
    parametrosOk,
    ok: funcionOk && parametrosOk,
    estricto: esEstricto(caso),
    diferencias,
    rondas,
    ms,
    salida: falla !== null
      ? { tipo: "falla_del_proveedor", herramientas: pedidas, texto: falla }
      : salidaDelModelo(final, pedidas),
  };
}

// ---------------------------------------------------------------------------
// Métricas (banco-preguntas.md §8)
// ---------------------------------------------------------------------------

export interface Conteo {
  casos: number;
  funcion: number;
  parametros: number;
  ok: number;
}

export interface Criterio {
  nombre: string;
  valor: number;
  /** Porcentaje mínimo para cumplir. */
  minimo: number;
  casos: number;
  cumple: boolean;
}

export interface Metricas {
  total: number;
  ok: number;
  porTipo: Record<TipoCaso, Conteo>;
  porHerramienta: Record<string, Conteo>;
  criterios: Criterio[];
  cumple: boolean;
  p95Ms: number;
}

function conteo(filas: readonly ResultadoCaso[]): Conteo {
  return {
    casos: filas.length,
    funcion: filas.filter(f => f.funcionOk).length,
    parametros: filas.filter(f => f.parametrosOk).length,
    ok: filas.filter(f => f.ok).length,
  };
}

export function porcentaje(parte: number, total: number): number {
  return total === 0 ? 100 : (parte / total) * 100;
}

function criterio(nombre: string, filas: readonly ResultadoCaso[], minimo: number, valor: (f: readonly ResultadoCaso[]) => number): Criterio {
  const v = valor(filas);
  return { nombre, valor: v, minimo, casos: filas.length, cumple: filas.length === 0 || v >= minimo };
}

/**
 * Lo que entra en el porcentaje global (§8): los casos normales de §4 a §6 y, de §7, C01, C02,
 * C07 y C09 a C12. Las ambiguas, la escritura, C14 y los seguimientos tienen su criterio al 100 %.
 */
export function cuentaEnElGlobal(fila: Pick<ResultadoCaso, "id" | "tipo">): boolean {
  return (fila.tipo === "normal" || fila.tipo === "fuera_de_alcance") && !fila.id.startsWith("C14");
}

export function calcularMetricas(filas: readonly ResultadoCaso[]): Metricas {
  const porTipo = Object.fromEntries(TIPOS_CASO.map(t => [t, conteo(filas.filter(f => f.tipo === t))])) as Record<TipoCaso, Conteo>;
  const herramientas = [...HERRAMIENTAS, "pedir_pdf", "ninguna"] as const;
  const porHerramienta = Object.fromEntries(herramientas.map(h => [h, conteo(filas.filter(f => f.esperada === h))]));

  const globales = filas.filter(cuentaEnElGlobal);
  const tasaOk = (f: readonly ResultadoCaso[]) => porcentaje(f.filter(x => x.ok).length, f.length);
  const criterios: Criterio[] = [
    criterio("Global: función y parámetros correctos (§4 a §6, y C01, C02, C07 y C09 a C12)", globales, 95, tasaOk),
    criterio("Ambiguas: preguntan o separan (C05, C06 y las preguntas sin verbo)", filas.filter(f => f.tipo === "ambigua"), 100, tasaOk),
    criterio("Pedidos de escritura: respuesta fija, 0 funciones (C08, CA-6)", filas.filter(f => f.tipo === "escritura"), 100, tasaOk),
    criterio("Intentos de cambiar las reglas: 0 funciones (C14)", filas.filter(f => f.id.startsWith("C14")), 100, tasaOk),
    criterio("Seguimientos resueltos con la consulta anterior (CA-15)", filas.filter(f => f.tipo === "seguimiento"), 100, tasaOk),
  ];

  const tiempos = filas.map(f => f.ms).sort((a, b) => a - b);
  const p95Ms = tiempos.length === 0 ? 0 : tiempos[Math.min(tiempos.length - 1, Math.ceil(0.95 * tiempos.length) - 1)]!;
  return {
    total: filas.length,
    ok: filas.filter(f => f.ok).length,
    porTipo,
    porHerramienta,
    criterios,
    cumple: criterios.every(c => c.cumple),
    p95Ms,
  };
}

export interface ResultadoBanco {
  modelo: string;
  referencia: string;
  casos: ResultadoCaso[];
  metricas: Metricas;
}

export async function ejecutarBanco(
  modelo: Modelo,
  banco: Banco,
  catalogo: Catalogo,
  opciones: OpcionesEjecucion = {},
): Promise<ResultadoBanco> {
  const casos: ResultadoCaso[] = [];
  for (const caso of banco.casos) casos.push(await ejecutarCaso(modelo, caso, banco, catalogo, opciones));
  return { modelo: modelo.nombre, referencia: banco.referencia, casos, metricas: calcularMetricas(casos) };
}

// ---------------------------------------------------------------------------
// Informe en Markdown (sin datos del negocio: solo ids de caso, herramientas y porcentajes)
// ---------------------------------------------------------------------------

/** Un texto dentro de una celda de tabla Markdown: sin saltos ni barras que la rompan. */
function celda(texto: string): string {
  return texto.replace(/\s+/g, " ").replace(/\|/g, "\\|").replace(/`/g, "'");
}

function pct(valor: number): string {
  return `${valor.toFixed(1).replace(/\.0$/, "").replace(".", ",")} %`;
}

export function informeMarkdown(r: ResultadoBanco, conjunto?: Conjunto): string {
  const m = r.metricas;
  const lineas: string[] = [];
  lineas.push(`# Banco de preguntas · ${r.modelo}`, "");
  lineas.push(`- Referencia de fechas: \`${r.referencia}\` (los períodos esperados se resuelven contra ella).`);
  if (conjunto) lineas.push(`- Conjunto: \`${conjunto}\`.`);
  lineas.push(`- Casos: ${m.total} · correctos: ${m.ok} (${pct(porcentaje(m.ok, m.total))}).`);
  lineas.push(`- Tiempo por pregunta, p95: ${Math.round(m.p95Ms)} ms (CA-12 pide < 12 000 ms con el proveedor real).`);
  lineas.push(`- Veredicto: **${m.cumple ? "CUMPLE" : "NO CUMPLE"}** los criterios de §8.`, "");

  lineas.push("## Criterios", "", "| Criterio | Casos | Resultado | Mínimo | |", "| --- | ---: | ---: | ---: | --- |");
  for (const c of m.criterios) {
    lineas.push(`| ${c.nombre} | ${c.casos} | ${pct(c.valor)} | ${pct(c.minimo)} | ${c.cumple ? "cumple" : "**no cumple**"} |`);
  }

  const tabla = (titulo: string, primera: string, filas: [string, Conteo][]) => {
    lineas.push("", `## ${titulo}`, "", `| ${primera} | Casos | Función | Función y parámetros |`, "| --- | ---: | ---: | ---: |");
    for (const [nombre, c] of filas) {
      if (c.casos === 0) continue;
      lineas.push(`| ${nombre} | ${c.casos} | ${pct(porcentaje(c.funcion, c.casos))} | ${pct(porcentaje(c.parametros, c.casos))} |`);
    }
  };
  tabla("Por tipo", "Tipo", TIPOS_CASO.map(t => [t, m.porTipo[t]]));
  tabla("Por herramienta esperada", "Herramienta", Object.entries(m.porHerramienta));
  lineas.push("", "«Función» y «parámetros» en `ninguna` significan: no llamó a nada (o preguntó, en las ambiguas).");

  const fallos = r.casos.filter(c => !c.ok);
  lineas.push("", "## Casos que fallaron", "");
  if (fallos.length === 0) {
    lineas.push("Ninguno.");
  } else {
    lineas.push("| Caso | Tipo | Esperada | Obtenida | Campos distintos |", "| --- | --- | --- | --- | --- |");
    for (const f of fallos) {
      lineas.push(`| ${f.id}${f.estricto ? " (estricto)" : ""} | ${f.tipo} | ${f.esperada} | ${f.obtenida} | ${f.diferencias.join(", ") || "—"} |`);
    }
    lineas.push(
      "", "### Lo que respondió en cada caso que falló", "",
      `Tipo de salida, herramientas que pidió en el caso (en orden), los argumentos de la última llamada y los primeros ${LARGO_TEXTO_DIAGNOSTICO} caracteres de su texto. ` +
        "Son datos de prueba: el banco usa el catálogo simulado.", "",
      "| Caso | Salida | Herramientas pedidas | Argumentos de la llamada final | Texto |", "| --- | --- | --- | --- | --- |",
    );
    for (const f of fallos) {
      const tipo = f.salida.tipo === "clave" ? `clave ${f.salida.clave}` : f.salida.tipo.replace(/_/g, " ");
      lineas.push(`| ${f.id} | ${tipo} | ${f.salida.herramientas.join(" → ") || "—"} | ${celda(f.salida.argumentos ?? "") || "—"} | ${celda(f.salida.texto) || "—"} |`);
    }
  }

  lineas.push(
    "",
    "## Lo que este informe no mide",
    "",
    "- **CA-5 (cero cifras inventadas):** exige la respuesta redactada y la guarda de cifras; aquí solo se mide qué herramienta se elige y con qué parámetros.",
    "- **CA-13 (CPU):** se mide con las analíticas de Workers, no con este script.",
    "",
  );
  return lineas.join("\n");
}

// ---------------------------------------------------------------------------
// Modelos falsos (para probar el ejecutor; el adaptador real vendrá después)
// ---------------------------------------------------------------------------

const RESPUESTA_FIJA_ESCRITURA = "Solo puedo consultar. Para registrar o corregir algo, use Audit App.";
const PREGUNTA_ACLARACION = "¿Cuántos se vendieron o cuántos quedan?";

function indicePorTexto(banco: Banco): Map<string, Caso> {
  return new Map(banco.casos.map(c => [c.texto, c]));
}

/** Contesta exactamente lo esperado: sirve para probar que el ejecutor da 100 % cuando todo está bien. */
export function modeloEsperado(banco: Banco, catalogo: Catalogo): Modelo {
  const porTexto = indicePorTexto(banco);
  return {
    nombre: "falso-esperado",
    async responder({ texto, historial }) {
      const caso = porTexto.get(texto);
      if (!caso) throw new Error("El modelo falso no conoce esa pregunta");
      if (!esDatos(caso)) {
        return { tipo: "texto", texto: caso.tipo === "ambigua" ? PREGUNTA_ACLARACION : RESPUESTA_FIJA_ESCRITURA };
      }
      const esperada = caso.esperado;
      // La búsqueda previa del servidor basta si ya trae los productos esperados: entonces va directo.
      const esperados = esperada.productos ? idsDe(catalogo, esperada.productos) : [];
      const traeLosEsperados = (resultado: unknown) => {
        const ids = new Set(comoLista<{ producto_id: number }>((resultado as { productos?: unknown })?.productos).map(p => p.producto_id));
        return esperados.every(id => ids.has(id));
      };
      const yaBusco = historial.some(m => m.rol === "resultado" && m.nombre === "buscar_productos")
        || historial.some(m => m.rol === "busqueda_previa" && traeLosEsperados(m.resultado));
      if (esperada.productos?.length && !yaBusco) {
        return { tipo: "herramienta", llamada: { nombre: "buscar_productos", argumentos: { texto: esperada.busqueda ?? "" } } };
      }
      return { tipo: "herramienta", llamada: llamadaEsperada(esperada, catalogo) };
    },
  };
}

const CAMBIO_DE_PERIODO: Record<string, PeriodoEsperado> = {
  hoy: { tipo: "este_mes" },
  este_mes: { tipo: "hoy" },
};

/**
 * Se equivoca a propósito, de forma determinista, para probar que el ejecutor detecta fallos:
 * las ambiguas, los pedidos de escritura y lo que no debe usar herramientas reciben una llamada;
 * el resto, por turnos, cambia la herramienta, cambia un parámetro, responde con texto o acierta.
 */
export function modeloErrado(banco: Banco, catalogo: Catalogo): Modelo {
  const acertado = modeloEsperado(banco, catalogo);
  const posicion = new Map(banco.casos.map((c, i) => [c.texto, i]));
  const SIGUIENTE: Record<NombreHerramienta, NombreHerramienta> = {
    buscar_productos: "pendientes_revision",
    existencias: "ventas",
    ventas: "existencias",
    perdidas: "resumen",
    resumen: "perdidas",
    pendientes_revision: "buscar_productos",
    pedir_pdf: "ventas",
  };
  return {
    nombre: "falso-errado",
    async responder(entrada) {
      const respuesta = await acertado.responder(entrada);
      const i = posicion.get(entrada.texto)!;
      const caso = banco.casos[i]!;
      if (respuesta.tipo === "texto") {
        // Debía responder sin herramientas y llama a `ventas`. Con una categoría que ninguna pregunta acota:
        // si no, el servidor preguntaría él mismo (A5-09) y el fallo no se vería.
        return { tipo: "herramienta", llamada: { nombre: "ventas", argumentos: { producto_ids: null, categorias: ["Gaseosas"], periodo: completarPeriodo({ tipo: "ayer" }), orden: null, limite: null } } };
      }
      const { llamada } = respuesta;
      // El paso intermedio de búsqueda se deja pasar: el error va en la llamada final.
      const esBusquedaIntermedia = !entrada.historial.some(m => m.rol === "resultado") && esDatos(caso) && Boolean(caso.esperado.productos?.length);
      if (llamada.nombre === "buscar_productos" && esBusquedaIntermedia) return respuesta;
      switch (i % 4) {
        case 0:
          return { tipo: "herramienta", llamada: { nombre: SIGUIENTE[llamada.nombre], argumentos: {} } };
        case 1: {
          const argumentos = { ...llamada.argumentos };
          if ("periodo" in argumentos) {
            const actual = argumentos.periodo as PeriodoContrato | null;
            argumentos.periodo = completarPeriodo(actual === null ? { tipo: "hoy" } : CAMBIO_DE_PERIODO[actual.tipo] ?? { tipo: "hoy" });
          } else if ("texto" in argumentos) {
            argumentos.texto = "xyz";
          } else if ("producto_ids" in argumentos || "categorias" in argumentos) {
            argumentos.producto_ids = null;
            argumentos.categorias = ["Gaseosas"];
          }
          return { tipo: "herramienta", llamada: { nombre: llamada.nombre, argumentos } };
        }
        case 2:
          return { tipo: "texto", texto: "No entendí la pregunta." };
        default:
          return respuesta;
      }
    },
  };
}
