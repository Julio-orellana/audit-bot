/**
 * Cómo se escriben el dinero, las fechas y las horas en las respuestas del bot.
 * Mismas reglas que el PDF (`reporte/textos.py`): `Q1,234.50`, sin centavos cuando
 * son cero, «11:48 p. m.» y «miércoles 18 de noviembre». Nada usa la configuración
 * regional del equipo, y el dinero nunca pasa por `number`.
 */

const MENOS = "−";
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
] as const;

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

function conMiles(entero: string): string {
  return entero.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * `"1234.50"` → `Q1,234.50`; `"575.00"` → `Q575`; `"-50.00"` → `−Q50`.
 * Devuelve `null` si el valor no es un número decimal (así no se escribe «Qnull»).
 */
export function dinero(valor: unknown): string | null {
  const partes = DECIMAL.exec(typeof valor === "number" ? String(valor) : typeof valor === "string" ? valor.trim() : "");
  if (!partes) return null;
  const [, signo, entero, fraccion = ""] = partes;
  // Dos decimales exactos, sin redondear: si la base trae más, se dejan como vienen.
  const centavos = fraccion.replace(/0+$/, "").length > 2 ? fraccion : fraccion.padEnd(2, "0").slice(0, 2);
  const cifra = /^0*$/.test(centavos) ? conMiles(entero!) : `${conMiles(entero!)}.${centavos}`;
  const esCero = /^0+$/.test(entero!) && /^0*$/.test(centavos);
  return `${signo && !esCero ? MENOS : ""}Q${cifra}`;
}

/** Un entero con separador de miles: `1234` → `1,234`; `−5` con el signo menos tipográfico. */
export function entero(valor: unknown): string | null {
  if (typeof valor !== "number" || !Number.isSafeInteger(valor)) return null;
  return `${valor < 0 ? MENOS : ""}${conMiles(String(Math.abs(valor)))}`;
}

const FECHA = /^(\d{4})-(\d{2})-(\d{2})/;

/** `"2026-11-18"` → «miércoles 18 de noviembre». Acepta también un instante ISO. */
export function fechaCorta(iso: unknown): string | null {
  const partes = typeof iso === "string" ? FECHA.exec(iso) : null;
  if (!partes) return null;
  const [anio, mes, dia] = [Number(partes[1]), Number(partes[2]), Number(partes[3])];
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  if (fecha.getUTCMonth() !== mes - 1 || fecha.getUTCDate() !== dia) return null;
  return `${DIAS[fecha.getUTCDay()]} ${dia} de ${MESES[mes - 1]}`;
}

const INSTANTE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/;

/**
 * Un instante que ya viene en hora de Guatemala (`2026-11-18T23:48:00-06:00`, como lo
 * entregan las herramientas) → «11:48 p. m. del miércoles 18 de noviembre».
 */
export function horaYDia(instante: unknown): string | null {
  const partes = typeof instante === "string" ? INSTANTE.exec(instante) : null;
  if (!partes) return null;
  const hora = Number(partes[2]);
  const dia = fechaCorta(partes[1]);
  if (hora > 23 || dia === null) return null;
  return `${hora % 12 || 12}:${partes[3]} ${hora < 12 ? "a. m." : "p. m."} del ${dia}`;
}

const relojGuatemala = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Guatemala", calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

/** «domingo 29 de noviembre de 2026, 3:42 p. m.»: la fecha y la hora de Guatemala para las instrucciones. */
export function ahoraEnGuatemala(ahora: Date): { texto: string; dia: string } {
  const p: Record<string, string> = {};
  for (const { type, value } of relojGuatemala.formatToParts(ahora)) p[type] = value;
  const dia = `${p.year}-${p.month}-${p.day}`;
  const hora = Number(p.hour);
  return {
    dia,
    texto: `${fechaCorta(dia)} de ${p.year}, ${hora % 12 || 12}:${p.minute} ${hora < 12 ? "a. m." : "p. m."}`,
  };
}

const CON_DESFASE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:(Z)|([+-]\d{2})(?::?(\d{2}))?)$/i;

/**
 * Un instante escrito con su desfase (`…T05:48:00+00:00`, `…Z`, `…-06:00`) → el día y la
 * hora de Guatemala: `{ dia: "2026-11-18", hora: 23, minutos: "48" }`. Las herramientas ya
 * entregan sus instantes en −06:00, pero los que van dentro de un `jsonb` salen como los
 * escribe la base. `null` si el texto no es un instante con desfase.
 */
export function instanteEnGuatemala(instante: string): { dia: string; hora: number; minutos: string } | null {
  const partes = CON_DESFASE.exec(instante.trim());
  if (!partes) return null;
  const [, dia, horaMinutos, segundos = "00", zulu, horas, minutos = "00"] = partes;
  const fecha = new Date(`${dia}T${horaMinutos}:${segundos}${zulu ? "Z" : `${horas}:${minutos}`}`);
  if (Number.isNaN(fecha.getTime())) return null;
  const p: Record<string, string> = {};
  for (const { type, value } of relojGuatemala.formatToParts(fecha)) p[type] = value;
  return { dia: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour), minutos: p.minute! };
}

