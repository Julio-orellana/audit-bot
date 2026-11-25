"""Rutas, nombres y ayudas comunes de las pruebas de `db/`.

Vive aparte de `conftest.py` para que las pruebas lo importen por un nombre
único: en el repositorio hay más de un `conftest.py`.
"""

from __future__ import annotations

import pathlib
from dataclasses import dataclass

import psycopg

RAIZ = pathlib.Path(__file__).resolve().parents[2]
DB = RAIZ / "db"
ESQUEMA = DB / "fixtures" / "esquema_audit_app.sql"
CASOS = DB / "fixtures" / "casos_referencia.sql"
REPORTES = DB / "reportes.sql"
ROL_LECTOR = DB / "rol-solo-lectura.sql"
HUELLA = DB / "verificacion" / "huella.sql"
PERMISOS = DB / "verificacion" / "permisos_fuera_de_reportes.sql"

BASE = "reportes_pruebas"
DUENO = "audit_app_dueno"
LECTOR = "reportes_lector"
DEFINIDOR = "reportes_definidor"

# Día D de los casos de referencia (spec.md §6).
DIA_D = "2026-11-18"

# Las funciones del contrato 1.0.0 y sus parámetros.
FUNCIONES = {
    "corte_datos": "",
    "existencias": "",
    "info": "",
    "normalizar": "texto text",
    "para_revisar": "desde date, hasta date, incluir_abiertos boolean",
    "perdidas": "desde date, hasta date",
    "productos": "",
    "resumen_diario": "desde date, hasta date",
    "ventas": "desde date, hasta date",
}


@dataclass(frozen=True)
class Entorno:
    admin: str  # superusuario, sobre la base de pruebas
    dueno: str  # dueño de las tablas; no es superusuario
    lector: str  # reportes_lector
    huella_inicial: tuple[str, ...]  # antes de aplicar reportes.sql


def aplicar(conninfo: str, ruta: pathlib.Path) -> None:
    """Ejecuta un archivo .sql completo, como `psql -v ON_ERROR_STOP=1 -f`."""
    with psycopg.connect(conninfo, autocommit=True) as con:
        con.execute(ruta.read_text(encoding="utf-8"))


def lineas(con: psycopg.Connection, ruta: pathlib.Path) -> list[str]:
    """Resultado de un .sql de una sola sentencia y una sola columna."""
    with con.cursor(row_factory=psycopg.rows.tuple_row) as cur:
        cur.execute(ruta.read_text(encoding="utf-8"))
        return [fila[0] for fila in cur.fetchall()]
