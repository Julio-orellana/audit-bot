"""005-T5 · Forma de `.github/workflows/pdf-a-pedido.yml` (R2, R5, R6). La sintaxis la revisa `actionlint`."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml

from reporte import firma
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

FLUJO = Path(__file__).resolve().parents[2] / ".github/workflows/pdf-a-pedido.yml"
ENTRADAS = [*firma.ENTRADAS, "firma"]


@pytest.fixture(scope="module")
def flujo() -> dict:
    datos = yaml.safe_load(FLUJO.read_text(encoding="utf-8"))
    datos["on"] = datos.pop(True, datos.get("on"))  # YAML 1.1 lee la clave `on` como True
    return datos


@pytest.fixture(scope="module")
def trabajo(flujo) -> dict:
    return flujo["jobs"]["pdf"]


def test_solo_lo_dispara_el_bot_con_las_entradas_del_plan(flujo):
    afirmar_igual(list(flujo["on"]), ["workflow_dispatch"], "solo workflow_dispatch")
    afirmar_igual(sorted(flujo["on"]["workflow_dispatch"]["inputs"]), sorted(ENTRADAS), "entradas del plan §1.3")
    afirmar("run-name" not in flujo, "el título de la ejecución no lleva entradas")


def test_permisos_concurrencia_y_tiempo(flujo, trabajo):
    afirmar_igual(flujo["permissions"], {"contents": "read"}, "permisos")
    afirmar("permissions" not in trabajo, "el trabajo no pide más")
    afirmar_igual(flujo["concurrency"], {"group": "pdf-a-pedido-${{ github.run_id }}",
                                         "cancel-in-progress": False}, "un grupo por pedido: GitHub no cancela ninguno")
    afirmar_igual(trabajo["timeout-minutes"], 10, "10 minutos")
    afirmar(sum(p["timeout-minutes"] for p in trabajo["steps"]) < 10, "siempre queda tiempo para avisar (R5)")


def test_las_entradas_van_por_env_y_nunca_en_un_comando(trabajo):
    afirmar_igual(trabajo["env"], {f"ENTRADA_{e.upper()}": f"${{{{ inputs.{e} }}}}" for e in ENTRADAS}, "entradas")
    for paso in trabajo["steps"]:
        afirmar("${{" not in str(paso.get("run", "")), "ningún `${{ }}` dentro de `run`")
        afirmar("inputs." not in str(paso), "los pasos no interpolan entradas")


def test_sin_artefactos_ni_secretos_de_mas(trabajo):
    for paso in trabajo["steps"]:
        afirmar("upload-artifact" not in paso.get("uses", "") and "cache/save" not in paso.get("uses", ""),
                "nada se guarda (R2)")
        afirmar(("secrets." in str(paso)) == (paso.get("name") in ("Generar y enviar", "Avisar si falló")),
                "los secretos, solo en los pasos que los usan")
        if "uses" in paso:
            afirmar(re.fullmatch(r"[\w.-]+(/[\w.-]+)+@v\d+\.\d+\.\d+", paso["uses"]) is not None, "versión exacta")


def test_el_aviso_de_respaldo_solo_si_nadie_aviso(trabajo):
    generar, avisar = trabajo["steps"][-2:]
    afirmar_igual((generar["id"], generar["run"]), ("pedido", "python -m reporte.a_pedido"), "el paso principal")
    afirmar_igual(avisar["if"], "${{ failure() && steps.pedido.outputs.avisado != 'si' }}", "condición del respaldo")
    afirmar_igual(avisar["run"], "python -m reporte.aviso_pedido", "el respaldo")
