import { reset } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import {
  POR_DEFECTO, claves, contarMensaje, costoUsd, gastoDelDia, hayPresupuesto, leerTopes, momentoGuatemala, sumarGasto,
} from "../src/topes";
import { env } from "./utiles";

beforeEach(async () => {
  await reset();
});

const CHAT = "0123456789abcdef";
// 23:59 del domingo 29 de noviembre de 2026 en Guatemala (UTC−6) y el minuto siguiente.
const NOCHE = new Date("2026-11-30T05:59:30Z");
const MEDIANOCHE = new Date("2026-11-30T06:00:10Z");

describe("leerTopes", () => {
  test("lee las variables de wrangler.toml", () => {
    expect(leerTopes(env)).toEqual({
      mensajesDia: 40, mensajesMinuto: 6, presupuestoUsd: 0.5,
      precioEntradaUsdMtok: 0.1, precioSalidaUsdMtok: 0.5, configInvalida: false,
    });
  });

  test("un valor ilegible usa el de por defecto y lo marca", () => {
    const topes = leerTopes({ ...env, LIMITE_MENSAJES_DIA: "cuarenta", PRESUPUESTO_DIARIO_USD: "-1" });
    expect(topes.mensajesDia).toBe(POR_DEFECTO.mensajesDia);
    expect(topes.presupuestoUsd).toBe(POR_DEFECTO.presupuestoUsd);
    expect(topes.configInvalida).toBe(true);
    expect(leerTopes({ ...env, LIMITE_MENSAJES_MINUTO: "2.5" }).configInvalida).toBe(true);
  });

  test("0 es válido: apaga el bot", () => {
    expect(leerTopes({ ...env, LIMITE_MENSAJES_DIA: "0", PRESUPUESTO_DIARIO_USD: "0" })).toMatchObject({
      mensajesDia: 0, presupuestoUsd: 0, configInvalida: false,
    });
  });
});

test("el día y el minuto son los de Guatemala", () => {
  expect(momentoGuatemala(NOCHE)).toEqual({ dia: "2026-11-29", minuto: "23:59" });
  expect(momentoGuatemala(MEDIANOCHE)).toEqual({ dia: "2026-11-30", minuto: "00:00" });
});

describe("mensajes por chat", () => {
  const topes = { ...leerTopes(env), mensajesDia: 3, mensajesMinuto: 100 };

  test("tope diario: avisa una vez, calla después y se reinicia a medianoche de Guatemala", async () => {
    const resultados = [];
    for (let i = 0; i < 5; i++) resultados.push(await contarMensaje(env, CHAT, NOCHE, topes));
    expect(resultados).toEqual([
      { permitido: true, secuencia: 1 }, { permitido: true, secuencia: 2 }, { permitido: true, secuencia: 3 },
      { permitido: false, motivo: "dia", avisar: true },
      { permitido: false, motivo: "dia", avisar: false },
    ]);
    // Pasado el tope ya no se escribe: el contador se queda en límite + 1.
    expect(await env.ESTADO.get(claves.mensajesDia(CHAT, "2026-11-29"))).toBe("4");
    expect(await contarMensaje(env, CHAT, MEDIANOCHE, topes)).toEqual({ permitido: true, secuencia: 1 });
  });

  test("cada chat tiene su propio contador", async () => {
    for (let i = 0; i < 4; i++) await contarMensaje(env, CHAT, NOCHE, topes);
    expect(await contarMensaje(env, "fedcba9876543210", NOCHE, topes)).toEqual({ permitido: true, secuencia: 1 });
  });

  test("tope por minuto", async () => {
    const porMinuto = { ...topes, mensajesDia: 100, mensajesMinuto: 2 };
    const t = new Date("2026-11-29T18:00:05Z");
    expect(await contarMensaje(env, CHAT, t, porMinuto)).toEqual({ permitido: true, secuencia: 1 });
    expect(await contarMensaje(env, CHAT, t, porMinuto)).toEqual({ permitido: true, secuencia: 2 });
    expect(await contarMensaje(env, CHAT, t, porMinuto)).toEqual({ permitido: false, motivo: "minuto", avisar: true });
    expect(await contarMensaje(env, CHAT, t, porMinuto)).toEqual({ permitido: false, motivo: "minuto", avisar: false });
    // Los descartados con el minuto ya cerrado no se cuentan (A2-15): al minuto siguiente va el cuarto del día.
    expect(await contarMensaje(env, CHAT, new Date("2026-11-29T18:01:00Z"), porMinuto)).toEqual({ permitido: true, secuencia: 4 });
  });

  test("con límite 0 no pasa ningún mensaje", async () => {
    expect(await contarMensaje(env, CHAT, NOCHE, { ...topes, mensajesDia: 0 })).toEqual({
      permitido: false, motivo: "dia", avisar: true,
    });
  });
});

describe("gasto diario (interfaz para 003-T9)", () => {
  const topes = { ...leerTopes(env), presupuestoUsd: 0.001 };

  test("sin llamadas al modelo el gasto es 0 y hay presupuesto", async () => {
    expect(await gastoDelDia(env, NOCHE)).toBe(0);
    expect(await hayPresupuesto(env, NOCHE, topes)).toBe(true);
    await sumarGasto(env, NOCHE, 0);
    expect(await clavesKvGasto()).toEqual([]);
  });

  test("al llegar al tope no hay presupuesto, y al día siguiente vuelve (CA-9)", async () => {
    await sumarGasto(env, NOCHE, 0.0006);
    expect(await hayPresupuesto(env, NOCHE, topes)).toBe(true);
    await sumarGasto(env, NOCHE, 0.0004);
    expect(await gastoDelDia(env, NOCHE)).toBe(0.001);
    expect(await hayPresupuesto(env, NOCHE, topes)).toBe(false);
    expect(await hayPresupuesto(env, MEDIANOCHE, topes)).toBe(true);
  });

  test("el costo sale de los tokens y los precios por millón", () => {
    // 1000 × 0.10 / 1e6 + 200 × 0.50 / 1e6
    expect(costoUsd(1000, 200, leerTopes(env))).toBeCloseTo(0.0002, 12);
  });
});

async function clavesKvGasto(): Promise<string[]> {
  return (await env.ESTADO.list({ prefix: "gasto:" })).keys.map((k) => k.name);
}
