"""002 · `reporte/pendientes.py`: los días que dejó `idempotencia.py`, en orden (2/12/2026).

`generar.main` está simulado: aquí solo se comprueba qué se le pide y en qué
orden. Lo que hace `generar.py` con cada día lo prueban `test_generar.py` y
`test_idempotencia.py`.
"""

from __future__ import annotations

import io
import json

import pytest

from reporte import pendientes
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual


class Generar:
    """Hace las veces de `generar.main`: anota cada llamada y devuelve los códigos dados."""

    def __init__(self, *codigos: int):
        self.codigos = list(codigos)
        self.llamadas: list[list[str]] = []

    def __call__(self, argv: list[str]) -> int:
        self.llamadas.append(argv)
        return self.codigos.pop(0) if self.codigos else 0


def _correr(envios, generar: Generar, destino="duenos", forzar="false") -> tuple[int, str]:
    salida = io.StringIO()
    entorno = {"ENVIOS": envios if isinstance(envios, str) else json.dumps(envios),
               "DESTINO": destino, "FORZAR": forzar}
    return pendientes.main(entorno=entorno, enviar=generar, salida=salida), salida.getvalue()


TRES = [
    {"fecha": "2026-11-29", "tipos": ["diario", "semanal"], "retraso": True},
    {"fecha": "2026-11-30", "tipos": ["diario", "mensual"], "retraso": True},
    {"fecha": "2026-12-01", "tipos": ["diario"], "retraso": False},
]


def test_envia_cada_dia_del_mas_viejo_al_mas_nuevo():
    generar = Generar()
    codigo, registro = _correr(TRES, generar)
    afirmar_igual(codigo, 0, "termina bien")
    afirmar_igual(generar.llamadas, [
        ["--fecha", "2026-11-29", "--tipo", "diario,semanal", "--destino", "duenos", "--con-retraso"],
        ["--fecha", "2026-11-30", "--tipo", "diario,mensual", "--destino", "duenos", "--con-retraso"],
        ["--fecha", "2026-12-01", "--tipo", "diario", "--destino", "duenos"],
    ], "un llamado por día, con sus tipos y la nota solo en los atrasados")
    afirmar("Día 3 de 3: 2026-12-01." in registro, "el registro dice el día")


def test_forzar_y_destino_pasan_tal_cual():
    generar = Generar()
    _correr([{"fecha": "2026-11-18", "tipos": ["diario"], "retraso": False}], generar, destino="julio", forzar="true")
    afirmar_igual(generar.llamadas, [["--fecha", "2026-11-18", "--tipo", "diario", "--destino", "julio", "--forzar"]],
                  "forzar y destino")


def test_si_un_dia_falla_los_siguientes_salen_igual():
    """El más viejo falla (no deja marca: el siguiente disparo lo reintenta); los otros salen."""
    generar = Generar(1, 0, 0)
    codigo, registro = _correr(TRES, generar)
    afirmar_igual(len(generar.llamadas), 3, "se intentan los tres")
    afirmar_igual(codigo, 1, "y la ejecución queda en rojo")
    afirmar("El del 2026-11-29 no salió completo" in registro and "1 de 3 días con fallas" in registro, "lo dice")


def test_nada_pendiente_no_llama_a_nadie():
    generar = Generar()
    codigo, _ = _correr([], generar)
    afirmar(codigo == 0 and generar.llamadas == [], "termina bien sin enviar")


@pytest.mark.parametrize("envios", [
    "no es json",
    {"fecha": "2026-11-29"},
    [{"fecha": "29/11/2026", "tipos": ["diario"], "retraso": False}],
    [{"fecha": "2026-11-29", "tipos": ["anual"], "retraso": False}],
    [{"fecha": "2026-11-29", "tipos": [], "retraso": False}],
    [{"fecha": "2026-11-29", "tipos": ["diario"], "retraso": "si"}],
    [{"fecha": "2026-11-30", "tipos": ["diario"], "retraso": False},
     {"fecha": "2026-11-29", "tipos": ["diario"], "retraso": False}],
])
def test_envios_no_validos_no_envian_nada(envios):
    generar = Generar()
    codigo, _ = _correr(envios, generar)
    afirmar(codigo == 2 and generar.llamadas == [], "no envía nada si la lista no tiene la forma esperada")


def test_destino_no_valido_no_envia_nada():
    generar = Generar()
    codigo, _ = _correr(TRES, generar, destino="todos")
    afirmar(codigo == 2 and generar.llamadas == [], "solo julio o duenos")
