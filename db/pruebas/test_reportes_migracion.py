"""`db/migraciones/1.1.0.sql` y su reversión (auditoría A1).

En producción no se vuelve a aplicar `db/reportes.sql`: se aplica la
migración sobre la 1.0.0 que ya está. Aquí se comprueba que:

* sus funciones son, letra por letra, las de `db/reportes.sql`;
* partiendo de la 1.0.0 deja exactamente lo mismo que instalar de cero;
* no se aplica sobre algo que no conoce;
* el lector conserva sus permisos y nada fuera de `reportes` cambia;
* la reversión devuelve la 1.0.0 publicada.

La 1.0.0 se obtiene con la propia reversión, que termina comparando el md5 de
los nueve cuerpos con los de la 1.0.0. Todo se ensaya como el dueño de las
tablas (que no es superusuario) y dentro de una transacción que se deshace.
"""

from __future__ import annotations

import re
import shutil
import subprocess

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict

from reporte.datos import ejecutar
from reportes_base import (
    HUELLA, LECTOR, MIGRACION, PERMISOS, REPORTES, REVERSION_MIGRACION, aplicar, lineas, transacciones,
)

RAYA = "-- " + "-" * 69 + "\n"

# md5 del cuerpo de cada función de la 1.0.0 (db/reportes.sql del commit 1450781),
# la que está en producción desde el 25/11/2026.
HUELLAS_1_0_0 = {
    "corte_datos": "d5864f90ebb32f2f38931778638f1816",
    "existencias": "844779e0bbfa0e2dac2464a04bb44ded",
    "info": "34b99c14713bccd61770dc4817993455",
    "normalizar": "a29dce79e5a8bbcf0bbd8a46516fdb76",
    "para_revisar": "61e54df61256886ee8a80b6b9a1994f1",
    "perdidas": "893004cc8f74f207fe7311b6d1367c34",
    "productos": "31b54daa15a0b40e3f586b23f2e5b0e0",
    "resumen_diario": "402c0a388841df44621727f95a1b9b22",
    "ventas": "f2872a0608890b853c811f1904ab3b51",
}


def _estado(con) -> dict:
    """Lo que deja la instalación en `reportes`: cada función con su definición, dueño, permisos y comentario."""
    funciones = con.execute(
        """SELECT p.proname,
                  pg_get_functiondef(p.oid) AS definicion,
                  pg_get_userbyid(p.proowner) AS dueno,
                  p.proacl::text AS permisos,
                  obj_description(p.oid, 'pg_proc') AS comentario
             FROM pg_proc p
            WHERE p.pronamespace = 'reportes'::regnamespace
            ORDER BY 1"""
    ).fetchall()
    esquema = con.execute(
        "SELECT pg_get_userbyid(nspowner) AS dueno, nspacl::text AS permisos FROM pg_namespace WHERE nspname = 'reportes'"
    ).fetchall()
    membresias = con.execute(
        """SELECT pg_get_userbyid(roleid) AS rol, pg_get_userbyid(member) AS miembro, admin_option, inherit_option,
                  set_option
             FROM pg_auth_members
            WHERE pg_get_userbyid(roleid) LIKE 'reportes%%' OR pg_get_userbyid(member) LIKE 'reportes%%'
            ORDER BY 1, 2"""
    ).fetchall()
    return {
        "funciones": funciones,
        "esquema": esquema,
        "membresias": membresias,
        "permisos": lineas(con, PERMISOS),
        "huella": tuple(lineas(con, HUELLA)),
        "por_defecto": con.execute("SELECT count(*) AS n FROM pg_default_acl").fetchone()["n"],
    }


def _huellas(con) -> dict[str, str]:
    return {f["proname"]: f["huella"] for f in con.execute(
        "SELECT proname, md5(prosrc) AS huella FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace"
    ).fetchall()}


def _volver_a_la_1_0_0(con) -> None:
    (cuerpo,) = transacciones(REVERSION_MIGRACION)
    con.execute(cuerpo)


def _migrar(con) -> None:
    (cuerpo,) = transacciones(MIGRACION)
    con.execute(cuerpo)


