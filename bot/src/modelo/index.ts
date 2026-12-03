/**
 * El adaptador del modelo según la configuración (003-T9, spec R2):
 * `MODELO_PROVEEDOR` = `openai` | `anthropic`, `MODELO_ID`, y la clave del proveedor
 * elegido como secreto (`OPENAI_API_KEY` o `ANTHROPIC_API_KEY`).
 */
import { adaptadorAnthropic } from "./anthropic.ts";
import { adaptadorOpenai, ESFUERZOS, type Esfuerzo } from "./openai.ts";
import { ErrorModelo, type Adaptador } from "./tipos.ts";

/** Solo lo que hace falta del entorno: sirve para el Worker y para el banco (`process.env`). */
export interface ConfiguracionModelo {
  MODELO_PROVEEDOR?: string;
  MODELO_ID?: string;
  /** Esfuerzo de razonamiento de OpenAI (`ESFUERZOS`). Vacío: el que traiga el modelo. */
  MODELO_ESFUERZO?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
}

/** Lanza `ErrorModelo("modelo_config")` si falta algo; el mensaje no dice qué clave ni su valor. */
export function crearAdaptador(config: ConfiguracionModelo): Adaptador {
  const proveedor = config.MODELO_PROVEEDOR?.trim().toLowerCase();
  const modelo = config.MODELO_ID?.trim();
  if (!modelo) throw new ErrorModelo("modelo_config");
  if (proveedor === "openai") {
    const clave = config.OPENAI_API_KEY?.trim();
    if (!clave) throw new ErrorModelo("modelo_config");
    const esfuerzo = config.MODELO_ESFUERZO?.trim().toLowerCase() || undefined;
    if (esfuerzo !== undefined && !(ESFUERZOS as readonly string[]).includes(esfuerzo)) throw new ErrorModelo("modelo_config");
    return adaptadorOpenai(clave, modelo, esfuerzo as Esfuerzo | undefined);
  }
  if (proveedor === "anthropic") {
    const clave = config.ANTHROPIC_API_KEY?.trim();
    if (!clave) throw new ErrorModelo("modelo_config");
    return adaptadorAnthropic(clave, modelo);
  }
  throw new ErrorModelo("modelo_config");
}

export { conversar, codigoDeError, LIMITES, MIN_TOKENS_SALIDA } from "./conversar.ts";
export type {
  Conversacion, CodigoConversacion, Ejecucion, EntradaConversacion, Iniciales, Limites, Presupuesto, Resultado,
} from "./conversar.ts";
export { CODIGOS_MODELO, cotaTokensEntrada, ErrorModelo } from "./tipos.ts";
export type { Adaptador, CodigoModelo, Llamada, Mensaje, Proveedor, Solicitud, Turno, Uso } from "./tipos.ts";
