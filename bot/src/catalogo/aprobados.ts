/**
 * Los apodos aprobados (004 R7 y R8): cómo los usa una búsqueda y su copia semanal.
 *
 * Están en KV (`sinonimos:aprobados`), pero se leen y se cambian a través de `EstadoGlobal`
 * (`estado.ts`): así la siguiente pregunta ya ve lo que Julio acaba de aprobar o quitar.
 */
import type { Env } from "../env";
import { aTiempo, estadoGlobal } from "../estado";
import { ejecutarHerramienta, type Contexto } from "../herramientas";
import { esCoincidenciaDirecta, textoDeBusqueda } from "../herramientas/busqueda";
import { codigoDeError, type Resultado } from "../modelo";
import { registrar } from "../registro";
import { enviarArchivo, enviarMensaje, type Plazo } from "../telegram";
import { momentoGuatemala } from "../topes";
import { clave, diceElApodo, estaEnElDiccionario, trozosDe, type Aprobados } from "./validar";

/** Se leen una vez por mensaje. */
export const leerAprobados = (env: Env, plazo?: Plazo): Promise<Aprobados> => aTiempo<Aprobados>(estadoGlobal(env).aprobados(), plazo);

/** Los apodos aprobados que dice un texto. El más largo gana, y lo que ya está en el diccionario del repositorio sale de ahí. */
export function apodosEn(texto: string, aprobados: Aprobados): string[] {
  const dichos = Object.keys(aprobados).filter((a) => !estaEnElDiccionario(a) && diceElApodo(texto, a)).sort((a, b) => b.length - a.length);
  return dichos.filter((a, i) => !dichos.slice(0, i).some((largo) => diceElApodo(largo, a)));
}

/**
 * El texto sin esos apodos: "cabrito cero" no es además "cabrito" para el diccionario. Los trozos
 * de una lista siguen separados por comas (A5-14): el diccionario también las mira.
 */
export const sinApodos = (texto: string, apodos: readonly string[]) =>
  trozosDe(texto).map((trozo) => apodos.reduce((resto, a) => resto.replaceAll(` ${clave(a)} `, " , "), ` ${trozo} `)).join(",");

/**
 * `buscar_productos` con los apodos aprobados. Solo cambia el resultado si el texto dice uno y
 * ningún producto se llama así: entonces encuentra el suyo, como con una frase del diccionario.
 */
export async function buscarConApodos(argumentos: unknown, aprobados: Aprobados, contexto: Contexto): Promise<Resultado> {
  const resultado = await ejecutarHerramienta("buscar_productos", argumentos, contexto) as Resultado;
  const dichos = apodosEn(String((argumentos as { texto?: unknown } | null)?.texto ?? ""), aprobados);
  if (dichos.length === 0 || codigoDeError(resultado) !== undefined) return resultado;
  const encontrados = resultado.productos as { nombre: unknown }[];
  if (encontrados.some((p) => esCoincidenciaDirecta(String(resultado.texto_buscado), String(p.nombre)))) return resultado;

  const ids = dichos.map((a) => aprobados[a]!);
  const filas = await contexto.consultor.consulta("existencias", { producto_ids: ids, categoria_ids: null, orden: null, limite: null })
    .catch(() => []);
  const suyos = await Promise.all(dichos.map(async (frase) => {
    const nombre = filas.find((f) => Number(f.producto_id) === aprobados[frase])?.producto;
    if (nombre === undefined) return null;
    const { productos } = await ejecutarHerramienta("buscar_productos", { texto: String(nombre) }, contexto) as Resultado;
    const producto = Array.isArray(productos) && productos.find((p) => Number(p.producto_id) === aprobados[frase]);
    return producto ? { producto, sinonimo: { frase, busquedas: [textoDeBusqueda(String(nombre))] } } : null;
  }));
  const hallados = suyos.filter((s) => s !== null);
  // El producto ya no existe: queda lo que se haya encontrado.
  if (hallados.length === 0) return resultado;
  return { ...resultado, productos: hallados.map((h) => h.producto), sinonimos: hallados.map((h) => h.sinonimo) };
}

// ------------------------------------------------------------------ copia semanal (R8)

export const textoRespaldo = (cuantos: number) => `Copia semanal de los apodos aprobados (${cuantos}). Guárdela: sirve para recuperarlos.`;
export const textoRepetidos = (apodos: readonly string[]) =>
  `Estos apodos aprobados ya están en el diccionario del bot, que es el que vale: ${apodos.map((a) => `"${a}"`).join(", ")}.`;

/** Los lunes, el JSON completo como archivo. `admin` ya está en la lista de los que reciben datos. */
export async function enviarRespaldo(env: Env, admin: number, ahora: Date, plazo: Plazo): Promise<void> {
  const { dia } = momentoGuatemala(ahora);
  if (new Date(`${dia}T00:00:00Z`).getUTCDay() !== 1) return;
  const aprobados = await leerAprobados(env);
  const apodos = Object.keys(aprobados);
  if (apodos.length === 0) return;
  const enviado = await enviarArchivo(env, admin, `apodos-${dia}.json`, JSON.stringify(aprobados, null, 2), textoRespaldo(apodos.length), plazo);
  if (!enviado) registrar({ evento: "envio_fallido", funcion: "apodos" });
  const repetidos = apodos.filter(estaEnElDiccionario);
  if (repetidos.length > 0) await enviarMensaje(env, admin, textoRepetidos(repetidos), plazo);
}
