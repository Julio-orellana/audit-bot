"""CA-2 · Aplicar `reportes.sql` y `rol-solo-lectura.sql` no cambia nada fuera de `reportes`.
CA-10 (ensayo local) · La reversión documentada deja la base como estaba.

La medición oficial se hace en la rama `prueba-reportes` de Neon. Aquí se
prueba lo mismo, con los mismos archivos, sobre Postgres 18 local.
"""

from __future__ import annotations

import pathlib
import re

import psycopg

from reportes_base import DEFINIDOR, HUELLA, LECTOR, PERMISOS, REPORTES, ROL_LECTOR, lineas


def _reversion_documentada(ruta: pathlib.Path) -> list[str]:
    """Las sentencias del bloque REVERSIÓN de un archivo, tal como están escritas en su comentario."""
    texto = ruta.read_text(encoding="utf-8")
    bloque = texto[texto.rindex("REVERSIÓN"):]
    sentencias = [m.group(1).strip() for m in re.finditer(r"^--   (\S.*)$", bloque, re.M)]
    assert sentencias[0] == "BEGIN;" and sentencias[-1] == "COMMIT;", ruta.name
    return sentencias[1:-1]


def _usado_en_otra_base(con, rol: str) -> bool:
    """Los roles son de todo el servidor. En Neon hay una sola base; en CI, el flujo aplica
    `reportes.sql` en otra base del mismo servidor, y entonces el rol no se puede borrar desde esta."""
    return con.execute(
        """SELECT EXISTS (
                    SELECT 1
                      FROM pg_shdepend d
                      JOIN pg_database b ON b.oid = d.dbid
                     WHERE d.refclassid = 'pg_authid'::regclass
                       AND d.refobjid = (SELECT oid FROM pg_roles WHERE rolname = %s)
                       AND b.datname <> current_database()) AS usado""",
        (rol,),
    ).fetchone()["usado"]


def test_la_huella_no_cambia_al_aplicar(entorno, dueno):
    """Huella de pg_namespace, pg_class, pg_attribute, pg_proc y pg_default_acl, sin `reportes`."""
    huella = lineas(dueno, HUELLA)
    resumen = [h for h in huella if h.startswith("resumen|")]
    assert len(resumen) == 5
    assert all("|filas=" in h and "|md5=" in h for h in resumen)
    assert tuple(huella) == entorno.huella_inicial


def test_la_huella_si_detecta_un_cambio_fuera_de_reportes(entorno, dueno):
    """Que la huella sea idéntica solo sirve si cambia cuando algo cambia."""
    cambios = [
        "ALTER TABLE public.inventario_movimientosalida ALTER COLUMN motivo TYPE varchar(300)",
        "CREATE INDEX zz_indice ON public.inventario_movimientosalida (fecha)",
        "ALTER TABLE public.inventario_producto ADD COLUMN zz_nueva integer",
        "CREATE VIEW public.zz_vista AS SELECT 1 AS uno",
        "CREATE FUNCTION public.zz_funcion() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
        "CREATE SCHEMA zz_esquema",
        "GRANT SELECT ON public.inventario_producto TO reportes_lector",
        "GRANT SELECT (password) ON public.auth_user TO reportes_lector",
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO reportes_lector",
        "GRANT USAGE ON SCHEMA public TO reportes_lector",
    ]
    for cambio in cambios:
        with dueno.transaction(force_rollback=True):
            dueno.execute(cambio)
            assert tuple(lineas(dueno, HUELLA)) != entorno.huella_inicial, cambio
    assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial


