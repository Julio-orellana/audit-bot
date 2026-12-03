"""002-T6 · `reporte/datos.py`: las tres comprobaciones antes de leer (002 spec R3, CA-10).

1. `current_user` = `REPORTES_ROL`;
2. `transaction_read_only = on`;
3. versión de `reportes.info()`: mayor 1 y menor no más vieja que la que pide el código.

Si alguna falla, se detiene con `ErrorVerificacion` y no se lee nada.
"""

from __future__ import annotations

import psycopg
import pytest

from reporte import datos
from reporte.datos import ErrorConexion, ErrorConfiguracion, ErrorDatos, ErrorVerificacion
from reportes_base import DIA_D, DUENO, LECTOR


def _reemplazar_info(con, version: str) -> None:
    """Cambia la versión que devuelve reportes.info() dentro de la transacción de la prueba."""
    con.execute(
        f"""CREATE OR REPLACE FUNCTION reportes.info()
            RETURNS TABLE (version text, zona text, hora_corte_jornada integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
            AS $$ SELECT '{version}'::text, 'America/Guatemala'::text, 0 $$"""
    )
    # Pasar a solo lectura a mitad de la transacción sí se puede (al revés no).
    con.execute("SET TRANSACTION READ ONLY")


# ------------------------------------------------------------------ camino feliz


def test_con_el_lector_pasa_y_lee(entorno):
    with datos.abrir(entorno.lector, LECTOR) as abiertos:
        assert abiertos.info["version"] == "1.3.0"
        assert abiertos.una("resumen", desde=DIA_D, hasta=DIA_D)["ganancia"] == 146
        con = abiertos._con
        assert con.execute("SHOW transaction_read_only").fetchone()[0] == "on"
        assert con.execute("SHOW transaction_isolation").fetchone()[0] == "repeatable read"
        assert con.execute("SHOW statement_timeout").fetchone()[0] == "15s"


def test_toma_la_url_y_el_rol_de_las_variables_de_entorno(entorno, monkeypatch):
    monkeypatch.setenv(datos.URL_ENV, entorno.lector)
    monkeypatch.setenv(datos.ROL_ENV, LECTOR)
    with datos.abrir() as abiertos:
        assert abiertos.info["zona"] == "America/Guatemala"


# ------------------------------------------------------------------ 1. el rol


def test_se_detiene_si_el_rol_no_es_el_esperado(entorno):
    with pytest.raises(ErrorVerificacion, match=rf"rol '{DUENO}' y se esperaba '{LECTOR}'"):
        datos.abrir(entorno.dueno, LECTOR)


def test_se_detiene_si_el_lector_se_usa_con_otro_rol_esperado(entorno):
    with pytest.raises(ErrorVerificacion, match="se esperaba 'otro_rol'"):
        datos.abrir(entorno.lector, "otro_rol")


# ------------------------------------------------------------------ 2. solo lectura


def test_se_detiene_si_la_transaccion_no_es_de_solo_lectura(entorno):
    with psycopg.connect(entorno.lector) as con:
        # Lo que pasaría si al rol se le quitara `default_transaction_read_only`.
        con.execute("SET default_transaction_read_only = off")
        con.commit()
        assert con.execute("SHOW transaction_read_only").fetchone()[0] == "off"
        with pytest.raises(ErrorVerificacion, match="no es de solo lectura"):
            datos.verificar(con, LECTOR)


def test_abrir_pone_la_transaccion_en_solo_lectura_aunque_el_rol_no_la_tenga(entorno, monkeypatch):
    def conectar_sin_solo_lectura(url, *_args):
        con = psycopg.connect(url, autocommit=True)
        con.execute("SET default_transaction_read_only = off")
        con.autocommit = False
        return con

    monkeypatch.setattr(datos, "_conectar", conectar_sin_solo_lectura)
    with datos.abrir(entorno.lector, LECTOR) as abiertos:
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            abiertos._con.execute("CREATE TEMP TABLE no_debe_crearse (x integer)")


