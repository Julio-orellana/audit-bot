// Banco de voz (007): qué se espera de cada transcripción. Sin red ni archivos: lo usan
// `banco/voz.ts` y `pruebas/banco_voz.test.ts`.
import { esCoincidenciaDirecta } from "../src/herramientas/busqueda.ts";
import { normalizar } from "../src/normalizar.ts";
import { buscarEnCatalogo, type Catalogo } from "./ejecutar.ts";

export interface CasoVoz {
  id: string;
  frase: string;
  /** Lo que tiene que aparecer para que la pregunta se entienda. `a|b`: vale cualquiera. */
  claves: string[];
}

export type Version = "limpio" | "ruido";
export const VERSIONES: readonly Version[] = ["limpio", "ruido"];

/** Lo mínimo para aprobar, por versión. */
export const MINIMO: Readonly<Record<Version, number>> = { limpio: 0.9, ruido: 0.8 };

export type Transcriptor = (caso: CasoVoz, version: Version) => Promise<string>;

/** Contesta la frase exacta. */
export const falsoEsperado: Transcriptor = async (caso) => caso.frase;
/** Oye otra cosa en todos los casos. */
export const falsoErrado: Transcriptor = async () => "buenas noches";

const palabras = (texto: string) => ` ${normalizar(texto).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** A qué productos o categorías llega la búsqueda del bot. `null` si no encuentra nada. */
function destino(catalogo: Catalogo, texto: string): string | null {
  const { productos, sinonimos } = buscarEnCatalogo(catalogo, texto);
  const ids = productos.filter((p) => sinonimos !== undefined || esCoincidenciaDirecta(normalizar(texto), String(p.nombre))).map((p) => p.producto_id);
  const llega = [...ids, ...(sinonimos ?? []).flatMap((s) => s.categorias ?? [])];
  return llega.length === 0 ? null : llega.map(String).sort().join("|");
}

/**
 * Las claves del caso que no aparecen en lo transcrito. También vale otra palabra con la que la
 * búsqueda del bot llega a lo mismo: «quetzal» encuentra Quetzalteca igual que «quetza».
 */
export function faltantes(caso: CasoVoz, transcrito: string, catalogo: Catalogo): string[] {
  const texto = palabras(transcrito);
  const destinos = new Set(texto.trim().split(" ").filter((p) => p.length > 2).map((p) => destino(catalogo, p)));
  return caso.claves.filter((clave) => !clave.split("|").some((opcion) => {
    const esperado = destino(catalogo, opcion);
    return texto.includes(palabras(opcion)) || (esperado !== null && destinos.has(esperado));
  }));
}

export interface ResultadoVoz {
  caso: CasoVoz;
  version: Version;
  transcrito: string;
  faltan: string[];
}

export async function correrVoz(casos: readonly CasoVoz[], transcribir: Transcriptor, catalogo: Catalogo) {
  const resultados: ResultadoVoz[] = [];
  for (const version of VERSIONES) {
    for (const caso of casos) {
      const transcrito = await transcribir(caso, version);
      resultados.push({ caso, version, transcrito, faltan: faltantes(caso, transcrito, catalogo) });
    }
  }
  const aciertos = (version: Version) =>
    resultados.filter((r) => r.version === version && r.faltan.length === 0).length / casos.length;
  const tasas = { limpio: aciertos("limpio"), ruido: aciertos("ruido") };
  return { resultados, tasas, aprobado: VERSIONES.every((v) => tasas[v] >= MINIMO[v]) };
}