/** El día anterior a una fecha ISO. */
export function diaAnterior(iso: string): string {
  const [anio, mes, dia] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(anio, mes - 1, dia - 1)).toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ fechas como se dicen

const DIA_MS = 86_400_000;
const instante = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const sumarDias = (iso: string, dias: number) => new Date(instante(iso) + dias * DIA_MS).toISOString().slice(0, 10);
const diasEntre = (desde: string, hasta: string) => Math.round((instante(hasta) - instante(desde)) / DIA_MS);

/** «lunes 30», y con el mes si no es el de hoy ni de la última semana. */
function diaYMes(iso: string, hoy: string, conMes: boolean): string {
  const completa = fechaCorta(iso)!;
  return conMes && iso.slice(0, 7) !== hoy.slice(0, 7) ? completa : completa.split(" de ")[0]!;
}
const conAnio = (iso: string, hoy: string) => (iso.slice(0, 4) === hoy.slice(0, 4) ? "" : ` de ${iso.slice(0, 4)}`);

/** Un día como se dice en el bar: «hoy», «ayer», «el lunes 30», «el lunes 26 de octubre». */
export function diaCorto(dia: unknown, hoy: string): string | null {
  if (fechaCorta(dia) === null) return null;
  const iso = (dia as string).slice(0, 10);
  if (iso === hoy) return "hoy";
  if (iso === diaAnterior(hoy)) return "ayer";
  const anio = conAnio(iso, hoy);
  return `el ${anio ? fechaCorta(iso) : diaYMes(iso, hoy, Math.abs(diasEntre(iso, hoy)) > 7)}${anio}`;
}

/**
 * Un período resuelto como se dice en el bar: «hoy», «ayer», «el lunes 30», «esta semana»,
 * «en octubre», «del lunes 16 al viernes 20». Sin el año, salvo que sea de otro. Las fechas
 * son las que resolvió el servidor; aquí solo se les pone nombre. `null` si no son fechas.
 */
export function periodoCorto(periodo: unknown, hoy: string): string | null {
  const { desde, hasta } = (typeof periodo === "object" && periodo !== null ? periodo : {}) as { desde?: unknown; hasta?: unknown };
  if (typeof desde !== "string" || typeof hasta !== "string" || fechaCorta(desde) === null || fechaCorta(hasta) === null) return null;
  if (desde === hasta) return diaCorto(desde, hoy);
  const es = (inicio: string, fin: string) => desde === inicio && hasta === fin;

  const lunes = sumarDias(hoy, -((new Date(instante(hoy)).getUTCDay() + 6) % 7));
  const primero = `${hoy.slice(0, 7)}-01`;
  // Un lunes 1, «esta semana» y «este mes» son los mismos días: se dicen con sus fechas.
  if (lunes !== primero) {
    if (es(lunes, hoy)) return "esta semana";
    if (es(primero, hoy)) return "este mes";
  }
  if (es(sumarDias(lunes, -7), sumarDias(lunes, -1))) return "la semana pasada";
  const domingo = new Date(instante(hoy)).getUTCDay() === 0 ? hoy : sumarDias(lunes, -1);
  if (es(sumarDias(domingo, -1), domingo)) return "el fin de semana";
  // Un mes entero que ya pasó.
  if (desde.endsWith("-01") && hasta < hoy && desde.slice(0, 7) === hasta.slice(0, 7) && sumarDias(hasta, 1).endsWith("-01")) {
    return `en ${MESES[Number(desde.slice(5, 7)) - 1]}${conAnio(desde, hoy)}`;
  }
  const anio = conAnio(desde, hoy) || conAnio(hasta, hoy);
  const lejos = anio !== "" || diasEntre(desde, hoy) > 14;
  const [a, b] = [diaYMes(desde, hoy, lejos), diaYMes(hasta, hoy, lejos)];
  const mismoMes = desde.slice(0, 7) === hasta.slice(0, 7);
  return `del ${mismoMes ? a.split(" de ")[0] : a}${desde.slice(0, 4) === hasta.slice(0, 4) ? "" : ` de ${desde.slice(0, 4)}`} al ${b}${anio && ` de ${hasta.slice(0, 4)}`}`;
}

/**
 * Hasta qué hora hay datos, solo si el período incluye hoy: «7:30 p. m.»; si lo último es de
 * otro día, se dice cuál. `null` si el período ya cerró o no hay dato.
 */
export function datosHasta(resultado: { periodo_resuelto?: unknown; datos_hasta?: unknown }, hoy: string): string | null {
  const hasta = (resultado.periodo_resuelto as { hasta?: unknown } | null | undefined)?.hasta;
  if (typeof hasta !== "string" || hasta < hoy) return null;
  const cuando = horaYDia(resultado.datos_hasta);
  if (cuando === null) return null;
  const hora = cuando.split(" del ")[0]!;
  const dia = (resultado.datos_hasta as string).slice(0, 10);
  if (dia === hoy) return hora;
  return dia === diaAnterior(hoy) ? `${hora} de ayer` : cuando;
}