# ------------------------------------------------------------------ 3. la versión


@pytest.mark.parametrize("version", ["2.0.0", "0.9.0", "10.0.0"])
def test_se_detiene_si_la_version_mayor_no_es_1(dueno, version):
    _reemplazar_info(dueno, version)
    with pytest.raises(ErrorVerificacion, match=rf"contrato de reportes {version} y este código espera la versión 1\.x"):
        datos.verificar(dueno, DUENO)


def test_una_version_menor_nueva_si_sirve(dueno):
    _reemplazar_info(dueno, "1.4.2")
    assert datos.verificar(dueno, DUENO)["version"] == "1.4.2"


@pytest.mark.parametrize("version", ["1.2.0", "1.0.0"])
def test_se_detiene_si_la_menor_es_mas_vieja_que_la_que_pide_el_codigo(dueno, version):
    _reemplazar_info(dueno, version)
    with pytest.raises(ErrorVerificacion) as error:
        datos.verificar(dueno, DUENO)
    assert str(error.value) == f"la base está en reportes {version}; este código necesita 1.3.0"


@pytest.mark.parametrize("version", ["uno", "1.0", "1.0.0-beta", " 1.0.0", "01.0.0", ""])
def test_se_detiene_si_la_version_no_se_entiende(dueno, version):
    _reemplazar_info(dueno, version)
    with pytest.raises(ErrorVerificacion, match="versión que no se entiende"):
        datos.verificar(dueno, DUENO)


@pytest.mark.parametrize(("version", "mayor"), [("1.0.0", 1), ("2.10.3", 2), ("0.0.1", 0)])
def test_version_mayor(version, mayor):
    assert datos.version_mayor(version) == mayor


@pytest.mark.parametrize("version", [None, 1, "1", "1.0.0.0", "v1.0.0"])
def test_version_mayor_rechaza_lo_demas(version):
    with pytest.raises(ErrorVerificacion):
        datos.version_mayor(version)


def test_el_orden_es_rol_luego_solo_lectura_luego_version(dueno):
    """Con el rol equivocado no se llega a mirar ni la transacción ni la versión."""
    _reemplazar_info(dueno, "2.0.0")
    with pytest.raises(ErrorVerificacion, match="rol"):
        datos.verificar(dueno, LECTOR)


# ------------------------------------------------------------------ configuración y conexión


@pytest.mark.parametrize("falta", [datos.URL_ENV, datos.ROL_ENV])
def test_sin_variables_de_entorno_se_detiene(entorno, monkeypatch, falta):
    monkeypatch.setenv(datos.URL_ENV, entorno.lector)
    monkeypatch.setenv(datos.ROL_ENV, LECTOR)
    monkeypatch.delenv(falta)
    with pytest.raises(ErrorConfiguracion, match=falta):
        datos.abrir()


def test_reintenta_la_conexion_y_no_muestra_la_url():
    url = "postgresql://reportes_lector:clave-que-no-debe-salir@127.0.0.1:1/base_secreta?connect_timeout=1"
    esperas = []
    with pytest.raises(ErrorConexion) as error:
        datos.abrir(url, LECTOR, esperar=esperas.append)
    assert esperas == [2, 4]  # 3 intentos con espera creciente
    texto = str(error.value)
    assert "3 intentos" in texto
    for dato in ("clave-que-no-debe-salir", "base_secreta", "127.0.0.1", "postgresql://"):
        assert dato not in texto
    assert error.value.__cause__ is None and error.value.__suppress_context__


def test_una_exige_una_sola_fila_y_no_se_lee_despues_de_cerrar(entorno):
    abiertos = datos.abrir(entorno.lector, LECTOR)
    with pytest.raises(ErrorDatos, match="4 filas en lugar de 1"):
        abiertos.una("para_revisar", desde=DIA_D, hasta=DIA_D)
    abiertos.cerrar()
    abiertos.cerrar()  # cerrar dos veces no falla
    with pytest.raises(ErrorDatos, match="ya se cerró"):
        abiertos.consulta("info")
