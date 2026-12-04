/**
 * Bindings, variables y secretos del Worker.
 *
 * Secretos (`wrangler secret put`, nunca en el repositorio): TELEGRAM_BOT_TOKEN,
 * TELEGRAM_WEBHOOK_SECRET, TELEGRAM_CHAT_IDS, TELEGRAM_CHAT_ID_ADMIN,
 * OPENAI_API_KEY, ANTHROPIC_API_KEY, INTERNO_SECRETO, APRENDIZAJE_SECRETO y, solo en producción,
 * GITHUB_DISPATCH_TOKEN y PDF_FIRMA_SECRETO.
 * Variables (`[vars]` de wrangler.toml): el resto de los textos.
 */
import type { EstadoChat, EstadoGlobal } from "./estado";

export interface Env {
  /** KV con lo que no necesita exclusión: la última consulta del chat, los avisos de inventario y los apodos aprobados (003 plan §6). */
  ESTADO: KVNamespace;
  /** Durable Objects con el estado atómico (estado.ts): uno por chat y uno global. */
  CHATS: DurableObjectNamespace<EstadoChat>;
  GLOBAL: DurableObjectNamespace<EstadoGlobal>;
  /** Conexión a Neon con el rol `reportes_lector`, con la caché desactivada. */
  HYPERDRIVE: Hyperdrive;

  TELEGRAM_BOT_TOKEN: string;
  /** Se compara con el encabezado X-Telegram-Bot-Api-Secret-Token. */
  TELEGRAM_WEBHOOK_SECRET: string;
  /**
   * Los chats que reciben datos del negocio (respuestas, PDF y avisos de inventario), separados
   * por comas. Es la única lista de destinatarios de datos (`chatsAutorizados` en index.ts).
   */
  TELEGRAM_CHAT_IDS: string;
  /**
   * Chat de Julio para los avisos técnicos de texto fijo, sin datos del negocio. No da acceso al
   * bot ni recibe copias: para eso su chat va también en TELEGRAM_CHAT_IDS.
   */
  TELEGRAM_CHAT_ID_ADMIN: string;

  /** Proveedor del modelo (003 R2). */
  MODELO_PROVEEDOR: "openai" | "anthropic";
  MODELO_ID: string;
  /** `reasoning.effort` de OpenAI: none | low | medium | high | xhigh | max. Sin ella, el del modelo. */
  MODELO_ESFUERZO?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** Modelo de OpenAI de las propuestas de apodos (004 plan §3). Sin ella, `gpt-6.1-terra`. */
  MODELO_PROPUESTA?: string;

  /** Números en texto; topes.ts los lee y usa valores seguros si no se pueden leer. */
  PRESUPUESTO_DIARIO_USD: string;
  PRECIO_ENTRADA_USD_MTOK: string;
  PRECIO_SALIDA_USD_MTOK: string;
  /** USD por minuto de audio transcrito (007). */
  PRECIO_AUDIO_USD_MIN: string;
  LIMITE_MENSAJES_DIA: string;
  LIMITE_MENSAJES_MINUTO: string;

  /** Último día del modo aprendizaje (008), `AAAA-MM-DD` en Guatemala. Vacía: apagado. */
  APRENDIZAJE_HASTA: string;
  /** Cifra lo que guarda el modo aprendizaje: 32 caracteres o más. Sin él, está apagado. */
  APRENDIZAJE_SECRETO?: string;

  /** Encabezado X-Interno-Secreto de /interno/proponer (004): el mismo valor que el secreto de GitHub. */
  INTERNO_SECRETO: string;

  /**
   * Token fine-grained de GitHub, solo de este repositorio y con permiso Actions: write, para
   * que el Cron Trigger lance `reporte-diario.yml` (002, despachar.ts) y el bot, `pdf-a-pedido.yml`
   * (005, pdf.ts). Solo en producción.
   */
  GITHUB_DISPATCH_TOKEN?: string;
  /** Firma los pedidos de PDF (005, firma.ts): el mismo valor que el secreto de GitHub, 32 caracteres o más. */
  PDF_FIRMA_SECRETO?: string;
}
