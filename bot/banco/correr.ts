// `npm run banco`: corre el banco contra un modelo y escribe el informe.
//
// Modelos falsos (los que usa la CI; no salen a la red):
//   npm run banco                        → «falso-esperado»: contesta lo esperado, debe dar 100 %
//   npm run banco -- --modelo=errado     → «falso-errado»: se equivoca a propósito, termina con código 1
//
// Modelo real (003-T18; nunca en la CI): el adaptador verdadero de `src/modelo/`, con la
// clave del proveedor en el entorno (OPENAI_API_KEY o ANTHROPIC_API_KEY):
//   npm run banco -- --modelo=real                         → el modelo de desarrollo de wrangler.toml
//   npm run banco -- --modelo=real --modelo-id=gpt-6-luna  → otro modelo del mismo proveedor
//   npm run banco -- --modelo=real --proveedor=anthropic --modelo-id=claude-haiku-5-5
//   --esfuerzo=none|low|medium|high                        → reasoning.effort de OpenAI (por defecto, el
//                                                            MODELO_ESFUERZO de wrangler.toml de ese modelo)
//   --precio-entrada=0.10 --precio-salida=0.50             → USD por millón de tokens, para el costo
//                                                            (por defecto, los de wrangler.toml si el modelo está ahí)
//   npm run banco -- --modelo=real --en-seco               → sin clave ni red: comprueba que todo carga
//                                                            y arma la primera petición (lo corre la CI)
//
//   npm run banco -- --conjunto=completo → el banco entero; por defecto, `nucleo` (el del MVP).
//                                          Vale con cualquier modelo
//   npm run banco -- --salida=ruta.md    → dónde escribir el informe (por defecto,
//                                          resultados-<modelo>.md, o resultados-<modelo>-completo.md)
//   npm run banco -- --seguir-si-falla   → si el proveedor falla en un caso (y reintentar no sirve),
//                                          el caso cuenta como fallado y el banco sigue. Sin la opción,
//                                          se detiene y dice el caso, la ronda y el error (sin texto)
// Termina con código 1 si no se cumplen los criterios de banco-preguntas.md §8, y con 2 si
// falta configuración.

/// <reference types="node" />
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONJUNTOS, construirCatalogo, ejecutarBanco, FallaDelModelo, filtrarConjunto, informeMarkdown, modeloErrado, modeloEsperado,
  type Banco, type CatalogoJson, type Conjunto,
} from "./ejecutar.ts";
import type { ModeloReal } from "./modelo_real.ts";

const carpeta = dirname(fileURLToPath(import.meta.url));
const leer = <T>(nombre: string): T => JSON.parse(readFileSync(join(carpeta, nombre), "utf8")) as T;

const argumentos = new Map(
  process.argv.slice(2).map(a => {
    const [clave, ...valor] = a.replace(/^--/, "").split("=");
    return [clave!, valor.join("=")] as const;
  }),
);

const conjunto = (argumentos.get("conjunto") ?? "nucleo") as Conjunto;
if (!CONJUNTOS.includes(conjunto)) {
  console.error(`Conjunto desconocido «${conjunto}». Los que hay: ${CONJUNTOS.join(" | ")}.`);
  process.exit(2);
}
const banco = filtrarConjunto(leer<Banco>("preguntas.json"), conjunto);
const catalogo = construirCatalogo(leer<CatalogoJson>("catalogo.json"));

// ---------------------------------------------------------------------------
// El modelo real: configuración de wrangler.toml, clave del entorno
// ---------------------------------------------------------------------------

interface Entorno { proveedor?: string; modeloId?: string; esfuerzo?: string; precioEntrada?: string; precioSalida?: string }

/** Lee de wrangler.toml las variables del modelo: las de desarrollo (`[vars]`) y las de cada `[env.<nombre>.vars]`. */
function entornosDeWrangler(): Entorno[] {
  const entornos = new Map<string, Record<string, string>>();
  let seccion = "";
  for (const linea of readFileSync(join(carpeta, "..", "wrangler.toml"), "utf8").split("\n")) {
    const titulo = /^\s*\[+([^\]]+)\]+\s*$/.exec(linea);
    if (titulo) {
      seccion = titulo[1]!.trim();
      continue;
    }
    const variable = /^\s*([A-Z_]+)\s*=\s*"([^"]*)"/.exec(linea);
    if (variable && /^(?:vars|env\.[\w-]+\.vars)$/.test(seccion)) {
      entornos.set(seccion, { ...entornos.get(seccion), [variable[1]!]: variable[2]! });
    }
  }
  // `[vars]` primero: es el entorno por defecto.
  return [...entornos.entries()].sort(([a], [b]) => Number(b === "vars") - Number(a === "vars")).map(([, v]) => ({
    proveedor: v.MODELO_PROVEEDOR, modeloId: v.MODELO_ID, esfuerzo: v.MODELO_ESFUERZO, precioEntrada: v.PRECIO_ENTRADA_USD_MTOK, precioSalida: v.PRECIO_SALIDA_USD_MTOK,
  }));
}

