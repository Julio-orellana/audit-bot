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
import secrets
import sys

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row

from reportes_base import (
    BASE, CASOS, DEFINIDOR, DUENO, ESQUEMA, HUELLA, LECTOR, RAIZ, REPORTES, ROL_LECTOR, Entorno, aplicar, lineas,
)

# Las pruebas de db/consultas usan `reporte.consultas` y `reporte.datos`, que
# se importan desde la raíz del repositorio (también con el ejecutable pytest).
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))

# Postgres 18 local en Docker (ver db/pruebas/README.md). No es un secreto:
# es la contraseña de un contenedor desechable que solo escucha en 127.0.0.1.
ADMIN_POR_DEFECTO = "postgresql://postgres:local_solo_pruebas@127.0.0.1:55432/postgres"

HOSTS_LOCALES = {"localhost", "127.0.0.1", "::1"}


def _url_de_administrador() -> str:
    """De dónde sale el servidor de pruebas.

    1. `PRUEBAS_ADMIN_URL`, si está.
    2. En CI (`CI=true`), el `DATABASE_URL` del servicio de Postgres del flujo.
       Fuera de CI no se mira `DATABASE_URL`: en un equipo de trabajo podría
       ser cualquier otra base.
    3. El contenedor local de `db/pruebas/README.md`.
    """
    if os.environ.get("PRUEBAS_ADMIN_URL"):
        return os.environ["PRUEBAS_ADMIN_URL"]
    if os.environ.get("CI") == "true" and os.environ.get("DATABASE_URL"):
        return os.environ["DATABASE_URL"]
    return ADMIN_POR_DEFECTO


def _exigir_servidor_local(conninfo: str) -> None:
    """Estas pruebas crean y borran una base y roles: solo en un servidor local."""
    host = (conninfo_to_dict(conninfo).get("host") or "").strip()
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


def _con_base(conninfo: str, **cambios: str) -> str:
    datos = conninfo_to_dict(conninfo)
    datos.update(cambios)
    return make_conninfo(**datos)


def _borrar_rol(con: psycopg.Connection, rol: str) -> bool:
    """Borra un rol. Devuelve False si otra base de este servidor todavía lo usa."""
    try:
        con.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(rol)))
    except psycopg.errors.DependentObjectsStillExist:
        return False
    return True


def _limpiar(con: psycopg.Connection) -> list[str]:
    """Borra la base de pruebas y los roles. Devuelve los roles que no pudo borrar.

    Los roles son de todo el servidor. Si otra base de este servidor ya tiene
    aplicado `reportes.sql` (el flujo de CI lo aplica en la suya antes de
    llamar a pytest), `reportes_definidor` y `reportes_lector` no se pueden
    borrar: se dejan como están y se reutilizan.
    """
    con.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(BASE)))
    quedan = [rol for rol in (LECTOR, DEFINIDOR) if not _borrar_rol(con, rol)]
    if not _borrar_rol(con, DUENO):
        pytest.exit(
            f"No se pudo borrar el rol {DUENO} del servidor de pruebas: tiene objetos en otra base.",
            returncode=2,
        )
    return quedan


@pytest.fixture(scope="session")
def entorno() -> Entorno:
    admin_mantenimiento = _url_de_administrador()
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
        version = int(con.execute("SHOW server_version_num").fetchone()[0])
        if version < 160000:
            pytest.exit("Las pruebas de db/ necesitan Postgres 16 o superior.", returncode=2)
        ya_estaban = _limpiar(con)
        # Como en Neon: el dueño de la base puede crear roles pero no es superusuario.
        con.execute(
            sql.SQL("CREATE ROLE {} LOGIN CREATEROLE NOSUPERUSER PASSWORD {}").format(
                sql.Identifier(DUENO), sql.Literal(clave_dueno)
            )
        )
        for rol in ya_estaban:
            # Lo mismo que Postgres le da a quien crea un rol: poder administrarlo, y nada más.
            con.execute(
                sql.SQL("GRANT {} TO {} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE").format(
                    sql.Identifier(rol), sql.Identifier(DUENO)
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

    yield Entorno(admin=admin, dueno=dueno, lector=lector, huella_inicial=huella_inicial)

    if os.environ.get("PRUEBAS_CONSERVAR") != "1":
        with psycopg.connect(admin_mantenimiento, autocommit=True) as con:
            _limpiar(con)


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