def _version(con) -> str:
    return con.execute("SELECT version FROM reportes.info()").fetchone()["version"]


def _entre(texto: str, titulo: str) -> str:
    inicio = texto.index(f"-- >>> INICIO · {titulo}\n") + len(f"-- >>> INICIO · {titulo}\n")
    return texto[inicio:texto.index("-- <<< FIN · ", inicio)]


# ---------------------------------------------------------------- el archivo


def test_las_funciones_de_la_migracion_son_copia_literal_de_reportes_sql():
    """Si alguien corrige una función en un archivo y no en el otro, esta prueba lo dice."""
    reportes = REPORTES.read_text(encoding="utf-8")
    migracion = MIGRACION.read_text(encoding="utf-8")
    i4 = reportes.index(RAYA + "-- 4. Las funciones")
    i6 = reportes.index(RAYA + "-- 6. Comprobación final")
    fin = reportes.index("$comprobacion$;", i6) + len("$comprobacion$;\n")
    assert _entre(migracion, "copia literal de db/reportes.sql, pasos 4 y 5") == reportes[i4:i6]
    assert _entre(migracion, "copia literal de db/reportes.sql, paso 6") == reportes[i6:fin]
    assert "1.1.0" in MIGRACION.name and "SELECT '1.1.0'::text" in reportes


@pytest.mark.parametrize("ruta", [MIGRACION, REVERSION_MIGRACION], ids=["migración", "reversión"])
def test_no_toca_roles_ni_tablas_ni_crea_dependencias(ruta):
    """Solo reemplaza funciones: nada de BEGIN ATOMIC, tablas, índices, vistas, roles ni permisos sobre `public`."""
    (cuerpo,) = transacciones(ruta)
    sql = re.sub(r"--[^\n]*", "", cuerpo)
    # Fuera de los cuerpos de las funciones y de los bloques DO, solo estas clases de sentencia.
    sin_cuerpos = re.sub(r"\$(\w+)\$.*?\$\1\$", "''", sql, flags=re.S)
    sentencias = {" ".join(s.split()[:2]).upper() for s in sin_cuerpos.split(";") if s.strip()}
    assert sentencias <= {"SAVEPOINT REPORTES_EN_UNA_SOLA_TRANSACCION", "DO ''", "CREATE OR", "REVOKE ALL",
                          "GRANT CREATE", "ALTER FUNCTION", "REVOKE CREATE", "COMMENT ON"}, sentencias
    assert "BEGIN ATOMIC" not in sql.upper()
    assert not re.search(r"\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|VIEW|MATERIALIZED|TRIGGER|ROLE|SCHEMA|EXTENSION)\b",
                         sql, re.I)
    assert not re.search(r"\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE)\b", sql, re.I)
    # Los únicos GRANT y REVOKE son sobre el esquema y las funciones de `reportes`.
    for permiso in re.findall(r"\b(?:GRANT|REVOKE)\b[^;]*", sin_cuerpos, re.I):
        assert re.search(r"ON (SCHEMA reportes|FUNCTION reportes\.)", permiso), permiso
    # Lo único que se borra es existencias(), para volver a crearla en la misma transacción.
    assert re.findall(r"\bDROP\s+\w+\s+[\w.]+", sql, re.I) == ["DROP FUNCTION reportes.existencias"]


# ---------------------------------------------------------------- 1.0.0 → 1.1.0


def test_sobre_la_1_0_0_deja_lo_mismo_que_instalar_de_cero(dueno):
    de_cero = _estado(dueno)
    assert _version(dueno) == "1.1.0"

    _volver_a_la_1_0_0(dueno)
    assert _version(dueno) == "1.0.0"
    assert _huellas(dueno) == HUELLAS_1_0_0
    en_1_0_0 = _estado(dueno)
    assert en_1_0_0["huella"] == de_cero["huella"]  # nada fuera de `reportes` cambió
    assert {f["proname"]: f["permisos"] for f in en_1_0_0["funciones"]} == {
        f["proname"]: f["permisos"] for f in de_cero["funciones"]}  # el lector sigue ejecutando las nueve
    columnas = [c.name for c in dueno.execute("SELECT * FROM reportes.existencias() LIMIT 0").description]
    assert len(columnas) == 11 and "con_compras" not in columnas

    _migrar(dueno)
    assert _version(dueno) == "1.1.0"
    assert _estado(dueno) == de_cero


