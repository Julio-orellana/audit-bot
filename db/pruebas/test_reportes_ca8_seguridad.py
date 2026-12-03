"""CA-8 · Seguridad del esquema `reportes` (con funciones, decisión D2 = B).

* Cada función es SECURITY DEFINER, con `search_path` fijo, cuerpo en texto y
  dueño `reportes_definidor`.
* El lector las ejecuta todas y no puede leer ninguna tabla de Audit App.
* Nadie que entre con `reportes_lector` puede escribir, ni siquiera apagando
  el modo de solo lectura de su sesión.
"""

from __future__ import annotations

import datetime as dt

import psycopg
import pytest
from psycopg import sql

from reportes_base import DEFINIDOR, DIA_D, DUENO, FUNCIONES, LECTOR, PERMISOS, lineas

D = dt.date.fromisoformat(DIA_D)

TABLAS_AUDIT_APP = [
    "auth_user",
    "inventario_categoria",
    "inventario_producto",
    "inventario_lotecompra",
    "inventario_movimientosalida",
    "inventario_conteofisico",
    "inventario_discrepanciainventario",
    "inventario_correccionhistorial",
    "inventario_referenciaventaimportada",
]

LLAMADAS = {
    "info": "SELECT * FROM reportes.info()",
    "normalizar": "SELECT reportes.normalizar('Ron Zacapà')",
    "productos": "SELECT * FROM reportes.productos()",
    "ventas": f"SELECT * FROM reportes.ventas('{DIA_D}', '{DIA_D}')",
    "perdidas": f"SELECT * FROM reportes.perdidas('{DIA_D}', '{DIA_D}')",
    "resumen_diario": f"SELECT * FROM reportes.resumen_diario('{DIA_D}', '{DIA_D}')",
    "existencias": "SELECT * FROM reportes.existencias()",
    "para_revisar": f"SELECT * FROM reportes.para_revisar('{DIA_D}', '{DIA_D}')",
    "corte_datos": "SELECT * FROM reportes.corte_datos()",
    "compras": "SELECT * FROM reportes.compras('-infinity')",
}


def _funciones(con):
    return con.execute(
        """SELECT p.oid,
                  p.proname,
                  pg_get_function_identity_arguments(p.oid) AS argumentos,
                  p.prosecdef,
                  p.proconfig,
                  p.provolatile,
                  p.prosqlbody IS NULL AS cuerpo_en_texto,
                  l.lanname,
                  pg_get_userbyid(p.proowner) AS dueno,
                  p.prosrc
             FROM pg_proc p
             JOIN pg_language l ON l.oid = p.prolang
            WHERE p.pronamespace = 'reportes'::regnamespace
            ORDER BY p.proname"""
    ).fetchall()


# ---------------------------------------------------------------- las funciones


def test_estan_exactamente_las_funciones_del_contrato(lector):
    assert {f["proname"]: f["argumentos"] for f in _funciones(lector)} == FUNCIONES


def test_cada_funcion_es_security_definer_con_search_path_fijo(lector):
    for f in _funciones(lector):
        assert f["prosecdef"] is True, f["proname"]
        assert f["proconfig"] == ["search_path=pg_catalog, pg_temp"], f["proname"]


def test_el_dueno_de_cada_funcion_es_reportes_definidor(lector):
    assert {f["dueno"] for f in _funciones(lector)} == {DEFINIDOR}


def test_son_sql_estables_y_con_cuerpo_en_texto(lector):
    """STABLE: Postgres rechaza escrituras dentro. Cuerpo en texto: nunca BEGIN ATOMIC."""
    for f in _funciones(lector):
        assert f["lanname"] == "sql", f["proname"]
        assert f["provolatile"] == "s", f["proname"]
        assert f["cuerpo_en_texto"] is True, f["proname"]
        assert "BEGIN ATOMIC" not in f["prosrc"].upper(), f["proname"]


