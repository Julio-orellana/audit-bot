const DIAS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] as const;
const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
] as const;

type Mes = number | (typeof MESES)[number];
type DiaSemana = { dia_semana: (typeof DIAS)[number] };
type Fecha = { dia: number; mes?: Mes | null; anio?: number | null };
type DiaRelativo = { hace_dias: number; dia?: never; mes?: never; anio?: never };

export type Periodo =
  | { tipo: "hoy" | "ayer" | "esta_semana" | "semana_pasada" | "fin_de_semana" | "este_mes" | "mes_pasado" }
  | ({ tipo: "dia_semana" } & DiaSemana)
  | { tipo: "quincena"; modo?: "actual" | "ultima_cerrada" }
  | { tipo: "mes"; mes: Mes; anio?: number | null }
  | { tipo: "ultimos_n_dias"; n: number }
  | ({ tipo: "dia" } & (Fecha | DiaRelativo))
  | ({ tipo: "rango" } & ({ desde: Fecha; hasta: Fecha } | { desde: DiaSemana; hasta: DiaSemana }));

type CodigoError = "periodo_invalido" | "fecha_invalida" | "rango_invertido" | "fecha_futura" | "periodo_demasiado_largo";
export type ResultadoPeriodo = { desde: string; hasta: string; etiqueta: string } | { error: CodigoError };

class ErrorPeriodo extends Error {
  constructor(readonly codigo: CodigoError) {
    super(codigo);
  }
}

const relojGuatemala = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Guatemala", calendar: "gregory", numberingSystem: "latn",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23",
});

// Un día civil se representa a medianoche UTC exclusivamente para hacer aritmética
// de calendario. Solo la lectura del reloj usa la zona de Guatemala.
const MS_POR_DIA = 86_400_000;
type Limites = [Date, Date];

function fechaCivil(anio: number, mes: number, dia: number): Date {
  if (!Number.isInteger(mes)) throw new ErrorPeriodo("fecha_invalida");
  const fecha = new Date(0);
  fecha.setUTCFullYear(anio, mes - 1, dia);
  if (anio < 1 || anio > 9999 || fecha.getUTCFullYear() !== anio ||
      fecha.getUTCMonth() !== mes - 1 || fecha.getUTCDate() !== dia) {
    throw new ErrorPeriodo("fecha_invalida");
  }
  return fecha;
}

function sumarDias(fecha: Date, n: number): Date {
  const resultado = new Date(fecha.getTime() + n * MS_POR_DIA);
  const anio = resultado.getUTCFullYear();
  if (!Number.isFinite(anio) || anio < 1 || anio > 9999) throw new ErrorPeriodo("fecha_invalida");
  return resultado;
}

function conDia(fecha: Date, dia: number): Date {
  return fechaCivil(fecha.getUTCFullYear(), fecha.getUTCMonth() + 1, dia);
}

function fechaExplicita(campos: Fecha, hoy: Date, mesImplicito?: Mes | null): Date {
  const mes = campos.mes ?? mesImplicito ?? hoy.getUTCMonth() + 1;
  const numeroMes = typeof mes === "string" ? MESES.indexOf(mes) + 1 : mes;
  return fechaCivil(campos.anio ?? hoy.getUTCFullYear(), numeroMes, campos.dia);
}

function indiceSemana(fecha: Date): number {
  return (fecha.getUTCDay() + 6) % 7;
}

function ultimoDiaSemana(nombre: DiaSemana["dia_semana"], referencia: Date): Date {
  const indice = DIAS.indexOf(nombre);
  if (indice < 0) throw new ErrorPeriodo("periodo_invalido");
  return sumarDias(referencia, -((indiceSemana(referencia) - indice + 7) % 7));
}

function rango(inicio: Fecha | DiaSemana, fin: Fecha | DiaSemana, hoy: Date): Limites {
  if (!inicio || !fin || typeof inicio !== "object" || typeof fin !== "object") {
    throw new ErrorPeriodo("periodo_invalido");
  }
  if ("dia_semana" in inicio && "dia_semana" in fin) {
    const hasta = ultimoDiaSemana(fin.dia_semana, sumarDias(hoy, -1));
    return [ultimoDiaSemana(inicio.dia_semana, hasta), hasta];
  }
  if ("dia_semana" in inicio || "dia_semana" in fin) throw new ErrorPeriodo("periodo_invalido");
  return [fechaExplicita(inicio, hoy, fin.mes), fechaExplicita(fin, hoy, inicio.mes)];
}

