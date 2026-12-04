/**
 * Registros técnicos (003 R5). Solo llevan: el evento, el hash del chat, la función,
 * la duración, los tokens, el costo, las rondas y un código de error.
 *
 * Son métricas técnicas. Lo que nunca sale son cifras del negocio: conteos de lotes, de
 * productos o de avisos, importes, nombres ni un chat id en claro (decisión de Julio, 3/12/2026).
 *
 * Nunca el texto de la pregunta ni de la respuesta, ni tokens o secretos. Por eso
 * no hay ningún campo de texto libre: `evento`, `funcion`, `codigo_error` y
 * `error_herramienta` son listas cerradas y los mensajes de las excepciones no se registran (un fallo de `fetch`
 * puede traer la URL de Telegram, que lleva el token del bot).
 */
import type { CodigoBase } from "./consultas";
import { CODIGOS_ERROR, HERRAMIENTAS_CON_PDF } from "./herramientas";
import { CODIGOS_MODELO, type CodigoConversacion } from "./modelo";

export type Evento =
  | "secreto_invalido"
  | "update_invalido"
  | "update_ignorado"
  | "duplicado"
  | "no_autorizado"
  | "no_privado"
  | "mensaje"
  | "tope_mensajes_dia"
  | "tope_mensajes_minuto"
  | "tope_gasto"
  | "envio_fallido"
  /** Una herramienta que pidió el modelo (una línea por llamada). */
  | "herramienta"
  /** El modelo redactó sin haber ejecutado ninguna herramienta: su texto no se envió (A2-16). */
  | "respuesta_sin_consulta"
  /** La guarda de cifras bloqueó la respuesta del modelo y se envió la plantilla (003 R1). */
  | "cifra_sin_respaldo"
  /** Se acabó el tiempo con resultados en mano y se envió la plantilla con ellos (003 R3). */
  | "fuera_de_tiempo_plantilla"
  /** El modelo pidió una aclaración, la pregunta se entregó y sus opciones quedaron guardadas en `aclaracion:` (plan §6). */
  | "aclaracion_guardada"
  /** El modelo mandó un bloque de opciones que no pasó la validación: no se guardó nada. */
  | "aclaracion_invalida"
  /** La pregunta de la aclaración no se le pudo entregar al dueño, o llegó otro mensaje antes: no quedó activa. */
  | "aclaracion_no_entregada"
  /** El dueño eligió una opción con un mensaje corto y el servidor la ejecutó sin pasar el texto al modelo. */
  | "aclaracion_elegida"
  /** La revisión del inventario (006): la primera, que solo anota la hora; una que terminó; una que falló. */
  | "inventario_inicio"
  | "inventario_revisado"
  | "inventario_fallido"
  /** El texto fijo para Julio tampoco salió. */
  | "inventario_falla_sin_aviso"
  /** El primer «escribiendo…» de una pregunta (telegram.ts): cuánto tardó y cómo le fue. */
  | "escribiendo"
  /** Un pedido a GitHub (despachar.ts): el reporte diario o un PDF a pedido, y el aviso fijo a Julio si no salió. */
  | "despacho_reporte"
  | "despacho_reporte_fallido"
  | "despacho_pdf"
  | "despacho_pdf_fallido"
  | "despacho_aviso_enviado"
  | "despacho_aviso_fallido"
  /** La base tiene una versión menor de `reportes` más vieja que la que necesita el código (consultas.ts). */
  | "base_version_vieja"
  /** Una propuesta de apodos (004): terminó, con sus tokens y su costo, o falló. */
  | "propuesta"
  | "propuesta_fallida"
  /** Una petición costó más de lo que tenía reservado (A5-03): el exceso va en un cargo aparte del gasto del día. Sin cifras. */
  | "uso_sobre_reserva"
  /** El flujo del PDF a pedido reclamó un pedido antes de generarlo, o llegó uno que ya estaba reclamado o vencido (A5-13). */
  | "pdf_reclamado"
  | "pdf_repetido"
  | "error";

