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
import { FallaDelModelo, type EntradaModelo, type Modelo, type NombreHerramienta, type RespuestaModelo } from "./ejecutar.ts";

export interface OpcionesModeloReal {
  adaptador: Adaptador;
  /** Las que el Worker le entrega al modelo en esa pregunta: `herramientasPara`. */
  herramientas: (pregunta: string, anteriores: readonly { funcion: string }[]) => readonly Definicion[];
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
  /**
   * Cuántos elementos de cada tipo devolvió el proveedor en toda la corrida («function_call»,
   * «reasoning», «message»…; «reasoning(cifrado)» si traía `encrypted_content`). Solo tipos:
   * sirve para revisar la forma de lo que se reenvía.
   */
  elementos(): Record<string, number>;
  /** Milisegundos de cada petición contestada, en orden. */
  tiempos(): number[];
}

const PASAJEROS = new Set(["modelo_red", "modelo_tiempo"]);

function esPasajero(error: ErrorModelo): boolean {
  if (PASAJEROS.has(error.codigo)) return true;
  return error.codigo === "modelo_http" && (error.http === 429 || (error.http ?? 0) >= 500);
}

/**
 * La forma de lo que se envió, sin nada del texto: el rol de cada mensaje y, en los
 * turnos del asistente, los tipos de elemento que se reenvían («reasoning», «function_call»…).
 * Ejemplo: «usuario · asistente[reasoning+function_call] · resultados[1]».
 */
export function formaDeLaEntrada(mensajes: readonly MensajeModelo[]): string {
  return mensajes.map((m) => {
    if (m.rol === "usuario") return "usuario";
    if (m.rol === "resultados") return `resultados[${m.resultados.length}]`;
    if (!Array.isArray(m.crudo)) return `asistente(rehecho:${m.texto ? "texto+" : ""}${m.llamadas.length} llamada${m.llamadas.length === 1 ? "" : "s"})`;
    const tipos = m.crudo.map((e) => (typeof e === "object" && e !== null && typeof (e as { type?: unknown }).type === "string"
      ? String((e as { type: string }).type).replace(/[^A-Za-z0-9_]/g, "").slice(0, 30) : "?"));
    return `asistente[${tipos.join("+")}]`;
  }).join(" · ");
}

/** El detalle de una falla: código, HTTP, `type`/`code`/`param` del proveedor y la forma enviada. */
export function detalleDeLaFalla(error: ErrorModelo, mensajes: readonly MensajeModelo[]): string {
  const partes = [`${error.codigo}${error.http === undefined ? "" : ` ${error.http}`}`];
  if (error.detalle?.tipo) partes.push(`type=${error.detalle.tipo}`);
  if (error.detalle?.codigo) partes.push(`code=${error.detalle.codigo}`);
  if (error.detalle?.param) partes.push(`param=${error.detalle.param}`);
  partes.push(`enviado: ${formaDeLaEntrada(mensajes)}`);
  return partes.join(" · ");
}

const dormir = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

export function modeloReal(opciones: OpcionesModeloReal): ModeloReal {
  const { adaptador, herramientas } = opciones;
  const porLlamadaMs = opciones.porLlamadaMs ?? LIMITES.porLlamadaMs;
  const reintentos = opciones.reintentos ?? 2;
  const esperaMs = opciones.esperaMs ?? 2_000;
  const acumulado: UsoDelBanco = { entrada: 0, salida: 0, peticiones: 0, reintentos: 0 };
  const elementos: Record<string, number> = {};
  const tiempos: number[] = [];
  const contarElementos = (crudo: unknown) => {
    if (!Array.isArray(crudo)) return;
    for (const e of crudo) {
      const objeto = typeof e === "object" && e !== null ? (e as Record<string, unknown>) : {};
      let tipo = typeof objeto.type === "string" ? objeto.type.replace(/[^A-Za-z0-9_]/g, "").slice(0, 30) : "?";
      if (tipo === "reasoning" && typeof objeto.encrypted_content === "string" && objeto.encrypted_content) tipo = "reasoning(cifrado)";
      elementos[tipo] = (elementos[tipo] ?? 0) + 1;
    }
  };

  // El ejecutor devuelve el historial sin lo que mandó el proveedor (ids, razonamiento).
  // Se recuerda el último turno de cada pregunta para reenviarlo tal cual, como hace el Worker.
  let recordado: { texto: string; turnos: Turno[] } = { texto: "", turnos: [] };

  async function pedir(entrada: EntradaModelo, mensajes: MensajeModelo[]): Promise<Turno> {
    for (let intento = 0; ; intento++) {
      const control = new AbortController();
      const temporizador = setTimeout(() => control.abort(), porLlamadaMs);
      acumulado.peticiones++;
      const inicio = performance.now();
      try {
        const turno = await adaptador.pedir({
          instrucciones: instrucciones(entrada.ahora),
          mensajes,
          herramientas: herramientas(entrada.texto, entrada.historial.flatMap(
            (m) => (m.rol === "consulta_anterior" ? [{ funcion: m.llamada.nombre }] : []),
          )),
          permitirHerramientas: true,
          paralelas: false,
          maxTokensSalida: LIMITES.maxTokensSalida,
        }, control.signal);
        tiempos.push(performance.now() - inicio);
        return turno;
      } catch (error) {
        if (!(error instanceof ErrorModelo)) throw error;
        acumulado.entrada += error.uso.entrada;
        acumulado.salida += error.uso.salida;
        if (intento >= reintentos || !esPasajero(error)) {
          // Sin respuesta, el caso no se puede medir: el ejecutor detiene el banco o, con
          // --seguir-si-falla, lo marca como fallado. Nunca va el texto del proveedor ni el de la entrada.
          throw new FallaDelModelo(detalleDeLaFalla(error, mensajes));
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
    elementos: () => ({ ...elementos }),
    tiempos: () => [...tiempos],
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
      contarElementos(turno.crudo);
      const llamada = turno.llamadas[0];
      if (llamada === undefined) return { tipo: "texto", texto: turno.texto };
      const texto = turno.texto ? { texto: turno.texto } : {};
      // Con `paralelas: false` viene una sola; si vinieran más, las demás no se cuentan
      // (y tampoco se reenvían: quedarían sin su resultado).
      recordado.turnos[pasos.length] = turno.llamadas.length === 1 ? turno : { ...turno, llamadas: [llamada], crudo: undefined };
      const argumentos = typeof llamada.argumentos === "object" && llamada.argumentos !== null
        ? (llamada.argumentos as Record<string, unknown>) : {};
      return { tipo: "herramienta", llamada: { nombre: llamada.nombre as NombreHerramienta, argumentos }, ...texto };
    },
  };
}

/** Costo en USD con precios por millón de tokens, como `costoUsd` de `topes.ts`. */
export function costoDelBanco(uso: Uso, precioEntradaUsdMtok: number, precioSalidaUsdMtok: number): number {
  return (uso.entrada * precioEntradaUsdMtok + uso.salida * precioSalidaUsdMtok) / 1_000_000;
}