function limites(periodo: Periodo, hoy: Date): Limites {
  switch (periodo.tipo) {
    case "hoy":
      return [hoy, hoy];
    case "ayer": {
      const ayer = sumarDias(hoy, -1);
      return [ayer, ayer];
    }
    case "esta_semana":
      return [sumarDias(hoy, -indiceSemana(hoy)), hoy];
    case "semana_pasada":
    case "fin_de_semana": {
      if (periodo.tipo === "fin_de_semana" && indiceSemana(hoy) === 6) return [sumarDias(hoy, -1), hoy];
      const domingo = sumarDias(hoy, -indiceSemana(hoy) - 1);
      return [sumarDias(domingo, periodo.tipo === "semana_pasada" ? -6 : -1), domingo];
    }
    case "dia_semana": {
      const dia = ultimoDiaSemana(periodo.dia_semana, sumarDias(hoy, -1));
      return [dia, dia];
    }
    case "quincena": {
      const inicio = conDia(hoy, hoy.getUTCDate() <= 15 ? 1 : 16);
      const modo = periodo.modo === undefined
        ? (inicio.getTime() === hoy.getTime() ? "ultima_cerrada" : "actual")
        : periodo.modo;
      if (modo === "actual") return [inicio, hoy];
      if (modo !== "ultima_cerrada") throw new ErrorPeriodo("periodo_invalido");
      const fin = sumarDias(inicio, -1);
      return [conDia(fin, fin.getUTCDate() === 15 ? 1 : 16), fin];
    }
    case "este_mes":
      return [conDia(hoy, 1), hoy];
    case "mes_pasado": {
      const fin = sumarDias(conDia(hoy, 1), -1);
      return [conDia(fin, 1), fin];
    }
    case "mes": {
      if (periodo.mes == null) throw new ErrorPeriodo("fecha_invalida");
      const inicio = fechaExplicita({ ...periodo, dia: 1 }, hoy);
      if (inicio > hoy) throw new ErrorPeriodo("fecha_futura");
      const fin = new Date(inicio);
      fin.setUTCMonth(fin.getUTCMonth() + 1, 0);
      return [inicio, fin < hoy ? fin : hoy];
    }
    case "ultimos_n_dias": {
      const { n } = periodo;
      if (!Number.isSafeInteger(n) || n < 1) throw new ErrorPeriodo("periodo_invalido");
      if (n > 366) throw new ErrorPeriodo("periodo_demasiado_largo");
      return [sumarDias(hoy, 1 - n), hoy];
    }
    case "dia": {
      let dia: Date;
      if ("hace_dias" in periodo) {
        const n = periodo.hace_dias;
        const tieneFecha = periodo.dia != null || periodo.mes != null || periodo.anio != null;
        if (!Number.isSafeInteger(n) || n < 0 || tieneFecha) throw new ErrorPeriodo("periodo_invalido");
        dia = sumarDias(hoy, -n);
      } else {
        dia = fechaExplicita(periodo, hoy);
      }
      return [dia, dia];
    }
    case "rango":
      return rango(periodo.desde, periodo.hasta, hoy);
    default:
      throw new ErrorPeriodo("periodo_invalido");
  }
}

function etiqueta(desde: Date, hasta: Date): string {
  function nombre(dia: Date, incluirMes = true, incluirAnio = true): string {
    let texto = `${DIAS[indiceSemana(dia)]} ${dia.getUTCDate()}`;
    if (incluirMes) texto += ` de ${MESES[dia.getUTCMonth()]}`;
    if (incluirAnio) texto += ` de ${dia.getUTCFullYear()}`;
    return texto;
  }
  if (desde.getTime() === hasta.getTime()) return nombre(hasta);
  const cambiaAnio = desde.getUTCFullYear() !== hasta.getUTCFullYear();
  const inicio = nombre(desde, cambiaAnio || desde.getUTCMonth() !== hasta.getUTCMonth(), cambiaAnio);
  return `del ${inicio} al ${nombre(hasta)}`;
}

/** Resuelve el período de 003 §4 a fechas ISO inclusivas. */
export function resolverPeriodo(periodo: Periodo | null = null, ahora = new Date()): ResultadoPeriodo {
  const partes = relojGuatemala.formatToParts(ahora);
  const numero = (tipo: Intl.DateTimeFormatPartTypes) => Number(partes.find(p => p.type === tipo)?.value);
  const hoy = fechaCivil(numero("year"), numero("month"), numero("day"));
  const consulta = periodo ?? { tipo: numero("hour") < 18 ? "ayer" : "hoy" };
  try {
    const [desde, hasta] = limites(consulta, hoy);
    if (desde > hasta) return { error: "rango_invertido" };
    if (hasta > hoy) return { error: "fecha_futura" };
    if ((hasta.getTime() - desde.getTime()) / MS_POR_DIA >= 366) return { error: "periodo_demasiado_largo" };
    return {
      desde: desde.toISOString().slice(0, 10),
      hasta: hasta.toISOString().slice(0, 10),
      etiqueta: etiqueta(desde, hasta) + (consulta.tipo === "fin_de_semana" && hasta.getTime() === hoy.getTime() ? " (hasta ahora)" : ""),
    };
  } catch (error) {
    if (error instanceof ErrorPeriodo) return { error: error.codigo };
    throw error;
  }
}
