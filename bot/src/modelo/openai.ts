/**
 * Adaptador de OpenAI: Responses API por `fetch`, sin estado (`store: false`).
 *
 * Como no se guarda nada en OpenAI, cada petición lleva la conversación entera. Los
 * elementos de `output` de un turno se reenvían tal cual en el siguiente: así vuelven
 * los de razonamiento, que OpenAI pide devolver junto con los resultados de las
 * herramientas («any reasoning items returned in model responses with tool calls must
 * also be passed back with tool call outputs», guía de function calling, 11/2026).
 */
import {
  detalleDelProveedor, ErrorModelo, esObjeto, leerArgumentos, pedirJson, tokensInformados,
  type Adaptador, type Llamada, type Mensaje, type Solicitud, type Turno, type Uso,
} from "./tipos.ts";

export const URL_OPENAI = "https://api.openai.com/v1/responses";

/** Un turno de asistente sin `crudo`: se arma con lo mínimo que acepta la API. */
function turnoReconstruido(mensaje: Extract<Mensaje, { rol: "asistente" }>): unknown[] {
  const elementos: unknown[] = [];
  if (mensaje.texto) elementos.push({ role: "assistant", content: mensaje.texto });
  for (const llamada of mensaje.llamadas) {
    elementos.push({
      type: "function_call",
      call_id: llamada.id,
      name: llamada.nombre,
      arguments: JSON.stringify(llamada.argumentos ?? {}),
    });
  }
  return elementos;
}

/**
 * ¿Se puede reenviar el turno tal cual? Con `store: false` OpenAI no guarda nada: un
 * elemento de razonamiento solo vuelve a servir con su `encrypted_content`. Sin él, OpenAI
 * lo busca por su id, no lo encuentra y rechaza la petición entera con un 400. Entonces el
 * turno se rehace sin ids (`turnoReconstruido`): sin el razonamiento, pero válido.
 */
export function reenviable(crudo: unknown): crudo is unknown[] {
  return Array.isArray(crudo) && crudo.every((e) =>
    !(esObjeto(e) && e.type === "reasoning") || (typeof e.encrypted_content === "string" && e.encrypted_content !== ""));
}

export function entradaOpenai(mensajes: readonly Mensaje[]): unknown[] {
  const entrada: unknown[] = [];
  for (const mensaje of mensajes) {
    if (mensaje.rol === "usuario") {
      entrada.push({ role: "user", content: mensaje.texto });
    } else if (mensaje.rol === "asistente") {
      entrada.push(...(reenviable(mensaje.crudo) ? mensaje.crudo : turnoReconstruido(mensaje)));
    } else {
      for (const r of mensaje.resultados) {
        entrada.push({ type: "function_call_output", call_id: r.id, output: r.contenido });
      }
    }
  }
  return entrada;
}

/**
 * Cuánto razona el modelo antes de contestar (`reasoning.effort`). Menos esfuerzo es menos
 * espera. `gpt-6-luna` acepta estos valores; si no se manda ninguno usa `medium`.
 */
export const ESFUERZOS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type Esfuerzo = (typeof ESFUERZOS)[number];

export function cuerpoOpenai(modelo: string, solicitud: Solicitud, esfuerzo?: Esfuerzo): Record<string, unknown> {
  return {
    model: modelo,
    ...(esfuerzo === undefined ? {} : { reasoning: { effort: esfuerzo } }),
    // Nada de la conversación queda guardado en OpenAI (spec R2, tech-stack).
    store: false,
    // Por lo mismo, el razonamiento tiene que venir cifrado para poder reenviarlo en la
    // ronda siguiente: se pide explícitamente, sin depender de lo que el modelo mande por defecto.
    include: ["reasoning.encrypted_content"],
    instructions: solicitud.instrucciones,
    input: entradaOpenai(solicitud.mensajes),
    tools: solicitud.herramientas.map((h) => ({
      type: "function",
      name: h.name,
      description: h.description,
      parameters: h.parameters,
      strict: true,
    })),
    tool_choice: solicitud.permitirHerramientas ? "auto" : "none",
    parallel_tool_calls: solicitud.paralelas,
    max_output_tokens: solicitud.maxTokensSalida,
  };
}

/** `null` si la respuesta no dice cuántos tokens cobró: el costo no se da por cero (A2-05). */
function usoOpenai(valor: unknown): Uso | null {
  // `input_tokens` ya incluye los de caché y `output_tokens` los de razonamiento.
  // Los de caché se cobran más barato: aquí se cuentan a precio completo, así que el
  // gasto registrado nunca queda por debajo del real.
  const u = esObjeto(valor) ? valor : {};
  const entrada = tokensInformados(u.input_tokens);
  const salida = tokensInformados(u.output_tokens);
  return entrada === null || salida === null ? null : { entrada, salida };
}

export function leerRespuestaOpenai(json: unknown): Turno {
  if (!esObjeto(json)) throw new ErrorModelo("modelo_respuesta", undefined, null);
  const uso = usoOpenai(json.usage);
  if (json.status === "incomplete") throw new ErrorModelo("modelo_incompleto", undefined, uso);
  if (json.status !== "completed" || !Array.isArray(json.output)) {
    throw new ErrorModelo("modelo_respuesta", undefined, uso);
  }

  const llamadas: Llamada[] = [];
  const trozos: string[] = [];
  for (const elemento of json.output) {
    if (!esObjeto(elemento)) continue;
    if (elemento.type === "function_call") {
      if (typeof elemento.call_id !== "string" || typeof elemento.name !== "string") {
        throw new ErrorModelo("modelo_respuesta", undefined, uso);
      }
      llamadas.push({ id: elemento.call_id, nombre: elemento.name, argumentos: leerArgumentos(elemento.arguments) });
    } else if (elemento.type === "message" && Array.isArray(elemento.content)) {
      for (const parte of elemento.content) {
        if (!esObjeto(parte)) continue;
        if (parte.type === "refusal") throw new ErrorModelo("modelo_rechazo", undefined, uso);
        if (parte.type === "output_text" && typeof parte.text === "string") trozos.push(parte.text);
      }
    }
    // Los demás tipos (p. ej. `reasoning`) no se leen: solo se reenvían con `crudo`.
  }
  // Una respuesta sin `usage` no se acepta: no habría con qué cobrarla.
  if (uso === null) throw new ErrorModelo("modelo_respuesta", undefined, null);
  return { texto: trozos.join("").trim(), llamadas, uso, crudo: json.output };
}

export function adaptadorOpenai(clave: string, modelo: string, esfuerzo?: Esfuerzo): Adaptador {
  return {
    proveedor: "openai",
    modelo,
    async pedir(solicitud, senal) {
      const { http, ok, json } = await pedirJson(
        URL_OPENAI, { authorization: `Bearer ${clave}` }, cuerpoOpenai(modelo, solicitud, esfuerzo), senal,
      );
      if (!ok) throw new ErrorModelo("modelo_http", http, undefined, detalleDelProveedor(json));
      return leerRespuestaOpenai(json);
    },
  };
}
