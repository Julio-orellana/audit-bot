// Validador mínimo de JSON Schema para las pruebas del banco.
//
// Las pruebas corren dentro de workerd, que no permite generar código en ejecución, así que
// no se puede usar Ajv. Esto cubre las palabras que usan `banco/esquema.json` y los esquemas de
// herramientas de CONTRATO §4.1 (los comunes a OpenAI y Anthropic en modo estricto). Una palabra
// que no conoce es un error, para que el esquema no use algo que aquí se ignora en silencio.

type Esquema = { [palabra: string]: unknown };

const ANOTACIONES = new Set(["$schema", "$id", "$comment", "$defs", "title", "description", "strict", "default", "examples"]);
const VALIDACIONES = new Set([
  "type", "enum", "const", "properties", "required", "additionalProperties", "items",
  "minItems", "maxItems", "minimum", "maximum", "minLength", "pattern",
  "anyOf", "oneOf", "allOf", "if", "then", "else", "$ref",
]);

function tipoDe(valor: unknown): string {
  if (valor === null) return "null";
  if (Array.isArray(valor)) return "array";
  if (typeof valor === "number") return Number.isInteger(valor) ? "integer" : "number";
  return typeof valor;
}

function iguales(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function resolver(raiz: Esquema, ref: string): Esquema {
  if (ref === "#") return raiz;
  if (!ref.startsWith("#/")) throw new Error(`$ref no soportado: ${ref}`);
  let actual: unknown = raiz;
  for (const parte of ref.slice(2).split("/")) actual = (actual as Esquema)?.[parte];
  if (typeof actual !== "object" || actual === null) throw new Error(`$ref sin destino: ${ref}`);
  return actual as Esquema;
}

/** Devuelve la lista de errores (vacía si el valor cumple el esquema). */
export function validarEsquema(esquema: Esquema, valor: unknown, raiz: Esquema = esquema, ruta = "$"): string[] {
  for (const palabra of Object.keys(esquema)) {
    if (!ANOTACIONES.has(palabra) && !VALIDACIONES.has(palabra)) throw new Error(`Palabra de esquema no soportada: ${palabra}`);
  }
  if (typeof esquema.$ref === "string") return validarEsquema(resolver(raiz, esquema.$ref), valor, raiz, ruta);

  const errores: string[] = [];
  const tipo = tipoDe(valor);

  if ("const" in esquema && !iguales(esquema.const, valor)) errores.push(`${ruta}: debe ser ${JSON.stringify(esquema.const)}`);
  if (Array.isArray(esquema.enum) && !esquema.enum.some(e => iguales(e, valor))) {
    errores.push(`${ruta}: no está entre los valores permitidos`);
  }
  if (esquema.type !== undefined) {
    const tipos = Array.isArray(esquema.type) ? (esquema.type as string[]) : [esquema.type as string];
    const cumple = tipos.some(t => t === tipo || (t === "number" && tipo === "integer"));
    if (!cumple) return [`${ruta}: debe ser ${tipos.join(" o ")} y es ${tipo}`];
  }

  if (typeof valor === "string") {
    if (typeof esquema.minLength === "number" && valor.length < esquema.minLength) errores.push(`${ruta}: muy corto`);
    if (typeof esquema.pattern === "string" && !new RegExp(esquema.pattern).test(valor)) errores.push(`${ruta}: no cumple el patrón`);
  }
  if (typeof valor === "number") {
    if (typeof esquema.minimum === "number" && valor < esquema.minimum) errores.push(`${ruta}: menor que ${esquema.minimum}`);
    if (typeof esquema.maximum === "number" && valor > esquema.maximum) errores.push(`${ruta}: mayor que ${esquema.maximum}`);
  }
  if (Array.isArray(valor)) {
    if (typeof esquema.minItems === "number" && valor.length < esquema.minItems) errores.push(`${ruta}: faltan elementos`);
    if (typeof esquema.maxItems === "number" && valor.length > esquema.maxItems) errores.push(`${ruta}: sobran elementos`);
    if (esquema.items !== undefined) {
      valor.forEach((elemento, i) => errores.push(...validarEsquema(esquema.items as Esquema, elemento, raiz, `${ruta}[${i}]`)));
    }
  }
  if (tipo === "object") {
    const objeto = valor as Record<string, unknown>;
    const propiedades = (esquema.properties ?? {}) as Record<string, Esquema>;
    for (const requerida of (esquema.required ?? []) as string[]) {
      if (!(requerida in objeto)) errores.push(`${ruta}: falta «${requerida}»`);
    }
    for (const [nombre, hijo] of Object.entries(objeto)) {
      if (nombre in propiedades) {
        errores.push(...validarEsquema(propiedades[nombre]!, hijo, raiz, `${ruta}.${nombre}`));
      } else if (esquema.additionalProperties === false) {
        errores.push(`${ruta}: propiedad no permitida «${nombre}»`);
      } else if (typeof esquema.additionalProperties === "object" && esquema.additionalProperties !== null) {
        errores.push(...validarEsquema(esquema.additionalProperties as Esquema, hijo, raiz, `${ruta}.${nombre}`));
      }
    }
  }

  if (Array.isArray(esquema.allOf)) {
    for (const parte of esquema.allOf as Esquema[]) errores.push(...validarEsquema(parte, valor, raiz, ruta));
  }
  if (Array.isArray(esquema.anyOf)) {
    const resultados = (esquema.anyOf as Esquema[]).map(parte => validarEsquema(parte, valor, raiz, ruta));
    if (!resultados.some(r => r.length === 0)) errores.push(`${ruta}: no cumple ninguna alternativa (${resultados.map(r => r[0]).join(" | ")})`);
  }
  if (Array.isArray(esquema.oneOf)) {
    const resultados = (esquema.oneOf as Esquema[]).map(parte => validarEsquema(parte, valor, raiz, ruta));
    const cumplen = resultados.filter(r => r.length === 0).length;
    if (cumplen !== 1) errores.push(`${ruta}: debe cumplir exactamente una alternativa y cumple ${cumplen} (${resultados.map(r => r[0] ?? "ok").join(" | ")})`);
  }
  if (esquema.if !== undefined) {
    const rama = validarEsquema(esquema.if as Esquema, valor, raiz, ruta).length === 0 ? esquema.then : esquema.else;
    if (rama !== undefined) errores.push(...validarEsquema(rama as Esquema, valor, raiz, ruta));
  }
  return errores;
}
