/**
 * Consultas compartidas de `db/consultas/*.sql` para el bot (`pg` por Hyperdrive).
 *
 * Los .sql se incrustan en el build con la regla `Text` de wrangler.toml: Workers no
 * lee archivos en tiempo de ejecución. Cada uno se traduce de `:nombre` a `$n` con las
 * reglas de `db/consultas/CONTRATO.md` §1.1, igual que `reporte/consultas.py`.
 *
 * Toda consulta corre en una transacción READ ONLY. Antes de la primera, cada conexión comprueba que es `reportes_lector` y que el contrato de la base es de la versión mayor 1
 * y no es más viejo que `VERSION_NECESARIA`.
 * Los errores salen con un código cerrado; el mensaje de la base nunca sale de aquí.
 */
import { Client, types as tiposPg, type CustomTypesConfig } from "pg";

import { registrar } from "./registro";
import type { Plazo } from "./telegram";

import buscar_productos from "../../db/consultas/buscar_productos.sql";
import categorias from "../../db/consultas/categorias.sql";
import compras_desde from "../../db/consultas/compras_desde.sql";
import confirmadas_despues from "../../db/consultas/confirmadas_despues.sql";
import corte from "../../db/consultas/corte.sql";
import existencias from "../../db/consultas/existencias.sql";
import info from "../../db/consultas/info.sql";
import inventario_bajo from "../../db/consultas/inventario_bajo.sql";
import para_revisar from "../../db/consultas/para_revisar.sql";
import perdidas from "../../db/consultas/perdidas.sql";
import registros_tardios from "../../db/consultas/registros_tardios.sql";
import resumen from "../../db/consultas/resumen.sql";
import resumen_comparado from "../../db/consultas/resumen_comparado.sql";
import resumen_por_dia from "../../db/consultas/resumen_por_dia.sql";
import ventas_por_categoria from "../../db/consultas/ventas_por_categoria.sql";
import ventas_por_producto from "../../db/consultas/ventas_por_producto.sql";
import ventas_unidades_base from "../../db/consultas/ventas_unidades_base.sql";
import recorte_para_revisar from "../../db/consultas/bot/para_revisar.sql";
import recorte_perdidas from "../../db/consultas/bot/perdidas.sql";
import recorte_ventas_por_categoria from "../../db/consultas/bot/ventas_por_categoria.sql";
import recorte_ventas_unidades_base from "../../db/consultas/bot/ventas_unidades_base.sql";

/**
 * CONTRATO §3.19: la consulta compartida, sin cambiarla, y encima el recorte del bot. Las
 * filas que sobran no salen de Postgres, y los totales son los de la consulta completa (A2-10).
 */
const recortar = (compartida: string, recorte: string) => `WITH consulta AS (\n${compartida}\n)\n${recorte}`;

/** El texto de cada .sql, tal como está en el repositorio; los cuatro últimos, con su recorte. */
export const TEXTOS_SQL = {
  buscar_productos, categorias, compras_desde, confirmadas_despues, corte, existencias, info, inventario_bajo,
  registros_tardios, resumen, resumen_comparado, resumen_por_dia, ventas_por_producto,
  para_revisar: recortar(para_revisar, recorte_para_revisar),
  perdidas: recortar(perdidas, recorte_perdidas),
  ventas_por_categoria: recortar(ventas_por_categoria, recorte_ventas_por_categoria),
  ventas_unidades_base: recortar(ventas_unidades_base, recorte_ventas_unidades_base),
} as const;

export type NombreConsulta = keyof typeof TEXTOS_SQL;

/**
 * CONTRATO §1.1. Sin la bandera `u`, `\w` de JavaScript es [A-Za-z0-9_], igual que
 * `re.ASCII` en Python: los dos traductores encuentran los mismos parámetros.
 */
export const PARAMETRO = /(?<![:\w]):([a-z_][a-z0-9_]*)/g;

const COMENTARIO = /--[^\n]*/g;
const NOMBRE_CONSULTA = /^[a-z_][a-z0-9_]*$/;