def test_ninguna_funcion_registra_dependencias_sobre_tablas(lector):
    """Es lo que evita bloquear las migraciones de Audit App."""
    dependencias = lector.execute(
        """SELECT p.proname, d.refobjid::regclass::text AS tabla
             FROM pg_depend d
             JOIN pg_proc p ON p.oid = d.objid
            WHERE d.classid = 'pg_proc'::regclass
              AND d.refclassid = 'pg_class'::regclass
              AND p.pronamespace = 'reportes'::regnamespace"""
    ).fetchall()
    assert dependencias == []


def test_sin_sql_dinamico_y_con_todos_los_nombres_calificados(lector):
    import re

    for f in _funciones(lector):
        cuerpo = re.sub(r"--[^\n]*", "", f["prosrc"])  # sin comentarios
        assert not re.search(r"\bEXECUTE\b|\bformat\s*\(|\bquery_to_xml\b|\bdblink\b", cuerpo, re.I), f["proname"]
        # Toda tabla de Audit App se nombra con su esquema.
        for tabla in TABLAS_AUDIT_APP:
            sin_esquema = re.findall(rf"(?<!public\.)\b{tabla}\b", cuerpo)
            assert sin_esquema == [], (f["proname"], tabla)
        # De `auth_user` solo se leen las columnas del nombre para mostrar.
        assert not re.search(r"\bpassword\b|\bemail\b|\bis_superuser\b|\bis_staff\b|\blast_login\b", cuerpo, re.I)


def test_en_reportes_no_hay_vistas_ni_tablas(lector):
    """La versión con vistas pedía que ninguna tuviera `security_invoker`: aquí no hay ninguna."""
    objetos = lector.execute(
        "SELECT relname, relkind, reloptions FROM pg_class WHERE relnamespace = 'reportes'::regnamespace"
    ).fetchall()
    assert objetos == []


def test_public_no_puede_ejecutar_ninguna(lector):
    for f in _funciones(lector):
        puede = lector.execute(
            "SELECT has_function_privilege('public', %s::oid, 'EXECUTE') AS puede", (f["oid"],)
        ).fetchone()
        assert puede["puede"] is False, f["proname"]
    assert lector.execute(
        "SELECT has_schema_privilege('public', 'reportes', 'USAGE') AS usa"
    ).fetchone()["usa"] is False


def test_un_rol_cualquiera_no_puede_ejecutarlas(admin):
    admin.execute("CREATE ROLE zz_intruso NOLOGIN")
    admin.execute("SET ROLE zz_intruso")
    for consulta in LLAMADAS.values():
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with admin.transaction():
                admin.execute(consulta)
    admin.execute("RESET ROLE")


# ---------------------------------------------------------------- el lector


def test_el_lector_ejecuta_todas_las_funciones(lector):
    assert set(LLAMADAS) == set(FUNCIONES)
    for nombre, consulta in LLAMADAS.items():
        filas = lector.execute(consulta).fetchall()
        assert filas, nombre


def test_el_lector_no_lee_ninguna_tabla_de_audit_app(lector):
    for tabla in TABLAS_AUDIT_APP:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with lector.transaction():
                lector.execute(sql.SQL("SELECT count(*) FROM public.{}").format(sql.Identifier(tabla)))
        permisos = lector.execute(
            """SELECT has_table_privilege(current_user, %s, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS tabla,
                      has_any_column_privilege(current_user, %s, 'SELECT, INSERT, UPDATE, REFERENCES') AS columnas""",
            (f"public.{tabla}", f"public.{tabla}"),
        ).fetchone()
        assert permisos == {"tabla": False, "columnas": False}, tabla


