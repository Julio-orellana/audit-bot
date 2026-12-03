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
COMPRAS_CONTRA_EXISTENCIAS = DB / "verificacion" / "compras_contra_existencias.sql"
MIGRACION = DB / "migraciones" / "1.1.0.sql"
REVERSION_MIGRACION = DB / "migraciones" / "1.1.0-reversion.sql"
MIGRACION_1_2_0 = DB / "migraciones" / "1.2.0.sql"
REVERSION_1_2_0 = DB / "migraciones" / "1.2.0-reversion.sql"
MIGRACION_1_3_0 = DB / "migraciones" / "1.3.0.sql"
REVERSION_1_3_0 = DB / "migraciones" / "1.3.0-reversion.sql"
ENDURECER = DB / "endurecer-public.sql"

BASE = "reportes_pruebas"
DUENO = "audit_app_dueno"
LECTOR = "reportes_lector"
DEFINIDOR = "reportes_definidor"

# Día D de los casos de referencia (spec.md §6).
DIA_D = "2026-11-18"

# La versión del contrato que instala db/reportes.sql.
VERSION = "1.3.0"

# Los dos parámetros opcionales que `ventas` y `perdidas` ganaron en la 1.3.0 (A15).
LLEGADA = "llegada_desde timestamp with time zone, llegada_hasta timestamp with time zone"

# Las funciones del contrato y sus parámetros.
FUNCIONES = {
    "compras": "desde timestamp with time zone",
    "corte_datos": "",
    "existencias": "",
    "info": "",
    "normalizar": "texto text",
    "para_revisar": "desde date, hasta date, incluir_abiertos boolean",
    "perdidas": f"desde date, hasta date, {LLEGADA}",
    "productos": "",
    "resumen_diario": "desde date, hasta date",
    "ventas": f"desde date, hasta date, {LLEGADA}",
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


def transacciones(ruta: pathlib.Path) -> list[str]:
    """Lo que hay entre cada `BEGIN;` y su `COMMIT;` de un archivo .sql, sin esas dos líneas.

    Sirve para ensayar un archivo dentro de la transacción de una prueba, que
    se deshace al terminar. Las reversiones documentadas van en comentarios
    (`--   BEGIN;`) y no cuentan.
    """
    import re

    return re.findall(r"^BEGIN;\n(.*?)^COMMIT;$", ruta.read_text(encoding="utf-8"), re.M | re.S)


def lineas(con: psycopg.Connection, ruta: pathlib.Path) -> list[str]:
    """Resultado de un .sql de una sola sentencia y una sola columna."""
    with con.cursor(row_factory=psycopg.rows.tuple_row) as cur:
        cur.execute(ruta.read_text(encoding="utf-8"))
        return [fila[0] for fila in cur.fetchall()]
