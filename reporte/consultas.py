"""Consultas compartidas de `db/consultas/*.sql` para Python (`psycopg`).

Carga cada archivo y traduce sus parámetros `:nombre` a `%(nombre)s`,
con las reglas de `db/consultas/CONTRATO.md` §1.1:

* Un `:nombre` es parámetro solo si no lo precede otro `:` ni una letra,
  dígito o `_`. Así `::date` es una conversión de tipo y no un parámetro.
* Un mismo nombre puede aparecer varias veces; todas sus apariciones van
  al mismo `%(nombre)s`.
* Cualquier `%` del texto se duplica, para que `psycopg` no lo tome por
  un marcador.

El bot (TypeScript) carga los mismos archivos y los traduce a `$n` con su
propio traductor; los dos usan la misma expresión de referencia.

También calcula la ventana de `registros_tardios.sql` (002 `plan.md` §2).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime, time
from functools import cache
from pathlib import Path

from reporte.fechas import DIA, GUATEMALA

CARPETA = Path(__file__).resolve().parents[1] / "db" / "consultas"

# CONTRATO §1.1. Con re.ASCII, `\w` es [A-Za-z0-9_] igual que en JavaScript:
# así los dos traductores encuentran exactamente los mismos parámetros.
PARAMETRO = re.compile(r"(?<![:\w]):([a-z_][a-z0-9_]*)", re.ASCII)

# Comentarios `--` hasta el final de la línea, para ver con qué empieza
# la sentencia.
_COMENTARIO = re.compile(r"--[^\n]*")

# 002 plan §2: el reporte del día D muestra lo que llegó desde D a las 6:45
# hasta D+1 a las 6:45, un poco antes del primer envío (6:47).
HORA_CORTE_TARDIOS = time(6, 45)


class ErrorConsulta(ValueError):
    """Un archivo de `db/consultas/` no cumple el contrato (§1.1)."""


class ErrorParametros(ValueError):
    """Los valores no corresponden a los parámetros de la consulta."""


@dataclass(frozen=True)
class Consulta:
    nombre: str
    texto: str  # el .sql tal como está en el repositorio
    sql: str  # traducido para psycopg: %(nombre)s
    parametros: frozenset[str]

    def argumentos(self, valores: Mapping[str, object] | None = None) -> dict[str, object]:
        """Valores listos para `cursor.execute`. Rechaza los que faltan o sobran.

        `None` es un valor válido: así se pasa NULL a un parámetro que lo admite.
        """
        valores = dict(valores or {})
        faltan = sorted(self.parametros - valores.keys())
        sobran = sorted(valores.keys() - self.parametros)
        if faltan or sobran:
            partes = []
            if faltan:
                partes.append("faltan " + ", ".join(faltan))
            if sobran:
                partes.append("sobran " + ", ".join(sobran))
            esperados = ", ".join(sorted(self.parametros)) or "ninguno"
            raise ErrorParametros(
                f"{self.nombre}.sql: {'; '.join(partes)} (espera: {esperados})."
            )
        return valores


def traducir(texto: str) -> tuple[str, frozenset[str]]:
    """Traduce `:nombre` a `%(nombre)s` y devuelve también los nombres encontrados."""
    nombres = frozenset(PARAMETRO.findall(texto))
    # Primero se duplican los `%` del texto y después se ponen los marcadores,
    # para no duplicar los `%` de los propios marcadores.
    sql = PARAMETRO.sub(r"%(\1)s", texto.replace("%", "%%"))
    return sql, nombres


def _validar(nombre: str, texto: str) -> None:
    """Lo que el contrato pide de cada archivo y se puede comprobar sin la base."""
    if ";" in texto:
        raise ErrorConsulta(f"{nombre}.sql tiene un «;»: cada archivo es una sola sentencia, sin «;».")
    inicio = _COMENTARIO.sub("", texto).lstrip().split(None, 1)
    if not inicio or inicio[0].upper() not in ("SELECT", "WITH"):
        raise ErrorConsulta(f"{nombre}.sql debe ser una sentencia SELECT (puede empezar por WITH).")


@cache
def cargar(nombre: str) -> Consulta:
    """Lee `db/consultas/<nombre>.sql`, lo valida y lo traduce."""
    if not re.fullmatch(r"[a-z_][a-z0-9_]*", nombre, re.ASCII):
        raise ErrorConsulta(f"Nombre de consulta no válido: {nombre!r}.")
    ruta = CARPETA / f"{nombre}.sql"
    try:
        texto = ruta.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise ErrorConsulta(f"No existe la consulta {nombre}.sql en db/consultas/.") from None
    _validar(nombre, texto)
    sql, parametros = traducir(texto)
    return Consulta(nombre=nombre, texto=texto, sql=sql, parametros=parametros)


def nombres() -> list[str]:
    """Los nombres de todas las consultas de `db/consultas/`, en orden."""
    return sorted(ruta.stem for ruta in CARPETA.glob("*.sql"))


def ventana_registros_tardios(dia: date, hasta: date | None = None) -> dict[str, object]:
    """Parámetros de `registros_tardios.sql` para el reporte del día `dia` (D).

    `antes_de` = D, `desde_registro` = D a las 6:45 a. m. y `hasta_registro`
    = D+1 a las 6:45 a. m., las dos horas en America/Guatemala. Las horas
    llevan su zona, así que no dependen de la zona horaria del equipo. Las
    ventanas de días seguidos se tocan sin traslaparse: cada registro
    atrasado sale en un solo reporte.

    Para un período (semanal o mensual), `dia` es su primer día y `hasta`
    el último: la ventana va hasta el día siguiente a `hasta` a las 6:45.
    """
    hasta = dia if hasta is None else hasta
    for valor in (dia, hasta):
        if isinstance(valor, datetime) or not isinstance(valor, date):
            raise TypeError("La ventana se calcula para un día (datetime.date), no para un instante.")
    if hasta < dia:
        raise ValueError("El último día de la ventana no puede ser anterior al primero.")
    return {
        "antes_de": dia,
        "desde_registro": datetime.combine(dia, HORA_CORTE_TARDIOS, tzinfo=GUATEMALA),
        "hasta_registro": datetime.combine(hasta + DIA, HORA_CORTE_TARDIOS, tzinfo=GUATEMALA),
    }
