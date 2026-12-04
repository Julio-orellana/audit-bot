/**
 * Cuándo contesta el servidor sin que el modelo redacte. Con una sola consulta de resultado
 * claro, la plantilla ya es la respuesta y se ahorra la segunda petición al modelo, que es
 * lo que más tarda.
 *
 * La regla es conservadora: ante cualquier duda devuelve `null` y redacta el modelo. El
 * servidor solo contesta si entiende TODAS las palabras de la pregunta (diccionario, verbos
 * y fechas de siempre, o el nombre de lo consultado), si pregunta una sola cosa y si el
 * texto pasa la guarda de cifras contra los resultados.
 */
import { revisarCifras } from "./guarda_cifras";
import { codigoDeError, type Ejecucion } from "./modelo";
import { normalizar, sinPlural } from "./normalizar";
import { armarPlantilla, type Detalle } from "./plantilla";
import { buscarSinonimos, hablaDeLoAnterior, palabrasDe, palabrasSinEntender, palabrasSueltas, preguntaGanancia } from "./sinonimos";
import { sinPalabrasProhibidas } from "./textos";

const PIDE_LISTA = /\b(?:que|cual|cuales|lista|listado|todos|todas|detalle)\b/;
const PIDE_DINERO = /\b(?:pisto|dinero|plata|quetzal(?:es)?|billetes?|caja|importe|monto|cuanto (?:se )?(?:vend\w+|hizo|hicimos|entro|cayo|fue|dejo))\b/;
const COMPARA = /\b(?:mas|menos|mejor|peor|compar\w*|diferencia|subi\w*|baj\w*|aument\w*|crec\w*|versus|vs|que el|que la)\b/;

/** Qué detalle pide la pregunta, para la plantilla. */
export function detallePedido(pregunta: string): Detalle {
  const texto = palabrasDe(pregunta).join(" ");
  return {
    lista: PIDE_LISTA.test(texto), dinero: PIDE_DINERO.test(texto), comparar: COMPARA.test(texto),
    reporte: /\breporte\b/.test(texto), ganancia: preguntaGanancia(pregunta),
  };
}

/** Palabras que entiende cualquiera pero piden algo que la plantilla no da, o preguntan dos cosas. */
const PARA_EL_MODELO: ReadonlySet<string> = new Set([
  "cuando", "donde", "quien", "quienes", "porque", "o", "u", "ni", "e", "contra", "versus", "vs",
  "cuesta", "cuestan", "vale", "valen", "cobra", "cobran", "cobramos", "compro", "compraron",
]);

/** Igual, salvo dentro de una frase del diccionario («hay algo para revisar», «lo que no sale»). */
// «por la venta de esas cervezas»: «la venta» es del diccionario, y queda «por de».
const SUELTAS_PARA_EL_MODELO = /\b(?:por(?! favor| de\b)|para|no|sin|solo)\b/;

/** Los nombres de lo que se consultó (productos y categorías), palabra por palabra. */
function nombresConsultados(valor: unknown, nombres = new Set<string>()): Set<string> {
  if (Array.isArray(valor)) for (const v of valor) nombresConsultados(v, nombres);
  else if (typeof valor === "string") for (const p of normalizar(valor).split(/[^a-z0-9]+/)) nombres.add(p).add(sinPlural(p));
  else if (typeof valor === "object" && valor !== null) {
    for (const clave of ["producto", "producto_base", "categoria", "productos", "productos_base", "presentaciones", "categorias", "categorias_sin_ventas"]) {
      const dentro = (valor as Record<string, unknown>)[clave];
      if (dentro !== undefined) nombresConsultados(dentro, nombres);
    }
  }
  return nombres;
}

