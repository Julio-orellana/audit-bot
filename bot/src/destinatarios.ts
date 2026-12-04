/**
 * A quién le escribe el Worker (decisión de Julio, 3/12/2026):
 *
 *   - TELEGRAM_CHAT_IDS es la ÚNICA lista de chats que reciben datos del negocio: respuestas,
 *     PDF y avisos de inventario. `reporte/aviso_pedido.py` usa la misma lista para el PDF a pedido.
 *   - TELEGRAM_CHAT_ID_ADMIN recibe solo avisos técnicos de texto fijo, sin datos. No da acceso
 *     al bot ni recibe copias: si Julio quiere preguntar, su chat va también en TELEGRAM_CHAT_IDS.
 */
import type { Env } from "./env";

/** Los chats de la lista, como texto. Acepta comas, espacios o saltos de línea entre los ids. */
export function chatsAutorizados(env: Env): Set<string> {
  return new Set((env.TELEGRAM_CHAT_IDS ?? "").split(/[\s,]+/).filter((id) => /^-?\d+$/.test(id)));
}

/** El chat de administrador, si también está en la lista: el único que propone y aprueba apodos (004). Si no, `null`. */
export function adminConDatos(env: Env): number | null {
  const admin = env.TELEGRAM_CHAT_ID_ADMIN.trim();
  return chatsAutorizados(env).has(admin) ? Number(admin) : null;
}