export type CodigoError =
  | "config_invalida"
  /** El seguimiento no se pudo leer o escribir en KV. */
  | "kv"
  /** Un Durable Object falló o no contestó a tiempo. */
  | "estado"
  /** Los precios configurados no son los de `MODELO_ID`: el gasto se cuenta con el más alto conocido (A2-05). */
  | "precio_modelo"
  | "telegram_http"
  | "telegram_red"
  /** No quedaba tiempo del plazo de entrega para enviar (o seguir enviando) la respuesta. */
  | "telegram_tiempo"
  | "inesperado"
  /** La base, con sus códigos cerrados (`consultas.ts`): hoy los registra la revisión del inventario. */
  | CodigoBase
  /** Revisión del inventario: Telegram rechazó un aviso (se reintenta) o no se pudo confirmar (no se repite). */
  | "aviso_pendiente"
  | "aviso_incierto"
  /** El estado guardado en KV no se entendía y se empezó de nuevo. */
  | "estado_invalido"
  /** Un pedido a GitHub que no salió: falta el token, se acabó el plazo o no hubo respuesta. */
  | "sin_token"
  | "sin_tiempo"
  | "red"
  /** Fallas de la conversación con el modelo (`modelo/tipos.ts` y `modelo/conversar.ts`). */
  | CodigoConversacion;

export interface Registro {
  evento: Evento;
  /** hashChat(), nunca el id del chat. */
  chat?: string;
  funcion?: string;
  duracion_ms?: number;
  tokens_entrada?: number;
  tokens_salida?: number;
  costo_usd?: number;
  codigo_error?: CodigoError;
  /** Código HTTP de una respuesta de Telegram o del proveedor del modelo que falló. */
  http?: number;
  /** Rondas de herramientas de la pregunta. */
  rondas?: number;
  /** Peticiones al proveedor del modelo en la pregunta. */
  peticiones?: number;
  /**
   * Milisegundos por fase de una pregunta, en la línea final. `ms_modelo` trae uno por
   * petición y `ms_herramientas` uno por herramienta, en el orden de sus líneas. En Workers
   * el reloj solo avanza con la red: lo que es puro cálculo (la guarda) marca 0 o casi.
   */
  ms_admision?: number;
  ms_busqueda_previa?: number;
  ms_modelo?: readonly number[];
  ms_herramientas?: readonly number[];
  ms_guarda?: number;
  ms_envio?: number;
  /** Código cerrado del error que devolvió una herramienta (`CODIGOS_ERROR`). */
  error_herramienta?: string;
  /** Número de intento de un pedido a GitHub. */
  intento?: number;
  /** Lo que tardó el primer «escribiendo…» y cómo le fue: `ok`, `error`, `tope` o `http_<código>`. */
  escribiendo_ms?: number;
  escribiendo_estado?: string;
  /** Solo en `base_version_vieja`: la versión de `reportes` de la base y la que pide el código. Tres números. */
  version_base?: string;
  version_necesaria?: string;
}

