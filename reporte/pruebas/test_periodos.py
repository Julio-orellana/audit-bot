"""002 · `reporte/periodos.py`: qué reportes tocan y qué período cubre cada uno (spec §4, CA-7)."""

from __future__ import annotations

from datetime import date

import pytest

from reporte import periodos
from reporte.pruebas.ayudas_texto import afirmar_igual


@pytest.mark.parametrize(
    ("dia", "tipos"),
    [
        (date(2026, 11, 15), ["diario", "semanal"]),  # domingo: el lunes llegan diario y semanal
        (date(2026, 11, 30), ["diario", "mensual"]),  # el 1 de diciembre es martes
        (date(2027, 2, 28), ["diario", "semanal", "mensual"]),  # el 1 de marzo de 2027 es lunes
        (date(2026, 11, 18), ["diario"]),
        (date(2028, 2, 28), ["diario"]),  # bisiesto: el 29 de febrero no es día 1
        (date(2028, 2, 29), ["diario", "mensual"]),
    ],
)
def test_ca7_que_reportes_tocan(dia, tipos):
    afirmar_igual(periodos.tipos_del_dia(dia), tipos, f"tipos para el {dia.isoformat()}")


def _rango(p):
    return p.desde.isoformat(), p.hasta.isoformat(), p.desde_ant.isoformat(), p.hasta_ant.isoformat(), p.clave


@pytest.mark.parametrize(
    ("tipo", "dia", "esperado"),
    [
        ("diario", date(2026, 11, 18), ("2026-11-18", "2026-11-18", "2026-11-11", "2026-11-11", "2026-11-18")),
        # El domingo cierra su semana; cualquier otro día pide la última semana completa.
        ("semanal", date(2026, 11, 22), ("2026-11-16", "2026-11-22", "2026-11-09", "2026-11-15", "2026-11-16")),
        ("semanal", date(2026, 11, 18), ("2026-11-09", "2026-11-15", "2026-11-02", "2026-11-08", "2026-11-09")),
        ("semanal", date(2026, 11, 23), ("2026-11-16", "2026-11-22", "2026-11-09", "2026-11-15", "2026-11-16")),
        ("semanal", date(2027, 1, 3), ("2026-12-28", "2027-01-03", "2026-12-21", "2026-12-27", "2026-12-28")),
        # El último día cierra su mes; cualquier otro día pide el último mes completo.
        ("mensual", date(2026, 11, 30), ("2026-11-01", "2026-11-30", "2026-10-01", "2026-10-31", "2026-11")),
        ("mensual", date(2026, 11, 18), ("2026-10-01", "2026-10-31", "2026-09-01", "2026-09-30", "2026-10")),
        ("mensual", date(2027, 1, 31), ("2027-01-01", "2027-01-31", "2026-12-01", "2026-12-31", "2027-01")),
        ("mensual", date(2028, 3, 31), ("2028-03-01", "2028-03-31", "2028-02-01", "2028-02-29", "2028-03")),
        ("mensual", date(2028, 2, 29), ("2028-02-01", "2028-02-29", "2028-01-01", "2028-01-31", "2028-02")),
    ],
)
def test_periodo_de_cada_tipo(tipo, dia, esperado):
    afirmar_igual(_rango(periodos.periodo(tipo, dia)), esperado, f"{tipo} con {dia.isoformat()}")


def test_dias_del_grafico():
    diario = periodos.periodo("diario", date(2026, 11, 18))
    afirmar_igual((diario.grafico_desde, diario.grafico_hasta), (date(2026, 11, 12), date(2026, 11, 18)),
                  "el diario muestra los últimos 7 días")
    mensual = periodos.periodo("mensual", date(2026, 11, 30))
    afirmar_igual((mensual.grafico_desde, mensual.grafico_hasta), (mensual.desde, mensual.hasta),
                  "el mensual muestra sus días")


def test_nombres_de_archivo():
    afirmar_igual([periodos.nombre_archivo(periodos.periodo(t, date(2026, 11, 30))) for t in periodos.TIPOS],
                  ["reporte-2026-11-30.pdf", "semana-2026-11-23.pdf", "mes-2026-11.pdf"], "spec §2")


def test_tipo_no_valido():
    with pytest.raises(ValueError):
        periodos.periodo("anual", date(2026, 11, 30))
