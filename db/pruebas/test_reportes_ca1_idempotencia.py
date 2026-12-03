"""CA-1 · `db/reportes.sql` se ejecuta dos veces seguidas sin error y sin cambiar nada."""

from __future__ import annotations

import shutil
import subprocess

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict

from reportes_base import PERMISOS, REPORTES, ROL_LECTOR, aplicar, lineas


def _estado(conninfo: str) -> dict:
    """Todo lo que deja `reportes.sql`: funciones, dueños, permisos y membresías."""
    with psycopg.connect(conninfo, autocommit=True) as con:
        funciones = con.execute(
            """SELECT p.proname,
                      pg_get_function_identity_arguments(p.oid),
                      pg_get_functiondef(p.oid),
                      pg_get_userbyid(p.proowner),
                      p.proacl::text,
                      obj_description(p.oid, 'pg_proc')
                 FROM pg_proc p
                WHERE p.pronamespace = 'reportes'::regnamespace
                ORDER BY 1, 2"""
        ).fetchall()
        esquema = con.execute(
            "SELECT pg_get_userbyid(nspowner), nspacl::text FROM pg_namespace WHERE nspname = 'reportes'"
        ).fetchall()
        membresias = con.execute(
            """SELECT pg_get_userbyid(roleid), pg_get_userbyid(member), pg_get_userbyid(grantor),
                      admin_option, inherit_option, set_option
                 FROM pg_auth_members
                WHERE pg_get_userbyid(roleid) LIKE 'reportes%' OR pg_get_userbyid(member) LIKE 'reportes%'
                ORDER BY 1, 2, 3"""
        ).fetchall()
        roles = con.execute(
            """SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
                      rolreplication, rolbypassrls, rolconfig::text
                 FROM pg_roles WHERE rolname LIKE 'reportes%' ORDER BY 1"""
        ).fetchall()
        permisos = lineas(con, PERMISOS)
    return {
        "funciones": funciones,
        "esquema": esquema,
        "membresias": membresias,
        "roles": roles,
        "permisos": permisos,
    }


def test_dos_veces_seguidas_sin_error_y_sin_cambios(entorno):
    antes = _estado(entorno.dueno)
    assert len(antes["funciones"]) == 10

    aplicar(entorno.dueno, REPORTES)
    aplicar(entorno.dueno, REPORTES)

    assert _estado(entorno.dueno) == antes


def test_con_psql_y_on_error_stop_devuelve_cero(entorno):
    """Tal como lo mide el criterio: `psql -v ON_ERROR_STOP=1 -f db/reportes.sql`, dos veces."""
    psql = shutil.which("psql")
    if psql is None:
        pytest.skip("No hay cliente psql en este equipo; la misma comprobación corre con psycopg arriba.")
    datos = conninfo_to_dict(entorno.dueno)
    entorno_psql = {
        "PGHOST": datos["host"],
        "PGPORT": str(datos.get("port", "5432")),
        "PGUSER": datos["user"],
        "PGPASSWORD": datos["password"],
        "PGDATABASE": datos["dbname"],
        "PATH": "/usr/bin:/bin",
    }
    for _ in range(2):
        resultado = subprocess.run(
            [psql, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", str(REPORTES)],
            env=entorno_psql, capture_output=True, text=True, check=False,
        )
        assert resultado.returncode == 0, resultado.stderr
        assert "ERROR" not in resultado.stderr


def test_volver_a_aplicar_el_rol_lector_y_reportes_no_cambia_nada(entorno):
    """El orden real en Neon: reportes → rol lector → (una versión nueva de) reportes."""
    antes = _estado(entorno.dueno)

    aplicar(entorno.dueno, ROL_LECTOR)
    aplicar(entorno.dueno, REPORTES)
    aplicar(entorno.dueno, ROL_LECTOR)

    assert _estado(entorno.dueno) == antes
    with psycopg.connect(entorno.lector) as con:
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.2.0"


def test_si_algo_falla_no_queda_nada_a_medias(entorno):
    """Todo va en una transacción: un error deshace el archivo completo."""
    antes = _estado(entorno.dueno)
    roto = REPORTES.read_text(encoding="utf-8").replace(
        "REVOKE CREATE ON SCHEMA reportes FROM reportes_definidor;",
        "SELECT 1/0;  -- error provocado por la prueba",
    )
    assert "SELECT 1/0;" in roto
    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        with pytest.raises(psycopg.errors.DivisionByZero):
            con.execute(roto)
    assert _estado(entorno.dueno) == antes
