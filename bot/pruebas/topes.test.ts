import { reset } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import {
  admitirMensaje, POR_DEFECTO, PRECIOS, costoUsd, gastoDelDia, hayPresupuesto, leerTopes, momentoGuatemala, sumarGasto,
} from "../src/topes";
import wrangler from "../wrangler.toml?raw";
import { env, filasDelChat, filasGlobales } from "./utiles";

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
      precioEntradaUsdMtok: 0.1, precioSalidaUsdMtok: 0.5, precioAudioUsdMin: 0.0045, configInvalida: false, precioDudoso: false,
    });
  });

  test("un valor ilegible usa el de por defecto y lo marca", () => {
    const topes = leerTopes({ ...env, LIMITE_MENSAJES_DIA: "cuarenta", PRESUPUESTO_DIARIO_USD: "-1" });
    expect(topes.mensajesDia).toBe(POR_DEFECTO.mensajesDia);
    expect(topes.presupuestoUsd).toBe(POR_DEFECTO.presupuestoUsd);
    expect(topes.configInvalida).toBe(true);
    expect(leerTopes({ ...env, LIMITE_MENSAJES_MINUTO: "2.5" }).configInvalida).toBe(true);
  });

  test("los precios de los dos entornos de wrangler.toml son los de su modelo (A2-05)", () => {
    const valores = (clave: string) => [...wrangler.matchAll(new RegExp(`^${clave} = "(.+)"$`, "gm"))].map((m) => m[1]!);
    const [modelos, entradas, salidas] = ["MODELO_ID", "PRECIO_ENTRADA_USD_MTOK", "PRECIO_SALIDA_USD_MTOK"].map(valores);
    expect(modelos).toHaveLength(2);
    modelos!.forEach((modelo, i) => {
      expect(PRECIOS[modelo], modelo).toEqual({ entrada: Number(entradas![i]), salida: Number(salidas![i]) });
    });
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
  let updateId = 1;
  const contar = (ahora: Date, t = topes, chat = CHAT) => admitirMensaje(env, chat, updateId++, ahora, t);
  const ADMITIDO = { tipo: "admitido", intento: 1 };

  test("tope diario: avisa una vez, calla después y se reinicia a medianoche de Guatemala", async () => {
    const resultados = [];
    for (let i = 0; i < 5; i++) resultados.push(await contar(NOCHE));
    expect(resultados).toEqual([
      ADMITIDO, ADMITIDO, ADMITIDO,
      { tipo: "tope", motivo: "dia", avisar: true },
      { tipo: "tope", motivo: "dia", avisar: false },
    ]);
    // Pasado el tope ya no se escribe: quedan límite + 1.
    expect(await filasDelChat(CHAT, "SELECT COUNT(*) AS n FROM mensajes")).toEqual([{ n: 4 }]);
    expect(await contar(MEDIANOCHE)).toEqual(ADMITIDO);
  });

  test("cada chat tiene su propio contador", async () => {
    for (let i = 0; i < 4; i++) await contar(NOCHE);
    expect(await contar(NOCHE, topes, "fedcba9876543210")).toEqual(ADMITIDO);
  });

  test("tope por minuto; los descartados no suman al día", async () => {
    const porMinuto = { ...topes, mensajesDia: 4, mensajesMinuto: 2 };
    const t = new Date("2026-11-29T18:00:05Z");
    expect(await contar(t, porMinuto)).toEqual(ADMITIDO);
    expect(await contar(t, porMinuto)).toEqual(ADMITIDO);
    expect(await contar(t, porMinuto)).toEqual({ tipo: "tope", motivo: "minuto", avisar: true });
    for (let i = 0; i < 5; i++) expect(await contar(t, porMinuto)).toEqual({ tipo: "tope", motivo: "minuto", avisar: false });
    // Al minuto siguiente va el cuarto del día, y el quinto ya no cabe.
    expect(await contar(new Date("2026-11-29T18:01:00Z"), porMinuto)).toEqual(ADMITIDO);
    expect(await contar(new Date("2026-11-29T18:01:00Z"), porMinuto)).toEqual({ tipo: "tope", motivo: "dia", avisar: true });
  });

  test("con límite 0 no pasa ningún mensaje", async () => {
    expect(await contar(NOCHE, { ...topes, mensajesDia: 0 })).toEqual({ tipo: "tope", motivo: "dia", avisar: true });
  });

  test("lo de hace más de un día se borra al admitir otro", async () => {
    for (let i = 0; i < 3; i++) await contar(NOCHE);
    await contar(new Date(NOCHE.getTime() + 25 * 3_600_000));
    expect(await filasDelChat(CHAT, "SELECT COUNT(*) AS n FROM mensajes")).toEqual([{ n: 1 }]);
  });
});

describe("gasto diario (interfaz para 003-T9)", () => {
  const topes = { ...leerTopes(env), presupuestoUsd: 0.001 };

  test("sin llamadas al modelo el gasto es 0 y hay presupuesto", async () => {
    expect(await gastoDelDia(env, NOCHE)).toBe(0);
    expect(await hayPresupuesto(env, NOCHE, topes)).toBe(true);
    await sumarGasto(env, NOCHE, 0);
    expect(await filasGlobales("SELECT id FROM cargos")).toEqual([]);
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