def test_el_lector_entra_en_solo_lectura(lector):
    assert lector.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    assert lector.execute("SHOW transaction_read_only").fetchone()["transaction_read_only"] == "on"
    config = lector.execute("SELECT rolconfig FROM pg_roles WHERE rolname = current_user").fetchone()["rolconfig"]
    assert "default_transaction_read_only=on" in config
    atributos = lector.execute(
        """SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolinherit
             FROM pg_roles WHERE rolname = current_user"""
    ).fetchone()
    assert not any(atributos.values())
    miembro_de = lector.execute(
        "SELECT count(*) AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)"
    ).fetchone()
    assert miembro_de["n"] == 0


ESCRITURAS = [
    "INSERT INTO public.inventario_categoria (id, nombre, activo) VALUES (9999, 'zz', true)",
    "UPDATE public.inventario_producto SET precio_venta_actual = 0",
    "DELETE FROM public.inventario_movimientosalida",
    "TRUNCATE public.inventario_lotecompra",
    "CREATE TABLE reportes.zz_prueba (id integer)",
    "CREATE TABLE public.zz_prueba (id integer)",
    "CREATE SCHEMA zz_prueba",
    "CREATE FUNCTION reportes.zz_prueba() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
    "DROP FUNCTION reportes.info()",
    "ALTER FUNCTION reportes.info() OWNER TO reportes_lector",
    "CREATE OR REPLACE FUNCTION reportes.info() RETURNS TABLE (version text, zona text, hora_corte_jornada integer) "
    "LANGUAGE sql AS $$ SELECT 'x'::text, 'x'::text, 1 $$",
    "DROP SCHEMA reportes CASCADE",
    "GRANT SELECT ON public.auth_user TO reportes_lector",
    "SET ROLE reportes_definidor",
    f"SET ROLE {DUENO}",
]


@pytest.mark.parametrize("sentencia", ESCRITURAS)
def test_el_lector_no_puede_escribir_en_solo_lectura(lector, sentencia):
    """Con la sesión tal como entra: en solo lectura."""
    with pytest.raises((psycopg.errors.InsufficientPrivilege, psycopg.errors.ReadOnlySqlTransaction)):
        with lector.transaction():
            lector.execute(sentencia)


@pytest.mark.parametrize("sentencia", ESCRITURAS)
def test_el_lector_tampoco_puede_si_apaga_el_solo_lectura(entorno, sentencia):
    """El solo lectura de la sesión es una capa más: lo que manda son los permisos."""
    with psycopg.connect(entorno.lector, autocommit=True) as con:
        con.execute("SET default_transaction_read_only = off")
        assert con.execute("SHOW transaction_read_only").fetchone()[0] == "off"
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            con.execute(sentencia)


def test_nada_cambio_despues_de_los_intentos(lector):
    assert lector.execute("SELECT count(*) AS n FROM reportes.productos()").fetchone()["n"] == 4
    dia = lector.execute("SELECT ganancia FROM reportes.resumen_diario(%s, %s)", (D, D)).fetchone()
    assert str(dia["ganancia"]) == "146.00"


def test_una_tabla_temporal_con_el_mismo_nombre_no_engana_a_las_funciones(entorno):
    """Los nombres van con `public.`: una tabla temporal del lector no los suplanta."""
    with psycopg.connect(entorno.lector, autocommit=True) as con:
        con.execute("SET default_transaction_read_only = off")
        con.execute("CREATE TEMP TABLE inventario_movimientosalida (id bigint)")
        con.execute("CREATE TEMP TABLE inventario_producto (id bigint)")
        con.execute("CREATE TEMP TABLE auth_user (id integer, username text)")
        con.execute("SET search_path = pg_temp, reportes, public")
        vendio = con.execute(
            "SELECT vendio FROM reportes.resumen_diario(%s, %s)", (D, D)
        ).fetchone()[0]
        assert str(vendio) == "575.00"
        assert con.execute("SELECT count(*) FROM reportes.productos()").fetchone()[0] == 4


