// `npm run banco:voz`: mide la transcripción de las notas de voz (007; banco-preguntas.md §11).
//
//   npm run banco:voz                               → transcriptor falso, sin red: debe dar 100 %
//   npm run banco:voz -- --modelo=errado            → se equivoca a propósito, termina con código 1
//   OPENAI_API_KEY=… npm run banco:voz -- --modelo=real   → gpt-transcribe de verdad (cuesta centavos)
//   --sin-pistas                                    → sin palabras clave, para comparar
//   --voz=Paulina                                   → otra voz de `say -v '?'`
//
// El modo real genera los audios en una carpeta temporal con `say` (macOS) y `ffmpeg`, en el
// formato de las notas de Telegram, y la borra al terminar. La versión con ruido lleva ruido rosa.

/// <reference types="node" />
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ErrorModelo } from "../src/modelo/tipos.ts";
import { palabrasClave, transcribir } from "../src/transcripcion.ts";
import { construirCatalogo, type CatalogoJson } from "./ejecutar.ts";
import { correrVoz, falsoErrado, falsoEsperado, MINIMO, VERSIONES, type CasoVoz, type Transcriptor, type Version } from "./voz_evaluar.ts";

const carpeta = dirname(fileURLToPath(import.meta.url));
const leer = <T>(nombre: string): T => JSON.parse(readFileSync(join(carpeta, nombre), "utf8")) as T;
const argumentos = new Map(process.argv.slice(2).map((a) => {
  const [clave, ...valor] = a.replace(/^--/, "").split("=");
  return [clave!, valor.join("=")] as const;
}));

const { casos } = leer<{ casos: CasoVoz[] }>("voz.json");
const catalogo = construirCatalogo(leer<CatalogoJson>("catalogo.json"));

/** Genera el audio de un caso y devuelve su archivo. */
function grabar(destino: string, caso: CasoVoz, version: Version, voz: string): string {
  const habla = join(destino, `${caso.id}.aiff`);
  const nota = join(destino, `${caso.id}-${version}.ogg`);
  execFileSync("say", ["-v", voz, "-o", habla, caso.frase]);
  const ruido = version === "ruido"
    ? ["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.2:seed=7", "-filter_complex", "amix=inputs=2:duration=first:normalize=0"]
    : [];
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", habla, ...ruido, "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", nota]);
  return nota;
}

function real(destino: string): Transcriptor {
  const pistas = argumentos.has("sin-pistas") ? [] : palabrasClave(catalogo.productos.flatMap((p) => [p.nombre, p.categoria]));
  const voz = argumentos.get("voz") || "Paulina";
  return async (caso, version) => {
    const bytes = new Uint8Array(readFileSync(grabar(destino, caso, version, voz)));
    return (await transcribir(process.env.OPENAI_API_KEY, { bytes, nombre: "nota.ogg" }, pistas, AbortSignal.timeout(30_000))).texto;
  };
}

const modelo = argumentos.get("modelo") ?? "esperado";
if (!["esperado", "errado", "real"].includes(modelo)) {
  console.error(`Modelo desconocido "${modelo}". Los que hay: esperado | errado | real.`);
  process.exit(2);
}
if (modelo === "real" && !process.env.OPENAI_API_KEY) {
  console.error("Falta OPENAI_API_KEY en el entorno.");
  process.exit(2);
}

const temporal = mkdtempSync(join(tmpdir(), "banco-voz-"));
try {
  const transcriptor = modelo === "real" ? real(temporal) : modelo === "errado" ? falsoErrado : falsoEsperado;
  const { resultados, tasas, aprobado } = await correrVoz(casos, transcriptor, catalogo);
  for (const r of resultados) {
    const falta = r.faltan.length > 0 ? `  → falta: ${r.faltan.join(", ")}` : "";
    console.log(`${r.faltan.length > 0 ? "✗" : "✓"} ${r.caso.id} ${r.version.padEnd(6)} ${r.transcrito}${falta}`);
  }
  for (const v of VERSIONES) console.log(`${v}: ${Math.round(tasas[v] * 100)} % (mínimo ${MINIMO[v] * 100} %)`);
  process.exitCode = aprobado ? 0 : 1;
} catch (error) {
  // Un `ErrorModelo` lleva solo su código; lo demás es de `say` o `ffmpeg`.
  console.error(error instanceof ErrorModelo ? `Falló la transcripción: ${error.codigo} ${error.http ?? ""}` : String(error));
  process.exitCode = 2;
} finally {
  rmSync(temporal, { recursive: true, force: true });
}