export const ROL_LECTOR = "reportes_lector";
export const VERSION_MAYOR = 1;
/** El contrato más viejo con que funcionan las consultas de arriba: `compras_desde.sql` e `inventario_bajo.sql` leen `reportes.compras()`, de la 1.2.0. */
export const VERSION_NECESARIA = "1.2.0";

/** Un archivo de `db/consultas/` no cumple el contrato (§1.1). */
export class ErrorConsulta extends Error {
  override name = "ErrorConsulta";
}

/** Los valores no corresponden a los parámetros de la consulta. */
export class ErrorParametros extends Error {
  override name = "ErrorParametros";
}

/** Códigos cerrados de las fallas de la base. Nunca llevan el mensaje de Postgres. */
export type CodigoBase =
  | "base_no_disponible"     // no se pudo conectar (o se cayó la conexión)
  | "base_rol_incorrecto"    // la conexión no es reportes_lector
  | "base_version_incompatible" // reportes.info() no es de la versión mayor 1, o es más vieja que VERSION_NECESARIA
  | "base_tiempo_agotado"    // statement_timeout (15 s) o consulta cancelada
  | "base_error";            // cualquier otra falla de la consulta

export class ErrorBase extends Error {
  override name = "ErrorBase";
  readonly codigo: CodigoBase;
  /** SQLSTATE de Postgres (p. ej. `57014`), si lo hubo. Es un código, no un texto. */
  readonly sqlstate: string | undefined;

  // Sin propiedades de parámetro: el banco carga este archivo con Node solo (`banco/cargador.ts`).
  constructor(codigo: CodigoBase, sqlstate?: string, mensaje: string = codigo) {
    super(mensaje);
    this.codigo = codigo;
    this.sqlstate = sqlstate;
  }
}

export interface Consulta {
  nombre: NombreConsulta;
  /** El .sql tal como está en el repositorio. */
  texto: string;
  /** Traducido para `pg`: `$1`, `$2`… */
  sql: string;
  /** Los nombres en el orden de sus `$n`: `parametros[0]` es `$1`. */
  parametros: readonly string[];
}

export type Valores = Readonly<Record<string, unknown>>;

/** Traduce `:nombre` a `$n`. Todas las apariciones de un nombre van al mismo `$n`. */
export function traducir(texto: string): { sql: string; parametros: string[] } {
  const parametros: string[] = [];
  const sql = texto.replace(PARAMETRO, (_uso, nombre: string) => {
    let indice = parametros.indexOf(nombre);
    if (indice < 0) indice = parametros.push(nombre) - 1;
    return `$${indice + 1}`;
  });
  return { sql, parametros };
}

/** Lo que el contrato pide de cada archivo y se puede comprobar sin la base. */
export function validarTexto(nombre: string, texto: string): void {
  if (texto.includes(";")) {
    throw new ErrorConsulta(`${nombre}.sql tiene un «;»: cada archivo es una sola sentencia, sin «;».`);
  }
  const inicio = texto.replace(COMENTARIO, "").trim().split(/\s+/, 1)[0]?.toUpperCase();
  if (inicio !== "SELECT" && inicio !== "WITH") {
    throw new ErrorConsulta(`${nombre}.sql debe ser una sentencia SELECT (puede empezar por WITH).`);
  }
}

/** Valida y traduce un texto. Exportada para probar el cargador con textos inventados. */
export function prepararConsulta<N extends string>(nombre: N, texto: string) {
  validarTexto(nombre, texto);
  const { sql, parametros } = traducir(texto);
  return { nombre, texto, sql, parametros: Object.freeze(parametros) };
}

const cache = new Map<NombreConsulta, Consulta>();

/** La consulta `db/consultas/<nombre>.sql`, validada y traducida (una vez por aislado). */
export function cargar(nombre: NombreConsulta): Consulta {
  if (typeof nombre !== "string" || !NOMBRE_CONSULTA.test(nombre) || !Object.hasOwn(TEXTOS_SQL, nombre)) {
    throw new ErrorConsulta(`No existe la consulta ${String(nombre)}.sql en db/consultas/.`);
  }
  let consulta = cache.get(nombre);
  if (!consulta) {
    consulta = prepararConsulta(nombre, TEXTOS_SQL[nombre]);
    cache.set(nombre, consulta);
  }
  return consulta;
}

