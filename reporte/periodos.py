"""Qué reportes tocan y qué período cubre cada uno (002 spec §1, §4 y CA-7).

* **diario:** el día pedido, contra el mismo día de la semana anterior.
* **semanal:** la última semana lunes–domingo **completa** hasta el día
  pedido (con el domingo, esa misma semana), contra la semana previa.
* **mensual:** el último mes **completo** hasta el día pedido (con el último
  día del mes, ese mismo mes), contra el mes previo.
* **general** (005, solo a pedido): de dos días en adelante, los que pidió el
  dueño, contra los mismos días justo antes. No es un tipo de `TIPOS`: nunca
  sale solo.

Así, con `--tipo auto` el lunes (día pedido = domingo) sale la semana que
acaba de terminar, y el día 1 (día pedido = último del mes) el mes que acaba
de terminar. Pedido a mano, nunca sale un período a medias.

Aquí solo hay fechas: ninguna cifra del negocio (R1).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from reporte.fechas import DIA

TIPOS = ("diario", "semanal", "mensual")
MAX_DIAS_POR_DIA = 31  # el general más largo lleva las ventas por semana


@dataclass(frozen=True)
class Periodo:
    tipo: str
    desde: date
    hasta: date
    desde_ant: date
    hasta_ant: date
    grafico_desde: date  # días del gráfico de la página 1
    grafico_hasta: date
    clave: str  # la fecha del diario, la del lunes del semanal o AAAA-MM del mensual

    @property
    def dia(self) -> date:
        """El último día del período: la referencia para nombrar otros días."""
        return self.hasta

    @property
    def dias(self) -> int:
        return (self.hasta - self.desde).days + 1

    @property
    def por_semana(self) -> bool:
        """Si el gráfico suma las ventas por semana (`resumen_por_semana.sql`) en vez de ir por día."""
        return self.tipo == "general" and self.dias > MAX_DIAS_POR_DIA


def _primero_del_mes(dia: date) -> date:
    return dia.replace(day=1)


def _ultimo_del_mes(dia: date) -> date:
    return (dia.replace(day=28) + timedelta(days=4)).replace(day=1) - DIA


def periodo(tipo: str, dia: date) -> Periodo:
    """El período del reporte `tipo` que se arma con datos hasta `dia`."""
    if tipo == "diario":
        semana_antes = dia - 7 * DIA
        return Periodo(tipo, dia, dia, semana_antes, semana_antes, dia - 6 * DIA, dia, dia.isoformat())
    if tipo == "semanal":
        domingo = dia - ((dia.weekday() + 1) % 7) * DIA  # el mismo día si ya es domingo
        lunes = domingo - 6 * DIA
        return Periodo(tipo, lunes, domingo, lunes - 7 * DIA, lunes - DIA, lunes, domingo, lunes.isoformat())
    if tipo == "mensual":
        fin = dia if dia == _ultimo_del_mes(dia) else _primero_del_mes(dia) - DIA
        inicio = _primero_del_mes(fin)
        fin_ant = inicio - DIA
        return Periodo(tipo, inicio, fin, _primero_del_mes(fin_ant), fin_ant, inicio, fin,
                       f"{inicio.year:04d}-{inicio.month:02d}")
    raise ValueError(f"tipo de reporte no válido: {tipo!r} (use {', '.join(TIPOS)})")


def periodo_general(desde: date, hasta: date) -> Periodo:
    """Los días que pidió el dueño, contra el período anterior del mismo largo (005)."""
    dias = (hasta - desde).days + 1
    return Periodo("general", desde, hasta, desde - dias * DIA, desde - DIA, desde, hasta,
                   f"{desde.isoformat()}-a-{hasta.isoformat()}")


def tipos_del_dia(dia: date) -> list[str]:
    """Qué reportes salen la mañana siguiente a `dia` (spec §1, CA-7).

    Se envían el día después: el lunes llega el diario del domingo y el
    semanal; el día 1, el diario del último día del mes y el mensual.
    """
    envio = dia + DIA
    tipos = ["diario"]
    if envio.weekday() == 0:
        tipos.append("semanal")
    if envio.day == 1:
        tipos.append("mensual")
    return tipos


def nombre_archivo(p: Periodo) -> str:
    """`reporte-AAAA-MM-DD.pdf`, `semana-AAAA-MM-DD.pdf` (el lunes) o `mes-AAAA-MM.pdf` (spec §2).

    El general: `general-AAAA-MM-DD-a-AAAA-MM-DD.pdf`.
    """
    prefijo = {"diario": "reporte", "semanal": "semana", "mensual": "mes", "general": "general"}[p.tipo]
    return f"{prefijo}-{p.clave}.pdf"