def test_las_funciones_no_sacan_nada_mas_de_los_usuarios(lector):
    """De `auth_user` solo sale un nombre para mostrar."""
    todo = ""
    for consulta in LLAMADAS.values():
        filas = lector.execute(f"SELECT to_jsonb(x)::text AS fila FROM ({consulta}) x").fetchall()
        todo += " ".join(f["fila"] for f in filas)
    assert "!sin-acceso" not in todo  # el valor de `password` del fixture
    assert "Ana López" in todo and "Carlos Pérez" in todo and "mesero1" in todo


# ---------------------------------------------------------------- el definidor


def test_el_definidor_solo_lee_las_8_tablas_y_4_columnas_de_usuarios(lector):
    esperado = [f"{DEFINIDOR}|tabla|public.{t}|SELECT" for t in sorted(TABLAS_AUDIT_APP[1:8])]
    esperado += [
        f"{DEFINIDOR}|columna|public.auth_user.{c}|SELECT" for c in ("first_name", "id", "last_name", "username")
    ]
    assert lineas(lector, PERMISOS) == esperado


def test_el_definidor_no_ve_contrasenas_ni_correos(lector):
    for columna in ("password", "email", "is_superuser", "is_staff", "is_active", "last_login", "date_joined"):
        puede = lector.execute(
            "SELECT has_column_privilege(%s, 'public.auth_user', %s, 'SELECT') AS puede", (DEFINIDOR, columna)
        ).fetchone()
        assert puede["puede"] is False, columna
    assert lector.execute(
        "SELECT has_table_privilege(%s, 'public.auth_user', 'SELECT') AS puede", (DEFINIDOR,)
    ).fetchone()["puede"] is False


def test_el_definidor_no_escribe_ni_entra_ni_crea(lector):
    rol = lector.execute(
        """SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
             FROM pg_roles WHERE rolname = %s""",
        (DEFINIDOR,),
    ).fetchone()
    assert not any(rol.values())
    for tabla in TABLAS_AUDIT_APP:
        puede = lector.execute(
            "SELECT has_table_privilege(%s, %s, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS puede",
            (DEFINIDOR, f"public.{tabla}"),
        ).fetchone()
        assert puede["puede"] is False, tabla
    esquema = lector.execute(
        """SELECT has_schema_privilege(%s, 'reportes', 'CREATE') AS crea_en_reportes,
                  has_schema_privilege(%s, 'public', 'CREATE') AS crea_en_public,
                  has_database_privilege(%s, current_database(), 'CREATE') AS crea_esquemas""",
        (DEFINIDOR, DEFINIDOR, DEFINIDOR),
    ).fetchone()
    assert esquema == {"crea_en_reportes": False, "crea_en_public": False, "crea_esquemas": False}
    assert lector.execute(
        "SELECT has_table_privilege(%s, 'public.inventario_referenciaventaimportada', 'SELECT') AS puede",
        (DEFINIDOR,),
    ).fetchone()["puede"] is False


def test_solo_el_dueno_de_la_base_es_miembro_del_definidor(lector):
    """Queda documentado en `reportes.sql`: es lo que permite cambiar el dueño de las funciones."""
    # Un superusuario no cuenta: puede actuar como cualquier rol, sea o no miembro.
    # (En CI, `postgres` aplica `reportes.sql` en otra base del mismo servidor.)
    miembros = lector.execute(
        """SELECT r.rolname AS miembro, m.inherit_option, m.set_option
             FROM pg_auth_members m
             JOIN pg_roles r ON r.oid = m.member
            WHERE m.roleid = (SELECT oid FROM pg_roles WHERE rolname = %s)
              AND NOT r.rolsuper
              AND (m.inherit_option OR m.set_option)""",
        (DEFINIDOR,),
    ).fetchall()
    assert miembros == [{"miembro": DUENO, "inherit_option": True, "set_option": True}]
    es_miembro_de = lector.execute(
        "SELECT count(*) AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = %s)",
        (DEFINIDOR,),
    ).fetchone()
    assert es_miembro_de["n"] == 0
