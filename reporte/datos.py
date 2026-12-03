"""Conexión del reporte a la base y lectura de `db/consultas/*.sql`.

Una conexión por ejecución, con el rol de solo lectura (`reportes_lector`).
Antes de cualquier consulta se comprueban tres cosas (002 spec R3) y, si
alguna falla, se detiene con `ErrorVerificacion`:

1. `current_user` es el rol de `REPORTES_ROL`;
2. la transacción es de solo lectura (`transaction_read_only = on`);
3. la versión de `reportes.info()` sirve: la mayor es la que espera este
   código y la menor no es más vieja que la de `VERSION_NECESARIA`
   (CONTRATO §5).

Todo se lee en UNA transacción `READ ONLY` y `REPEATABLE READ`: todas las
consultas de un reporte ven la misma foto de la base, así que sus cifras
cuadran entre sí aunque lleguen registros mientras se lee. Por eso hay que
cerrar la conexión en cuanto se termina de leer (el rol corta una
transacción inactiva a los 30 s).

Ningún mensaje de error incluye la URL de la base ni datos de conexión
(002 spec R6).
"""

from __future__ import annotations

import os
import re
import time
from collections.abc import Callable
from datetime import date

import psycopg
from psycopg import IsolationLevel
from psycopg.rows import dict_row

from reporte.consultas import cargar

URL_ENV = "REPORTES_DATABASE_URL"
ROL_ENV = "REPORTES_ROL"

VERSION_MAYOR = 1  # contrato 1.x (db/consultas/CONTRATO.md §5)
# El contrato más viejo con que funcionan las consultas de `reporte/`: `registros_tardios.sql`
# y `confirmadas_despues.sql` llaman a `ventas()` y `perdidas()` con cuatro argumentos (1.3.0).
VERSION_NECESARIA = "1.3.0"
TIEMPO_LIMITE = "15s"  # 002 plan §2; el rol lector ya lo tiene, esto lo repite
INTENTOS = 3  # el cómputo de Neon puede estar dormido
ESPERA_BASE_S = 2  # 2 s y luego 4 s entre intentos

# El catálogo completo para la detección de cambios (004-a, `reporte/catalogo.py`).
CONSULTA_PRODUCTOS = (
    "SELECT producto_id, nombre, nombre_busqueda, categoria, activo, es_derivado,"
    " producto_base_id, producto_base, factor"
    " FROM reportes.productos() ORDER BY producto_id"
)

# El primer día con datos (005, auditoría A4a-03): el más antiguo con ventas o
# pérdidas, como `con_datos` de `resumen_por_dia.sql` (CONTRATO §3.5). No es una
# cifra del PDF: es el límite de lo que se puede pedir.
CONSULTA_PRIMER_DIA = (
    "SELECT min(r.fecha) AS primer_dia"
    " FROM reportes.resumen_diario('-infinity'::date, 'infinity'::date) AS r"
)


class ErrorDatos(RuntimeError):
    """No se pudo leer la base. El mensaje nunca trae datos de conexión."""


class ErrorConfiguracion(ErrorDatos):
    """Falta una variable de entorno."""


class ErrorConexion(ErrorDatos):
    """No se pudo abrir la conexión."""


class ErrorVerificacion(ErrorDatos):
    """La conexión no es la que debe ser: rol, solo lectura o versión."""


class ErrorVersionVieja(ErrorVerificacion):
    """La base es de la versión mayor correcta pero de una menor más vieja que `VERSION_NECESARIA`.

    El mensaje es fijo salvo los dos números de versión: se puede mostrar tal cual.
    """


def _version(version: object) -> tuple[int, int, int]:
    """Los tres números de un semver «M.m.p». Cualquier otra cosa es un error."""
    coincide = re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", str(version), re.ASCII)
    if not isinstance(version, str) or not coincide:
        raise ErrorVerificacion(f"reportes.info() devolvió una versión que no se entiende: {version!r}.")
    mayor, menor, parche = (int(n) for n in coincide.groups())
    return mayor, menor, parche


def version_mayor(version: object) -> int:
    """La versión mayor de un semver «M.m.p». Cualquier otra cosa es un error."""
    return _version(version)[0]


def ejecutar(con: psycopg.Connection, nombre: str, **valores: object) -> list[dict]:
    """Ejecuta `db/consultas/<nombre>.sql` con sus parámetros y devuelve las filas.

    No comprueba la conexión: para el reporte se usa `abrir()`, que sí lo hace.
    """
    consulta = cargar(nombre)
    argumentos = consulta.argumentos(valores)
    with con.cursor(row_factory=dict_row) as cur:
        # Siempre con un diccionario (aunque esté vacío): así psycopg procesa
        # los marcadores y convierte cada «%%» en «%».
        cur.execute(consulta.sql, argumentos)
        return cur.fetchall()


