/**
 * Normalización de texto para buscar (CONTRATO §1.3). Repite tal cual
 * `reportes.normalizar(texto)`: las pruebas contra la base comparan las dos.
 */
const ORIGEN = "ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç";
const DESTINO = "AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc";

const CAMBIOS = new Map([...ORIGEN].map((letra, i) => [letra, DESTINO[i]!]));

export function normalizar(texto: string): string {
  let resultado = "";
  for (const letra of texto) {
    const cambiada = CAMBIOS.get(letra) ?? letra;
    // Solo de la A a la Z: ni la conversión del idioma ni la de la base.
    resultado += cambiada >= "A" && cambiada <= "Z" ? String.fromCharCode(cambiada.charCodeAt(0) + 32) : cambiada;
  }
  return resultado.replace(/[ \t\n\r]+/g, " ").replace(/^ | $/g, "");
}

/**
 * Quita la «s» final de los plurales simples («gallos» → «gallo»), palabra por palabra,
 * solo en el texto buscado (§1.3 y 003 plan §4). La búsqueda es por contenido, así que la
 * palabra sin «s» sigue encontrando el nombre en plural. No toca palabras de menos de 4
 * letras ni las que terminan en «ss».
 */
export function sinPlural(normalizado: string): string {
  return normalizado
    .split(" ")
    .map((palabra) => (palabra.length >= 4 && palabra.endsWith("s") && !palabra.endsWith("ss") ? palabra.slice(0, -1) : palabra))
    .join(" ");
}
