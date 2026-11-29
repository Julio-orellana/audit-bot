// Puente entre el `periodo` que elige el modelo (CONTRATO §4.2) y `fechas.ts`.
//
// El banco necesita resolver períodos a fechas contra una referencia fija para que lo
// esperado no dependa del día en que se corre. Esto solo lo usa el banco; la traducción
// que use `bot/src/herramientas/` es suya.

import { resolverPeriodo, type Periodo, type ResultadoPeriodo } from "../src/fechas.ts";

export const TIPOS_PERIODO = [
  "hoy", "ayer", "hace_n_dias", "dia", "dia_semana", "fin_de_semana",
  "esta_semana", "semana_pasada", "quincena", "este_mes", "mes_pasado",
  "mes", "ultimos_n_dias", "rango",
] as const;
export type TipoPeriodo = (typeof TIPOS_PERIODO)[number];

export const DIAS_SEMANA = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"] as const;

export interface FechaContrato {
  dia: number;
  mes: number | null;
  anio: number | null;
}

/** El objeto completo de CONTRATO §4.2: todas las propiedades, con `null` donde no aplican. */
export interface PeriodoContrato {
  tipo: TipoPeriodo;
  n: number | null;
  dia_semana: (typeof DIAS_SEMANA)[number] | null;
  mes: number | null;
  anio: number | null;
  desde: FechaContrato | null;
  hasta: FechaContrato | null;
}

/** Lo que se escribe en el banco: solo lo que importa; el resto es `null`. */
export type PeriodoEsperado = { tipo: TipoPeriodo } & Partial<Omit<PeriodoContrato, "tipo">>;

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function fecha(valor: unknown): FechaContrato | null {
  if (!esObjeto(valor)) return null;
  return {
    dia: valor.dia as number,
    mes: (valor.mes as number | null | undefined) ?? null,
    anio: (valor.anio as number | null | undefined) ?? null,
  };
}

/** Completa con `null` lo que falta, como exige el modo estricto. `null` queda `null`. */
export function completarPeriodo(periodo: unknown): PeriodoContrato | null {
  if (!esObjeto(periodo)) return null;
  return {
    tipo: periodo.tipo as TipoPeriodo,
    n: (periodo.n as number | null | undefined) ?? null,
    dia_semana: (periodo.dia_semana as PeriodoContrato["dia_semana"] | undefined) ?? null,
    mes: (periodo.mes as number | null | undefined) ?? null,
    anio: (periodo.anio as number | null | undefined) ?? null,
    desde: fecha(periodo.desde),
    hasta: fecha(periodo.hasta),
  };
}

const CON_TILDE = { miercoles: "miércoles", sabado: "sábado" } as const;

/** Traduce al tipo `Periodo` de `fechas.ts`; devuelve `null` si la forma no sirve. */
export function aPeriodoFechas(p: PeriodoContrato): Periodo | null {
  switch (p.tipo) {
    case "hoy":
    case "ayer":
    case "esta_semana":
    case "semana_pasada":
    case "fin_de_semana":
    case "este_mes":
    case "mes_pasado":
    case "quincena":
      return { tipo: p.tipo };
    case "hace_n_dias":
      return p.n == null ? null : { tipo: "dia", hace_dias: p.n };
    case "dia":
      return p.desde == null ? null : { tipo: "dia", dia: p.desde.dia, mes: p.desde.mes, anio: p.desde.anio };
    case "dia_semana": {
      const dia = p.dia_semana;
      if (dia == null || !DIAS_SEMANA.includes(dia)) return null;
      return { tipo: "dia_semana", dia_semana: dia in CON_TILDE ? CON_TILDE[dia as keyof typeof CON_TILDE] : (dia as never) };
    }
    case "mes":
      return p.mes == null ? null : { tipo: "mes", mes: p.mes, anio: p.anio };
    case "ultimos_n_dias":
      return p.n == null ? null : { tipo: "ultimos_n_dias", n: p.n };
    case "rango":
      if (p.desde == null || p.hasta == null) return null;
      return { tipo: "rango", desde: p.desde, hasta: p.hasta };
    default:
      return null;
  }
}

/** Resuelve un período completo de CONTRATO §4.2 contra `ahora`. */
export function resolverContrato(periodo: PeriodoContrato | null, ahora: Date): ResultadoPeriodo {
  if (periodo === null) return resolverPeriodo(null, ahora);
  const traducido = aPeriodoFechas(periodo);
  return traducido === null ? { error: "periodo_invalido" } : resolverPeriodo(traducido, ahora);
}