/** Los nombres de todas las consultas incrustadas, en orden. */
export function nombres(): NombreConsulta[] {
  return (Object.keys(TEXTOS_SQL) as NombreConsulta[]).sort();
}

/**
 * Los valores en el orden de los `$n`. Rechaza los que faltan o sobran.
 * `null` es un valor válido (así se pasa NULL); `undefined` cuenta como que falta.
 */
export function argumentos(consulta: Consulta, valores: Valores | null = {}): unknown[] {
  const dados = valores ?? {};
  const esperados = new Set(consulta.parametros);
  const faltan = consulta.parametros.filter((p) => !Object.hasOwn(dados, p) || dados[p] === undefined).sort();
  const sobran = Object.keys(dados).filter((p) => !esperados.has(p)).sort();
  if (faltan.length || sobran.length) {
    const partes: string[] = [];
    if (faltan.length) partes.push(`faltan ${faltan.join(", ")}`);
    if (sobran.length) partes.push(`sobran ${sobran.join(", ")}`);
    const lista = [...consulta.parametros].sort().join(", ") || "ninguno";
    throw new ErrorParametros(`${consulta.nombre}.sql: ${partes.join("; ")} (espera: ${lista}).`);
  }
  return consulta.parametros.map((p) => dados[p]);
}

// ------------------------------------------------------------------ tipos (CONTRATO §1.2)

const OID = { int8: 20, numeric: 1700, date: 1082, int8Array: 1016 } as const;

function aNumero(texto: string): number {
  const numero = Number(texto);
  // Ningún valor de este proyecto pasa de 2^53 (§1.2); si pasara, mejor fallar que redondear.
  if (!Number.isSafeInteger(numero)) throw new ErrorBase("base_error");
  return numero;
}

const arregloInt8 = tiposPg.getTypeParser(OID.int8Array as number as Parameters<typeof tiposPg.getTypeParser>[0], "text") as unknown as (texto: string) => (string | null)[];

/**
 * - `date` (1082) como texto `'AAAA-MM-DD'`: el `Date` de `pg` cae a medianoche local y corre el día.
 * - `numeric` (1700) como texto (`'575.00'`): el dinero nunca pasa por `number`.
 * - `bigint` (20) con `Number()`; `bigint[]` (1016) como `number[]`.
 * - `timestamptz` queda como `Date` (instante correcto).
 */
export const TIPOS: CustomTypesConfig = {
  getTypeParser: ((oid: number, formato?: "text" | "binary") => {
    if (formato === undefined || formato === "text") {
      if (oid === OID.date || oid === OID.numeric) return (texto: string) => texto;
      if (oid === OID.int8) return aNumero;
      if (oid === OID.int8Array) {
        return (texto: string) => arregloInt8(texto).map((v) => (v === null ? null : aNumero(v)));
      }
    }
    return tiposPg.getTypeParser(oid, formato as "text");
  }) as CustomTypesConfig["getTypeParser"],
};

// ------------------------------------------------------------------ conexión

export type Fila = Record<string, unknown>;

/** Lo que necesitan las herramientas: correr una consulta por nombre. */
export interface Consultor {
  consulta<F extends Fila = Fila>(nombre: NombreConsulta, valores?: Valores): Promise<F[]>;
}

export interface Lector extends Consultor {
  una<F extends Fila = Fila>(nombre: NombreConsulta, valores?: Valores): Promise<F>;
  cerrar(): Promise<void>;
}

export interface OpcionesLector {
  /** Tiempo para abrir la conexión. Neon puede estar dormido (003 plan §9). */
  tiempoConexionMs?: number;
  /** Intentos de conexión (el segundo es el reintento del plan §9). */
  intentos?: number;
  /** El vencimiento del mensaje (A2-11): ni la conexión ni las consultas siguen mucho después. */
  plazo?: Plazo;
}