const EVENTOS = new Set<string>([
  "secreto_invalido", "update_invalido", "update_ignorado", "duplicado", "no_autorizado",
  "no_privado", "mensaje", "tope_mensajes_dia", "tope_mensajes_minuto", "tope_gasto", "envio_fallido",
  "herramienta", "respuesta_sin_consulta", "cifra_sin_respaldo", "fuera_de_tiempo_plantilla",
  "aclaracion_guardada", "aclaracion_invalida", "aclaracion_no_entregada", "aclaracion_elegida",
  "inventario_inicio", "inventario_revisado", "inventario_fallido", "inventario_falla_sin_aviso",
  "escribiendo", "despacho_reporte", "despacho_reporte_fallido", "despacho_pdf", "despacho_pdf_fallido",
  "despacho_aviso_enviado", "despacho_aviso_fallido", "base_version_vieja", "propuesta", "propuesta_fallida", "error",
  "uso_sobre_reserva", "pdf_reclamado", "pdf_repetido",
]);
/** Estos van siempre a `console.error`, aunque no lleven un código. */
const EVENTOS_DE_FALLA = new Set<string>([
  "envio_fallido", "inventario_fallido", "inventario_falla_sin_aviso", "despacho_reporte_fallido", "despacho_pdf_fallido",
  "despacho_aviso_fallido", "base_version_vieja", "propuesta_fallida", "uso_sobre_reserva",
]);
const CODIGOS = new Set<string>([
  "config_invalida", "kv", "estado", "precio_modelo", "telegram_http", "telegram_red", "telegram_tiempo", "inesperado",
  "base_no_disponible", "base_rol_incorrecto", "base_version_incompatible", "base_tiempo_agotado", "base_error",
  "aviso_pendiente", "aviso_incierto", "estado_invalido", "sin_token", "sin_tiempo", "red",
  ...CODIGOS_MODELO, "tiempo_total", "herramienta", "presupuesto",
]);
/**
 * Las dos listas que salen de `herramientas/` se arman al primer uso, no al cargar este archivo:
 * `consultas.ts` registra aquí su diagnóstico de versión y las herramientas importan `consultas.ts`,
 * así que este módulo puede cargarse antes de que `herramientas/` haya terminado.
 */
let codigosHerramienta: Set<string> | undefined;
let funciones: Set<string> | undefined;
/** Lo único que puede salir en `error_herramienta`: los códigos cerrados de las herramientas. */
const codigosDeHerramienta = () => (codigosHerramienta ??= new Set<string>([...CODIGOS_ERROR, "demasiadas_llamadas"]));
const HASH = /^[0-9a-f]{16}$/;
const FUNCION = /^[a-z_]{1,40}$/;
/** `EstadoEscribiendo` de telegram.ts: una lista cerrada, con el código HTTP como único dato. */
const ESTADO_ESCRIBIENDO = /^(?:ok|error|tope|http_[1-5]\d\d)$/;
/** Una versión de `reportes`: tres números y nada más. Lo que venga de la base con otra forma no sale. */
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/**
 * Los motivos internos que pueden ir en `funcion`, además de las herramientas: qué
 * respuesta fija se envió o qué eligió el dueño en una aclaración.
 */
export const FUNCIONES_INTERNAS = [
  "solo_texto", "start", "ayuda", "muy_largo", "tope", "modelo", "solo_consulta", "sin_herramienta", "las_dos", "todas",
  // Intenciones cerradas del modelo cuando no consultó nada, y la aclaración que escribe el servidor (A2-16).
  "saludo", "cortesia", "no_registrado", "sin_dato", "solo_datos", "aclarar", "no_disponible",
  // El pedido de PDF que no salió: por qué.
  "pdf_de_que", "pdf_repetir", "pdf_estado", "pdf_rechazado", "pdf_tope_chat", "pdf_tope_todos", "pdf_en_curso", "pdf_fallido",
  "pdf_incierto", "pdf_de_que_fecha",
  // Notas de voz (007): lo que se le contestó. Una pregunta confirmada sale con su propia función.
  "voz_entendi", "voz_larga", "voz_no_entendida", "voz_corregir", "voz_usada", "voz_vencida",
  // Un botón o un comando de los apodos (004).
  "apodos",
  // Un comando o un botón del modo aprendizaje (008).
  "aprendizaje",
] as const;

/**
 * Lo único que puede salir en `funcion` (A2-06). El nombre de una herramienta lo escribe
 * el proveedor del modelo: uno que no sea de las nuestras es texto ajeno, aunque parezca un
 * nombre, y en su lugar sale `FUNCION_DESCONOCIDA`.
 */
const funcionesConocidas = () => (funciones ??= new Set<string>([...HERRAMIENTAS_CON_PDF.map((h) => h.name), ...FUNCIONES_INTERNAS]));
export const FUNCION_DESCONOCIDA = "desconocida";

