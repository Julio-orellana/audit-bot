"""`db/migraciones/1.3.0.sql` y su reversión (auditoría A1: A11, A14, A15 y A18).

Producción está en la 1.2.0. No se vuelve a aplicar `db/reportes.sql`: se
aplica la migración. Aquí se comprueba que:

* sus diez funciones son, letra por letra, las de `db/reportes.sql`, y las
  de la reversión, las de la 1.2.0 publicada;
* cambian cinco cuerpos (`info`, `ventas`, `perdidas`, `resumen_diario` y
  `para_revisar`) y los otros cinco no;
* `ventas` y `perdidas` se borran y se vuelven a crear con dos parámetros
  más, y quedan con su dueño, su ruta, sin EXECUTE para PUBLIC y con el
  EXECUTE que tenía el lector;
* partiendo de la 1.2.0 deja exactamente lo mismo que instalar de cero;
* no se aplica sobre algo que no conoce;
* el lector ejecuta lo mismo que ejecutaba y no lee tablas, y nada fuera de
  `reportes` cambia (la huella de Audit App);
* la reversión devuelve la 1.2.0 publicada y se puede volver a migrar.

A la 1.2.0 se llega con la propia reversión, que termina comparando el md5 de
los diez cuerpos con los de la 1.2.0. Todo se ensaya como el dueño de las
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
    FUNCIONES, HUELLA, LECTOR, LLEGADA, MIGRACION_1_2_0, MIGRACION_1_3_0, REPORTES, REVERSION_1_3_0, ROL_LECTOR,
    VERSION, aplicar, lineas, transacciones,
)
from reportes_migraciones import (
    HUELLAS_1_1_0, HUELLAS_1_2_0, HUELLAS_1_3_0, a_la_1_1_0, a_la_1_2_0, bloque, clases_de_sentencia, cuerpos, entre,
    estado, huellas, lector_ejecuta, migrar_a_1_2_0, migrar_a_1_3_0, pasos_de_reportes, revertir_la_1_3_0, version,
)

DIEZ = sorted(HUELLAS_1_3_0)
CAMBIAN = {"info", "ventas", "perdidas", "resumen_diario", "para_revisar"}

CUATRO = "date, date, timestamptz, timestamptz"
VENTAS_NUEVA, PERDIDAS_NUEVA = f"reportes.ventas({CUATRO})", f"reportes.perdidas({CUATRO})"
VENTAS_ANTERIOR, PERDIDAS_ANTERIOR = "reportes.ventas(date, date)", "reportes.perdidas(date, date)"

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


def _firmas(con) -> dict[str, str]:
    return {f["proname"]: f["parametros"] for f in con.execute(
        """SELECT proname, pg_get_function_identity_arguments(oid) AS parametros
             FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace"""
    ).fetchall()}


def _como_queda(con, firma: str) -> dict:
    """Dueño, ruta, seguridad y permisos de una función, tal como los exige el contrato."""
    return con.execute(
        """SELECT pg_get_userbyid(proowner) AS dueno, proconfig, prosecdef, provolatile, prosqlbody IS NULL AS texto,
                  l.lanname AS lenguaje, proacl::text AS permisos, pronargdefaults AS por_defecto,
                  has_function_privilege('reportes_lector', p.oid, 'EXECUTE') AS lector,
                  has_function_privilege('public', p.oid, 'EXECUTE') AS publico
             FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
            WHERE p.oid = %s::regprocedure""", (firma,)).fetchone()


COMO_DEBE_QUEDAR = {
    "dueno": "reportes_definidor", "proconfig": ["search_path=pg_catalog, pg_temp"], "prosecdef": True,
    "provolatile": "s", "texto": True, "lenguaje": "sql",
    "permisos": "{reportes_definidor=X/reportes_definidor,reportes_lector=X/reportes_definidor}",
    "por_defecto": 2, "lector": True, "publico": False,
}


# ---------------------------------------------------------------- los archivos


def test_la_base_de_pruebas_se_instala_en_la_version_de_reportes_sql(dueno):
    assert VERSION == "1.3.0" == version(dueno)
    assert f"SELECT '{VERSION}'::text" in REPORTES.read_text(encoding="utf-8")
    assert huellas(dueno) == HUELLAS_1_3_0
    assert _firmas(dueno) == FUNCIONES


def test_las_funciones_de_la_migracion_son_copia_literal_de_reportes_sql():
    """Si alguien corrige una función en un archivo y no en el otro, esta prueba lo dice."""
    funciones, comprobacion = pasos_de_reportes(REPORTES.read_text(encoding="utf-8"))
    migracion = MIGRACION_1_3_0.read_text(encoding="utf-8")
    assert entre(migracion, "copia literal de db/reportes.sql, pasos 4 y 5") == funciones
    assert entre(migracion, "copia literal de db/reportes.sql, paso 6") == comprobacion
    assert VERSION in MIGRACION_1_3_0.name


def test_las_funciones_de_la_reversion_son_copia_literal_de_la_1_2_0():
    """La 1.2.0 está copiada en `db/migraciones/1.2.0.sql`, que es lo que se aplicó en producción."""
    publicada = MIGRACION_1_2_0.read_text(encoding="utf-8")
    reversion = REVERSION_1_3_0.read_text(encoding="utf-8")
    funciones = entre(reversion, "copia literal de db/reportes.sql 1.2.0 (commit c97ef93), pasos 4 y 5")
    assert funciones == entre(publicada, "copia literal de db/reportes.sql, pasos 4 y 5")
    assert entre(reversion, "copia literal de db/reportes.sql 1.2.0 (commit c97ef93), paso 6") == entre(
        publicada, "copia literal de db/reportes.sql, paso 6")
    assert "SELECT '1.2.0'::text" in funciones and "llegada_desde" not in funciones


def test_los_diez_cuerpos_coinciden_con_reportes_sql(dueno):
    """El texto de `db/reportes.sql`, el de la migración, lo instalado y las huellas que se comprueban."""
    en_reportes = cuerpos(REPORTES.read_text(encoding="utf-8"))
    en_migracion = cuerpos(MIGRACION_1_3_0.read_text(encoding="utf-8"))
    instalados = {f["proname"]: f["prosrc"] for f in dueno.execute(
        "SELECT proname, prosrc FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace").fetchall()}
    assert sorted(en_reportes) == DIEZ == sorted(FUNCIONES)
    assert en_migracion == en_reportes == instalados
    md5 = {n: hashlib.md5(c.encode("utf-8")).hexdigest() for n, c in en_reportes.items()}
    assert md5 == HUELLAS_1_3_0 == huellas(dueno)
    # La migración parte de las huellas de la 1.2.0 (paso 0) y termina en las de la 1.3.0 (paso 7).
    assert _listas_de_huellas(MIGRACION_1_3_0) == [HUELLAS_1_2_0, HUELLAS_1_3_0]
    # La reversión termina en las de la 1.2.0, las mismas con las que terminó su migración.
    assert _listas_de_huellas(REVERSION_1_3_0) == [HUELLAS_1_2_0]
    assert _listas_de_huellas(MIGRACION_1_2_0)[-1] == HUELLAS_1_2_0


def test_cambian_cinco_cuerpos_y_los_otros_cinco_no():
    antes = cuerpos(entre(MIGRACION_1_2_0.read_text(encoding="utf-8"), "copia literal de db/reportes.sql, pasos 4 y 5"))
    ahora = cuerpos(REPORTES.read_text(encoding="utf-8"))
    assert sorted(antes) == sorted(ahora) == DIEZ
    assert {n for n in DIEZ if antes[n] != ahora[n]} == CAMBIAN
    assert {n for n in DIEZ if HUELLAS_1_2_0[n] != HUELLAS_1_3_0[n]} == CAMBIAN
    assert ahora["info"] == antes["info"].replace("'1.2.0'", "'1.3.0'")
    # `ventas` y `perdidas`: redondeo sin tope (A11) y los dos límites de llegada (A15). Nada más.
    for funcion in ("ventas", "perdidas"):
        esperado = antes[funcion].replace(
            "(m.cantidad * m.costo_unitario_snapshot)::numeric(14,2)", "round(m.cantidad * m.costo_unitario_snapshot, 2)"
        ).replace(
            "COALESCE(m.cantidad * m.precio_venta_unitario, 0)::numeric(14,2)",
            "round(COALESCE(m.cantidad * m.precio_venta_unitario, 0), 2)"
        ).replace(
            f"     AND m.fecha <= {funcion}.hasta\n",
            f"     AND m.fecha <= {funcion}.hasta\n"
            f"     AND ({funcion}.llegada_desde IS NULL OR m.creado_en >= {funcion}.llegada_desde)\n"
            f"     AND ({funcion}.llegada_hasta IS NULL OR m.creado_en <  {funcion}.llegada_hasta)\n")
        assert ahora[funcion] == esperado, funcion
    # `resumen_diario` sigue llamando a las dos con dos argumentos: solo cambia el redondeo.
    assert re.sub(r"round\((.*?), 2\),\n", "", ahora["resumen_diario"], flags=re.S).count("numeric") == 0
    assert "reportes.ventas(resumen_diario.desde, resumen_diario.hasta)" in ahora["resumen_diario"]
    assert "reportes.perdidas(resumen_diario.desde, resumen_diario.hasta)" in ahora["resumen_diario"]


@pytest.mark.parametrize("ruta", [MIGRACION_1_3_0, REVERSION_1_3_0], ids=["migración", "reversión"])
def test_no_toca_roles_ni_tablas_ni_crea_dependencias(ruta):
    """Solo funciones: nada de BEGIN ATOMIC, tablas, índices, vistas, roles ni permisos sobre `public`."""
    (cuerpo,) = transacciones(ruta)
    sql = re.sub(r"--[^\n]*", "", cuerpo)
    assert clases_de_sentencia(cuerpo) <= {
        "SAVEPOINT REPORTES_EN_UNA_SOLA_TRANSACCION", "DO ''", "CREATE OR", "REVOKE ALL", "GRANT CREATE",
        "ALTER FUNCTION", "REVOKE CREATE", "COMMENT ON"}
    assert "BEGIN ATOMIC" not in sql.upper()
    assert "plpgsql" not in sql.lower() and len(re.findall(r"\bLANGUAGE sql\b", sql)) == 10
    assert not re.search(r"\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|VIEW|MATERIALIZED|TRIGGER|ROLE|SCHEMA|EXTENSION)\b",
                         sql, re.I)
    assert not re.search(r"\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE)\b", sql, re.I)
    # Nada nuevo en `public` ni en ningún otro esquema: lo único que se crea son funciones de `reportes`.
    assert set(re.findall(r"^CREATE\s+(?:OR\s+REPLACE\s+)?(\w+\s+[\w.]+)", sql, re.M)) == {
        f"FUNCTION reportes.{nombre}" for nombre in DIEZ}
    # Los únicos GRANT y REVOKE, también dentro de los bloques DO, son sobre el esquema y las funciones de `reportes`.
    permisos = re.findall(r"\b(?:GRANT|REVOKE)\b[^;]*", sql, re.I)
    assert permisos
    for permiso in permisos:
        assert re.search(r"ON (SCHEMA reportes|FUNCTION reportes\.)", permiso), permiso
    # Lo que se borra: las `ventas` y `perdidas` de la otra versión (y el bloque heredado de
    # existencias(), que aquí no actúa). Las dos se vuelven a crear en la misma transacción.
    borrados = re.findall(r"\bDROP\s+\w+\s+[\w.]+\([^)]*\)", sql, re.I)
    heredado = "DROP FUNCTION reportes.existencias()"
    if ruta == MIGRACION_1_3_0:
        assert borrados == [f"DROP FUNCTION {VENTAS_ANTERIOR}", f"DROP FUNCTION {PERDIDAS_ANTERIOR}", heredado]
    else:
        assert borrados == [f"DROP FUNCTION {VENTAS_NUEVA}", f"DROP FUNCTION {PERDIDAS_NUEVA}", heredado]


def test_ningun_permiso_se_da_por_nombre_solo_se_devuelve_a_quien_lo_tenia():
    """La migración no nombra al lector: le devuelve EXECUTE en `ventas` y `perdidas` porque lo tenía."""
    for ruta in (MIGRACION_1_3_0, REVERSION_1_3_0):
        (cuerpo,) = transacciones(ruta)
        assert "TO reportes_lector" not in cuerpo
        assert not re.search(r"\bTO\s+PUBLIC\b", re.sub(r"--[^\n]*", "", cuerpo), re.I)
    (migracion,) = transacciones(MIGRACION_1_3_0)
    assert re.findall(r"'GRANT EXECUTE ON FUNCTION ([^']*) TO ' \|\| (\w+)", migracion) == [
        ("reportes.existencias()", "conservar"), (VENTAS_NUEVA, "conservar_ventas"),
        (PERDIDAS_NUEVA, "conservar_perdidas")]
    (reversion,) = transacciones(REVERSION_1_3_0)
    assert re.findall(r"'GRANT EXECUTE ON FUNCTION ([^']*) TO ' \|\| (\w+)", reversion) == [
        ("reportes.existencias()", "conservar"), (VENTAS_ANTERIOR, "conservar_ventas"),
        (PERDIDAS_ANTERIOR, "conservar_perdidas")]


# ---------------------------------------------------------------- 1.2.0 → 1.3.0


def test_sobre_la_1_2_0_deja_lo_mismo_que_instalar_de_cero(dueno, entorno):
    de_cero = estado(dueno)
    assert version(dueno) == "1.3.0"

    a_la_1_2_0(dueno)
    assert version(dueno) == "1.2.0"
    assert huellas(dueno) == HUELLAS_1_2_0  # la que está en producción desde el 3/12/2026
    en_1_2_0 = estado(dueno)
    assert en_1_2_0["huella"] == de_cero["huella"] == entorno.huella_inicial  # nada fuera de `reportes` cambió
    assert [f["proname"] for f in en_1_2_0["funciones"]] == DIEZ
    assert {f["proname"]: f["permisos"] for f in en_1_2_0["funciones"]} == {
        f["proname"]: f["permisos"] for f in de_cero["funciones"]}
    assert {f["proname"]: (f["dueno"], f["comentario"]) for f in en_1_2_0["funciones"] if f["proname"] not in (
        "ventas", "perdidas")} == {f["proname"]: (f["dueno"], f["comentario"]) for f in de_cero["funciones"]
                                   if f["proname"] not in ("ventas", "perdidas")}
    assert _firmas(dueno) == FUNCIONES | {"ventas": "desde date, hasta date", "perdidas": "desde date, hasta date"}
    assert lector_ejecuta(dueno) == DIEZ

    migrar_a_1_3_0(dueno)
    assert version(dueno) == "1.3.0"
    assert estado(dueno) == de_cero
    assert lector_ejecuta(dueno) == DIEZ


def test_el_camino_completo_desde_la_1_1_0(dueno):
    """Una base que se quedó en la 1.1.0: sus dos migraciones, en orden, dejan lo de instalar de cero."""
    de_cero = estado(dueno)
    a_la_1_1_0(dueno)
    assert huellas(dueno) == HUELLAS_1_1_0
    migrar_a_1_2_0(dueno)
    assert huellas(dueno) == HUELLAS_1_2_0
    migrar_a_1_3_0(dueno)
    assert estado(dueno) == de_cero


def test_las_dos_funciones_que_cambian_de_parametros_quedan_como_las_demas(admin):
    """DROP + CREATE: la migración repone dueño, ruta, permisos y el EXECUTE del lector, y lo comprueba."""
    admin.execute("SET LOCAL ROLE audit_app_dueno")  # quien migra en Neon: el dueño, sin ser superusuario
    a_la_1_2_0(admin)
    antes = {firma: admin.execute("SELECT %s::regprocedure::oid AS oid", (firma,)).fetchone()["oid"]
             for firma in (VENTAS_ANTERIOR, PERDIDAS_ANTERIOR)}
    for firma in (VENTAS_ANTERIOR, PERDIDAS_ANTERIOR):
        assert _como_queda(admin, firma) == COMO_DEBE_QUEDAR | {"por_defecto": 0}
    migrar_a_1_3_0(admin)
    admin.execute("RESET ROLE")
    for anterior, nueva in ((VENTAS_ANTERIOR, VENTAS_NUEVA), (PERDIDAS_ANTERIOR, PERDIDAS_NUEVA)):
        assert admin.execute("SELECT to_regprocedure(%s) IS NULL AS falta", (anterior,)).fetchone()["falta"]
        assert _como_queda(admin, nueva) == COMO_DEBE_QUEDAR
        # Son funciones nuevas (otro oid): por eso hay que reponerles todo.
        assert admin.execute("SELECT %s::regprocedure::oid AS oid", (nueva,)).fetchone()["oid"] != antes[anterior]
    # Las otras ocho no se borran: conservan su identidad.
    assert _como_queda(admin, "reportes.resumen_diario(date, date)") == COMO_DEBE_QUEDAR | {"por_defecto": 0}


def test_las_cinco_funciones_que_no_cambian_dan_lo_mismo_antes_y_despues(dueno):
    lecturas = {
        "productos": "SELECT * FROM reportes.productos()",
        "existencias": "SELECT * FROM reportes.existencias()",
        "corte_datos": "SELECT * FROM reportes.corte_datos()",
        "compras": "SELECT * FROM reportes.compras('-infinity')",
        "normalizar": "SELECT reportes.normalizar('Ron  Zacapà') AS texto",
    }
    a_la_1_2_0(dueno)
    antes = {nombre: dueno.execute(consulta).fetchall() for nombre, consulta in lecturas.items()}
    assert all(antes.values())
    migrar_a_1_3_0(dueno)
    assert {nombre: dueno.execute(consulta).fetchall() for nombre, consulta in lecturas.items()} == antes


def test_lo_que_reciben_el_pdf_y_el_bot_no_cambia_con_la_migracion(dueno):
    """Mismas columnas, mismos nombres, mismos tipos y mismos valores con los casos de referencia.
    Las cinco funciones que cambian, llamadas como las llama el código de hoy, y las consultas que
    ya funcionaban con la 1.2.0."""
    lecturas = {
        "ventas": ("SELECT * FROM reportes.ventas('2026-11-01', '2026-11-30') ORDER BY movimiento_id", None),
        "perdidas": ("SELECT * FROM reportes.perdidas('2026-11-01', '2026-11-30') ORDER BY movimiento_id", None),
        "resumen_diario": ("SELECT * FROM reportes.resumen_diario('2026-11-01', '2026-11-30')", None),
        "para_revisar": ("SELECT * FROM reportes.para_revisar('2026-11-01', '2026-11-30')", None),
        "historial": ("SELECT * FROM reportes.resumen_diario('-infinity', 'infinity')", None),
    }
    rango = dict(desde=dt.date(2026, 11, 12), hasta=dt.date(2026, 11, 18))
    consultas_de_hoy = {
        "resumen": rango,
        "resumen_comparado": rango | dict(desde_ant=dt.date(2026, 11, 5), hasta_ant=dt.date(2026, 11, 11)),
        "resumen_por_dia": rango,
        "perdidas": rango,
        "para_revisar": rango,
        "ventas_por_producto": rango | dict(orden="mas", limite=5),
        "ventas_por_categoria": rango | dict(categoria_ids=[1, 2, 3], limite=None),
        "ventas_unidades_base": rango | dict(producto_base_ids=[1]),
        "ventas_por_dia": rango | dict(producto_base_ids=[1], categoria_ids=None),
    }

    def leer():
        resultado = {}
        for nombre, (consulta, _) in lecturas.items():
            cur = dueno.execute(consulta)
            resultado[nombre] = ([(c.name, c.type_code) for c in cur.description], cur.fetchall())
        for nombre, valores in consultas_de_hoy.items():
            from reporte import consultas

            consulta = consultas.cargar(nombre)
            cur = dueno.execute(consulta.sql, consulta.argumentos(valores))
            resultado[f"{nombre}.sql"] = ([(c.name, c.type_code) for c in cur.description], cur.fetchall())
        return resultado

    a_la_1_2_0(dueno)
    antes = leer()
    assert all(filas for _, filas in antes.values())
    migrar_a_1_3_0(dueno)
    ahora = leer()
    assert ahora == antes
    # Y con sus dos decimales, escritos igual: es lo que el bot recibe como texto.
    assert {n: [[str(v) for v in f.values()] for f in filas] for n, (_, filas) in ahora.items()} == {
        n: [[str(v) for v in f.values()] for f in filas] for n, (_, filas) in antes.items()}


def test_la_migracion_se_puede_repetir(dueno):
    antes = estado(dueno)
    migrar_a_1_3_0(dueno)
    migrar_a_1_3_0(dueno)
    assert estado(dueno) == antes


def test_el_archivo_completo_con_su_transaccion_no_cambia_una_base_ya_migrada(entorno):
    """Tal como lo recibe Neon: el archivo entero, con BEGIN y COMMIT, dos veces."""
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        antes = estado(con)
    aplicar(entorno.dueno, MIGRACION_1_3_0)
    aplicar(entorno.dueno, MIGRACION_1_3_0)
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        assert estado(con) == antes
    with psycopg.connect(entorno.lector) as con:
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.3.0"
        assert con.execute("SELECT count(*) FROM reportes.ventas('-infinity', 'infinity', '-infinity', 'infinity')"
                           ).fetchone()[0] > 0


def test_reversion_migracion_y_rol_lector_con_sus_archivos_completos(entorno):
    """El ensayo de la rama de prueba, con COMMIT de verdad: 1.3.0 → 1.2.0 → 1.3.0 → rol lector.
    En cada paso se lee como `reportes_lector`, en su propia conexión. Al final todo queda como estaba."""
    def leer(consulta: str):
        with psycopg.connect(entorno.lector) as con:
            return con.execute(consulta).fetchall()

    con_llegada = "SELECT count(*) FROM reportes.ventas('2026-11-18', '2026-11-18', '-infinity', 'infinity')"
    with psycopg.connect(entorno.dueno, row_factory=psycopg.rows.dict_row, autocommit=True) as con:
        de_cero = estado(con)
    ventas = leer("SELECT count(*) FROM reportes.ventas('2026-11-18', '2026-11-18')")
    try:
        aplicar(entorno.dueno, REVERSION_1_3_0)
        assert leer("SELECT version FROM reportes.info()") == [("1.2.0",)]
        assert leer("SELECT count(*) FROM reportes.ventas('2026-11-18', '2026-11-18')") == ventas
        with pytest.raises(psycopg.errors.UndefinedFunction):
            leer(con_llegada)
        # El rol-solo-lectura.sql de esta versión pide las firmas nuevas: sobre la 1.2.0 se detiene y lo dice.
        with pytest.raises(psycopg.errors.RaiseException) as error:
            aplicar(entorno.dueno, ROL_LECTOR)
        assert ("faltan funciones del contrato: reportes.perdidas(date, date, timestamp with time zone, "
                "timestamp with time zone), reportes.ventas(date, date, timestamp with time zone, "
                "timestamp with time zone)") in str(error.value)
        assert "db/migraciones/" in str(error.value)

        aplicar(entorno.dueno, MIGRACION_1_3_0)
        assert leer("SELECT version FROM reportes.info()") == [("1.3.0",)]
        assert leer(con_llegada) == ventas
        aplicar(entorno.dueno, ROL_LECTOR)
        assert leer(con_llegada) == ventas
    finally:
        aplicar(entorno.dueno, MIGRACION_1_3_0)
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
        [psql, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", str(MIGRACION_1_3_0)],
        env=entorno_psql, capture_output=True, text=True, check=False,
    )
    assert resultado.returncode == 0, resultado.stderr
    assert "ERROR" not in resultado.stderr
    assert "reportes 1.3.0 aplicado: 10 funciones a nombre de reportes_definidor." in resultado.stderr
    assert "Migración a reportes 1.3.0 aplicada. reportes_lector ejecuta 10 de 10 funciones." in resultado.stderr
    # Las comprobaciones M1 a M4 que siguen al COMMIT: la versión, las diez funciones, las dos firmas y A14.
    assert re.search(r"^\s*1\.3\.0\s*$", resultado.stdout, re.M)
    for nombre, huella in HUELLAS_1_3_0.items():
        assert re.search(rf"^\s*{nombre}\s*\|.*\|\s*{huella}\s*\|.*reportes_definidor\s*\|\s*t\s*\|\s*f\s*$",
                         resultado.stdout, re.M), nombre
    assert re.search(rf"^\s*ventas\s*\|\s*{re.escape('desde date, hasta date, ' + LLEGADA)}\s*\|", resultado.stdout, re.M)
    assert re.search(r"^\s*(\d+)\s*\|\s*\1\s*\|\s*(\d+)\s*\|\s*\2\s*\|\s*t\s*$", resultado.stdout, re.M)  # M3
    assert re.search(r"discrepancias_sin_valorar\s*\n-+\s*\n\s*0\s*$", resultado.stdout, re.M)  # M4


# ---------------------------------------------------------------- el lector


def test_el_lector_ejecuta_las_diez_y_no_lee_tablas(admin):
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    a_la_1_2_0(admin)
    assert lector_ejecuta(admin) == DIEZ
    migrar_a_1_3_0(admin)
    admin.execute("RESET ROLE")
    assert lector_ejecuta(admin) == DIEZ
    # Las usa de verdad, las diez, sin poder leer las tablas de las que salen.
    admin.execute("SET LOCAL ROLE reportes_lector")
    assert admin.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    llamadas = {
        "info": "SELECT * FROM reportes.info()",
        "normalizar": "SELECT reportes.normalizar('Ron Zacapà')",
        "productos": "SELECT * FROM reportes.productos()",
        "ventas": "SELECT * FROM reportes.ventas('2026-11-18', '2026-11-18', '2026-11-18 00:00-06', '2026-11-20 00:00-06')",
        "perdidas": "SELECT * FROM reportes.perdidas('2026-11-18', '2026-11-18', '2026-11-18 00:00-06', NULL)",
        "resumen_diario": "SELECT * FROM reportes.resumen_diario('2026-11-18', '2026-11-18')",
        "existencias": "SELECT * FROM reportes.existencias()",
        "para_revisar": "SELECT * FROM reportes.para_revisar('2026-11-18', '2026-11-18')",
        "corte_datos": "SELECT * FROM reportes.corte_datos()",
        "compras": "SELECT * FROM reportes.compras('-infinity')",
    }
    assert sorted(llamadas) == DIEZ
    for nombre, llamada in llamadas.items():
        assert admin.execute(llamada).fetchall(), nombre
    tablas = [t["relname"] for t in admin.execute(
        "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1"
    ).fetchall()]
    assert len(tablas) >= 8
    for tabla in tablas:
        assert not admin.execute("SELECT has_table_privilege(current_user, %s::regclass, 'SELECT') AS lee",
                                 (f"public.{tabla}",)).fetchone()["lee"], tabla
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with admin.transaction():
                admin.execute(psycopg.sql.SQL("SELECT count(*) FROM public.{}").format(psycopg.sql.Identifier(tabla)))
    assert admin.execute("""SELECT count(*) AS n FROM information_schema.column_privileges
                             WHERE grantee = current_user AND table_schema = 'public'""").fetchone()["n"] == 0


def test_si_el_lector_no_tenia_permisos_la_migracion_no_se_los_da(dueno):
    """Fase en la que todavía no se aplicó `rol-solo-lectura.sql`: la migración no lo adelanta."""
    a_la_1_2_0(dueno)
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    migrar_a_1_3_0(dueno)
    assert version(dueno) == "1.3.0"
    assert lector_ejecuta(dueno) == []
    # Lo da después `rol-solo-lectura.sql`, que ya conoce las firmas nuevas.
    (cuerpo,) = transacciones(ROL_LECTOR)
    dueno.execute(cuerpo)
    assert lector_ejecuta(dueno) == DIEZ


@pytest.mark.parametrize("sin", [VENTAS_ANTERIOR, "reportes.info()", "reportes.compras(timestamptz)"])
def test_si_el_lector_ejecutaba_solo_algunas_no_se_aplica(dueno, sin):
    """Ni todas ni ninguna: no es un estado que la migración conozca. No adivina; se detiene."""
    a_la_1_2_0(dueno)
    dueno.execute(f"REVOKE EXECUTE ON FUNCTION {sin} FROM reportes_lector")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_3_0(dueno)
    assert "reportes_lector puede ejecutar 9 de las diez funciones" in str(error.value)
    assert version(dueno) == "1.2.0" and huellas(dueno) == HUELLAS_1_2_0


def test_otro_rol_con_execute_en_ventas_tambien_lo_conserva(admin):
    """El permiso se devuelve a quien lo tenía, sea quien sea: no solo al lector."""
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    a_la_1_2_0(admin)
    admin.execute("RESET ROLE")
    admin.execute('CREATE ROLE "zz Otro lector" NOLOGIN')
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    admin.execute(f'GRANT EXECUTE ON FUNCTION {VENTAS_ANTERIOR} TO "zz Otro lector"')
    migrar_a_1_3_0(admin)
    f = admin.execute(f"""
        SELECT has_function_privilege('zz Otro lector', '{VENTAS_NUEVA}', 'EXECUTE') AS ventas,
               has_function_privilege('zz Otro lector', '{PERDIDAS_NUEVA}', 'EXECUTE') AS perdidas,
               has_function_privilege('public', '{VENTAS_NUEVA}', 'EXECUTE') AS publico
    """).fetchone()
    assert f == {"ventas": True, "perdidas": False, "publico": False}
    assert lector_ejecuta(admin) == DIEZ


def test_repetirla_sobre_la_1_3_0_no_le_quita_ni_le_da_nada_al_lector(dueno):
    migrar_a_1_3_0(dueno)
    assert lector_ejecuta(dueno) == DIEZ
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    migrar_a_1_3_0(dueno)  # no ejecutaba ninguna: sigue sin ninguna
    assert lector_ejecuta(dueno) == []
    dueno.execute(f"GRANT EXECUTE ON FUNCTION {VENTAS_NUEVA} TO reportes_lector")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_3_0(dueno)
    assert "reportes_lector puede ejecutar 1 de las diez funciones" in str(error.value)


def test_no_quedan_dependencias_ni_cambia_la_huella_de_audit_app(dueno, entorno):
    a_la_1_2_0(dueno)
    assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
    migrar_a_1_3_0(dueno)
    dependencias = dueno.execute(
        """SELECT count(*) AS n
             FROM pg_depend d JOIN pg_proc p ON p.oid = d.objid
            WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_class'::regclass
              AND p.pronamespace = 'reportes'::regnamespace"""
    ).fetchone()
    assert dependencias["n"] == 0
    assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
    # Nada nuevo en `public`: ni tablas, ni índices, ni funciones, ni tipos.
    assert dueno.execute("""
        SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace) AS funciones,
               (SELECT count(*) FROM pg_class WHERE relnamespace = 'reportes'::regnamespace) AS relaciones_en_reportes
    """).fetchone() == {"funciones": 0, "relaciones_en_reportes": 0}
    # El ensayo de CA-11 sigue pasando sobre lo migrado: Audit App cambia el tipo de las columnas que
    # leen las funciones nuevas (también `creado_en`, la de los límites de llegada) y no se entera.
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN motivo TYPE varchar(300)")
    dueno.execute("ALTER TABLE public.inventario_lotecompra ALTER COLUMN cantidad TYPE bigint")
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN cantidad TYPE bigint")
    dueno.execute("ALTER TABLE public.inventario_producto ALTER COLUMN factor_equivalencia TYPE bigint")
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN precio_venta_unitario TYPE numeric(12,2)")
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN creado_en TYPE timestamptz(3)")
    assert dueno.execute("SELECT count(*) AS n FROM reportes.existencias()").fetchone()["n"] == 4
    assert str(dueno.execute("SELECT vendio FROM reportes.resumen_diario('2026-11-18', '2026-11-18')"
                             ).fetchone()["vendio"]) == "575.00"
    assert dueno.execute("""SELECT count(*) AS n FROM reportes.ventas('2026-11-18', '2026-11-18',
                                                                    '2026-11-18 00:00-06', '2026-11-20 00:00-06')"""
                         ).fetchone()["n"] > 0
    assert dueno.execute("SELECT count(*) AS n FROM reportes.para_revisar('2026-11-18', '2026-11-18')").fetchone()["n"] == 4


# ---------------------------------------------------------------- lo que no acepta


def test_no_se_aplica_sobre_una_1_2_0_con_un_cuerpo_distinto(dueno):
    a_la_1_2_0(dueno)
    _reemplazar_info(dueno, "1.2.0")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_3_0(dueno)
    assert "no es el de la 1.2.0 publicada: info" in str(error.value)
    assert version(dueno) == "1.2.0"  # no se tocó nada
    assert _firmas(dueno)["ventas"] == "desde date, hasta date"


@pytest.mark.parametrize("otra", ["0.9.0", "1.0.0", "1.1.0", "1.4.0", "2.0.0"])
def test_no_se_aplica_sobre_otra_version(dueno, otra):
    """La 1.1.0 tampoco: pasa antes por `db/migraciones/1.2.0.sql`."""
    a_la_1_2_0(dueno)
    _reemplazar_info(dueno, otra)
    for aplicar_cuerpo in (migrar_a_1_3_0, revertir_la_1_3_0):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                aplicar_cuerpo(dueno)
        assert f"La base tiene la versión {otra}" in str(error.value)
    assert _firmas(dueno)["ventas"] == "desde date, hasta date"


def test_no_se_aplica_sobre_la_1_1_0_publicada(dueno):
    a_la_1_1_0(dueno)
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_3_0(dueno)
    assert "parte de reportes 1.2.0 (o repite la 1.3.0). La base tiene la versión 1.1.0" in str(error.value)
    assert huellas(dueno) == HUELLAS_1_1_0


def test_no_se_aplica_donde_no_esta_reportes(dueno):
    dueno.execute("DROP SCHEMA reportes CASCADE")
    for aplicar_cuerpo in (migrar_a_1_3_0, revertir_la_1_3_0):
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                aplicar_cuerpo(dueno)
        assert "no está instalado el esquema reportes" in str(error.value)


def test_no_se_aplica_si_falta_o_sobra_una_funcion(dueno):
    # Sobre la 1.3.0, una de más.
    with dueno.transaction(force_rollback=True):
        dueno.execute("CREATE FUNCTION reportes.zz_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
        for aplicar_cuerpo in (migrar_a_1_3_0, revertir_la_1_3_0):
            with pytest.raises(psycopg.errors.RaiseException) as error:
                with dueno.transaction():
                    aplicar_cuerpo(dueno)
            assert "no tiene exactamente las diez funciones del contrato" in str(error.value)
    # Sobre la 1.3.0, una `ventas` de dos parámetros además de la nueva.
    with dueno.transaction(force_rollback=True):
        dueno.execute("CREATE FUNCTION reportes.ventas(desde date, hasta date) RETURNS integer LANGUAGE sql AS 'SELECT 1'")
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                migrar_a_1_3_0(dueno)
        assert "no tiene exactamente las diez funciones del contrato" in str(error.value)
    # Sobre la 1.2.0, una de más y una de menos.
    a_la_1_2_0(dueno)
    with dueno.transaction(force_rollback=True):
        dueno.execute("CREATE FUNCTION reportes.zz_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                migrar_a_1_3_0(dueno)
        assert "no tiene exactamente las diez funciones de esa versión" in str(error.value)
    dueno.execute("DROP FUNCTION reportes.corte_datos()")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            migrar_a_1_3_0(dueno)
    assert "no tiene exactamente las diez funciones de esa versión" in str(error.value)


def test_no_la_ejecuta_un_rol_que_no_sea_el_dueno(admin):
    admin.execute("CREATE ROLE zz_ajeno NOLOGIN")
    admin.execute("GRANT USAGE ON SCHEMA reportes TO zz_ajeno")
    admin.execute("GRANT EXECUTE ON FUNCTION reportes.info() TO zz_ajeno")
    for rol, mensaje in (("zz_ajeno", "no puede actuar como reportes_definidor"),
                         ("reportes_lector", "no lo ejecuta reportes_lector")):
        for aplicar_cuerpo in (migrar_a_1_3_0, revertir_la_1_3_0):
            with pytest.raises(psycopg.errors.RaiseException) as error:
                with admin.transaction():
                    admin.execute(psycopg.sql.SQL("SET LOCAL ROLE {}").format(psycopg.sql.Identifier(rol)))
                    aplicar_cuerpo(admin)
            assert mensaje in str(error.value), rol
    assert version(admin) == "1.3.0"


@pytest.mark.parametrize("funcion", sorted(CAMBIAN) + ["existencias"])
def test_si_el_texto_llega_cambiado_se_deshace_todo(dueno, funcion):
    """Un pegado que altera un cuerpo (aquí, un espacio de más) no pasa la comprobación final."""
    a_la_1_2_0(dueno)
    (cuerpo,) = transacciones(MIGRACION_1_3_0)
    marca = {
        "info": "  SELECT '1.3.0'::text,\n",
        "ventas": "     AND (ventas.llegada_desde IS NULL OR m.creado_en >= ventas.llegada_desde)\n",
        "perdidas": "     AND (perdidas.llegada_desde IS NULL OR m.creado_en >= perdidas.llegada_desde)\n",
        "resumen_diario": "         round(COALESCE(v.vendio, 0), 2),\n",
        "para_revisar": "     WHERE c.nivel < 32\n",
        "existencias": "  WITH RECURSIVE\n  compras AS (\n",
    }[funcion]
    alterado = cuerpo.replace(marca, " " + marca, 1)
    assert cuerpo.count(marca) == 1 and alterado != cuerpo
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            dueno.execute(alterado)
    assert f"no quedó igual al de la versión 1.3.0: {funcion}" in str(error.value)
    # No queda nada a medias: ni la versión, ni las firmas, ni los permisos del lector.
    assert version(dueno) == "1.2.0"
    assert huellas(dueno) == HUELLAS_1_2_0
    assert _firmas(dueno)["ventas"] == _firmas(dueno)["perdidas"] == "desde date, hasta date"
    assert lector_ejecuta(dueno) == DIEZ


def test_si_el_servidor_no_rechaza_un_rango_sin_limites_se_deshace_todo(dueno):
    """La comprobación del paso 6 ensaya el error de A18 en el servidor donde se aplica."""
    a_la_1_2_0(dueno)
    (cuerpo,) = transacciones(MIGRACION_1_3_0)
    comprobacion = "    PERFORM 1 FROM reportes.para_revisar('-infinity', 'infinity', true);\n"
    assert cuerpo.count(comprobacion) == 1
    alterado = cuerpo.replace(comprobacion, "    PERFORM 1 FROM reportes.para_revisar(CURRENT_DATE, CURRENT_DATE, true);\n")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with dueno.transaction():
            dueno.execute(alterado)
    assert "aceptó un rango sin límites" in str(error.value)
    assert version(dueno) == "1.2.0" and huellas(dueno) == HUELLAS_1_2_0


# ---------------------------------------------------------------- entero y en una sola transacción


@pytest.mark.parametrize("ruta", [MIGRACION_1_3_0, REVERSION_1_3_0], ids=["migración", "reversión"])
def test_partido_en_sentencias_sueltas_se_detiene_antes_de_cambiar_nada(entorno, ruta):
    """Si una herramienta manda cada sentencia por separado, la primera ya falla."""
    (cuerpo,) = transacciones(ruta)
    primera = next(s.strip() for s in re.sub(r"--[^\n]*", "", cuerpo).split(";") if s.strip())
    assert primera == "SAVEPOINT reportes_en_una_sola_transaccion"
    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        with pytest.raises(psycopg.errors.NoActiveSqlTransaction):
            con.execute(primera)
        assert con.execute("SELECT version FROM reportes.info()").fetchone()[0] == "1.3.0"


def test_los_bloques_que_borran_o_dan_permisos_no_actuan_fuera_de_la_transaccion_del_archivo(dueno):
    """Aunque alguien siguiera después de ese primer error: sin la marca de la transacción del
    paso 0, ni se borran `ventas` y `perdidas`, ni se da un permiso, ni pasan las comprobaciones."""
    dueno.execute("SELECT set_config('reportes.transaccion', '', true)")
    casos = [(REVERSION_1_3_0, "firmas_nuevas_fuera"), (REVERSION_1_3_0, "devolver_firmas"), (REVERSION_1_3_0, "final"),
             (MIGRACION_1_3_0, "firmas_anteriores"), (MIGRACION_1_3_0, "existencias_anterior"),
             (MIGRACION_1_3_0, "devolver_execute"), (MIGRACION_1_3_0, "comprobacion"), (MIGRACION_1_3_0, "final"),
             (REPORTES, "firmas_anteriores"), (REPORTES, "devolver_execute")]
    for ruta, nombre in casos:
        with pytest.raises(psycopg.errors.RaiseException) as error:
            with dueno.transaction():
                dueno.execute(bloque(ruta, nombre))
        assert "dentro de una sola transacción" in str(error.value), nombre
    assert lector_ejecuta(dueno) == DIEZ
    assert version(dueno) == "1.3.0" and _firmas(dueno) == FUNCIONES


def test_sobre_la_1_3_0_el_bloque_de_las_firmas_no_borra_nada(dueno):
    """Al repetir la migración (o `reportes.sql`), `ventas` y `perdidas` conservan su identidad y sus permisos."""
    antes = {f: dueno.execute("SELECT %s::regprocedure::oid AS oid", (f,)).fetchone()["oid"]
             for f in (VENTAS_NUEVA, PERDIDAS_NUEVA, "reportes.existencias()")}
    migrar_a_1_3_0(dueno)
    (reportes,) = transacciones(REPORTES)
    dueno.execute(reportes)
    assert {f: dueno.execute("SELECT %s::regprocedure::oid AS oid", (f,)).fetchone()["oid"] for f in antes} == antes


def test_reportes_sql_sobre_la_1_2_0_tambien_conserva_el_execute_del_lector(dueno):
    """Quien reinstala con `db/reportes.sql` sobre una 1.2.0 (una base de pruebas) no deja al lector sin
    `ventas` ni `perdidas`: el bloque es el mismo que el de la migración."""
    de_cero = estado(dueno)
    a_la_1_2_0(dueno)
    (reportes,) = transacciones(REPORTES)
    dueno.execute(reportes)
    assert estado(dueno) == de_cero
    assert lector_ejecuta(dueno) == DIEZ


# ---------------------------------------------------------------- la reversión y la reaplicación


def test_la_reversion_vuelve_exactamente_a_los_cuerpos_de_la_1_2_0(dueno):
    revertir_la_1_3_0(dueno)
    assert version(dueno) == "1.2.0" and huellas(dueno) == HUELLAS_1_2_0
    instalados = {f["proname"]: f["prosrc"] for f in dueno.execute(
        "SELECT proname, prosrc FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace").fetchall()}
    assert instalados == cuerpos(MIGRACION_1_2_0.read_text(encoding="utf-8"))
    assert _firmas(dueno) == FUNCIONES | {"ventas": "desde date, hasta date", "perdidas": "desde date, hasta date"}
    for firma in (VENTAS_ANTERIOR, PERDIDAS_ANTERIOR):
        assert _como_queda(dueno, firma) == COMO_DEBE_QUEDAR | {"por_defecto": 0}
    for firma in (VENTAS_NUEVA, PERDIDAS_NUEVA):
        assert dueno.execute("SELECT to_regprocedure(%s) IS NULL AS falta", (firma,)).fetchone()["falta"]


def test_la_reversion_se_puede_repetir(dueno):
    revertir_la_1_3_0(dueno)
    una_vez = estado(dueno)
    revertir_la_1_3_0(dueno)
    assert estado(dueno) == una_vez
    assert lector_ejecuta(dueno) == DIEZ


def test_revertir_y_volver_a_aplicar_las_veces_que_haga_falta(dueno, entorno):
    de_cero = estado(dueno)
    en_1_2_0 = None
    for _ in range(3):
        revertir_la_1_3_0(dueno)
        assert version(dueno) == "1.2.0" and huellas(dueno) == HUELLAS_1_2_0
        assert lector_ejecuta(dueno) == DIEZ
        assert tuple(lineas(dueno, HUELLA)) == entorno.huella_inicial
        en_1_2_0 = en_1_2_0 or estado(dueno)
        assert estado(dueno) == en_1_2_0
        migrar_a_1_3_0(dueno)
        assert estado(dueno) == de_cero
        assert lector_ejecuta(dueno) == DIEZ


def test_la_reversion_no_le_da_al_lector_lo_que_no_tenia(dueno):
    dueno.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    revertir_la_1_3_0(dueno)
    assert lector_ejecuta(dueno) == []
    # Tampoco exige que las tuviera todas: conserva las que ejecutaba, también `ventas`.
    migrar_a_1_3_0(dueno)
    dueno.execute(f"GRANT EXECUTE ON FUNCTION reportes.info(), {VENTAS_NUEVA} TO reportes_lector")
    revertir_la_1_3_0(dueno)
    assert lector_ejecuta(dueno) == ["info", "ventas"]


def test_el_codigo_nuevo_no_funciona_con_la_1_2_0_y_el_de_hoy_si_con_la_1_3_0(dueno):
    """Por eso el orden: primero la base, después el código. Y al revertir, primero el código."""
    tardios = dict(antes_de=dt.date(2026, 11, 18), desde_registro="2026-11-18 06:45-06",
                   hasta_registro="2026-11-19 06:45-06")
    confirmadas = dict(desde_evento=dt.date(2026, 11, 18), hasta_evento=dt.date(2026, 11, 18))
    # Con la 1.3.0: las dos consultas nuevas y lo que el PDF y el bot de hoy llaman con dos argumentos.
    assert ejecutar(dueno, "registros_tardios", **tardios) == []
    assert ejecutar(dueno, "confirmadas_despues", **confirmadas) == []
    de_hoy = "SELECT count(*) AS n FROM reportes.ventas('-infinity'::date, '2026-11-18'::date)"
    assert dueno.execute(de_hoy).fetchone()["n"] > 0
    assert ejecutar(dueno, "resumen", desde="2026-11-18", hasta="2026-11-18")[0]["ganancia"] == 146
    revertir_la_1_3_0(dueno)
    # Con la 1.2.0 sigue funcionando lo de hoy. Las dos consultas nuevas, no.
    assert dueno.execute(de_hoy).fetchone()["n"] > 0
    assert ejecutar(dueno, "resumen", desde="2026-11-18", hasta="2026-11-18")[0]["ganancia"] == 146
    for consulta, valores in (("registros_tardios", tardios), ("confirmadas_despues", confirmadas)):
        with pytest.raises(psycopg.errors.UndefinedFunction):
            with dueno.transaction():
                ejecutar(dueno, consulta, **valores)


def test_el_lector_sigue_leyendo_despues_de_revertir(admin):
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    revertir_la_1_3_0(admin)
    admin.execute("RESET ROLE")
    admin.execute("SET LOCAL ROLE reportes_lector")
    assert admin.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    assert admin.execute("SELECT version FROM reportes.info()").fetchone()["version"] == "1.2.0"
    assert admin.execute("SELECT count(*) AS n FROM reportes.ventas('2026-11-18', '2026-11-18')").fetchone()["n"] > 0
    assert admin.execute("SELECT count(*) AS n FROM reportes.perdidas('2026-11-18', '2026-11-18')").fetchone()["n"] > 0
    assert str(admin.execute(
        "SELECT ganancia FROM reportes.resumen_diario('2026-11-18', '2026-11-18')").fetchone()["ganancia"]) == "146.00"


def test_a4b_una_acl_preexistente_con_delegacion_no_hace_ida_y_vuelta(dueno):
    """De la auditoría A4b (hallazgo 17): el caso documentado en `db/migraciones/README.md`.

    Esta migración ya está aplicada y no se edita. Con una ACL que no es la del contrato (el
    lector con opción de delegar), termina bien y deja un EXECUTE simple; la reversión tampoco
    devuelve la delegación. Las migraciones siguientes llevan la comprobación de la plantilla,
    que se detiene antes (`test_migraciones_plantilla.py`).
    """
    a_la_1_2_0(dueno)

    def delegable(firma):
        return dueno.execute(
            "SELECT has_function_privilege('reportes_lector', %s, 'EXECUTE WITH GRANT OPTION') AS valor",
            (firma,),
        ).fetchone()["valor"]

    # Variante de catálogo, fuera del rol que instala el proyecto. Todo se revierte.
    dueno.execute(f"GRANT EXECUTE ON FUNCTION {VENTAS_ANTERIOR} TO reportes_lector WITH GRANT OPTION")
    assert delegable(VENTAS_ANTERIOR)
    migrar_a_1_3_0(dueno)
    assert not delegable(VENTAS_NUEVA)
    revertir_la_1_3_0(dueno)
    assert not delegable(VENTAS_ANTERIOR)

