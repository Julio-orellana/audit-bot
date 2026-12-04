"""005-T5 · Forma de `.github/workflows/pdf-a-pedido.yml` (R2, R5, R6). La sintaxis la revisa `actionlint`.

Auditoría A4a-02: el script del primer paso se saca del YAML y se ejecuta aquí
con eventos de prueba, sin GitHub.
"""

from __future__ import annotations

import json
import os
import re
import shutil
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
        "pedido_id": "MndWi0nRp-XSxsibyT3vpk", "firma": "P0ofRZF3TQBo3WjLmQfvSoYMnMNBKx11SEOYapToy9Y"}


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
        afirmar(("secrets." in str(paso)) == (paso.get("name") in (*CON_ENTRADAS, "Avisar a Julio sin Python")),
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


# ------------------------------------------------------------------ A4a-05: el último recurso, sin Python

TOKEN, ADMIN = "000000:token-de-prueba-que-no-debe-salir", "700000001"
CURL_FALSO = """#!{python}
import json, os, sys
registro = os.environ["CURL_FALSO"]
llamadas = json.load(open(registro)) if os.path.exists(registro) else []
llamadas.append(sys.argv[1:])
json.dump(llamadas, open(registro, "w"))
codigo, cuerpo = json.loads(os.environ["CURL_RESPUESTAS"])[len(llamadas) - 1]
sys.stdout.write(cuerpo)
sys.exit(codigo)
"""


def _ultimo_recurso(trabajo, tmp_path, *respuestas) -> tuple[subprocess.CompletedProcess, list[list[str]]]:
    """Corre el script del último paso en una carpeta vacía, con un `curl` de mentira y sin Python a la vista."""
    herramientas, vacia, registro = tmp_path / "bin", tmp_path / "vacia", tmp_path / "llamadas.json"
    herramientas.mkdir()
    vacia.mkdir()
    (herramientas / "curl").write_text(CURL_FALSO.format(python=sys.executable), encoding="utf-8")
    (herramientas / "curl").chmod(0o755)
    for nombre in ("jq", "bash"):
        (herramientas / nombre).symlink_to(shutil.which(nombre))
    entorno = {"PATH": str(herramientas), "TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID_ADMIN": ADMIN,
               "CURL_FALSO": str(registro), "CURL_RESPUESTAS": json.dumps(respuestas)}
    paso = trabajo["steps"][-1]
    resultado = subprocess.run([shutil.which("bash"), "--noprofile", "--norc", "-eo", "pipefail", "-c", paso["run"]],
                               env=entorno, cwd=vacia, capture_output=True, text=True, timeout=30)
    afirmar(not os.listdir(vacia), "no deja archivos (tampoco la respuesta de Telegram)")
    return resultado, json.loads(registro.read_text()) if registro.exists() else []


@pytest.mark.skipif(not (shutil.which("jq") and shutil.which("bash")), reason="necesita bash y jq, como el equipo de GitHub")
class TestUltimoRecurso:
    def test_a4a_05_avisa_a_julio_sin_checkout_ni_modulos_de_python(self, trabajo, tmp_path):
        resultado, llamadas = _ultimo_recurso(trabajo, tmp_path, (0, '{"ok":true,"result":{"chat":{"id":700000001}}}'))
        afirmar_igual((resultado.returncode, resultado.stdout, resultado.stderr),
                      (0, "Aviso a Julio: enviado (intento 1).\n", ""), "sale bien y no muestra la respuesta")
        afirmar_igual(len(llamadas), 1, "un solo mensaje")
        afirmar(f"chat_id={ADMIN}" in llamadas[0] and f"text={aviso_pedido.PARA_JULIO}" in llamadas[0],
                "a Julio, con el mismo texto fijo que usa Python")
        afirmar_igual(llamadas[0][-1], f"https://api.telegram.org/bot{TOKEN}/sendMessage", "por sendMessage")
        afirmar(all(a.startswith("--") or a == llamadas[0][-1] or a in ("20", f"chat_id={ADMIN}",
                                                                         f"text={aviso_pedido.PARA_JULIO}")
                    for a in llamadas[0]), "y nada más: ni entradas ni otros datos")

    @pytest.mark.parametrize(("respuestas", "codigo", "intentos"), [
        (((0, '{"ok":false}'), (0, '{"ok":false}')), 1, 2), (((22, ""), (22, "")), 1, 2), (((0, ""), (0, "ok")), 1, 2),
        (((28, ""), (0, '{"ok":true}')), 0, 2), (((0, '{"ok":"true"}'), (0, '{"ok":true}')), 0, 2),
    ], ids=["ok: false", "un error HTTP", "respuestas que no son JSON", "al segundo intento", "ok como texto, y después bien"])
    def test_a4a_05_solo_consta_con_ok_true_y_reintenta_una_vez(self, trabajo, tmp_path, respuestas, codigo, intentos):
        resultado, llamadas = _ultimo_recurso(trabajo, tmp_path, *respuestas)
        afirmar_igual((resultado.returncode, len(llamadas)), (codigo, intentos), "código e intentos")
        esperado = "Aviso a Julio: enviado (intento 2).\n" if codigo == 0 else "Aviso a Julio: no se pudo confirmar.\n"
        afirmar_igual((resultado.stdout, resultado.stderr), (esperado, ""), "el registro, con un texto fijo")
        afirmar(TOKEN not in resultado.stdout + resultado.stderr and ADMIN not in resultado.stdout + resultado.stderr,
                "sin el token ni el chat")


def test_a4a_05_el_ultimo_paso_no_depende_del_checkout(trabajo):
    paso = trabajo["steps"][-1]
    afirmar_igual((paso["name"], paso["shell"]), ("Avisar a Julio sin Python", "bash"), "el último paso")
    afirmar("python" not in paso["run"] and "reporte" not in paso["run"].replace("registro", ""),
            "ni Python ni archivos del repositorio")
    afirmar_igual(paso["env"], {"TELEGRAM_BOT_TOKEN": "${{ secrets.TELEGRAM_BOT_TOKEN }}",
                                "TELEGRAM_CHAT_ID_ADMIN": "${{ secrets.TELEGRAM_CHAT_ID_ADMIN }}"},
                  "solo el token y el chat de Julio: ni entradas ni otros secretos")
    afirmar(aviso_pedido.PARA_JULIO in paso["run"], "el mismo texto fijo que usa Python")
    afirmar_igual(" ".join(paso["if"].split()),
                  "${{ failure() && steps.entradas.outcome == 'success' && steps.pedido.outputs.aviso_julio != 'enviado'"
                  " && steps.respaldo.outputs.aviso_julio != 'enviado'"
                  " && steps.respaldo.outputs.aviso_julio != 'no-corresponde' }}",
                  "solo si falló y a Julio no le consta ningún aviso")
    afirmar_igual((aviso_pedido.ENVIADO, aviso_pedido.NO_CORRESPONDE), ("enviado", "no-corresponde"),
                  "las mismas palabras que escribe Python")


def test_a4a_05_sin_el_repositorio_el_respaldo_de_python_no_arranca(tmp_path):
    """Por eso existe el último paso: en una carpeta vacía, el respaldo falla antes de avisar."""
    listo = subprocess.run([sys.executable, "-m", "reporte.aviso_pedido"], cwd=tmp_path, env={"PATH": os.defpath},
                           capture_output=True, text=True, timeout=30)
    afirmar(listo.returncode == 1 and "ModuleNotFoundError" in listo.stderr, "no encuentra el módulo")