function numero(valor: unknown): number | undefined {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : undefined;
}

/**
 * Arma el registro campo por campo. Aunque alguien pase un objeto con más
 * propiedades (o con texto donde no debe), solo sale lo que cumple el formato.
 */
export function depurar(entrada: Registro): Record<string, string | number | number[]> {
  const salida: Record<string, string | number | number[]> = {
    evento: EVENTOS.has(entrada.evento) ? entrada.evento : "error",
  };
  if (typeof entrada.chat === "string" && HASH.test(entrada.chat)) salida.chat = entrada.chat;
  if (typeof entrada.funcion === "string" && FUNCION.test(entrada.funcion)) {
    salida.funcion = funcionesConocidas().has(entrada.funcion) ? entrada.funcion : FUNCION_DESCONOCIDA;
  }
  for (const campo of [
    "duracion_ms", "tokens_entrada", "tokens_salida", "costo_usd", "http", "rondas", "peticiones",
    "ms_admision", "ms_busqueda_previa", "ms_guarda", "ms_envio", "intento", "escribiendo_ms",
  ] as const) {
    const valor = numero(entrada[campo]);
    if (valor !== undefined) salida[campo] = valor;
  }
  for (const campo of ["ms_modelo", "ms_herramientas"] as const) {
    const valores = entrada[campo];
    if (Array.isArray(valores)) salida[campo] = valores.filter((v) => numero(v) !== undefined);
  }
  if (typeof entrada.codigo_error === "string" && CODIGOS.has(entrada.codigo_error)) {
    salida.codigo_error = entrada.codigo_error;
  }
  if (typeof entrada.error_herramienta === "string" && codigosDeHerramienta().has(entrada.error_herramienta)) {
    salida.error_herramienta = entrada.error_herramienta;
  }
  if (typeof entrada.escribiendo_estado === "string" && ESTADO_ESCRIBIENDO.test(entrada.escribiendo_estado)) {
    salida.escribiendo_estado = entrada.escribiendo_estado;
  }
  for (const campo of ["version_base", "version_necesaria"] as const) {
    const valor = entrada[campo];
    if (typeof valor === "string" && VERSION.test(valor)) salida[campo] = valor;
  }
  return salida;
}

/**
 * La única salida del Worker a la consola: todo pasa por aquí (decisión de Julio, 3/12/2026), también
 * lo que antes escribían por su cuenta el despacho, «escribiendo…» y la comprobación de versión.
 */
export function registrar(entrada: Registro): void {
  const limpio = depurar(entrada);
  const linea = JSON.stringify(limpio);
  const falla = entrada.codigo_error || entrada.error_herramienta || EVENTOS_DE_FALLA.has(String(limpio.evento))
    || (limpio.escribiendo_estado !== undefined && limpio.escribiendo_estado !== "ok");
  if (falla) console.error(linea);
  else console.log(linea);
}

const codificador = new TextEncoder();
const clavesHash = new Map<string, Promise<CryptoKey>>();

function claveHash(secreto: string): Promise<CryptoKey> {
  let clave = clavesHash.get(secreto);
  if (!clave) {
    clave = crypto.subtle.importKey(
      "raw", codificador.encode(`hash-chat:${secreto}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    clavesHash.set(secreto, clave);
  }
  return clave;
}

/**
 * Identificador del chat para registros y estado: HMAC-SHA-256 con una clave
 * derivada del secreto del webhook, recortado a 16 caracteres hexadecimales.
 * Con un SHA-256 sin clave, los ids de Telegram (números de unos 10 dígitos) se
 * podrían recuperar probando todos.
 */
export async function hashChat(chatId: number | string, secreto: string): Promise<string> {
  const firma = await crypto.subtle.sign("HMAC", await claveHash(secreto), codificador.encode(String(chatId)));
  return [...new Uint8Array(firma).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