const VARIABLE_CLAVE: Record<string, string> = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY" };

async function prepararModeloReal(): Promise<{ modelo: ModeloReal; proveedor: string; precios: [number, number] | null; esfuerzo: string }> {
  const entornos = entornosDeWrangler();
  const desarrollo = entornos[0] ?? {};
  const proveedor = (argumentos.get("proveedor") || desarrollo.proveedor || "").toLowerCase();
  const modeloId = argumentos.get("modelo-id") || desarrollo.modeloId || "";
  const variable = VARIABLE_CLAVE[proveedor];
  if (!variable || !modeloId) {
    console.error("Falta el proveedor (openai | anthropic) o el modelo: use --proveedor y --modelo-id, o revise [vars] de wrangler.toml.");
    process.exit(2);
  }
  const enSeco = argumentos.has("en-seco");
  const clave = enSeco ? "sin-clave-en-seco" : process.env[variable]?.trim();
  if (!clave) {
    console.error(`Falta ${variable} en el entorno. La clave nunca va en el repositorio: expórtela solo en esta terminal.`);
    process.exit(2);
  }

  // Las herramientas del Worker necesitan los ganchos de cargador.ts; el resto lo carga Node solo.
  const { registrarCargador } = await import("./cargador.ts");
  registrarCargador();
  const { herramientasPara } = await import("../src/herramientas/index.ts");
  const { crearAdaptador } = await import("../src/modelo/index.ts");
  const { modeloReal } = await import("./modelo_real.ts");
  // Precios: los de la línea de comandos o, si el modelo es el de algún entorno de wrangler.toml, los suyos.
  const conocido = entornos.find(e => e.modeloId === modeloId && (e.proveedor ?? desarrollo.proveedor) === proveedor);
  const esfuerzo = argumentos.get("esfuerzo") || conocido?.esfuerzo || "";
  const adaptador = crearAdaptador({ MODELO_PROVEEDOR: proveedor, MODELO_ID: modeloId, MODELO_ESFUERZO: esfuerzo, [variable]: clave });
  const entrada = Number(argumentos.get("precio-entrada") || conocido?.precioEntrada);
  const salida = Number(argumentos.get("precio-salida") || conocido?.precioSalida);
  const precios: [number, number] | null = Number.isFinite(entrada) && Number.isFinite(salida) ? [entrada, salida] : null;
  return { modelo: modeloReal({ adaptador, herramientas: herramientasPara }), proveedor, precios, esfuerzo };
}

/** `--en-seco`: una pregunta contra un proveedor de mentira, para comprobar la carga y la petición. */
async function probarEnSeco(modelo: ModeloReal, proveedor: string): Promise<never> {
  let cuerpo: { tools?: unknown[]; store?: unknown } = {};
  globalThis.fetch = async (_url, init) => {
    cuerpo = JSON.parse(String(init?.body));
    // Con su `usage`, como una respuesta de verdad: sin él, el adaptador no la acepta (A2-05).
    const usage = { input_tokens: 0, output_tokens: 0 };
    return Response.json(proveedor === "openai"
      ? { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "en seco" }] }], usage }
      : { stop_reason: "end_turn", content: [{ type: "text", text: "en seco" }], usage });
  };
  const respuesta = await modelo.responder({ texto: banco.casos[0]!.texto, historial: [], ahora: new Date(banco.referencia) });
  const bien = respuesta.tipo === "texto" && cuerpo.tools?.length === 6 && (proveedor !== "openai" || cuerpo.store === false);
  console.log(bien
    ? `En seco: ${proveedor} · ${modelo.nombre} · 6 herramientas en la petición. No se llamó al proveedor.`
    : "En seco: la petición no salió como se esperaba.");
  process.exit(bien ? 0 : 1);
}

/** Mediana, p95 y promedio de las peticiones al proveedor, en ms. */
function resumenDeTiempos(tiempos: readonly number[]): string {
  if (tiempos.length === 0) return "sin peticiones";
  const orden = [...tiempos].sort((a, b) => a - b);
  const percentil = (p: number) => Math.round(orden[Math.min(orden.length - 1, Math.ceil(p * orden.length) - 1)]!);
  return `mediana ${percentil(0.5)} ms | p95 ${percentil(0.95)} ms | promedio ${Math.round(orden.reduce((a, b) => a + b, 0) / orden.length)} ms`;
}

