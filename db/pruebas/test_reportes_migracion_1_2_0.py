"""`db/migraciones/1.2.0.sql` y su reversión (feature 006: `reportes.compras`).

Producción está en la 1.1.0. No se vuelve a aplicar `db/reportes.sql`: se
aplica la migración. Aquí se comprueba que:

* sus diez funciones son, letra por letra, las de `db/reportes.sql`, y las
  de la reversión, las de la 1.1.0 publicada;
* de las nueve que había, ocho no cambian y `info()` solo cambia de versión;
* partiendo de la 1.1.0 deja exactamente lo mismo que instalar de cero;
* no se aplica sobre algo que no conoce;
* el lector conserva lo que ejecutaba y gana `compras`, y nada fuera de
  `reportes` cambia (la huella de Audit App);
* la reversión devuelve la 1.1.0 publicada y se puede volver a migrar.

A la 1.1.0 se llega con la propia reversión, que termina comparando el md5 de
los nueve cuerpos con los de la 1.1.0. Todo se ensaya como el dueño de las
tablas (que no es superusuario) y dentro de una transacción que se deshace;
las pruebas que usan el archivo con su COMMIT dejan la base como estaba.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import re
import shutil
import subprocess

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict

from reporte.datos import ejecutar
from reportes_base import (
    FUNCIONES, HUELLA, LECTOR, MIGRACION, MIGRACION_1_2_0, REPORTES, REVERSION_1_2_0, ROL_LECTOR, VERSION, aplicar,
    lineas, transacciones,
)
from reportes_migraciones import (
    HUELLAS_1_1_0, HUELLAS_1_2_0, a_la_1_1_0, bloque, clases_de_sentencia, cuerpos, entre, estado, huellas,
    lector_ejecuta, migrar_a_1_2_0, pasos_de_reportes, revertir_la_1_2_0, version,
)

NUEVE = sorted(HUELLAS_1_1_0)
DIEZ = sorted(HUELLAS_1_2_0)

# Las listas `('función', 'md5')` que comprueban los archivos.
LISTA_DE_HUELLAS = re.compile(r"\('(\w+)', '([0-9a-f]{32})'\)")


def _listas_de_huellas(ruta) -> list[dict[str, str]]:
    """Cada lista `VALUES ('función', 'md5'), …` de un archivo, en orden."""
    texto = ruta.read_text(encoding="utf-8")
    return [dict(LISTA_DE_HUELLAS.findall(lista)) for lista in re.findall(r"LEFT JOIN \(VALUES\n(.*?)\n\s*\) AS e\(", texto, re.S)]


def _reemplazar_info(con, version_nueva: str) -> None:
    con.execute(
        f"""CREATE OR REPLACE FUNCTION reportes.info()
            RETURNS TABLE (version text, zona text, hora_corte_jornada integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp ROWS 1
            AS $$ SELECT '{version_nueva}'::text, 'America/Guatemala'::text, 0::integer $$"""
    )


# ---------------------------------------------------------------- los archivos


def test_la_base_de_pruebas_se_instala_en_la_version_de_reportes_sql(dueno):
    assert VERSION == "1.2.0" == version(dueno)
    assert f"SELECT '{VERSION}'::text" in REPORTES.read_text(encoding="utf-8")
    assert huellas(dueno) == HUELLAS_1_2_0


def test_las_funciones_de_la_migracion_son_copia_literal_de_reportes_sql():
    """Si alguien corrige una función en un archivo y no en el otro, esta prueba lo dice."""
    funciones, comprobacion = pasos_de_reportes(REPORTES.read_text(encoding="utf-8"))
    migracion = MIGRACION_1_2_0.read_text(encoding="utf-8")
    assert entre(migracion, "copia literal de db/reportes.sql, pasos 4 y 5") == funciones
    assert entre(migracion, "copia literal de db/reportes.sql, paso 6") == comprobacion
    assert VERSION in MIGRACION_1_2_0.name


def test_las_funciones_de_la_reversion_son_copia_literal_de_la_1_1_0():
    """La 1.1.0 está copiada en `db/migraciones/1.1.0.sql`, que es lo que se aplicó en producción."""
    publicada = MIGRACION.read_text(encoding="utf-8")
    reversion = REVERSION_1_2_0.read_text(encoding="utf-8")
    funciones = entre(reversion, "copia literal de db/reportes.sql 1.1.0 (commit d0d7c40), pasos 4 y 5")
    assert funciones == entre(publicada, "copia literal de db/reportes.sql, pasos 4 y 5")
    assert entre(reversion, "copia literal de db/reportes.sql 1.1.0 (commit d0d7c40), paso 6") == entre(
        publicada, "copia literal de db/reportes.sql, paso 6")
    assert "SELECT '1.1.0'::text" in funciones and "reportes.compras" not in funciones


def test_los_diez_cuerpos_coinciden_con_reportes_sql(dueno):
    """El texto de `db/reportes.sql`, el de la migración, lo instalado y las huellas que se comprueban."""
    en_reportes = cuerpos(REPORTES.read_text(encoding="utf-8"))
    en_migracion = cuerpos(MIGRACION_1_2_0.read_text(encoding="utf-8"))
    instalados = {f["proname"]: f["prosrc"] for f in dueno.execute(
        "SELECT proname, prosrc FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace").fetchall()}
    assert sorted(en_reportes) == DIEZ == sorted(FUNCIONES)
    assert en_migracion == en_reportes == instalados
    md5 = {n: hashlib.md5(c.encode("utf-8")).hexdigest() for n, c in en_reportes.items()}
    assert md5 == HUELLAS_1_2_0 == huellas(dueno)
    # La migración parte de las huellas de la 1.1.0 (paso 0) y termina en las de la 1.2.0 (paso 7).
    assert _listas_de_huellas(MIGRACION_1_2_0) == [HUELLAS_1_1_0, HUELLAS_1_2_0]
    # La reversión termina en las de la 1.1.0, las mismas con las que terminó su migración.
    assert _listas_de_huellas(REVERSION_1_2_0) == [HUELLAS_1_1_0]
    assert _listas_de_huellas(MIGRACION)[-1] == HUELLAS_1_1_0


def test_de_las_nueve_funciones_que_habia_solo_cambia_la_version_de_info():
    """La regla de esta versión: ningún cuerpo existente cambia. `info()` dice 1.2.0 y nada más."""
    antes = cuerpos(entre(MIGRACION.read_text(encoding="utf-8"), "copia literal de db/reportes.sql, pasos 4 y 5"))
    ahora = cuerpos(REPORTES.read_text(encoding="utf-8"))
    assert sorted(antes) == NUEVE
    assert {n for n in NUEVE if antes[n] != ahora[n]} == {"info"}
    assert ahora["info"] == antes["info"].replace("'1.1.0'", "'1.2.0'")
    assert {n: h for n, h in HUELLAS_1_2_0.items() if HUELLAS_1_1_0.get(n) != h}.keys() == {"info", "compras"}
    # Tampoco cambia su firma, su comentario ni cómo se crean: fuera de `compras`, de la versión y
    # del número de funciones, los pasos 4 y 5 de los dos archivos son el mismo texto.
    de_la_1_1_0 = entre(MIGRACION.read_text(encoding="utf-8"), "copia literal de db/reportes.sql, pasos 4 y 5")
    de_la_1_2_0 = entre(MIGRACION_1_2_0.read_text(encoding="utf-8"), "copia literal de db/reportes.sql, pasos 4 y 5")
    i = de_la_1_2_0.index("\n-- 4.10 compras")
    j = de_la_1_2_0.index("$cuerpo$;\n", de_la_1_2_0.index("CREATE OR REPLACE FUNCTION reportes.compras")) + len("$cuerpo$;\n")
    sin_compras = de_la_1_2_0[:i] + de_la_1_2_0[j:]
    sin_compras = "".join(linea for linea in sin_compras.splitlines(keepends=True)
                          if "reportes.compras(timestamptz)" not in linea)
    assert sin_compras.replace("1.2.0", "1.1.0") == de_la_1_1_0


@pytest.mark.parametrize("ruta", [MIGRACION_1_2_0, REVERSION_1_2_0], ids=["migración", "reversión"])
def test_no_toca_roles_ni_tablas_ni_crea_dependencias(ruta):
    """Solo funciones: nada de BEGIN ATOMIC, tablas, índices, vistas, roles ni permisos sobre `public`."""
    (cuerpo,) = transacciones(ruta)
    sql = re.sub(r"--[^\n]*", "", cuerpo)
    assert clases_de_sentencia(cuerpo) <= {
        "SAVEPOINT REPORTES_EN_UNA_SOLA_TRANSACCION", "DO ''", "CREATE OR", "REVOKE ALL", "GRANT CREATE",
        "ALTER FUNCTION", "REVOKE CREATE", "COMMENT ON"}
    assert "BEGIN ATOMIC" not in sql.upper()
    assert not re.search(r"\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|VIEW|MATERIALIZED|TRIGGER|ROLE|SCHEMA|EXTENSION)\b",
                         sql, re.I)
    assert not re.search(r"\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE)\b", sql, re.I)
    # Los únicos GRANT y REVOKE, también dentro de los bloques DO, son sobre el esquema y las funciones de `reportes`.
    permisos = re.findall(r"\b(?:GRANT|REVOKE)\b[^;]*", sql, re.I)
    assert permisos
    for permiso in permisos:
        assert re.search(r"ON (SCHEMA reportes|FUNCTION reportes\.)", permiso), permiso
    # Lo que se borra: en la migración, nada nuevo (el bloque heredado de existencias(), que aquí no
    # actúa); en la reversión, además, `compras`.
    borrados = re.findall(r"\bDROP\s+\w+\s+[\w.]+", sql, re.I)
    esperados = ["DROP FUNCTION reportes.existencias"]
    assert borrados == (esperados if ruta == MIGRACION_1_2_0 else ["DROP FUNCTION reportes.compras"] + esperados)


def test_el_unico_permiso_nuevo_es_execute_en_compras_para_el_lector():
    (cuerpo,) = transacciones(MIGRACION_1_2_0)
    al_lector = re.findall(r"GRANT [^;']*TO reportes_lector", cuerpo)
    assert al_lector == ["GRANT EXECUTE ON FUNCTION reportes.compras(timestamptz) TO reportes_lector"]
    (reversion,) = transacciones(REVERSION_1_2_0)
    assert "TO reportes_lector" not in reversion


# ---------------------------------------------------------------- 1.1.0 → 1.2.0


def test_sobre_la_1_1_0_deja_lo_mismo_que_instalar_de_cero(dueno, entorno):
    de_cero = estado(dueno)
    assert version(dueno) == "1.2.0"

    a_la_1_1_0(dueno)
    assert version(dueno) == "1.1.0"
    assert huellas(dueno) == HUELLAS_1_1_0  # la que está en producción desde el 1/12/2026
    en_1_1_0 = estado(dueno)
    assert en_1_1_0["huella"] == de_cero["huella"] == entorno.huella_inicial  # nada fuera de `reportes` cambió
    assert [f["proname"] for f in en_1_1_0["funciones"]] == NUEVE
    assert {f["proname"]: f["permisos"] for f in en_1_1_0["funciones"]} == {
        f["proname"]: f["permisos"] for f in de_cero["funciones"] if f["proname"] != "compras"}
    assert lector_ejecuta(dueno) == NUEVE

    migrar_a_1_2_0(dueno)
    assert version(dueno) == "1.2.0"
    assert estado(dueno) == de_cero
    assert lector_ejecuta(dueno) == DIEZ


def test_las_ocho_funciones_que_no_cambian_dan_lo_mismo_antes_y_despues(dueno):
    """Mismo cuerpo, mismos números: las lecturas del PDF y del bot no se enteran de la migración."""
    lecturas = {
        "productos": "SELECT * FROM reportes.productos()",
        "existencias": "SELECT * FROM reportes.existencias()",
        "ventas": "SELECT * FROM reportes.ventas('2026-11-01', '2026-11-30') ORDER BY movimiento_id",
        "perdidas": "SELECT * FROM reportes.perdidas('2026-11-01', '2026-11-30') ORDER BY movimiento_id",
        "resumen_diario": "SELECT * FROM reportes.resumen_diario('2026-11-01', '2026-11-30')",
        "para_revisar": "SELECT * FROM reportes.para_revisar('2026-11-01', '2026-11-30')",
        "corte_datos": "SELECT * FROM reportes.corte_datos()",
        "normalizar": "SELECT reportes.normalizar('Ron  Zacapà') AS texto",
    }
    a_la_1_1_0(dueno)
    antes = {nombre: dueno.execute(consulta).fetchall() for nombre, consulta in lecturas.items()}
    assert all(antes.values())
    migrar_a_1_2_0(dueno)
    assert {nombre: dueno.execute(consulta).fetchall() for nombre, consulta in lecturas.items()} == antes


def test_la_migracion_se_puede_repetir(dueno):
    antes = estado(dueno)
    migrar_a_1_2_0(dueno)
    migrar_a_1_2_0(dueno)
    assert estado(dueno) == antes


def test_el_archivo_completo_con_su_transaccion_no_cambia_una_base_ya_migrada(entorno):
    """Tal como lo recibe Neon: el archivo entero, con BEGIN y COMMIT, dos veces."""
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        antes = estado(con)
    aplicar(entorno.dueno, MIGRACION_1_2_0)
    aplicar(entorno.dueno, MIGRACION_1_2_0)
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        assert estado(con) == antes
    with psycopg.connect(entorno.lector) as con:
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.2.0"
        assert con.execute("SELECT count(*) FROM reportes.compras('-infinity')").fetchone()[0] == 2


def test_reversion_migracion_y_rol_lector_con_sus_archivos_completos(entorno):
    """El ensayo de la rama de prueba, con COMMIT de verdad: 1.2.0 → 1.1.0 → 1.2.0 → rol lector.
    En cada paso se lee como `reportes_lector`, en su propia conexión. Al final todo queda como estaba."""
    def leer(consulta: str):
        with psycopg.connect(entorno.lector) as con:
            return con.execute(consulta).fetchall()

    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        de_cero = estado(con)
    try:
        aplicar(entorno.dueno, REVERSION_1_2_0)
        assert leer("SELECT version FROM reportes.info()") == [("1.1.0",)]
        assert leer("SELECT count(*) FROM reportes.existencias() WHERE con_compras") == [(3,)]
        with pytest.raises(psycopg.errors.UndefinedFunction):
            leer("SELECT count(*) FROM reportes.compras('-infinity')")
        # El rol-solo-lectura.sql de esta versión pide las diez: sobre la 1.1.0 se detiene y lo dice.
        with pytest.raises(psycopg.errors.RaiseException) as error:
            aplicar(entorno.dueno, ROL_LECTOR)
        assert "faltan funciones del contrato: reportes.compras(timestamp with time zone)" in str(error.value)
        assert "db/migraciones/" in str(error.value)

        aplicar(entorno.dueno, MIGRACION_1_2_0)
        assert leer("SELECT version FROM reportes.info()") == [("1.2.0",)]
        assert leer("SELECT lote_id, existencias_despues FROM reportes.compras('-infinity')") == [(1, 100), (2, 24)]
        aplicar(entorno.dueno, ROL_LECTOR)
        assert leer("SELECT lote_id, existencias_despues FROM reportes.compras('-infinity')") == [(1, 100), (2, 24)]
    finally:
        aplicar(entorno.dueno, MIGRACION_1_2_0)
        aplicar(entorno.dueno, ROL_LECTOR)
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        assert estado(con) == de_cero
        assert tuple(lineas(con, HUELLA)) == entorno.huella_inicial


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
        [psql, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", str(MIGRACION_1_2_0)],
        env=entorno_psql, capture_output=True, text=True, check=False,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert "ERROR" not in resultado.stderr
    assert "reportes 1.2.0 aplicado: 10 funciones a nombre de reportes_definidor." in resultado.stderr
    assert "Migración a reportes 1.2.0 aplicada. reportes_lector ejecuta 10 de 10 funciones." in resultado.stderr
    # Las comprobaciones M1 a M3 que siguen al COMMIT: la versión, las diez funciones y los lotes.
    assert re.search(r"^\s*1\.2\.0\s*$", resultado.stdout, re.M)
    for nombre, huella in HUELLAS_1_2_0.items():
        assert re.search(rf"^\s*{nombre}\s*\|\s*{huella}\s*\|.*reportes_definidor\s*\|\s*t\s*\|\s*f\s*$",
                         resultado.stdout, re.M), nombre
    assert re.search(r"^\s*2\s*\|\s*0\s*$", resultado.stdout, re.M)


# ---------------------------------------------------------------- el lector


def test_el_lector_conserva_lo_que_ejecutaba_y_gana_compras(admin):
    admin.execute("SET LOCAL ROLE audit_app_dueno")  # quien migra en Neon: el dueño, sin ser superusuario
    a_la_1_1_0(admin)
    assert lector_ejecuta(admin) == NUEVE
    migrar_a_1_2_0(admin)
    admin.execute("RESET ROLE")
    assert lector_ejecuta(admin) == DIEZ
    f = admin.execute("""
        SELECT has_function_privilege('reportes_lector', 'reportes.compras(timestamptz)', 'EXECUTE') AS lector,
               has_function_privilege('public', 'reportes.compras(timestamptz)', 'EXECUTE') AS publico,
               pg_get_userbyid(proowner) AS dueno, proconfig, prosecdef, provolatile, prosqlbody IS NULL AS texto,
               proacl::text AS permisos
          FROM pg_proc WHERE oid = 'reportes.compras(timestamptz)'::regprocedure
    """).fetchone()
    assert f == {"lector": True, "publico": False, "dueno": "reportes_definidor",
                 "proconfig": ["search_path=pg_catalog, pg_temp"], "prosecdef": True, "provolatile": "s",
                 "texto": True,
                 "permisos": "{reportes_definidor=X/reportes_definidor,reportes_lector=X/reportes_definidor}"}
    # Y la usa de verdad, sin poder leer la tabla de la que sale.
    admin.execute("SET LOCAL ROLE reportes_lector")
    assert admin.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    assert [(c["lote_id"], c["existencias_despues"]) for c in admin.execute(
        "SELECT * FROM reportes.compras('-infinity')").fetchall()] == [(1, 100), (2, 24)]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        with admin.transaction():
            admin.execute("SELECT count(*) FROM public.inventario_lotecompra")


def test_si_el_lector_no_tenia_permisos_la_migracion_no_se_los_da(dueno):
    """Fase en la que todavía no se aplicó `rol-solo-lectura.sql`: la migración no lo adelanta."""
    a_la_1_1_0(dueno)
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    migrar_a_1_2_0(dueno)
    assert version(dueno) == "1.2.0"
    assert lector_ejecuta(dueno) == []
    # Lo da después `rol-solo-lectura.sql`, que ya conoce las diez.
    (cuerpo,) = transacciones(ROL_LECTOR)
    dueno.execute(cuerpo)
    assert lector_ejecuta(dueno) == DIEZ


def test_si_el_lector_ejecutaba_solo_algunas_no_se_aplica(dueno):
    """Ni todas ni ninguna: no es un estado que la migración conozca. No adivina; se detiene."""
    a_la_1_1_0(dueno)
    dueno.execute("REVOKE EXECUTE ON FUNCTION reportes.ventas(date, date) FROM reportes_lector")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_2_0(dueno)
    assert "reportes_lector puede ejecutar 8 de las nueve funciones" in str(error.value)
    assert version(dueno) == "1.1.0" and huellas(dueno) == HUELLAS_1_1_0


def test_repetirla_sobre_la_1_2_0_no_le_quita_ni_le_da_nada_al_lector(dueno):
    dueno.execute("REVOKE EXECUTE ON FUNCTION reportes.compras(timestamptz) FROM reportes_lector")
    migrar_a_1_2_0(dueno)  # ejecutaba las otras nueve: vuelve a ganar `compras`
    assert lector_ejecuta(dueno) == DIEZ
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    migrar_a_1_2_0(dueno)  # no ejecutaba ninguna: sigue sin ninguna
    assert lector_ejecuta(dueno) == []


def test_no_quedan_dependencias_ni_cambia_la_huella_de_audit_app(dueno, entorno):
    a_la_1_1_0(dueno)
    assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
    migrar_a_1_2_0(dueno)
    dependencias = dueno.execute(
        """SELECT count(*) AS n
             FROM pg_depend d JOIN pg_proc p ON p.oid = d.objid
            WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_class'::regclass
              AND p.pronamespace = 'reportes'::regnamespace"""
    ).fetchone()
    assert dependencias["n"] == 0
    assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
    # El ensayo de CA-11 sigue pasando sobre lo migrado, también con las tablas que lee `compras`.
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN motivo TYPE varchar(300)")
    dueno.execute("ALTER TABLE public.inventario_lotecompra ALTER COLUMN cantidad TYPE bigint")
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN cantidad TYPE bigint")
    dueno.execute("ALTER TABLE public.inventario_producto ALTER COLUMN factor_equivalencia TYPE bigint")
    assert dueno.execute("SELECT count(*) AS n FROM reportes.existencias()").fetchone()["n"] == 4
    assert [c["existencias_despues"] for c in dueno.execute(
        "SELECT existencias_despues FROM reportes.compras('-infinity')").fetchall()] == [100, 24]


# ---------------------------------------------------------------- lo que no acepta


def test_no_se_aplica_sobre_una_1_1_0_con_un_cuerpo_distinto(dueno):
    a_la_1_1_0(dueno)
    _reemplazar_info(dueno, "1.1.0")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_2_0(dueno)
    assert "no es el de la 1.1.0 publicada: info" in str(error.value)
    assert version(dueno) == "1.1.0"  # no se tocó nada
    assert sorted(huellas(dueno)) == NUEVE


@pytest.mark.parametrize("otra", ["0.9.0", "1.0.0", "1.3.0", "2.0.0"])
def test_no_se_aplica_sobre_otra_version(dueno, otra):
    """La 1.0.0 tampoco: pasa antes por `db/migraciones/1.1.0.sql`."""
    a_la_1_1_0(dueno)
    _reemplazar_info(dueno, otra)
    for aplicar_cuerpo in (migrar_a_1_2_0, revertir_la_1_2_0):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                aplicar_cuerpo(dueno)
        assert f"La base tiene la versión {otra}" in str(error.value)
    assert sorted(huellas(dueno)) == NUEVE


def test_no_se_aplica_sobre_la_1_0_0_publicada(dueno):
    from reportes_migraciones import HUELLAS_1_0_0, a_la_1_0_0

    a_la_1_0_0(dueno)
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_2_0(dueno)
    assert "parte de reportes 1.1.0 (o repite la 1.2.0). La base tiene la versión 1.0.0" in str(error.value)
    assert huellas(dueno) == HUELLAS_1_0_0


def test_no_se_aplica_donde_no_esta_reportes(dueno):
    dueno.execute("DROP SCHEMA reportes CASCADE")
    for aplicar_cuerpo in (migrar_a_1_2_0, revertir_la_1_2_0):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                aplicar_cuerpo(dueno)
        assert "no está instalado el esquema reportes" in str(error.value)


def test_no_se_aplica_si_falta_o_sobra_una_funcion(dueno):
    # Sobre la 1.2.0, una de más.
    with dueno.transaction(force_rollback=True):
        dueno.execute("CREATE FUNCTION reportes.zz_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
        for aplicar_cuerpo in (migrar_a_1_2_0, revertir_la_1_2_0):
            with pytest.raises(psycopg.errors.RaiseException) as error:
                with dueno.transaction():
                    aplicar_cuerpo(dueno)
            assert "no tiene exactamente las diez funciones" in str(error.value)
    # Sobre la 1.1.0, una de más y una de menos.
    a_la_1_1_0(dueno)
    with dueno.transaction(force_rollback=True):
        dueno.execute("CREATE FUNCTION reportes.zz_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                migrar_a_1_2_0(dueno)
        assert "no tiene exactamente las nueve funciones de esa versión" in str(error.value)
    dueno.execute("DROP FUNCTION reportes.corte_datos()")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_2_0(dueno)
    assert "no tiene exactamente las nueve funciones de esa versión" in str(error.value)


def test_no_la_ejecuta_un_rol_que_no_sea_el_dueno(admin):
    admin.execute("CREATE ROLE zz_ajeno NOLOGIN")
    admin.execute("GRANT USAGE ON SCHEMA reportes TO zz_ajeno")
    admin.execute("GRANT EXECUTE ON FUNCTION reportes.info() TO zz_ajeno")
    for rol, mensaje in (("zz_ajeno", "no puede actuar como reportes_definidor"),
                         ("reportes_lector", "no lo ejecuta reportes_lector")):
        for aplicar_cuerpo in (migrar_a_1_2_0, revertir_la_1_2_0):
            with pytest.raises(psycopg.errors.RaiseException) as error:
                with admin.transaction():
                    admin.execute(psycopg.sql.SQL("SET LOCAL ROLE {}").format(psycopg.sql.Identifier(rol)))
                    aplicar_cuerpo(admin)
            assert mensaje in str(error.value), rol
    assert version(admin) == "1.2.0"


@pytest.mark.parametrize("funcion", ["info", "compras", "existencias"])
def test_si_el_texto_llega_cambiado_se_deshace_todo(dueno, funcion):
    """Un pegado que altera un cuerpo (aquí, un espacio de más) no pasa la comprobación final."""
    a_la_1_1_0(dueno)
    (cuerpo,) = transacciones(MIGRACION_1_2_0)
    marca = {"info": "  SELECT '1.2.0'::text,\n", "compras": "  WITH nuevos AS (\n",
             "existencias": "  WITH RECURSIVE\n  compras AS (\n"}[funcion]
    alterado = cuerpo.replace(marca, " " + marca, 1)
    assert cuerpo.count(marca) == 1 and alterado != cuerpo
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            dueno.execute(alterado)
    assert f"no quedó igual al de la versión 1.2.0: {funcion}" in str(error.value)
    assert version(dueno) == "1.1.0"
    assert huellas(dueno) == HUELLAS_1_1_0


# ---------------------------------------------------------------- entero y en una sola transacción


@pytest.mark.parametrize("ruta", [MIGRACION_1_2_0, REVERSION_1_2_0], ids=["migración", "reversión"])
def test_partido_en_sentencias_sueltas_se_detiene_antes_de_cambiar_nada(entorno, ruta):
    """Si una herramienta manda cada sentencia por separado, la primera ya falla."""
    (cuerpo,) = transacciones(ruta)
    primera = next(s.strip() for s in re.sub(r"--[^\n]*", "", cuerpo).split(";") if s.strip())
    assert primera == "SAVEPOINT reportes_en_una_sola_transaccion"
    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        with pytest.raises(psycopg.errors.NoActiveSqlTransaction):
            con.execute(primera)
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.2.0"


def test_los_bloques_que_borran_o_dan_permisos_no_actuan_fuera_de_la_transaccion_del_archivo(dueno):
    """Aunque alguien siguiera después de ese primer error: sin la marca de la transacción del
    paso 0, ni se borra `compras`, ni se da el permiso, ni pasan las comprobaciones."""
    dueno.execute("SELECT set_config('reportes.transaccion', '', true)")
    casos = [(REVERSION_1_2_0, "compras_fuera"), (REVERSION_1_2_0, "final"), (MIGRACION_1_2_0, "lector_compras"),
             (MIGRACION_1_2_0, "existencias_anterior"), (MIGRACION_1_2_0, "devolver_execute"),
             (MIGRACION_1_2_0, "comprobacion"), (MIGRACION_1_2_0, "final")]
    for ruta, nombre in casos:
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                dueno.execute(bloque(ruta, nombre))
        assert "dentro de una sola transacción" in str(error.value), nombre
    assert lector_ejecuta(dueno) == DIEZ
    assert version(dueno) == "1.2.0"


def test_el_bloque_heredado_de_existencias_no_borra_nada_en_esta_migracion(dueno):
    """La copia de `reportes.sql` trae el bloque que en la 1.1.0 borraba la `existencias()` anterior.
    Sobre la 1.1.0 no actúa: la función conserva su identidad (mismo oid) y sus permisos."""
    a_la_1_1_0(dueno)
    antes = dueno.execute("SELECT 'reportes.existencias()'::regprocedure::oid AS oid").fetchone()["oid"]
    migrar_a_1_2_0(dueno)
    assert dueno.execute("SELECT 'reportes.existencias()'::regprocedure::oid AS oid").fetchone()["oid"] == antes


# ---------------------------------------------------------------- la reversión y la reaplicación


def test_la_reversion_se_puede_repetir(dueno):
    revertir_la_1_2_0(dueno)
    una_vez = estado(dueno)
    assert version(dueno) == "1.1.0" and huellas(dueno) == HUELLAS_1_1_0
    assert dueno.execute("SELECT to_regprocedure('reportes.compras(timestamptz)') IS NULL AS falta").fetchone()["falta"]
    revertir_la_1_2_0(dueno)
    assert estado(dueno) == una_vez
    assert lector_ejecuta(dueno) == NUEVE


def test_revertir_y_volver_a_aplicar_las_veces_que_haga_falta(dueno, entorno):
    de_cero = estado(dueno)
    for _ in range(3):
        revertir_la_1_2_0(dueno)
        assert version(dueno) == "1.1.0" and huellas(dueno) == HUELLAS_1_1_0
        assert lector_ejecuta(dueno) == NUEVE
        assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
        migrar_a_1_2_0(dueno)
        assert estado(dueno) == de_cero
        assert lector_ejecuta(dueno) == DIEZ


def test_la_reversion_no_le_da_al_lector_lo_que_no_tenia(dueno):
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    revertir_la_1_2_0(dueno)
    assert lector_ejecuta(dueno) == []
    # Tampoco exige que las tuviera todas: conserva las que ejecutaba.
    migrar_a_1_2_0(dueno)
    dueno.execute("GRANT EXECUTE ON FUNCTION reportes.info(), reportes.compras(timestamptz) TO reportes_lector")
    revertir_la_1_2_0(dueno)
    assert lector_ejecuta(dueno) == ["info"]


def test_el_codigo_nuevo_no_funciona_con_la_1_1_0_y_el_de_hoy_si_con_la_1_2_0(dueno):
    """Por eso el orden: primero la base, después el código. Y al revertir, primero el código."""
    desde = dt.datetime(2026, 11, 1, tzinfo=dt.timezone.utc)
    assert len(ejecutar(dueno, "compras_desde", desde=desde)) == 2
    # Lo que leen hoy el PDF y el bot funciona igual con la 1.2.0…
    assert len(ejecutar(dueno, "existencias", producto_ids=None, categoria_ids=None, orden="menos", limite=5)) == 2
    assert ejecutar(dueno, "resumen", desde="2026-11-18", hasta="2026-11-18")[0]["ganancia"] == 146
    revertir_la_1_2_0(dueno)
    # …y con la 1.1.0. La consulta nueva, no.
    assert len(ejecutar(dueno, "existencias", producto_ids=None, categoria_ids=None, orden="menos", limite=5)) == 2
    assert ejecutar(dueno, "resumen", desde="2026-11-18", hasta="2026-11-18")[0]["ganancia"] == 146
    with pytest.raises(psycopg.errors.UndefinedFunction):
        with dueno.transaction():
            ejecutar(dueno, "compras_desde", desde=desde)


def test_el_lector_sigue_leyendo_despues_de_revertir(admin):
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    revertir_la_1_2_0(admin)
    admin.execute("RESET ROLE")
    admin.execute("SET LOCAL ROLE reportes_lector")
    assert admin.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    assert admin.execute("SELECT version FROM reportes.info()").fetchone()["version"] == "1.1.0"
    assert admin.execute("SELECT count(*) AS n FROM reportes.existencias() WHERE con_compras").fetchone()["n"] == 3
    assert str(admin.execute(
        "SELECT ganancia FROM reportes.resumen_diario('2026-11-18', '2026-11-18')").fetchone()["ganancia"]) == "146.00"
