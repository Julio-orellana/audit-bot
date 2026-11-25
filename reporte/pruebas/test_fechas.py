import json
from datetime import datetime
from pathlib import Path

import pytest

from reporte.fechas import resolver_periodo

VECTORES = Path(__file__).resolve().parents[2] / "pruebas" / "fechas.json"
CASOS = json.loads(VECTORES.read_text(encoding="utf-8"))


@pytest.mark.parametrize("caso", CASOS, ids=[caso["id"] for caso in CASOS])
def test_periodo(caso):
    ahora = datetime.fromisoformat(caso["ahora"])
    assert resolver_periodo(caso["periodo"], ahora) == caso["esperado"]
