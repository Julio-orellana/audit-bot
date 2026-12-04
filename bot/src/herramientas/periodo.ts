/**
 * La pieza `periodo` (CONTRATO §4.2): el esquema, y su paso a `fechas.ts`.
 *
 * La usan las herramientas y el banco (`bot/banco/`). El banco la carga con Node: por eso
 * las rutas llevan `.ts` y de `comun` solo se importan tipos.
 */
import { periodoAnterior, resolverPeriodo, type FormaAnterior, type Periodo } from "../fechas.ts";
import type { Ajuste, Esquema } from "./comun";
import { ErrorHerramienta } from "./errores.ts";

const FECHA: Esquema = {
  type: "object",
  additionalProperties: false,
  required: ["dia", "mes", "anio"],
  properties: {
    dia: { type: "integer", description: "Día del mes." },
    mes: { anyOf: [{ type: "integer" }, { type: "null" }], description: "1 a 12; null si no lo dijo (mes actual)." },
    anio: { anyOf: [{ type: "integer" }, { type: "null" }], description: "null si no lo dijo (año actual)." },
  },
};

export const TIPOS_PERIODO = [
  "hoy", "ayer", "hace_n_dias", "dia", "dia_semana", "fin_de_semana",
  "esta_semana", "semana_pasada", "semana_antepasada", "quincena", "este_mes", "mes_pasado",
  "mes", "ultimos_n_dias", "rango",
] as const;

const DIAS_SEMANA = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"] as const;

/** CONTRATO §4.2, tal cual. */
export const ESQUEMA_PERIODO: Esquema = {
  anyOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["tipo", "n", "dia_semana", "mes", "anio", "desde", "hasta"],
      properties: {
        tipo: {
          type: "string",
          enum: TIPOS_PERIODO,
          description:
            "hoy; ayer (también «anoche»); hace_n_dias (antier = 2); dia = una fecha concreta, en `desde`; " +
            "dia_semana = el más reciente ya pasado; fin_de_semana = último sábado y domingo completos; " +
            "esta_semana = de lunes a hoy; semana_pasada = lunes a domingo; semana_antepasada = la anterior a esa; " +
            "quincena = la que va; este_mes; mes_pasado; mes = un mes por nombre; ultimos_n_dias = contando hoy; rango = de `desde` a `hasta`.",
        },
        n: {
          anyOf: [{ type: "integer" }, { type: "null" }],
          description: "Solo para hace_n_dias y ultimos_n_dias. En los demás tipos, null.",
        },
        dia_semana: {
          anyOf: [{ type: "string", enum: DIAS_SEMANA }, { type: "null" }],
          description: "Solo para tipo dia_semana.",
        },
        mes: {
          anyOf: [{ type: "integer" }, { type: "null" }],
          description: "Solo para tipo mes: 1 = enero … 12 = diciembre.",
        },
        anio: {
          anyOf: [{ type: "integer" }, { type: "null" }],
          description: "Solo para tipo mes y solo si el dueño dijo el año; si no, null.",
        },
        desde: {
          anyOf: [FECHA, { type: "null" }],
          description: "Para tipo dia (la fecha) y rango (el primer día).",
        },
        hasta: {
          anyOf: [FECHA, { type: "null" }],
          description: "Solo para tipo rango (el último día).",
        },
      },
    },
    { type: "null" },
  ],
  description:
    "Período de la pregunta. null si el dueño no dijo cuándo: el servidor usa ayer antes de las 6 p. m. y hoy desde las 6 p. m.",
};

type Fecha = { dia: number; mes: number | null; anio: number | null };

/** Lo que llega del modelo, ya validado contra `ESQUEMA_PERIODO`. */
export type PeriodoModelo = {
  tipo: (typeof TIPOS_PERIODO)[number];
  n: number | null;
  dia_semana: (typeof DIAS_SEMANA)[number] | null;
  mes: number | null;
  anio: number | null;
  desde: Fecha | null;
  hasta: Fecha | null;
} | null;

export interface PeriodoResuelto {
  desde: string;
  hasta: string;
  etiqueta: string;
}

/** Los nombres de `fechas.ts` llevan tilde; los del esquema no. */
const DIA_FECHAS = {
  lunes: "lunes", martes: "martes", miercoles: "miércoles", jueves: "jueves",
  viernes: "viernes", sabado: "sábado", domingo: "domingo",
} as const;

const N_MAXIMO = 366;

function requerido<T>(valor: T | null): T {
  if (valor === null) throw new ErrorHerramienta("periodo_invalido");
  return valor;
}

