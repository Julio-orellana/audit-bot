"""Base de pruebas de `db/` (feature 001).

Arma, una vez por sesión, una base Postgres LOCAL igual a la de Audit App:

1. un rol dueño que NO es superusuario (como `neondb_owner` en Neon);
2. la estructura de `db/fixtures/esquema_audit_app.sql`;
3. `db/reportes.sql` y `db/rol-solo-lectura.sql`, aplicados por ese dueño;
4. los 9 casos de `db/fixtures/casos_referencia.sql`.

Nunca se conecta a Neon: se niega a correr si el servidor no es local.
"""

from __future__ import annotations

import os
import pathlib
import secrets
from dataclasses import dataclass

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row

RAIZ = pathlib.Path(__file__).resolve().parents[2]
DB = RAIZ / "db"
ESQUEMA = DB / "fixtures" / "esquema_audit_app.sql"
CASOS = DB / "fixtures" / "casos_referencia.sql"
REPORTES = DB / "reportes.sql"
ROL_LECTOR = DB / "rol-solo-lectura.sql"
HUELLA = DB / "verificacion" / "huella.sql"
PERMISOS = DB / "verificacion" / "permisos_fuera_de_reportes.sql"

# Postgres 18 local en Docker (ver db/pruebas/README.md). No es un secreto:
# es la contraseña de un contenedor desechable que solo escucha en 127.0.0.1.
ADMIN_POR_DEFECTO = "postgresql://postgres:local_solo_pruebas@127.0.0.1:55432/postgres"

BASE = "reportes_pruebas"
DUENO = "audit_app_dueno"
LECTOR = "reportes_lector"
DEFINIDOR = "reportes_definidor"

HOSTS_LOCALES = {"localhost", "127.0.0.1", "::1"}

# Día D de los casos de referencia (spec.md §6).
DIA_D = "2026-11-18"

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


def _exigir_servidor_local(conninfo: str) -> None:
    """Estas pruebas borran y crean una base y tres roles: solo en local."""
    datos = conninfo_to_dict(conninfo)
    host = (datos.get("host") or "").strip()
    permitidos = HOSTS_LOCALES | {
        h.strip() for h in os.environ.get("PRUEBAS_HOSTS_PERMITIDOS", "").split(",") if h.strip()
    }
    es_socket = host.startswith("/") or host == ""
    if "neon" in host.lower() or not (es_socket or host in permitidos):
        pytest.exit(
            f"Las pruebas de db/ solo corren contra un Postgres local. Host recibido: {host!r}. "
            "Si es el servicio de Postgres de CI, agrégalo a PRUEBAS_HOSTS_PERMITIDOS.",
            returncode=2,
        )


def aplicar(conninfo: str, ruta: pathlib.Path) -> None:
    """Ejecuta un archivo .sql completo, como `psql -v ON_ERROR_STOP=1 -f`."""
    with psycopg.connect(conninfo, autocommit=True) as con:
        con.execute(ruta.read_text(encoding="utf-8"))


def lineas(con: psycopg.Connection, ruta: pathlib.Path) -> list[str]:
    """Resultado de un .sql de una sola sentencia y una sola columna."""
    with con.cursor(row_factory=psycopg.rows.tuple_row) as cur:
        cur.execute(ruta.read_text(encoding="utf-8"))
        return [fila[0] for fila in cur.fetchall()]


@dataclass(frozen=True)
class Entorno:
    admin: str  # superusuario, sobre la base de pruebas
    dueno: str  # dueño de las tablas; no es superusuario
    lector: str  # reportes_lector
    huella_inicial: tuple[str, ...]  # antes de aplicar reportes.sql
    clave_lector: str


def _con_base(conninfo: str, **cambios: str) -> str:
    datos = conninfo_to_dict(conninfo)
    datos.update(cambios)
    return make_conninfo(**datos)


def _borrar_todo(admin_mantenimiento: psycopg.Connection) -> None:
    admin_mantenimiento.execute(
        sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(BASE))
    )
    for rol in (LECTOR, DEFINIDOR, DUENO):
        try:
            admin_mantenimiento.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(rol)))
        except psycopg.errors.DependentObjectsStillExist as error:
            pytest.exit(
                f"No se pudo borrar el rol {rol} del servidor de pruebas: tiene objetos o permisos "
                f"en otra base de este servidor. Detalle: {error}",
                returncode=2,
            )


@pytest.fixture(scope="session")
def entorno() -> Entorno:
    admin_mantenimiento = os.environ.get("PRUEBAS_ADMIN_URL", ADMIN_POR_DEFECTO)
    _exigir_servidor_local(admin_mantenimiento)

    clave_dueno = secrets.token_urlsafe(18)
    clave_lector = secrets.token_urlsafe(18)

    try:
        con = psycopg.connect(admin_mantenimiento, autocommit=True)
    except psycopg.OperationalError as error:
        pytest.exit(
            "No hay un Postgres local para las pruebas. Levántalo con el comando de "
            f"db/pruebas/README.md. Detalle: {error}",
            returncode=2,
        )
    with con:
        version = con.execute("SHOW server_version_num").fetchone()[0]
        assert int(version) >= 160000, "Las pruebas necesitan Postgres 16 o superior"
        _borrar_todo(con)
        # Como en Neon: el dueño de la base puede crear roles pero no es superusuario.
        con.execute(
            sql.SQL("CREATE ROLE {} LOGIN CREATEROLE NOSUPERUSER PASSWORD {}").format(
                sql.Identifier(DUENO), sql.Literal(clave_dueno)
            )
        )
        con.execute(
            sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(BASE), sql.Identifier(DUENO))
        )

    admin = _con_base(admin_mantenimiento, dbname=BASE)
    dueno = _con_base(admin_mantenimiento, dbname=BASE, user=DUENO, password=clave_dueno)
    lector = _con_base(admin_mantenimiento, dbname=BASE, user=LECTOR, password=clave_lector)

    aplicar(dueno, ESQUEMA)
    with psycopg.connect(dueno, autocommit=True) as con:
        huella_inicial = tuple(lineas(con, HUELLA))

    aplicar(dueno, REPORTES)
    aplicar(dueno, ROL_LECTOR)
    with psycopg.connect(dueno, autocommit=True) as con:
        con.execute(
            sql.SQL("ALTER ROLE {} PASSWORD {}").format(sql.Identifier(LECTOR), sql.Literal(clave_lector))
        )
    aplicar(dueno, CASOS)

    yield Entorno(
        admin=admin, dueno=dueno, lector=lector, huella_inicial=huella_inicial, clave_lector=clave_lector
    )

    if os.environ.get("PRUEBAS_CONSERVAR") != "1":
        with psycopg.connect(admin_mantenimiento, autocommit=True) as con:
            _borrar_todo(con)


def _conexion(conninfo: str):
    con = psycopg.connect(conninfo, row_factory=dict_row)
    try:
        yield con
    finally:
        con.rollback()
        con.close()


@pytest.fixture
def dueno(entorno: Entorno):
    """Conexión como dueño de las tablas. Lo que haga la prueba se deshace al terminar."""
    yield from _conexion(entorno.dueno)


@pytest.fixture
def lector(entorno: Entorno):
    """Conexión como `reportes_lector`, tal como la usarán el PDF y el bot."""
    yield from _conexion(entorno.lector)


@pytest.fixture
def admin(entorno: Entorno):
    """Conexión de superusuario, solo para preparar casos. Se deshace al terminar."""
    yield from _conexion(entorno.admin)
