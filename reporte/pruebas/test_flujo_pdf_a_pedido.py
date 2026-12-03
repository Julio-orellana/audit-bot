"""005-T5 · Forma de `.github/workflows/pdf-a-pedido.yml` (R2, R5, R6). La sintaxis la revisa `actionlint`.

Auditoría A4a-02: el script del primer paso se saca del YAML y se ejecuta aquí
con eventos de prueba, sin GitHub.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from reporte import a_pedido, aviso_pedido, firma
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

FLUJO = Path(__file__).resolve().parents[2] / ".github/workflows/pdf-a-pedido.yml"
ENTRADAS = [*firma.ENTRADAS, "firma"]
ENV_DE_ENTRADAS = {f"ENTRADA_{e.upper()}": f"${{{{ inputs.{e} }}}}" for e in ENTRADAS}
CON_ENTRADAS = ("Generar y enviar", "Avisar si falló")  # los únicos pasos que las reciben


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
    afirmar_igual(trabajo["timeout-minutes"], 12, "12 minutos")
    afirmar(sum(p["timeout-minutes"] for p in trabajo["steps"]) < 12, "siempre queda tiempo para avisar (R5)")
    afirmar_igual(aviso_pedido.GRACIA.total_seconds(), trabajo["timeout-minutes"] * 60,
                  "el margen del aviso de respaldo es lo que dura el flujo")


def test_a4a_02_las_entradas_van_solo_a_los_pasos_que_las_usan(flujo, trabajo):
    afirmar("env" not in flujo and "env" not in trabajo, "ni el flujo ni el trabajo tienen `env`: el registro lo muestra")
    for paso in trabajo["steps"]:
        afirmar("${{" not in str(paso.get("run", "")), "ningún `${{ }}` dentro de `run`")
        propias = {clave: valor for clave, valor in paso.get("env", {}).items() if clave.startswith("ENTRADA_")}
        afirmar_igual(propias, ENV_DE_ENTRADAS if paso.get("name") in CON_ENTRADAS else {}, "entradas del paso")
        sin_env = {clave: valor for clave, valor in paso.items() if clave != "env"}
        afirmar("inputs." not in str(sin_env), "las entradas solo pasan por `env`")


# ------------------------------------------------------------------ A4a-02: el primer paso


def test_a4a_02_lo_primero_es_validar_las_entradas(trabajo):
    primero, segundo = trabajo["steps"][:2]
    afirmar_igual((primero["name"], primero["id"]), ("Validar las entradas", "entradas"), "el primer paso")
    afirmar(segundo["uses"].startswith("actions/checkout@"), "antes del checkout")
    afirmar_igual(sorted(primero), ["id", "name", "run", "shell", "timeout-minutes"], "sin `env`, `with` ni `if`")
    afirmar_igual(primero["shell"], "python3 {0}", "con el Python del equipo, sin instalar nada")
    for paso in trabajo["steps"][1:]:
        afirmar("always()" not in str(paso.get("if", "")), "si no pasan, ningún paso corre a la fuerza")
        if "if" in paso:
            afirmar("steps.entradas.outcome == 'success'" in paso["if"], "sin entradas válidas no se avisa a nadie")


def _validar(trabajo, tmp_path, evento) -> subprocess.CompletedProcess:
    """Corre el script del primer paso como lo hace GitHub: un archivo aparte y el evento en un JSON."""
    script, archivo = tmp_path / "paso.py", tmp_path / "evento.json"
    script.write_text(trabajo["steps"][0]["run"], encoding="utf-8")
    if evento is not None:
        archivo.write_text(evento if isinstance(evento, str) else json.dumps(evento), encoding="utf-8")
    return subprocess.run([sys.executable, "-I", str(script)], env={"GITHUB_EVENT_PATH": str(archivo)},
                          capture_output=True, text=True, cwd=tmp_path, timeout=30)


BIEN = {"productos": "12,34", "categorias": "", "desde": "2026-12-01", "hasta": "2026-12-01",
        "emitido": "2026-12-02T15:04:05Z", "destino_ref": "FdL4GEfE_VWdFFYjvuYHxx",
        "firma": "YOrq4YAf_3XSBcJWNhtyNEP0M0Y4J1F5ud24HviS5H8"}


@pytest.mark.parametrize("cambios", [
    {}, {"productos": "1,2,3,4,5"}, {"productos": "", "categorias": "7,8,9"}, {"productos": ""},
    {"productos": "9" * 18}, {"destino_ref": "-_" * 11, "firma": "_" * 43},
], ids=["el vector 1 del plan", "cinco productos", "tres categorías", "el reporte diario", "un id largo", "base64url"])
def test_a4a_02_las_entradas_bien_formadas_pasan(trabajo, tmp_path, cambios):
    entradas = {**BIEN, **cambios}
    resultado = _validar(trabajo, tmp_path, {"inputs": entradas})
    afirmar_igual((resultado.returncode, resultado.stdout, resultado.stderr),
                  (0, "Las entradas tienen la forma esperada.\n", ""), "pasa y no las repite")
    # Lo que deja pasar el primer paso, Python lo entiende (el resto lo decide con la firma).
    afirmar(a_pedido.validar(entradas) is not None and firma.leer_emitido(entradas["emitido"]) is not None,
            "la misma forma que valida Python")


PERSONA = "Persona De Prueba"


@pytest.mark.parametrize("cambios", [
    {"productos": PERSONA}, {"categorias": PERSONA}, {"desde": PERSONA}, {"hasta": PERSONA}, {"emitido": PERSONA},
    {"destino_ref": PERSONA}, {"firma": PERSONA}, {"productos": "Gallo"}, {"productos": "1;ls"},
    {"productos": "$(id)"}, {"productos": "1 2"}, {"productos": "1\n"}, {"productos": "１２"}, {"productos": "0"},
    {"productos": "-1"}, {"productos": "1,"}, {"productos": "9" * 19}, {"productos": "1,2,3,4,5,6"},
    {"categorias": "1,2,3,4"}, {"desde": "2026-11-1"}, {"desde": ""}, {"hasta": "20261118"},
    {"hasta": "2026-11-18\n"}, {"emitido": "2026-12-02T15:04:05.000Z"}, {"emitido": "2026-12-02T15:04:05+00:00"},
    {"emitido": ""}, {"destino_ref": "FdL4GEfE_VWdFFYjvuYHx"}, {"destino_ref": "FdL4GEfE/VWdFFYjvuYHxx"},
    {"firma": "YOrq4YAf_3XSBcJWNhtyNEP0M0Y4J1F5ud24HviS5H8="}, {"firma": ""}, {"otra": "valor de mas"},
    {"productos": 12}, {"categorias": None}, {"desde": ["2026-12-01"]},
], ids=repr)
def test_a4a_02_una_entrada_mal_formada_termina_el_flujo_sin_quedar_escrita(trabajo, tmp_path, cambios):
    resultado = _validar(trabajo, tmp_path, {"inputs": {**BIEN, **cambios}})
    afirmar_igual((resultado.returncode, resultado.stdout, resultado.stderr),
                  (1, "", "Las entradas no tienen la forma esperada. No se hizo nada.\n"),
                  "termina con error y solo dice un texto fijo")


@pytest.mark.parametrize("evento", [
    {"inputs": {clave: valor for clave, valor in BIEN.items() if clave != "firma"}}, {"inputs": None},
    {"inputs": [PERSONA]}, {"inputs": PERSONA}, {}, [PERSONA], f'{{"inputs": {{"productos": "{PERSONA}"', "", None,
], ids=["falta una", "inputs nulo", "inputs lista", "inputs texto", "sin inputs", "no es un objeto", "JSON cortado",
        "archivo vacío", "sin archivo"])
def test_a4a_02_un_evento_raro_tampoco_pasa_ni_se_muestra(trabajo, tmp_path, evento):
    resultado = _validar(trabajo, tmp_path, evento)
    afirmar_igual((resultado.returncode, resultado.stdout, resultado.stderr),
                  (1, "", "Las entradas no tienen la forma esperada. No se hizo nada.\n"), "el mismo texto fijo")


def test_sin_artefactos_ni_secretos_de_mas(trabajo):
    for paso in trabajo["steps"]:
        afirmar("upload-artifact" not in paso.get("uses", "") and "cache/save" not in paso.get("uses", ""),
                "nada se guarda (R2)")
        afirmar(("secrets." in str(paso)) == (paso.get("name") in ("Generar y enviar", "Avisar si falló")),
                "los secretos, solo en los pasos que los usan")
        if "uses" in paso:
            afirmar(re.fullmatch(r"[\w.-]+(/[\w.-]+)+@v\d+\.\d+\.\d+", paso["uses"]) is not None, "versión exacta")


def test_el_aviso_de_respaldo_solo_si_falta_algun_aviso(trabajo):
    generar, avisar = (paso for paso in trabajo["steps"] if paso.get("name") in CON_ENTRADAS)
    afirmar_igual((generar["id"], generar["run"]), ("pedido", "python -m reporte.a_pedido"), "el paso principal")
    afirmar_igual(avisar["if"], "${{ failure() && steps.entradas.outcome == 'success'"
                                " && steps.pedido.outputs.avisos != 'completos' }}", "condición del respaldo")
    afirmar_igual((avisar["id"], avisar["run"]), ("respaldo", "python -m reporte.aviso_pedido"), "el respaldo")
    # A4a-04: el respaldo sabe qué aviso ya salió y reintenta solo el que falta.
    afirmar_igual({clave: valor for clave, valor in avisar["env"].items() if clave.startswith("AVISO_")},
                  {"AVISO_JULIO": "${{ steps.pedido.outputs.aviso_julio }}",
                   "AVISO_CHAT": "${{ steps.pedido.outputs.aviso_chat }}"}, "lo que ya consta, por destinatario")
    afirmar_igual(set(aviso_pedido.Avisos("enviado", "enviado").salidas()), {"aviso_julio", "aviso_chat", "avisos"},
                  "las mismas salidas que escribe Python")