function nValido(n: number | null): number {
  const valor = requerido(n);
  if (!Number.isSafeInteger(valor) || valor < 1) throw new ErrorHerramienta("periodo_invalido");
  if (valor > N_MAXIMO) throw new ErrorHerramienta("periodo_demasiado_largo", { maximo: N_MAXIMO });
  return valor;
}

type CampoPeriodo = Exclude<keyof NonNullable<PeriodoModelo>, "tipo">;

const CAMPOS: readonly CampoPeriodo[] = ["n", "dia_semana", "mes", "anio", "desde", "hasta"];

/** Los campos que usa cada tipo. Los tipos que no están aquí no usan ninguno. */
const CAMPOS_POR_TIPO: Partial<Record<(typeof TIPOS_PERIODO)[number], readonly CampoPeriodo[]>> = {
  hace_n_dias: ["n"],
  ultimos_n_dias: ["n"],
  dia_semana: ["dia_semana"],
  mes: ["mes", "anio"],
  dia: ["desde"],
  rango: ["desde", "hasta"],
};

/** Los campos con valor que el tipo no usa: se ignoran y se informan en `ajustes`. */
export function ajustesDePeriodo(periodo: PeriodoModelo): Ajuste[] {
  if (periodo === null) return [];
  const usados = CAMPOS_POR_TIPO[periodo.tipo] ?? [];
  return CAMPOS.filter((campo) => periodo[campo] !== null && !usados.includes(campo))
    .map((campo) => ({ parametro: `periodo.${campo}`, motivo: "no_aplica_al_tipo_de_periodo" }));
}

/**
 * Pasa el `periodo` del contrato al de `fechas.ts`. Los campos que no usa el tipo se
 * ignoran (el contrato pide `null`, pero un valor de más no cambia el período).
 */
export function aPeriodoFechas(periodo: NonNullable<PeriodoModelo>): Periodo {
  switch (periodo.tipo) {
    case "hoy": case "ayer": case "esta_semana": case "semana_pasada": case "semana_antepasada": case "fin_de_semana":
    case "este_mes": case "mes_pasado":
      return { tipo: periodo.tipo };
    case "quincena":
      return { tipo: "quincena" };
    case "hace_n_dias": {
      const n = requerido(periodo.n);
      if (!Number.isSafeInteger(n) || n < 1 || n > N_MAXIMO) throw new ErrorHerramienta("periodo_invalido");
      return { tipo: "dia", hace_dias: n };
    }
    case "ultimos_n_dias":
      return { tipo: "ultimos_n_dias", n: nValido(periodo.n) };
    case "dia_semana":
      return { tipo: "dia_semana", dia_semana: DIA_FECHAS[requerido(periodo.dia_semana)] };
    case "mes": {
      const mes = requerido(periodo.mes);
      if (!Number.isSafeInteger(mes) || mes < 1 || mes > 12) throw new ErrorHerramienta("fecha_invalida");
      return { tipo: "mes", mes, anio: periodo.anio };
    }
    case "dia": {
      const { dia, mes, anio } = requerido(periodo.desde);
      return { tipo: "dia", dia, mes, anio };
    }
    case "rango":
      return { tipo: "rango", desde: requerido(periodo.desde), hasta: requerido(periodo.hasta) };
    default:
      throw new ErrorHerramienta("periodo_invalido");
  }
}

/** Con qué se compara cada tipo en `resumen` (`fechas.ts`, `periodoAnterior`). */
const FORMA_ANTERIOR: Record<(typeof TIPOS_PERIODO)[number], FormaAnterior> = {
  hoy: "semana", ayer: "semana", hace_n_dias: "semana", dia: "semana", dia_semana: "semana",
  fin_de_semana: "semana", esta_semana: "semana", semana_pasada: "semana", semana_antepasada: "semana",
  este_mes: "mes", mes_pasado: "mes", mes: "mes",
  quincena: "quincena",
  ultimos_n_dias: "contiguo", rango: "contiguo",
};

/** Resuelve el período (o la regla por defecto si es `null`) en Guatemala. */
export function resolver(periodo: PeriodoModelo, ahora: Date): PeriodoResuelto {
  const resultado = resolverPeriodo(periodo === null ? null : aPeriodoFechas(periodo), ahora);
  if ("error" in resultado) throw new ErrorHerramienta(resultado.error);
  return resultado;
}

/** El período anterior equivalente, para `resumen_comparado.sql`. */
export function anterior(periodo: PeriodoModelo, resuelto: PeriodoResuelto): PeriodoResuelto {
  // Sin período, la regla por defecto da hoy o ayer: un día.
  const forma = periodo === null ? "semana" : FORMA_ANTERIOR[periodo.tipo];
  const resultado = periodoAnterior(resuelto.desde, resuelto.hasta, forma);
  if ("error" in resultado) throw new ErrorHerramienta(resultado.error);
  return resultado;
}