def verificar(con: psycopg.Connection, rol_esperado: str) -> dict:
    """Las tres comprobaciones de 002 R3, en orden. Devuelve la fila de `info.sql`."""
    with con.cursor(row_factory=dict_row) as cur:
        cur.execute(
            "SELECT current_user::text AS rol,"
            " pg_catalog.current_setting('transaction_read_only') AS solo_lectura"
        )
        sesion = cur.fetchone()

    if sesion["rol"] != rol_esperado:
        raise ErrorVerificacion(
            f"La conexión es del rol {sesion['rol']!r} y se esperaba {rol_esperado!r} ({ROL_ENV}). "
            "No se leyó nada."
        )
    if sesion["solo_lectura"] != "on":
        raise ErrorVerificacion(
            "La transacción no es de solo lectura (transaction_read_only = "
            f"{sesion['solo_lectura']!r}). No se leyó nada."
        )

    filas = ejecutar(con, "info")
    if len(filas) != 1:
        raise ErrorVerificacion(f"reportes.info() devolvió {len(filas)} filas en lugar de 1.")
    info = filas[0]
    mayor, menor, _parche = _version(info["version"])
    if mayor != VERSION_MAYOR:
        raise ErrorVerificacion(
            f"La base tiene el contrato de reportes {info['version']} y este código espera la "
            f"versión {VERSION_MAYOR}.x. No se leyó nada."
        )
    # Una menor más nueva que la pedida sirve; el parche no cuenta (CONTRATO §5).
    if menor < _version(VERSION_NECESARIA)[1]:
        raise ErrorVersionVieja(f"la base está en reportes {info['version']}; este código necesita {VERSION_NECESARIA}")
    return info


class Datos:
    """Conexión ya comprobada. Úsese con `with abrir() as datos: ...`."""

    def __init__(self, con: psycopg.Connection, info: dict):
        self._con = con
        self.info = info

    def consulta(self, nombre: str, **valores: object) -> list[dict]:
        if self._con.closed:
            raise ErrorDatos("La conexión ya se cerró.")
        return ejecutar(self._con, nombre, **valores)

    def productos(self) -> list[dict]:
        """El catálogo completo, activos e inactivos, con las mismas comprobaciones de `abrir()`."""
        if self._con.closed:
            raise ErrorDatos("La conexión ya se cerró.")
        with self._con.cursor(row_factory=dict_row) as cur:
            cur.execute(CONSULTA_PRODUCTOS)
            return cur.fetchall()

    def primer_dia(self) -> date | None:
        """El primer día con ventas o pérdidas. Nada, si la base todavía no tiene ninguno."""
        if self._con.closed:
            raise ErrorDatos("La conexión ya se cerró.")
        with self._con.cursor(row_factory=dict_row) as cur:
            cur.execute(CONSULTA_PRIMER_DIA)
            return cur.fetchone()["primer_dia"]

    def una(self, nombre: str, **valores: object) -> dict:
        """Para las consultas que devuelven siempre una fila (resumen, corte...)."""
        filas = self.consulta(nombre, **valores)
        if len(filas) != 1:
            raise ErrorDatos(f"{nombre}.sql devolvió {len(filas)} filas en lugar de 1.")
        return filas[0]

    def cerrar(self) -> None:
        if not self._con.closed:
            # Nada que guardar: la transacción es de solo lectura.
            self._con.rollback()
            self._con.close()

    def __enter__(self) -> Datos:
        return self

    def __exit__(self, *_exc) -> None:
        self.cerrar()


def _conectar(url: str, intentos: int, esperar: Callable[[float], object]) -> psycopg.Connection:
    ultimo: Exception | None = None
    for intento in range(1, intentos + 1):
        try:
            return psycopg.connect(url, connect_timeout=10)
        except psycopg.OperationalError as error:
            ultimo = error
            if intento < intentos:
                esperar(ESPERA_BASE_S * intento)
    # Sin encadenar el error original: su texto puede traer el servidor.
    raise ErrorConexion(
        f"No se pudo conectar a la base después de {intentos} intentos ({type(ultimo).__name__})."
    ) from None


def abrir(
    url: str | None = None,
    rol: str | None = None,
    *,
    intentos: int = INTENTOS,
    esperar: Callable[[float], object] = time.sleep,
) -> Datos:
    """Abre la conexión del reporte y hace las tres comprobaciones antes de leer.

    Sin argumentos usa `REPORTES_DATABASE_URL` y `REPORTES_ROL`.
    """
    url = url or os.environ.get(URL_ENV)
    rol = rol or os.environ.get(ROL_ENV)
    if not url:
        raise ErrorConfiguracion(f"Falta la variable de entorno {URL_ENV}.")
    if not rol:
        raise ErrorConfiguracion(f"Falta la variable de entorno {ROL_ENV}.")

    con = _conectar(url, intentos, esperar)
    try:
        con.read_only = True
        con.isolation_level = IsolationLevel.REPEATABLE_READ
        info = verificar(con, rol)
        con.execute(f"SET LOCAL statement_timeout = '{TIEMPO_LIMITE}'")
    except BaseException:
        con.close()
        raise
    return Datos(con, info)