/** El `statement_timeout` del rol: con más tiempo que este por delante, no hace falta otro. */
const TIEMPO_DEL_ROL_MS = 15_000;
/**
 * Lo que se le deja a la base después del vencimiento. Quien corta la pregunta es
 * `conversar`, que conserva lo ya consultado; esto es para que el SQL no siga corriendo.
 */
const GRACIA_BASE_MS = 1_000;

/** SQLSTATE de un error de `pg`, si lo trae. Solo el código: nunca el mensaje. */
function sqlstate(error: unknown): string | undefined {
  const codigo = (error as { code?: unknown } | null)?.code;
  return typeof codigo === "string" && /^[0-9A-Z]{5}$/.test(codigo) ? codigo : undefined;
}

function aErrorBase(error: unknown): ErrorBase {
  if (error instanceof ErrorBase) return error;
  const estado = sqlstate(error);
  if (estado === "57014") return new ErrorBase("base_tiempo_agotado", estado);
  // Clase 08: la conexión se cayó o no se pudo abrir.
  if (estado === undefined || estado.startsWith("08")) return new ErrorBase("base_no_disponible", estado);
  return new ErrorBase("base_error", estado);
}

/** Milisegundos enteros hasta el vencimiento; sin plazo, infinito. */
const restante = (plazo?: Plazo) => (plazo === undefined ? Infinity : Math.floor(plazo.vence - (plazo.reloj ?? Date.now)()));

async function conectar(cadena: string, opciones: OpcionesLector): Promise<Client> {
  const intentos = Math.max(1, opciones.intentos ?? 2);
  for (let intento = 1; ; intento++) {
    const queda = restante(opciones.plazo);
    if (queda <= 0) throw new ErrorBase("base_no_disponible");
    const cliente = new Client({
      connectionString: cadena,
      types: TIPOS,
      connectionTimeoutMillis: Math.min(opciones.tiempoConexionMs ?? 5_000, queda),
    });
    // `pg-cloudflare` avisa «socket cerrado» como evento `error` al terminar una
    // conexión. Sin este manejador el aviso queda como rechazo sin atender. Una
    // falla real de la conexión se ve igual en la consulta que esté corriendo.
    cliente.on("error", () => {});
    try {
      await cliente.connect();
      return cliente;
    } catch {
      await cliente.end().catch(() => {});
      if (intento >= intentos) throw new ErrorBase("base_no_disponible");
    }
  }
}

interface Trabajo {
  sql: string;
  valores: unknown[];
  resolver(filas: Fila[]): void;
  rechazar(error: ErrorBase): void;
}

/**
 * Abre una conexión de solo lectura. Un `Lector` por mensaje (003 plan §7), cerrado al
 * terminar con `cerrar()`. Las consultas de un mismo lector corren una tras otra, aunque
 * se pidan en paralelo. Las que estén esperando a la vez comparten una transacción READ
 * ONLY, y la verificación del rol y de la versión va dentro de la primera: cada BEGIN y
 * cada COMMIT son un viaje de ida y vuelta a la base. Cada resultado se entrega sin esperar
 * el COMMIT: en solo lectura no cambia nada.
 */
