/**
 * Un producto o una categoría que no existe: hasta 3 nombres del catálogo que de verdad se le parezcan,
 * como aclaración que el dueño contesta con el nombre («¿Quiso decir Gallo, Gallo litro o Gallo
 * lata?»). El texto y las opciones son del servidor; el modelo no elige por su cuenta.
 */
import { opcionesParaGuardar, PALABRAS_CLAVE, type HerramientaOpcion, type Opcion } from "./aclaracion";
import type { Contexto } from "./herramientas";
import { esCoincidenciaDirecta, textoDeBusqueda } from "./herramientas/busqueda";
import type { PeriodoModelo } from "./herramientas/periodo";
import { codigoDeError, type Ejecucion } from "./modelo";
import { SIN_PARTES } from "./pedido_pdf";
import { buscarSinonimos, diceCuando, palabrasDe, palabrasSueltas } from "./sinonimos";

export const MAX_SUGERENCIAS = 3;
/**
 * De 0 a 1: lo que tiene que parecerse cada nombre para sugerirlo. Con el catálogo del banco, los
 * errores de escritura dan 0.6 o más («tekate» → Tecate) y lo que no se parece, 0.53 o menos.
 */
const PARECIDO_MINIMO = 0.6;

export interface Sugerencia {
  nombres: string[];
  /** Para contestar con el nombre; `null` si la pregunta no dice qué consultar o de cuándo. */
  opciones: Opcion[] | null;
}

// ------------------------------------------------------------------ qué no se encontró

/** Lo que se buscó y no existe. Vacío si algo se encontró, si se consultó algún dato o si falló otra cosa. */
export function sinEncontrar(ejecuciones: readonly Ejecucion[]): string[] {
  const terminos: string[] = [];
  for (const { nombre, resultado } of ejecuciones) {
    if (codigoDeError(resultado) === "categoria_desconocida") {
      terminos.push(...(resultado.error as { desconocidas: string[] }).desconocidas);
      continue;
    }
    if (nombre !== "buscar_productos" || codigoDeError(resultado) !== undefined || resultado.sinonimos !== undefined) return [];
    const buscado = String(resultado.texto_buscado);
    if ((resultado.productos as { nombre: string }[]).some((p) => esCoincidenciaDirecta(buscado, p.nombre))) return [];
    terminos.push(buscado);
  }
  return [...new Set(terminos)];
}

// ------------------------------------------------------------------ los más parecidos

const pares = (palabra: string) => Array.from({ length: Math.max(0, palabra.length - 1) }, (_, i) => palabra.slice(i, i + 2));

/** Cuántos pares de letras seguidas comparten: «galo» y «gallo», 0.86. */
function parecido(a: string, b: string): number {
  const [x, y] = [pares(a), pares(b)];
  const total = x.length + y.length;
  const comunes = x.filter((par) => {
    const i = y.indexOf(par);
    if (i >= 0) y.splice(i, 1);
    return i >= 0;
  }).length;
  return total === 0 ? 0 : (2 * comunes) / total;
}

/** Cada palabra buscada contra la que más se le parece del nombre. */
function parecidoPorPalabra(termino: string, nombre: string): number {
  const palabras = termino.split(" ");
  const delNombre = nombre.split(" ");
  return palabras.reduce((suma, p) => suma + Math.max(...delNombre.map((n) => parecido(p, n))), 0) / palabras.length;
}

/** Los nombres que más se parecen a lo que se buscó, del más parecido al menos. */
export function masParecidos<T extends { nombre: string }>(terminos: readonly string[], catalogo: readonly T[]): T[] {
  const unicos = new Map(catalogo.map((c) => [textoDeBusqueda(c.nombre), c] as const).reverse());
  const puntos = [...unicos].map(([nombre, c]) => ({
    c,
    porPalabra: Math.max(...terminos.map((t) => parecidoPorPalabra(t, nombre))),
    entero: Math.max(...terminos.map((t) => parecido(t, nombre))),
  })).sort((a, b) => b.porPalabra - a.porPalabra || b.entero - a.entero || a.c.nombre.localeCompare(b.c.nombre));
  return puntos.filter((p) => p.porPalabra >= PARECIDO_MINIMO).slice(0, MAX_SUGERENCIAS).map((p) => p.c);
}

// ------------------------------------------------------------------ qué se le preguntó

const PRECIO = /\b(?:precio|a c(?:uanto|omo)|cuesta\w*|valen?|cobra\w*)\b/;

/** Lo vendido o lo que queda, si la pregunta dice una sola de las dos. */
function herramientaDe(pregunta: string): HerramientaOpcion | null {
  const palabras = palabrasDe(pregunta);
  if (PRECIO.test(palabras.join(" "))) return null;
  const nombradas = (Object.keys(PALABRAS_CLAVE) as HerramientaOpcion[])
    .filter((h) => palabras.some((p) => PALABRAS_CLAVE[h].some((clave) => p.startsWith(clave))));
  return nombradas.length === 1 ? nombradas[0]! : null;
}

/** El período que dice la pregunta; `null` si no dice cuándo y `undefined` si el servidor no lo entiende entero. */
function periodoDe(pregunta: string): PeriodoModelo | undefined {
  const [c, ...mas] = buscarSinonimos(pregunta, ["periodo"]);
  if (c === undefined) return diceCuando(pregunta) ? undefined : null;
  if (c.clase !== "periodo" || mas.length > 0 || c.entrada.periodo.tipo === "futuro") return undefined;
  return diceCuando(palabrasSueltas(pregunta).join(" ")) ? undefined : { ...SIN_PARTES, ...c.entrada.periodo } as PeriodoModelo;
}

// ------------------------------------------------------------------ la sugerencia

/** `null`: no hay nada que sugerir. Lee el catálogo solo si algo no se encontró. */
export async function sugerir(pregunta: string, ejecuciones: readonly Ejecucion[], contexto: Contexto): Promise<Sugerencia | null> {
  const terminos = sinEncontrar(ejecuciones);
  if (terminos.length === 0) return null;
  const filas = await contexto.consultor.consulta("existencias", { producto_ids: null, categoria_ids: null, orden: null, limite: null });
  const activos = filas.filter((f) => f.activo);
  const parecidos = masParecidos(terminos, [
    ...activos.map((f) => ({ nombre: String(f.producto), producto_id: Number(f.producto_id) })),
    ...[...new Set(activos.map((f) => String(f.categoria)))].map((categoria) => ({ nombre: categoria, categoria })),
  ]);
  if (parecidos.length === 0) return null;

  const herramienta = herramientaDe(pregunta);
  const periodo = herramienta === "ventas" ? periodoDe(pregunta) : null;
  const opciones = herramienta === null || periodo === undefined ? null : parecidos.map(({ nombre: _nombre, ...que }): Opcion => ({
    herramienta, ...que,
    parametros: {
      producto_ids: "producto_id" in que ? [que.producto_id] : null, categorias: "categoria" in que ? [que.categoria] : null,
      orden: null, limite: null, ...(herramienta === "ventas" ? { periodo } : {}),
    },
  }));
  const encontrados = new Map(parecidos.flatMap((p) => ("producto_id" in p ? [[p.producto_id, p.nombre] as const] : [])));
  return {
    nombres: parecidos.map((p) => p.nombre),
    opciones: opciones ? await opcionesParaGuardar(opciones, contexto, encontrados) : null,
  };
}
