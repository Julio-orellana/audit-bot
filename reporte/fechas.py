"""Períodos inclusivos de Audit App, medidos en días del calendario de Guatemala."""

from calendar import monthrange
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

GUATEMALA = ZoneInfo("America/Guatemala")
DIA = timedelta(days=1)
DIAS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")
MESES = (
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
)


class _ErrorPeriodo(ValueError):
    pass


def _entero(valor, error):
    # JSON también puede representar un entero como 2.0.
    if type(valor) is float and valor.is_integer():
        valor = int(valor)
    if type(valor) is not int or abs(valor) > 2**53 - 1:
        raise _ErrorPeriodo(error)
    return valor


def _fecha(campos, hoy, mes_implicito=None):
    mes = campos.get("mes")
    if mes is None:
        mes = hoy.month if mes_implicito is None else mes_implicito
    if mes in MESES:
        mes = MESES.index(mes) + 1
    anio = campos.get("anio")
    return date(
        hoy.year if anio is None else _entero(anio, "fecha_invalida"),
        _entero(mes, "fecha_invalida"),
        _entero(campos.get("dia"), "fecha_invalida"),
    )


def _ultimo_dia_semana(nombre, referencia):
    if nombre not in DIAS:
        raise _ErrorPeriodo("periodo_invalido")
    distancia = (referencia.weekday() - DIAS.index(nombre)) % 7
    return referencia - distancia * DIA


def _rango(periodo, hoy):
    inicio, fin = periodo.get("desde"), periodo.get("hasta")
    if not isinstance(inicio, dict) or not isinstance(fin, dict):
        raise _ErrorPeriodo("periodo_invalido")
    if "dia_semana" in inicio or "dia_semana" in fin:
        hasta = _ultimo_dia_semana(fin.get("dia_semana"), hoy - DIA)
        return _ultimo_dia_semana(inicio.get("dia_semana"), hasta), hasta
    return _fecha(inicio, hoy, fin.get("mes")), _fecha(fin, hoy, inicio.get("mes"))


def _limites(periodo, hoy):
    match periodo.get("tipo"):
        case "hoy":
            return hoy, hoy
        case "ayer":
            ayer = hoy - DIA
            return ayer, ayer
        case "esta_semana":
            return hoy - hoy.weekday() * DIA, hoy
        case "semana_pasada" | "fin_de_semana" as tipo:
            if tipo == "fin_de_semana" and hoy.weekday() == 6:
                return hoy - DIA, hoy
            domingo = hoy - (hoy.weekday() + 1) * DIA
            return domingo - (6 if tipo == "semana_pasada" else 1) * DIA, domingo
        case "dia_semana":
            dia = _ultimo_dia_semana(periodo.get("dia_semana"), hoy - DIA)
            return dia, dia
        case "quincena":
            inicio = hoy.replace(day=1 if hoy.day <= 15 else 16)
            modo = periodo.get("modo", "ultima_cerrada" if hoy == inicio else "actual")
            if modo == "actual":
                return inicio, hoy
            if modo != "ultima_cerrada":
                raise _ErrorPeriodo("periodo_invalido")
            fin = inicio - DIA
            return fin.replace(day=1 if fin.day == 15 else 16), fin
        case "este_mes":
            return hoy.replace(day=1), hoy
        case "mes_pasado":
            fin = hoy.replace(day=1) - DIA
            return fin.replace(day=1), fin
        case "mes":
            if periodo.get("mes") is None:
                raise _ErrorPeriodo("fecha_invalida")
            inicio = _fecha({**periodo, "dia": 1}, hoy)
            if inicio > hoy:
                raise _ErrorPeriodo("fecha_futura")
            fin = inicio.replace(day=monthrange(inicio.year, inicio.month)[1])
            return inicio, min(hoy, fin)
        case "ultimos_n_dias":
            n = _entero(periodo.get("n"), "periodo_invalido")
            if n < 1:
                raise _ErrorPeriodo("periodo_invalido")
            if n > 366:
                raise _ErrorPeriodo("periodo_demasiado_largo")
            return hoy - (n - 1) * DIA, hoy
        case "dia":
            if "hace_dias" in periodo:
                n = _entero(periodo["hace_dias"], "periodo_invalido")
                if n < 0 or any(periodo.get(k) is not None for k in ("dia", "mes", "anio")):
                    raise _ErrorPeriodo("periodo_invalido")
                dia = hoy - n * DIA
            else:
                dia = _fecha(periodo, hoy)
            return dia, dia
        case "rango":
            return _rango(periodo, hoy)
        case _:
            raise _ErrorPeriodo("periodo_invalido")


def _etiqueta(desde, hasta):
    def nombre(dia, incluir_mes=True, incluir_anio=True):
        texto = f"{DIAS[dia.weekday()]} {dia.day}"
        if incluir_mes:
            texto += f" de {MESES[dia.month - 1]}"
        if incluir_anio:
            texto += f" de {dia.year}"
        return texto

    if desde == hasta:
        return nombre(hasta)
    cambia_anio = desde.year != hasta.year
    inicio = nombre(desde, cambia_anio or desde.month != hasta.month, cambia_anio)
    return f"del {inicio} al {nombre(hasta)}"


def resolver_periodo(periodo: dict | None = None, ahora: datetime | None = None) -> dict[str, str]:
    """Resuelve el período de 003 §4. El reloj inyectado debe identificar un instante."""
    if ahora is None:
        ahora = datetime.now(GUATEMALA)
    if ahora.utcoffset() is None:
        raise ValueError("El reloj necesita una zona horaria")
    local = ahora.astimezone(GUATEMALA)
    hoy = local.date()
    if periodo is None:
        periodo = {"tipo": "ayer" if local.hour < 18 else "hoy"}
    if not isinstance(periodo, dict):
        return {"error": "periodo_invalido"}
    try:
        desde, hasta = _limites(periodo, hoy)
    except _ErrorPeriodo as exc:
        return {"error": str(exc)}
    except (ValueError, OverflowError):
        return {"error": "fecha_invalida"}
    if desde > hasta:
        return {"error": "rango_invertido"}
    if hasta > hoy:
        return {"error": "fecha_futura"}
    if (hasta - desde).days >= 366:
        return {"error": "periodo_demasiado_largo"}
    etiqueta = _etiqueta(desde, hasta)
    if periodo.get("tipo") == "fin_de_semana" and hasta == hoy:
        etiqueta += " (hasta ahora)"
    return {"desde": desde.isoformat(), "hasta": hasta.isoformat(), "etiqueta": etiqueta}
