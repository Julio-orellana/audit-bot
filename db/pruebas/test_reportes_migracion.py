"""`db/migraciones/1.1.0.sql` y su reversión (auditoría A1).

Producción pasó de la 1.0.0 a la 1.1.0 con esta migración el 1/12/2026. Aquí
se comprueba que:

* sus funciones son, letra por letra, las de la 1.1.0;
* partiendo de la 1.0.0 deja exactamente la 1.1.0 publicada y, con la 1.2.0
  y la 1.3.0 encima, lo mismo que instalar de cero;
* no se aplica sobre algo que no conoce;
* el lector conserva sus permisos y nada fuera de `reportes` cambia;
* la reversión devuelve la 1.0.0 publicada.

`db/reportes.sql` ya instala la 1.3.0. A la 1.1.0 y a la 1.0.0 se llega con
las reversiones (`reportes_migraciones.py`), que terminan comparando el md5 de
cada cuerpo con el de la versión publicada. Todo se ensaya como el dueño de
las tablas (que no es superusuario) y dentro de una transacción que se deshace.
La migración de la 1.1.0 a la 1.2.0 está en `test_reportes_migracion_1_2_0.py`.
"""

from __future__ import annotations

import hashlib
import re

import psycopg
import pytest

from reporte.datos import ejecutar
from reportes_base import (
    HUELLA, LECTOR, MIGRACION, REPORTES, REVERSION_1_2_0, REVERSION_MIGRACION, VERSION, lineas, transacciones,
)
from reportes_migraciones import (
    HUELLAS_1_0_0, HUELLAS_1_1_0, a_la_1_0_0 as _volver_a_la_1_0_0, a_la_1_1_0, bloque as _bloque, cuerpos,
    entre as _entre, estado as _estado, huellas as _huellas, migrar_a_1_1_0 as _migrar, migrar_a_1_2_0,
    migrar_a_1_3_0, version as _version,
)


def _solo_la_reversion_de_la_1_1_0(con) -> None:
    (cuerpo,) = transacciones(REVERSION_MIGRACION)
    con.execute(cuerpo)


# ---------------------------------------------------------------- el archivo


def test_las_funciones_de_la_migracion_son_copia_literal_de_reportes_sql_1_1_0():
    """`db/reportes.sql` ya es la 1.3.0. La 1.1.0 quedó copiada, letra por letra, en dos archivos:
    esta migración y la reversión de la 1.2.0. Si alguien toca uno y no el otro, esta prueba lo dice."""
    migracion = MIGRACION.read_text(encoding="utf-8")
    reversion = REVERSION_1_2_0.read_text(encoding="utf-8")
    funciones = _entre(migracion, "copia literal de db/reportes.sql, pasos 4 y 5")
    assert funciones == _entre(reversion, "copia literal de db/reportes.sql 1.1.0 (commit d0d7c40), pasos 4 y 5")
    assert _entre(migracion, "copia literal de db/reportes.sql, paso 6") == _entre(
        reversion, "copia literal de db/reportes.sql 1.1.0 (commit d0d7c40), paso 6")
    assert "1.1.0" in MIGRACION.name and "SELECT '1.1.0'::text" in funciones
    # Y son los cuerpos publicados: los mismos md5 que comprueban los dos archivos al terminar.
    assert {n: hashlib.md5(c.encode("utf-8")).hexdigest() for n, c in cuerpos(funciones).items()} == HUELLAS_1_1_0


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


def test_sobre_la_1_0_0_deja_la_1_1_0_y_con_las_siguientes_encima_lo_mismo_que_instalar_de_cero(dueno):
    de_cero = _estado(dueno)
    assert _version(dueno) == VERSION
    a_la_1_1_0(dueno)
    en_1_1_0 = _estado(dueno)
    assert _huellas(dueno) == HUELLAS_1_1_0

    _volver_a_la_1_0_0(dueno)
    assert _version(dueno) == "1.0.0"
    assert _huellas(dueno) == HUELLAS_1_0_0
    en_1_0_0 = _estado(dueno)
    assert en_1_0_0["huella"] == de_cero["huella"]  # nada fuera de `reportes` cambió
    assert {f["proname"]: f["permisos"] for f in en_1_0_0["funciones"]} == {
        f["proname"]: f["permisos"] for f in en_1_1_0["funciones"]}  # el lector sigue ejecutando las nueve
    columnas = [c.name for c in dueno.execute("SELECT * FROM reportes.existencias() LIMIT 0").description]
    assert len(columnas) == 11 and "con_compras" not in columnas

    _migrar(dueno)
    assert _version(dueno) == "1.1.0"
    assert _estado(dueno) == en_1_1_0

    # El camino completo de una base vieja: 1.0.0 → 1.1.0 → 1.2.0 → 1.3.0.
    migrar_a_1_2_0(dueno)
    migrar_a_1_3_0(dueno)
    assert _estado(dueno) == de_cero


def test_la_migracion_se_puede_repetir(dueno):
    a_la_1_1_0(dueno)
    antes = _estado(dueno)
    _migrar(dueno)
    _migrar(dueno)
    assert _estado(dueno) == antes


@pytest.mark.parametrize("ruta", [MIGRACION, REVERSION_MIGRACION], ids=["migración", "reversión"])
def test_sobre_una_version_posterior_no_se_aplica(entorno, ruta):
    """Tal como lo recibiría Neon hoy: el archivo entero, con BEGIN y COMMIT. Los dos archivos de la
    1.1.0 conocen nueve funciones; con `compras` en el esquema se detienen sin tocar nada. Para
    volver atrás se empieza por la reversión de la versión que hay."""
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        antes = _estado(con)
        with pytest.raises(psycopg.errors.RaiseException) as error:
            con.execute(ruta.read_text(encoding="utf-8"))
        assert "no tiene exactamente las nueve funciones" in str(error.value)
        con.execute("ROLLBACK")  # el BEGIN del archivo quedó abierto con el error
        assert _version(con) == VERSION
        assert _estado(con) == antes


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
    a_la_1_1_0(dueno)
    dueno.execute(
        f"""CREATE OR REPLACE FUNCTION reportes.info()
            RETURNS TABLE (version text, zona text, hora_corte_jornada integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp ROWS 1
            AS $$ SELECT '{version}'::text, 'America/Guatemala'::text, 0::integer $$"""
    )
    for aplicar_cuerpo in (_migrar, _solo_la_reversion_de_la_1_1_0):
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
    a_la_1_1_0(dueno)
    dueno.execute("CREATE FUNCTION reportes.zz_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        _migrar(dueno)
    assert "no tiene exactamente las nueve funciones" in str(error.value)


def test_no_la_ejecuta_un_rol_que_no_sea_el_dueno(admin):
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    a_la_1_1_0(admin)
    admin.execute("RESET ROLE")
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
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == VERSION


def test_existencias_no_se_borra_fuera_de_la_transaccion_del_archivo(dueno):
    """Aunque alguien siguiera después de ese primer error: sin la marca de la transacción del
    paso 0, el bloque que borra existencias() se niega, y el lector no se queda sin ella."""
    def lector_puede() -> bool:
        return dueno.execute(
            "SELECT has_function_privilege('reportes_lector', 'reportes.existencias()', 'EXECUTE') AS p"
        ).fetchone()["p"]

    # Sobre la 1.1.0, el bloque de la reversión.
    a_la_1_1_0(dueno)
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