export async function abrirLector(cadena: string, opciones: OpcionesLector = {}): Promise<Lector> {
  const cliente = await conectar(cadena, opciones);
  const cola: Trabajo[] = [];
  let turno: Promise<void> | null = null;
  let verificada = false;
  /** La verificación falló: falla igual en cada consulta de esta conexión. */
  let rechazada: ErrorBase | null = null;
  let cerrado = false;

  /**
   * Con poco tiempo por delante, la consulta siguiente recibe solo el que queda. Cuesta un
   * viaje a la base, así que no se hace mientras el límite del rol baste. Vale hasta el
   * final de la transacción: es lo que admite Hyperdrive.
   */
  async function acotar(): Promise<void> {
    const queda = restante(opciones.plazo) + GRACIA_BASE_MS;
    if (queda <= 0) throw new ErrorBase("base_tiempo_agotado");
    if (queda < TIEMPO_DEL_ROL_MS) await cliente.query("SELECT set_config('statement_timeout', $1, true)", [String(queda)]);
  }

  async function verificar(): Promise<void> {
    const quien = await cliente.query("SELECT current_user::text AS usuario", []);
    if (quien.rows[0]?.usuario !== ROL_LECTOR) throw new ErrorBase("base_rol_incorrecto");
    const consulta = cargar("info");
    const info = await cliente.query(consulta.sql, argumentos(consulta, {}));
    const version = String(info.rows[0]?.version ?? "");
    const [mayor, menor = NaN] = version.split(".").map(Number);
    if (mayor !== VERSION_MAYOR || Number.isNaN(menor)) throw new ErrorBase("base_version_incompatible");
    // Una base más nueva que el código sí sirve (CONTRATO §5); una más vieja, no.
    if (menor < Number(VERSION_NECESARIA.split(".")[1])) {
      const mensaje = `la base está en reportes ${version}; este código necesita ${VERSION_NECESARIA}`;
      // El diagnóstico sale por `registrar()`, que solo deja pasar una versión de tres números: lo
      // que diga la base con otra forma no llega al registro.
      registrar({ evento: "base_version_vieja", version_base: version, version_necesaria: VERSION_NECESARIA });
      throw new ErrorBase("base_version_incompatible", undefined, mensaje);
    }
    verificada = true;
  }

  /** Una transacción con todo lo que haya en la cola. Nunca lanza: cada falla va a su consulta. */
  async function transaccion(): Promise<void> {
    let actual: Trabajo | undefined;
    try {
      await cliente.query("BEGIN TRANSACTION READ ONLY");
      if (!verificada) {
        await verificar().catch((error: unknown) => {
          rechazada = aErrorBase(error);
          throw rechazada;
        });
      }
      while ((actual = cola.shift()) !== undefined) {
        await acotar();
        actual.resolver((await cliente.query(actual.sql, actual.valores)).rows as Fila[]);
      }
      await cliente.query("COMMIT");
    } catch (error) {
      // Si falló antes de empezar una consulta, la falla es de la primera que esperaba. Las
      // demás siguen en la cola y van en otra transacción.
      (actual ?? (rechazada === null ? cola.shift() : undefined))?.rechazar(aErrorBase(error));
      await cliente.query("ROLLBACK").catch(() => {});
    }
  }

  async function atender(): Promise<void> {
    while (cola.length > 0) {
      if (rechazada === null) await transaccion();
      if (rechazada !== null) for (const trabajo of cola.splice(0)) trabajo.rechazar(rechazada);
    }
    turno = null;
  }

  function encolar(sql: string, valores: unknown[]): Promise<Fila[]> {
    return new Promise((resolver, rechazar) => {
      cola.push({ sql, valores, resolver, rechazar });
      // Empieza en la siguiente vuelta: así entran juntas las que se piden con `Promise.all`.
      turno ??= Promise.resolve().then(atender);
    });
  }

  const lector: Lector = {
    consulta<F extends Fila = Fila>(nombre: NombreConsulta, valores: Valores = {}): Promise<F[]> {
      // Los errores del llamador (nombre o parámetros) salen antes de tocar la base.
      const consulta = cargar(nombre);
      const lista = argumentos(consulta, valores);
      if (cerrado) return Promise.reject(new ErrorBase("base_no_disponible"));
      return encolar(consulta.sql, lista) as Promise<F[]>;
    },
    async una<F extends Fila = Fila>(nombre: NombreConsulta, valores: Valores = {}): Promise<F> {
      const filas = await lector.consulta<F>(nombre, valores);
      if (filas.length !== 1) throw new ErrorBase("base_error");
      return filas[0]!;
    },
    async cerrar() {
      if (cerrado) return;
      cerrado = true;
      await turno;
      await cliente.end().catch(() => {});
    },
  };
  return lector;
}
