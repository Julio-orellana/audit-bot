/**
 * Adaptador de Anthropic: Messages API por `fetch`.
 *
 * - Las herramientas van con `strict: true` y el esquema en `input_schema`.
 * - No se manda `thinking`, `effort` ni parámetros de muestreo: cada modelo acepta
 *   valores distintos y `MODELO_ID` es configurable. Haiku 5.5 piensa por su cuenta
 *   (adaptativo); por eso el `content` de cada turno se reenvía tal cual, con sus
 *   bloques `thinking`, que la API pide devolver sin modificar.
 * - La API no guarda la conversación: cada petición la lleva entera.
 */
import {
  detalleDelProveedor, ErrorModelo, esObjeto, pedirJson, tokens, tokensInformados,
  type Adaptador, type Llamada, type Mensaje, type Solicitud, type Turno, type Uso,
} from "./tipos.ts";

export const URL_ANTHROPIC = "https://api.anthropic.com/v1/messages";
export const VERSION_ANTHROPIC = "2026-10-21";

/** Un turno de asistente sin `crudo`: se arma con texto y bloques `tool_use`. */
function turnoReconstruido(mensaje: Extract<Mensaje, { rol: "asistente" }>): unknown[] {
  const bloques: unknown[] = [];
  if (mensaje.texto) bloques.push({ type: "text", text: mensaje.texto });
  for (const llamada of mensaje.llamadas) {
    bloques.push({ type: "tool_use", id: llamada.id, name: llamada.nombre, input: llamada.argumentos ?? {} });
  }
  return bloques;
}

export function mensajesAnthropic(mensajes: readonly Mensaje[]): unknown[] {
  return mensajes.map((mensaje) => {
    if (mensaje.rol === "usuario") return { role: "user", content: mensaje.texto };
    if (mensaje.rol === "asistente") {
      return { role: "assistant", content: Array.isArray(mensaje.crudo) ? mensaje.crudo : turnoReconstruido(mensaje) };
    }
    // Todos los resultados de una ronda van en UN mensaje de usuario: repartirlos en
    // varios hace que el modelo deje de pedir llamadas en paralelo.
    return {
      role: "user",
      content: mensaje.resultados.map((r) => ({
        type: "tool_result",
        tool_use_id: r.id,
        content: r.contenido,
        ...(r.esError ? { is_error: true } : {}),
      })),
    };
  });
}

export function cuerpoAnthropic(modelo: string, solicitud: Solicitud): Record<string, unknown> {
  return {
    model: modelo,
    max_tokens: solicitud.maxTokensSalida,
    system: solicitud.instrucciones,
    messages: mensajesAnthropic(solicitud.mensajes),
    // Las herramientas se mandan siempre, también en la petición final: el historial
    // tiene bloques `tool_use` y la API los valida contra esta lista.
    tools: solicitud.herramientas.map((h) => ({
      name: h.name,
      description: h.description,
      input_schema: h.parameters,
      strict: true,
    })),
    tool_choice: solicitud.permitirHerramientas
      ? { type: "auto", ...(solicitud.paralelas ? {} : { disable_parallel_tool_use: true }) }
      : { type: "none" },
  };
}

/** `null` si la respuesta no dice cuántos tokens cobró: el costo no se da por cero (A2-05). */
function usoAnthropic(valor: unknown): Uso | null {
  // Lo leído y lo escrito en caché viene aparte de `input_tokens`; se suma todo a
  // precio de entrada (hoy no se usa caché, así que normalmente es 0).
  const u = esObjeto(valor) ? valor : {};
  const entrada = tokensInformados(u.input_tokens);
  const salida = tokensInformados(u.output_tokens);
  if (entrada === null || salida === null) return null;
  return { entrada: entrada + tokens(u.cache_creation_input_tokens) + tokens(u.cache_read_input_tokens), salida };
}

export function leerRespuestaAnthropic(json: unknown): Turno {
  if (!esObjeto(json)) throw new ErrorModelo("modelo_respuesta", undefined, null);
  const uso = usoAnthropic(json.usage);
  // Se mira `stop_reason` antes de leer `content`: en un rechazo o un corte, el
  // contenido puede venir vacío o a medias.
  if (json.stop_reason === "refusal") throw new ErrorModelo("modelo_rechazo", undefined, uso);
  if (json.stop_reason === "max_tokens") throw new ErrorModelo("modelo_incompleto", undefined, uso);
  if ((json.stop_reason !== "end_turn" && json.stop_reason !== "tool_use") || !Array.isArray(json.content)) {
    throw new ErrorModelo("modelo_respuesta", undefined, uso);
  }

  const llamadas: Llamada[] = [];
  const trozos: string[] = [];
  // Los bloques se leen por `type`, no por posición: el primero puede ser `thinking`.
  for (const bloque of json.content) {
    if (!esObjeto(bloque)) continue;
    if (bloque.type === "tool_use") {
      if (typeof bloque.id !== "string" || typeof bloque.name !== "string") {
        throw new ErrorModelo("modelo_respuesta", undefined, uso);
      }
      llamadas.push({ id: bloque.id, nombre: bloque.name, argumentos: bloque.input ?? null });
    } else if (bloque.type === "text" && typeof bloque.text === "string") {
      trozos.push(bloque.text);
    }
  }
  // Una respuesta sin `usage` no se acepta: no habría con qué cobrarla.
  if (uso === null) throw new ErrorModelo("modelo_respuesta", undefined, null);
  return { texto: trozos.join("").trim(), llamadas, uso, crudo: json.content };
}

export function adaptadorAnthropic(clave: string, modelo: string): Adaptador {
  return {
    proveedor: "anthropic",
    modelo,
    async pedir(solicitud, senal) {
      const { http, ok, json } = await pedirJson(
        URL_ANTHROPIC,
        { "x-api-key": clave, "anthropic-version": VERSION_ANTHROPIC },
        cuerpoAnthropic(modelo, solicitud),
        senal,
      );
      if (!ok) throw new ErrorModelo("modelo_http", http, undefined, detalleDelProveedor(json));
      return leerRespuestaAnthropic(json);
    },
  };
}
