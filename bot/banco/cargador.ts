// 003 · Cómo carga Node las herramientas del Worker (solo para `--modelo=real`).
//
// El banco corre con Node solo. `src/modelo/` y `src/textos.ts` se cargan tal cual, pero
// `src/herramientas/index.ts` (de donde salen los esquemas que se le mandan al modelo) está
// escrito para el empaquetador del Worker: importa sin extensión e incrusta los `.sql` como
// texto. Estos ganchos le enseñan a Node esas dos cosas, únicamente para los archivos de
// `bot/src` y los `.sql`/`.md` que piden. El TypeScript lo sigue quitando Node: lo que se
// cargue por aquí tampoco puede usar sintaxis que genere código (propiedades de parámetro,
// `enum`, `namespace`).
// No se registran con los modelos falsos: ahí Node carga todo sin ayuda (lo comprueba la CI).

/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const RAIZ_SRC = new URL("../src/", import.meta.url).href;
const TEXTO = /\.(?:sql|md)$/;

let registrado = false;

export function registrarCargador(): void {
  if (registrado) return;
  registrado = true;
  registerHooks({
    resolve(especificador, contexto, siguiente) {
      const desdeSrc = contexto.parentURL?.startsWith(RAIZ_SRC) ?? false;
      if (desdeSrc && /^\.{1,2}\//.test(especificador) && !/\.[a-z]+$/i.test(especificador)) {
        for (const candidato of [`${especificador}.ts`, `${especificador}/index.ts`]) {
          const url = new URL(candidato, contexto.parentURL);
          if (existsSync(fileURLToPath(url.href))) return { url: url.href, shortCircuit: true };
        }
      }
      return siguiente(especificador, contexto);
    },
    load(url, contexto, siguiente) {
      if (url.startsWith("file:") && TEXTO.test(url)) {
        const texto = readFileSync(fileURLToPath(url), "utf8");
        return { format: "module", source: `export default ${JSON.stringify(texto)};`, shortCircuit: true };
      }
      return siguiente(url, contexto);
    },
  });
}
