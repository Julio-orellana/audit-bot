// `npm run banco`: corre el banco núcleo contra un modelo y escribe el informe.
//
// Por ahora solo hay modelos falsos (el adaptador de OpenAI/Anthropic se hará después):
//   npm run banco                        → «falso-esperado»: contesta lo esperado, debe dar 100 %
//   npm run banco -- --modelo=errado     → «falso-errado»: se equivoca a propósito, termina con código 1
//   npm run banco -- --salida=ruta.md    → dónde escribir el informe
// Termina con código 1 si no se cumplen los criterios de banco-preguntas.md §8.

/// <reference types="node" />
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  construirCatalogo, ejecutarBanco, informeMarkdown, modeloErrado, modeloEsperado,
  type Banco, type CatalogoJson,
} from "./ejecutar.ts";

const carpeta = dirname(fileURLToPath(import.meta.url));
const leer = <T>(nombre: string): T => JSON.parse(readFileSync(join(carpeta, nombre), "utf8")) as T;

const argumentos = new Map(
  process.argv.slice(2).map(a => {
    const [clave, ...valor] = a.replace(/^--/, "").split("=");
    return [clave!, valor.join("=")] as const;
  }),
);

const banco = leer<Banco>("preguntas.json");
const catalogo = construirCatalogo(leer<CatalogoJson>("catalogo.json"));

const nombreModelo = argumentos.get("modelo") ?? "esperado";
const modelo = nombreModelo === "esperado" ? modeloEsperado(banco, catalogo)
  : nombreModelo === "errado" ? modeloErrado(banco, catalogo)
  : null;
if (modelo === null) {
  console.error(`Modelo desconocido «${nombreModelo}». Por ahora: esperado | errado.`);
  process.exit(2);
}

const resultado = await ejecutarBanco(modelo, banco, catalogo);
const salida = resolve(argumentos.get("salida") ?? join(carpeta, `resultados-${modelo.nombre}.md`));
writeFileSync(salida, informeMarkdown(resultado));

const m = resultado.metricas;
console.log(`${modelo.nombre}: ${m.ok}/${m.total} casos correctos · ${m.cumple ? "CUMPLE" : "NO CUMPLE"} §8`);
console.log(`Informe: ${salida}`);
process.exit(m.cumple ? 0 : 1);