function seccionDeCorrida(modelo: ModeloReal, proveedor: string, precios: [number, number] | null, casos: number, esfuerzo: string): string {
  const uso = modelo.uso();
  const lineas = [
    "## Corrida con el modelo real", "",
    `- Proveedor y modelo: \`${proveedor}\` · \`${modelo.nombre}\`.`,
    `- Fecha de la corrida: ${new Date().toISOString().slice(0, 10)}.`,
    `- Peticiones al proveedor: ${uso.peticiones} (${uso.reintentos} reintentos).`,
    `- Esfuerzo de razonamiento: ${esfuerzo || "el del modelo"}.`,
    `- Tiempo por petición: ${resumenDeTiempos(modelo.tiempos())}.`,
    `- Tokens: ${uso.entrada} de entrada y ${uso.salida} de salida.`,
    `- Elementos que devolvió el proveedor: ${Object.entries(modelo.elementos()).map(([t, n]) => `${t} ${n}`).join(", ") || "—"}.`,
  ];
  if (precios) {
    const costo = (uso.entrada * precios[0] + uso.salida * precios[1]) / 1_000_000;
    lineas.push(`- Costo con US$${precios[0]} / US$${precios[1]} por millón de tokens: US$${costo.toFixed(4)} en total, US$${(costo / casos).toFixed(5)} por pregunta.`);
  } else {
    lineas.push("- Costo: sin precios para este modelo (use --precio-entrada y --precio-salida).");
  }
  lineas.push("- El banco mide una llamada por turno: aquí el modelo corre sin llamadas en paralelo; en el Worker sí las tiene.", "");
  return lineas.join("\n");
}

// ---------------------------------------------------------------------------

const nombreModelo = argumentos.get("modelo") ?? "esperado";
let real: Awaited<ReturnType<typeof prepararModeloReal>> | null = null;
if (nombreModelo === "real") {
  real = await prepararModeloReal();
  if (argumentos.has("en-seco")) await probarEnSeco(real.modelo, real.proveedor);
}
const modelo = real ? real.modelo
  : nombreModelo === "esperado" ? modeloEsperado(banco, catalogo)
  : nombreModelo === "errado" ? modeloErrado(banco, catalogo)
  : null;
if (modelo === null) {
  console.error(`Modelo desconocido «${nombreModelo}». Los que hay: esperado | errado | real.`);
  process.exit(2);
}

let resultado: Awaited<ReturnType<typeof ejecutarBanco>>;
try {
  resultado = await ejecutarBanco(modelo, banco, catalogo, { seguirSiFalla: argumentos.has("seguir-si-falla") });
} catch (error) {
  if (!(error instanceof FallaDelModelo)) throw error;
  console.error(`${error.message}. Se detiene el banco (use --seguir-si-falla para medir el resto).`);
  if (real) console.error(`Hasta aquí: ${real.modelo.uso().peticiones} peticiones al proveedor.`);
  process.exit(1);
}
const nombreArchivo = modelo.nombre.replace(/[^A-Za-z0-9._-]+/g, "-");
const sufijo = conjunto === "nucleo" ? "" : `-${conjunto}`;
const salida = resolve(argumentos.get("salida") ?? join(carpeta, `resultados-${nombreArchivo}${sufijo}.md`));
writeFileSync(salida, informeMarkdown(resultado, conjunto) + (real ? `\n${seccionDeCorrida(real.modelo, real.proveedor, real.precios, resultado.casos.length, real.esfuerzo)}` : ""));

const m = resultado.metricas;
console.log(`${modelo.nombre} · conjunto ${conjunto}: ${m.ok}/${m.total} casos correctos · ${m.cumple ? "CUMPLE" : "NO CUMPLE"} §8`);
for (const c of m.criterios) console.log(`  ${c.cumple ? "ok " : "NO "} ${c.nombre}: ${c.valor.toFixed(1)} % (mín. ${c.minimo} %, ${c.casos} casos)`);
const fallados = resultado.casos.filter(c => !c.ok);
if (fallados.length > 0) console.log(`  Fallaron: ${fallados.map(c => `${c.id} (${c.diferencias.join(", ")})`).join(" · ")}`);
const fallasProveedor = fallados.filter(c => c.salida.tipo === "falla_del_proveedor");
for (const c of fallasProveedor) console.log(`  Falla del proveedor en ${c.salida.texto}`);
if (real) {
  const uso = real.modelo.uso();
  const costo = real.precios ? (uso.entrada * real.precios[0] + uso.salida * real.precios[1]) / 1_000_000 : null;
  console.log(`  Esfuerzo: ${real.esfuerzo || "el del modelo"} | por petición: ${resumenDeTiempos(real.modelo.tiempos())}`);
  console.log(`  Elementos del proveedor: ${JSON.stringify(real.modelo.elementos())}`);
  console.log(`  ${uso.peticiones} peticiones · ${uso.entrada} + ${uso.salida} tokens${costo === null ? "" : ` · US$${costo.toFixed(4)}`}`);
}
console.log(`Informe: ${salida}`);
process.exit(m.cumple ? 0 : 1);