def test_la_migracion_se_puede_repetir(dueno):
    antes = _estado(dueno)
    _migrar(dueno)
    _migrar(dueno)
    assert _estado(dueno) == antes


def test_el_archivo_completo_con_su_transaccion_no_cambia_una_base_ya_migrada(entorno):
    """Tal como lo recibe Neon: el archivo entero, con BEGIN y COMMIT, dos veces."""
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        antes = _estado(con)
    aplicar(entorno.dueno, MIGRACION)
    aplicar(entorno.dueno, MIGRACION)
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        assert _estado(con) == antes
    with psycopg.connect(entorno.lector) as con:
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.1.0"
        assert con.execute("SELECT count(*) FROM reportes.existencias() WHERE con_compras").fetchone()[0] == 3


def test_con_psql_y_on_error_stop_devuelve_cero(entorno):
    psql = shutil.which("psql")
    if psql is None:
        pytest.skip("No hay cliente psql en este equipo; la misma comprobación corre con psycopg arriba.")
    datos = conninfo_to_dict(entorno.dueno)
    entorno_psql = {
        "PGHOST": datos["host"], "PGPORT": str(datos.get("port", "5432")), "PGUSER": datos["user"],
        "PGPASSWORD": datos["password"], "PGDATABASE": datos["dbname"], "PATH": "/usr/bin:/bin",
    }
    resultado = subprocess.run(
        [psql, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", str(MIGRACION)],
        env=entorno_psql, capture_output=True, text=True, check=False,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert "ERROR" not in resultado.stderr
    assert "Migración a reportes 1.1.0 aplicada" in resultado.stderr


def test_el_lector_conserva_execute_sobre_la_existencias_nueva(admin):
    dueno = admin
    dueno.execute("SET LOCAL ROLE audit_app_dueno")  # quien migra en Neon: el dueño, sin ser superusuario
    _volver_a_la_1_0_0(dueno)
    _migrar(dueno)
    dueno.execute("RESET ROLE")
    f = dueno.execute("""
        SELECT has_function_privilege('reportes_lector', 'reportes.existencias()', 'EXECUTE') AS lector,
               has_function_privilege('public', 'reportes.existencias()', 'EXECUTE') AS publico,
               pg_get_userbyid(proowner) AS dueno, proconfig
          FROM pg_proc WHERE oid = 'reportes.existencias()'::regprocedure
    """).fetchone()
    assert f == {"lector": True, "publico": False, "dueno": "reportes_definidor",
                 "proconfig": ["search_path=pg_catalog, pg_temp"]}
    dueno.execute("SET LOCAL ROLE reportes_lector")
    assert dueno.execute("SELECT count(*) AS n FROM reportes.existencias() WHERE con_compras").fetchone()["n"] == 3


def test_si_el_lector_no_tenia_permisos_la_migracion_no_se_los_da(dueno):
    """Fase en la que todavía no se aplicó `rol-solo-lectura.sql`: la migración no lo adelanta."""
    _volver_a_la_1_0_0(dueno)
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    _migrar(dueno)
    n = dueno.execute("""
        SELECT count(*) AS n FROM pg_proc p
         WHERE p.pronamespace = 'reportes'::regnamespace
           AND has_function_privilege('reportes_lector', p.oid, 'EXECUTE')
    """).fetchone()["n"]
    assert n == 0


def test_no_quedan_dependencias_ni_cambia_la_huella(dueno, entorno):
    _volver_a_la_1_0_0(dueno)
    _migrar(dueno)
    dependencias = dueno.execute(
        """SELECT count(*) AS n
             FROM pg_depend d JOIN pg_proc p ON p.oid = d.objid
            WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_class'::regclass
              AND p.pronamespace = 'reportes'::regnamespace"""
    ).fetchone()
    assert dependencias["n"] == 0
    assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
    # El ensayo de CA-11 sigue pasando sobre lo migrado.
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN motivo TYPE varchar(300)")
    dueno.execute("ALTER TABLE public.inventario_lotecompra ALTER COLUMN cantidad TYPE bigint")
    assert dueno.execute("SELECT count(*) AS n FROM reportes.existencias()").fetchone()["n"] == 4


# ---------------------------------------------------------------- lo que no acepta


def test_no_se_aplica_sobre_una_1_0_0_con_un_cuerpo_distinto(dueno):
    _volver_a_la_1_0_0(dueno)
    dueno.execute(
        """CREATE OR REPLACE FUNCTION reportes.info()
           RETURNS TABLE (version text, zona text, hora_corte_jornada integer)
           LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public ROWS 1
           AS $$ SELECT '1.0.0'::text, 'America/Guatemala'::text, 0::integer $$"""
    )
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            _migrar(dueno)
    assert "no es el de la 1.0.0 publicada: info" in str(error.value)
    assert _version(dueno) == "1.0.0"  # no se tocó nada


@pytest.mark.parametrize("version", ["0.9.0", "1.2.0", "2.0.0"])
def test_no_se_aplica_sobre_otra_version(dueno, version):
    dueno.execute(
        f"""CREATE OR REPLACE FUNCTION reportes.info()
            RETURNS TABLE (version text, zona text, hora_corte_jornada integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp ROWS 1
            AS $$ SELECT '{version}'::text, 'America/Guatemala'::text, 0::integer $$"""
    )
    for aplicar_cuerpo in (_migrar, _volver_a_la_1_0_0):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                aplicar_cuerpo(dueno)
        assert f"La base tiene la versión {version}" in str(error.value)


def test_no_se_aplica_donde_no_esta_reportes(dueno):
    dueno.execute("DROP SCHEMA reportes CASCADE")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        _migrar(dueno)
    assert "no está instalado el esquema reportes" in str(error.value)


def test_no_se_aplica_si_falta_o_sobra_una_funcion(dueno):
    dueno.execute("CREATE FUNCTION reportes.zz_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        _migrar(dueno)
    assert "no tiene exactamente las nueve funciones" in str(error.value)


def test_no_la_ejecuta_un_rol_que_no_sea_el_dueno(admin):
    admin.execute("CREATE ROLE zz_ajeno NOLOGIN")
    admin.execute("GRANT USAGE ON SCHEMA reportes TO zz_ajeno")
    admin.execute("GRANT EXECUTE ON FUNCTION reportes.info() TO zz_ajeno")
    admin.execute("SET LOCAL ROLE zz_ajeno")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        _migrar(admin)
    assert "no puede actuar como reportes_definidor" in str(error.value)


def test_si_el_texto_llega_cambiado_se_deshace_todo(dueno):
    """Un pegado que altera un cuerpo (aquí, un espacio de más) no pasa la comprobación final."""
    _volver_a_la_1_0_0(dueno)
    (cuerpo,) = transacciones(MIGRACION)
    alterado = cuerpo.replace("  SELECT '1.1.0'::text,\n", "  SELECT  '1.1.0'::text,\n", 1)
    assert alterado != cuerpo
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            dueno.execute(alterado)
    assert "no quedó igual al de la versión 1.1.0: info" in str(error.value)
    assert _version(dueno) == "1.0.0"
    assert _huellas(dueno) == HUELLAS_1_0_0


# ---------------------------------------------------------------- entero y en una sola transacción


@pytest.mark.parametrize("ruta", [MIGRACION, REVERSION_MIGRACION], ids=["migración", "reversión"])
def test_partido_en_sentencias_sueltas_se_detiene_antes_de_cambiar_nada(entorno, ruta):
    """Si una herramienta manda cada sentencia por separado, la primera ya falla."""
    (cuerpo,) = transacciones(ruta)
    primera = next(s.strip() for s in re.sub(r"--[^\n]*", "", cuerpo).split(";") if s.strip())
    assert primera == "SAVEPOINT reportes_en_una_sola_transaccion"
    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        with pytest.raises(psycopg.errors.NoActiveSqlTransaction):
            con.execute(primera)
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.1.0"


def _bloque(ruta, nombre: str) -> str:
    return re.search(rf"^DO \${nombre}\$.*?^\${nombre}\$;", ruta.read_text(encoding="utf-8"), re.M | re.S).group(0)


def test_existencias_no_se_borra_fuera_de_la_transaccion_del_archivo(dueno):
    """Aunque alguien siguiera después de ese primer error: sin la marca de la transacción del
    paso 0, el bloque que borra existencias() se niega, y el lector no se queda sin ella."""
    def lector_puede() -> bool:
        return dueno.execute(
            "SELECT has_function_privilege('reportes_lector', 'reportes.existencias()', 'EXECUTE') AS p"
        ).fetchone()["p"]

    # Sobre la 1.1.0, el bloque de la reversión.
    dueno.execute("SELECT set_config('reportes.transaccion', '', true)")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            dueno.execute(_bloque(REVERSION_MIGRACION, "existencias_nueva"))
    assert "dentro de una sola transacción" in str(error.value)
    assert lector_puede()

    # Sobre la 1.0.0, el bloque de la migración (y el de reportes.sql, que es el mismo).
    _volver_a_la_1_0_0(dueno)
    dueno.execute("SELECT set_config('reportes.transaccion', '', true)")
    for ruta in (MIGRACION, REPORTES):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                dueno.execute(_bloque(ruta, "existencias_anterior"))
        assert "dentro de una sola transacción" in str(error.value)
    assert lector_puede()
    assert _version(dueno) == "1.0.0"
    for nombre in ("devolver_execute", "comprobacion", "final"):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                dueno.execute(_bloque(MIGRACION, nombre))
        assert "dentro de una sola transacción" in str(error.value), nombre


# ---------------------------------------------------------------- la reversión


def test_la_reversion_se_puede_repetir_y_vuelve_la_ruta_anterior(dueno):
    _volver_a_la_1_0_0(dueno)
    una_vez = _estado(dueno)
    _volver_a_la_1_0_0(dueno)
    assert _estado(dueno) == una_vez
    rutas = {f["proconfig"][0] for f in dueno.execute(
        "SELECT proconfig FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace").fetchall()}
    assert rutas == {"search_path=pg_catalog, public"}


def test_el_codigo_nuevo_no_funciona_con_la_1_0_0_y_el_anterior_si_con_la_1_1_0(dueno):
    """Por eso el orden: primero la base, después el código. Y al revertir, primero el código."""
    columnas_1_0_0 = ("producto_id, producto, categoria, activo, es_derivado, producto_base_id, existencias, "
                      "alcanza_para, ultimo_conteo_fecha, ultimo_conteo_cantidad, ultimo_conteo_ocurrido_en")
    # El código anterior pide las columnas por su nombre (CONTRATO §5): le da igual la columna nueva.
    assert len(dueno.execute(f"SELECT {columnas_1_0_0} FROM reportes.existencias()").fetchall()) == 4
    _volver_a_la_1_0_0(dueno)
    with pytest.raises(psycopg.errors.UndefinedColumn):
        with dueno.transaction():
            ejecutar(dueno, "existencias", producto_ids=None, categoria_ids=None, orden="menos", limite=5)
    assert len(dueno.execute(f"SELECT {columnas_1_0_0} FROM reportes.existencias()").fetchall()) == 4


def test_el_lector_sigue_leyendo_despues_de_revertir(admin):
    dueno = admin
    dueno.execute("SET LOCAL ROLE audit_app_dueno")
    _volver_a_la_1_0_0(dueno)
    dueno.execute("RESET ROLE")
    dueno.execute("SET LOCAL ROLE reportes_lector")
    assert dueno.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    assert dueno.execute("SELECT count(*) AS n FROM reportes.existencias()").fetchone()["n"] == 4
    assert str(dueno.execute(
        "SELECT ganancia FROM reportes.resumen_diario('2026-11-18', '2026-11-18')").fetchone()["ganancia"]) == "146.00"
