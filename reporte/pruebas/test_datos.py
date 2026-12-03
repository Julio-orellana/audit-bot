"""001-T30 y T40 · La versión mínima de `reporte/datos.py`, sin base.

La base es un doble que anota cada sentencia: así se ve que, con una versión
vieja, no se lee nada más que la sesión y `reportes.info()`. Con Postgres:
`db/pruebas/test_consultas_datos.py`.
"""

from __future__ import annotations

import pytest

from reporte import datos, generar
from reporte.consultas import cargar
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.test_generar import ADMIN, Corrida

ROL = "reportes_lector"
INFO = cargar("info").sql


class _Cursor:
    def __init__(self, con):
        self.con, self.filas = con, []

    def execute(self, sentencia, argumentos=None):
        self.con.sentencias.append(sentencia)
        if sentencia == INFO:
            self.filas = [{"version": self.con.version, "zona": "America/Guatemala", "hora_corte_jornada": 0}]
        else:
            self.filas = [{"rol": ROL, "solo_lectura": "on"}]

    def fetchone(self):
        return self.filas[0]

    def fetchall(self):
        return list(self.filas)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


class ConexionFalsa:
    """Lo mínimo que usan `abrir()` y `verificar()`."""

    def __init__(self, version: str):
        self.version, self.sentencias, self.closed = version, [], False

    def cursor(self, **_):
        return _Cursor(self)

    def execute(self, sentencia):
        self.sentencias.append(sentencia)

    def rollback(self):
        pass

    def close(self):
        self.closed = True


def _abrir(monkeypatch, version: str) -> ConexionFalsa:
    con = ConexionFalsa(version)
    monkeypatch.setattr(datos, "_conectar", lambda *_a: con)
    return con


def test_el_codigo_necesita_la_1_3_0():
    afirmar_igual((datos.VERSION_MAYOR, datos.VERSION_NECESARIA), (1, "1.3.0"), "la versión que declara reporte/")


@pytest.mark.parametrize("version", ["1.2.0", "1.2.9", "1.1.0", "1.0.0"])
def test_una_menor_mas_vieja_se_detiene_antes_de_leer(monkeypatch, version):
    con = _abrir(monkeypatch, version)
    with pytest.raises(datos.ErrorVersionVieja) as error:
        datos.abrir("postgresql://de-prueba", ROL)
    afirmar_igual(str(error.value), f"la base está en reportes {version}; este código necesita 1.3.0", "el texto exacto")
    afirmar(isinstance(error.value, datos.ErrorVerificacion), "es una falla de la verificación")
    afirmar_igual(con.sentencias[1:], [INFO], "después de la sesión, solo info(): ni el límite de tiempo ni una consulta")
    afirmar(con.closed, "y la conexión queda cerrada")


@pytest.mark.parametrize("version", ["1.3.0", "1.3.7", "1.4.0", "1.10.0"])
def test_la_pedida_o_una_menor_mas_nueva_pasa(monkeypatch, version):
    con = _abrir(monkeypatch, version)
    with datos.abrir("postgresql://de-prueba", ROL) as abiertos:
        afirmar_igual(abiertos.info["version"], version, "se abre")
    afirmar(con.closed, "y se cierra al salir")


@pytest.mark.parametrize("version", ["0.9.0", "2.0.0", "2.5.0"])
def test_otra_mayor_conserva_su_mensaje(monkeypatch, version):
    _abrir(monkeypatch, version)
    with pytest.raises(datos.ErrorVerificacion, match=r"este código espera la versión 1\.x") as error:
        datos.abrir("postgresql://de-prueba", ROL)
    afirmar(not isinstance(error.value, datos.ErrorVersionVieja), "no es el caso de una menor vieja")


def test_julio_recibe_el_texto_exacto_y_no_sale_ningun_pdf(tmp_path, monkeypatch):
    _abrir(monkeypatch, "1.2.0")
    corrida = Corrida(tmp_path)
    corrida.abrir = datos.abrir  # la de verdad, sobre la conexión falsa
    afirmar(corrida() == generar.FALLO, "termina con error")
    texto = "la base está en reportes 1.2.0; este código necesita 1.3.0"
    afirmar(f"leer la base: {texto}." in corrida.registro(), "el registro lo dice")
    afirmar_igual(corrida.metodos(), ["sendMessage"], "un aviso y ningún documento")
    afirmar_igual(corrida.chats("sendMessage"), [ADMIN], "solo a Julio")
    afirmar_igual(corrida.marcas(), [], "no consta como enviado")
