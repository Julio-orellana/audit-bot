// 003 · El modelo real para el banco (`npm run banco -- --modelo=real`).
//
// Implementa la interfaz `Modelo` de `ejecutar.ts` con el adaptador verdadero de
// `src/modelo/` (OpenAI o Anthropic), las mismas instrucciones, las mismas herramientas y
// el mismo mensaje que arma el Worker. Lo único distinto es que el banco compara UNA
// llamada por turno: aquí se piden sin paralelo y cuenta la primera.
//
// No lee claves ni el entorno: recibe el adaptador ya creado. `correr.ts` lo arma con la
// clave del entorno; las pruebas, con un proveedor simulado.

import type { Definicion } from "../src/herramientas/comun.ts";
import { ErrorModelo, LIMITES, type Adaptador, type Mensaje as MensajeModelo, type Turno, type Uso } from "../src/modelo/index.ts";
import { instrucciones, mensajeParaModelo, type ConsultaAnterior, type ConsultaHecha } from "../src/textos.ts";
import type { EntradaModelo, Modelo, NombreHerramienta, RespuestaModelo } from "./ejecutar.ts";

export interface OpcionesModeloReal {
  adaptador: Adaptador;
  /** Las 6 definiciones de `src/herramientas`. */
  herramientas: readonly Definicion[];
  /** Tiempo límite de cada petición; por defecto, el del Worker (15 s). */
  porLlamadaMs?: number;
  /** Reintentos ante una falla pasajera del proveedor (429, 5xx, red o tiempo). */
  reintentos?: number;
  /** Espera antes de cada reintento. */
  esperaMs?: number;
}

export interface UsoDelBanco extends Uso {
  peticiones: number;
  reintentos: number;
}

export interface ModeloReal extends Modelo {
  /** Tokens y peticiones acumulados en toda la corrida. */
  uso(): UsoDelBanco;
}

const PASAJEROS = new Set(["modelo_red", "modelo_tiempo"]);

function esPasajero(error: ErrorModelo): boolean {
  if (PASAJEROS.has(error.codigo)) return true;
  return error.codigo === "modelo_http" && (error.http === 429 || (error.http ?? 0) >= 500);
}

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

export function modeloReal(opciones: OpcionesModeloReal): ModeloReal {
  const { adaptador, herramientas } = opciones;
  const porLlamadaMs = opciones.porLlamadaMs ?? LIMITES.porLlamadaMs;
  const reintentos = opciones.reintentos ?? 2;
  const esperaMs = opciones.esperaMs ?? 2_000;
  const acumulado: UsoDelBanco = { entrada: 0, salida: 0, peticiones: 0, reintentos: 0 };

  // El ejecutor devuelve el historial sin lo que mandó el proveedor (ids, razonamiento).
  // Se recuerda el último turno de cada pregunta para reenviarlo tal cual, como hace el Worker.
  let recordado: { texto: string; turnos: Turno[] } = { texto: "", turnos: [] };

  async function pedir(entrada: EntradaModelo, mensajes: MensajeModelo[]): Promise<Turno> {
    for (let intento = 0; ; intento++) {
      const control = new AbortController();
      const temporizador = setTimeout(() => control.abort(), porLlamadaMs);
      acumulado.peticiones++;
      try {
        return await adaptador.pedir({
          instrucciones: instrucciones(entrada.ahora),
          mensajes,
          herramientas,
          permitirHerramientas: true,
          paralelas: false,
          maxTokensSalida: LIMITES.maxTokensSalida,
        }, control.signal);
      } catch (error) {
        if (!(error instanceof ErrorModelo)) throw error;
        acumulado.entrada += error.uso.entrada;
        acumulado.salida += error.uso.salida;
        if (intento >= reintentos || !esPasajero(error)) {
          // Una corrida con respuestas perdidas mediría mal: se detiene. Solo el código, nunca el texto.
          throw new Error(`El proveedor falló (${error.codigo}${error.http === undefined ? "" : ` ${error.http}`}); se detiene el banco.`);
        }
        acumulado.reintentos++;
        await dormir(esperaMs * (intento + 1));
      } finally {
        clearTimeout(temporizador);
      }
    }
  }

  return {
    nombre: adaptador.modelo,
    uso: () => ({ ...acumulado }),
    async responder(entrada): Promise<RespuestaModelo> {
      const anteriores: ConsultaAnterior[] = [];
      const previas: ConsultaHecha[] = [];
      const pasos: { nombre: string; argumentos: unknown; resultado?: unknown }[] = [];
      for (const mensaje of entrada.historial) {
        if (mensaje.rol === "consulta_anterior") {
          anteriores.push({ funcion: mensaje.llamada.nombre, parametros: mensaje.llamada.argumentos });
        } else if (mensaje.rol === "busqueda_previa") {
          previas.push({ funcion: mensaje.llamada.nombre, parametros: mensaje.llamada.argumentos, resultado: mensaje.resultado });
        } else if (mensaje.rol === "llamada") {
          pasos.push({ nombre: mensaje.llamada.nombre, argumentos: mensaje.llamada.argumentos });
        } else if (pasos.length > 0) {
          pasos.at(-1)!.resultado = mensaje.resultado;
        }
      }
      if (recordado.texto !== entrada.texto || pasos.length === 0) recordado = { texto: entrada.texto, turnos: [] };

      const mensajes: MensajeModelo[] = [{ rol: "usuario", texto: mensajeParaModelo(entrada.texto, anteriores, previas) }];
      pasos.forEach((paso, i) => {
        const turno = recordado.turnos[i];
        const llamada = turno?.llamadas[0];
        const mismo = llamada !== undefined && llamada.nombre === paso.nombre;
        const id = mismo ? llamada.id : `banco_${i + 1}`;
        mensajes.push(
          mismo
            ? { rol: "asistente", texto: turno!.texto, llamadas: turno!.llamadas, crudo: turno!.crudo }
            : { rol: "asistente", texto: "", llamadas: [{ id, nombre: paso.nombre, argumentos: paso.argumentos }] },
          { rol: "resultados", resultados: [{
            id, nombre: paso.nombre, contenido: JSON.stringify(paso.resultado ?? {}),
            esError: typeof paso.resultado === "object" && paso.resultado !== null && "error" in paso.resultado,
          }] },
        );
      });

      const turno = await pedir(entrada, mensajes);
      acumulado.entrada += turno.uso.entrada;
      acumulado.salida += turno.uso.salida;
      const llamada = turno.llamadas[0];
      if (llamada === undefined) return { tipo: "texto", texto: turno.texto };
      // Con `paralelas: false` viene una sola; si vinieran más, las demás no se cuentan
      // (y tampoco se reenvían: quedarían sin su resultado).
      recordado.turnos[pasos.length] = turno.llamadas.length === 1 ? turno : { ...turno, llamadas: [llamada], crudo: undefined };
      const argumentos = typeof llamada.argumentos === "object" && llamada.argumentos !== null
        ? (llamada.argumentos as Record<string, unknown>) : {};
      return { tipo: "herramienta", llamada: { nombre: llamada.nombre as NombreHerramienta, argumentos } };
    },
  };
}

/** Costo en USD con precios por millón de tokens, como `costoUsd` de `topes.ts`. */
export function costoDelBanco(uso: Uso, precioEntradaUsdMtok: number, precioSalidaUsdMtok: number): number {
  return (uso.entrada * precioEntradaUsdMtok + uso.salida * precioSalidaUsdMtok) / 1_000_000;
}