def test_un_permiso_de_mas_al_definidor_sale_en_la_lista_de_permisos(dueno):
    """Los permisos del definidor no entran en la huella: se comprueban uno por uno."""
    antes = lineas(dueno, PERMISOS)
    assert len(antes) == 11
    with dueno.transaction(force_rollback=True):
        dueno.execute("GRANT SELECT (password) ON public.auth_user TO reportes_definidor")
        dueno.execute("GRANT INSERT ON public.inventario_producto TO reportes_definidor")
        despues = lineas(dueno, PERMISOS)
        assert set(despues) - set(antes) == {
            f"{DEFINIDOR}|columna|public.auth_user.password|SELECT",
            f"{DEFINIDOR}|tabla|public.inventario_producto|INSERT",
        }
    assert lineas(dueno, PERMISOS) == antes


def test_volver_a_aplicar_quita_al_definidor_cualquier_permiso_de_mas(entorno):
    """`reportes.sql` deja al definidor con lo suyo y nada más, aunque alguien le haya dado algo."""
    from reportes_base import aplicar

    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        antes = lineas(con, PERMISOS)
        con.execute("GRANT SELECT (password, email) ON public.auth_user TO reportes_definidor")
        con.execute("GRANT INSERT, UPDATE, DELETE ON public.inventario_movimientosalida TO reportes_definidor")
        assert len(lineas(con, PERMISOS)) == 16
    aplicar(entorno.dueno, REPORTES)
    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        assert lineas(con, PERMISOS) == antes


def test_la_reversion_completa_deja_la_base_como_estaba(entorno, dueno):
    """plan.md §7: DROP SCHEMA reportes CASCADE; luego el lector; luego el definidor."""
    reversion_reportes = _reversion_documentada(REPORTES)
    reversion_lector = _reversion_documentada(ROL_LECTOR)
    assert reversion_reportes[0] == "DROP SCHEMA reportes CASCADE;"
    assert reversion_lector[-1] == f"DROP ROLE {LECTOR};"

    # En un servidor compartido (CI) el rol sigue en uso en otra base: ahí no se borra.
    compartidos = {rol for rol in (DEFINIDOR, LECTOR) if _usado_en_otra_base(dueno, rol)}

    def ejecutar(sentencia: str) -> None:
        if sentencia.startswith("DROP ROLE") and sentencia.split()[-1].rstrip(";") in compartidos:
            return
        dueno.execute(sentencia)

    with dueno.transaction(force_rollback=True):
        # 1. El esquema, con todas sus funciones.
        ejecutar(reversion_reportes[0])
        # 2. El lector. Sin esquema, solo quedan sus dos últimas líneas (lo dice el archivo).
        for sentencia in reversion_lector[-2:]:
            ejecutar(sentencia)
        # 3. El definidor.
        for sentencia in reversion_reportes[1:]:
            ejecutar(sentencia)

        assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
        assert lineas(dueno, PERMISOS) == []
        roles = dueno.execute("SELECT rolname FROM pg_roles WHERE rolname LIKE 'reportes%'").fetchall()
        assert {r["rolname"] for r in roles} == compartidos
        esquema = dueno.execute("SELECT 1 FROM pg_namespace WHERE nspname = 'reportes'").fetchall()
        assert esquema == []
        por_defecto = dueno.execute("SELECT count(*) AS n FROM pg_default_acl").fetchone()
        assert por_defecto["n"] == 0

    # La prueba deshace la reversión: todo sigue aplicado para las demás.
    assert dueno.execute("SELECT version FROM reportes.info()").fetchone()["version"] == "1.2.0"


def test_quitar_solo_al_lector_deja_las_funciones(entorno, dueno):
    """La otra reversión de `rol-solo-lectura.sql`: quitar el lector y conservar `reportes`."""
    with dueno.transaction(force_rollback=True):
        for sentencia in _reversion_documentada(ROL_LECTOR):
            dueno.execute(sentencia)
        roles = dueno.execute("SELECT rolname FROM pg_roles WHERE rolname LIKE 'reportes%'").fetchall()
        assert [r["rolname"] for r in roles] == [DEFINIDOR]
        assert dueno.execute("SELECT count(*) AS n FROM reportes.productos()").fetchone()["n"] == 4
        assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