/** ¿La pregunta se contesta con la plantilla de esta consulta, sin que falte nada? */
export function esSencilla(pregunta: string, consulta: Pick<Ejecucion, "nombre" | "argumentos" | "resultado">): boolean {
  const palabras = palabrasDe(pregunta);
  const { nombre, resultado } = consulta;
  const resumenDeTodo = nombre === "resumen";
  if (palabras.some((p) => PARA_EL_MODELO.has(p))) return false;
  // La ganancia la dan el resumen, de todo el negocio, y las ventas de un producto o una categoría.
  const deGanancia = preguntaGanancia(pregunta);
  const deLoAnterior = deGanancia && hablaDeLoAnterior(pregunta);
  const ventasFiltradas = resultado.modo === "por_producto_base" || resultado.modo === "por_categoria";
  if (deGanancia && !ventasFiltradas && (!resumenDeTodo || deLoAnterior)) return false;
  if (SUELTAS_PARA_EL_MODELO.test(palabrasSueltas(pregunta).join(" "))) return false;
  // «¿y ayer?» sigue la consulta anterior; una «y» en medio junta dos preguntas.
  if (palabras.lastIndexOf("y") > 0) return false;
  // «más» y «menos» solo tienen respuesta en una lista ordenada.
  const pidioOrden = (consulta.argumentos as { orden?: unknown } | null)?.orden;
  const ordenada = resultado.modo === "ranking" || (nombre === "existencias" && (pidioOrden === "mas" || pidioOrden === "menos"));
  if (!ordenada && COMPARA.test(palabras.join(" "))) return false;

  const encontradas = buscarSinonimos(pregunta);
  const de = (clase: string) => encontradas.filter((c) => c.clase === clase);
  if (de("periodo").length > 1 || de("producto").length > 1) return false;
  // El diccionario entiende otra consulta que la que hizo el modelo.
  // «¿cuánto se ganó con esas?» suena a todo el negocio, pero es de las ventas de antes.
  const deAntes = (funcion: string | null) => deLoAnterior && ventasFiltradas && funcion === "resumen";
  if (encontradas.some((c) => c.clase === "intencion" && c.entrada.funcion !== nombre && !deAntes(c.entrada.funcion))) return false;
  // Estas tres son de todo el negocio: no contestan por un producto.
  const deTodo = resumenDeTodo || nombre === "perdidas" || nombre === "pendientes_revision";
  if (deTodo && de("producto").length > 0) return false;
  const nombres = deTodo ? new Set<string>() : nombresConsultados(resultado);
  return palabrasSinEntender(pregunta).every((p) => nombres.has(p) || nombres.has(sinPlural(p)));
}

/**
 * La respuesta del servidor con lo ejecutado hasta aquí, ya revisada por la guarda de
 * cifras, o `null` si tiene que redactar el modelo. `pregunta` es `null` cuando el dueño
 * eligió una opción de una aclaración: la consulta ya es exactamente la que pidió.
 */
export function respuestaDirecta(pregunta: string | null, ejecuciones: readonly Ejecucion[], hoy: string): string | null {
  const ronda = Math.max(0, ...ejecuciones.map((e) => e.ronda));
  const consultas = ejecuciones.filter((e) => e.nombre !== "buscar_productos");
  const consulta = consultas[0];
  // Una sola consulta con datos, sola en la última ronda: si pidió algo más, falta información.
  if (consulta === undefined || consultas.length > 1 || ejecuciones.filter((e) => e.ronda === ronda).length > 1) return null;
  if (consulta.ronda !== ronda || codigoDeError(consulta.resultado) !== undefined) return null;
  // Hay que avisar que se consultó otra cosa que la que escribió, o que algo no se encontró.
  if (ejecuciones.some((e) => e.resultado.sinonimos !== undefined)) return null;
  if (Array.isArray(consulta.resultado.ids_no_encontrados) && consulta.resultado.ids_no_encontrados.length > 0) return null;
  if (pregunta !== null && !esSencilla(pregunta, consulta)) return null;

  const plantilla = armarPlantilla([consulta], hoy, pregunta === null ? {} : detallePedido(pregunta));
  if (plantilla === null) return null;
  const texto = sinPalabrasProhibidas(plantilla);
  return revisarCifras(texto, { resultados: [consulta.resultado], pregunta: "" }).ok ? texto : null;
}
