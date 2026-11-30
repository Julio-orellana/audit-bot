"""002-T12 · Forma de `.github/workflows/reporte-diario.yml` (plan §6, R4, R6, R7, CA-9, CA-11, CA-12).

Lee el YAML y comprueba lo que se puede comprobar sin ejecutarlo: horarios,
entradas, permisos mínimos, tiempo máximo, concurrencia, que los secretos
solo estén en el paso que los usa y que el artefacto sea solo la marca de
texto. La sintaxis y las expresiones las revisa `actionlint` en
`.github/workflows/flujos.yml`.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml

from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

RAIZ = Path(__file__).resolve().parents[2]
FLUJO = RAIZ / ".github" / "workflows" / "reporte-diario.yml"
SECRETOS = {"REPORTES_DATABASE_URL", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_IDS", "TELEGRAM_CHAT_ID_ADMIN"}


@pytest.fixture(scope="module")
def flujo() -> dict:
    datos = yaml.safe_load(FLUJO.read_text(encoding="utf-8"))
    # YAML 1.1 lee la clave `on` como True.
    datos["on"] = datos.pop(True, datos.get("on"))
    return datos


@pytest.fixture(scope="module")
def pasos(flujo) -> list[dict]:
    return flujo["jobs"]["reporte"]["steps"]


def _paso(pasos: list[dict], nombre: str) -> dict:
    return next(p for p in pasos if p.get("name") == nombre)


def test_dos_horarios(flujo):
    afirmar_igual([h["cron"] for h in flujo["on"]["schedule"]], ["47 12 * * *", "27 13 * * *"],
                  "6:47 y 7:27 en Guatemala (UTC−6)")


def test_entradas_manuales(flujo):
    entradas = flujo["on"]["workflow_dispatch"]["inputs"]
    afirmar_igual(sorted(entradas), ["destino", "fecha", "forzar", "tipo"], "entradas")
    afirmar_igual((entradas["destino"]["options"], entradas["destino"]["default"]), (["julio", "duenos"], "julio"),
                  "a mano, por defecto solo a Julio")
    afirmar_igual(entradas["tipo"]["options"], ["auto", "diario", "semanal", "mensual"], "tipos")
    afirmar_igual((entradas["forzar"]["type"], entradas["forzar"]["default"]), ("boolean", False), "forzar")


def test_los_horarios_van_a_los_duenos(pasos):
    entorno = _paso(pasos, "Ver si ya se envió")["env"]
    afirmar_igual(entorno["ENTRADA_DESTINO"], "${{ inputs.destino || 'duenos' }}",
                  "sin entradas (horario) el destino es duenos")
    afirmar_igual(entorno["ENTRADA_FORZAR"], "${{ inputs.forzar && 'true' || 'false' }}", "sin forzar")


def test_permisos_minimos(flujo):
    afirmar_igual(flujo["permissions"], {"contents": "read", "actions": "read"}, "permisos del flujo")
    afirmar("permissions" not in flujo["jobs"]["reporte"], "el trabajo no pide más")


def test_tiempo_maximo_y_concurrencia(flujo):
    trabajo = flujo["jobs"]["reporte"]
    afirmar(0 < trabajo["timeout-minutes"] <= 10, "timeout-minutes de 10 como máximo")
    afirmar_igual(flujo["concurrency"], {"group": "reporte-diario", "cancel-in-progress": False},
                  "una ejecución a la vez, sin cancelar la que corre")


def test_python_312_con_cache(pasos):
    python = next(p for p in pasos if p.get("uses", "").startswith("actions/setup-python@"))
    afirmar_igual(python["with"], {"python-version": "3.12", "cache": "pip",
                                   "cache-dependency-path": "reporte/requirements.txt"}, "Python y caché")


def test_secretos_solo_en_el_paso_que_los_usa(flujo, pasos):
    """R6: ni en el flujo ni en el trabajo; solo en `Generar y enviar`."""
    texto = FLUJO.read_text(encoding="utf-8")
    afirmar("env" not in flujo and "env" not in flujo["jobs"]["reporte"], "sin env del flujo ni del trabajo")
    for paso in pasos:
        entorno = paso.get("env", {})
        usados = {k for k, v in entorno.items() if "secrets." in str(v)}
        if paso.get("name") == "Generar y enviar":
            afirmar_igual(usados, SECRETOS, "los cuatro secretos en el paso que envía")
        else:
            afirmar(not usados, "ningún otro paso recibe secretos")
        afirmar("secrets." not in str(paso.get("run", "")) and "secrets." not in str(paso.get("with", "")),
                "los secretos nunca se interpolan en el script ni en `with`")
    afirmar(texto.count("secrets.") == len(SECRETOS), "cada secreto aparece una vez")


def test_las_entradas_no_se_interpolan_en_el_shell(pasos):
    """Contra la inyección de scripts: las entradas pasan por env."""
    for paso in pasos:
        afirmar(not re.search(r"\$\{\{", str(paso.get("run", ""))), "ningún `${{ }}` dentro de `run`")


TIPOS = ("diario", "semanal", "mensual")
SUBIDAS = {t: f"Guardar la marca del {t}" for t in TIPOS}


def test_envia_solo_si_hace_falta_y_solo_los_tipos_que_faltan(pasos):
    generar = _paso(pasos, "Generar y enviar")
    afirmar_igual(generar.get("if"), "steps.preparar.outputs.enviar == 'true'",
                  "solo si falta algún reporte o se pidió forzar")
    afirmar_igual(generar["env"]["TIPO"], "${{ steps.preparar.outputs.tipos }}",
                  "genera solo los tipos que dice idempotencia.py")
    afirmar(_paso(pasos, "Ver si ya se envió")["env"]["GITHUB_TOKEN"] == "${{ github.token }}",
            "el token de Actions, no un secreto propio")


def test_una_marca_por_tipo_aunque_otro_haya_fallado(pasos):
    """CA-7 y R4: si el diario salió y el semanal falló, la marca del diario se guarda igual."""
    for tipo, nombre in SUBIDAS.items():
        condicion = _paso(pasos, nombre).get("if", "")
        afirmar("!cancelled()" in condicion, f"{tipo}: se guarda aunque falle otro tipo")
        afirmar(f"steps.preparar.outputs.artefacto_{tipo} != ''" in condicion, f"{tipo}: solo si tocaba")
        afirmar(f"hashFiles(steps.preparar.outputs.marca_{tipo})" in condicion,
                f"{tipo}: solo si generar.py dejó la marca (es decir, si se envió)")


def test_el_artefacto_es_solo_la_marca(pasos):
    """R7 y CA-12: cada artefacto es un solo .txt, nunca el PDF."""
    for tipo, nombre in SUBIDAS.items():
        subir = _paso(pasos, nombre)
        afirmar(subir["uses"].startswith("actions/upload-artifact@"), "upload-artifact")
        afirmar_igual(subir["with"], {
            "name": f"${{{{ steps.preparar.outputs.artefacto_{tipo} }}}}",
            "path": f"${{{{ steps.preparar.outputs.marca_{tipo} }}}}",
            "if-no-files-found": "error",
            "retention-days": 7,
        }, f"{tipo}: un solo archivo, 7 días")
    usos = [p.get("uses", "") for p in pasos]
    afirmar(sum(u.startswith("actions/upload-artifact@") for u in usos) == 3, "un artefacto por tipo")


def test_acciones_fijadas_a_una_version(pasos):
    for paso in pasos:
        if "uses" in paso:
            afirmar(re.fullmatch(r"[\w.-]+/[\w.-]+@v\d+\.\d+\.\d+", paso["uses"]) is not None,
                    "cada acción con versión exacta")


def test_sin_modo_depuracion_que_muestre_comandos(pasos):
    for paso in pasos:
        afirmar("set -x" not in str(paso.get("run", "")), "sin `set -x`")
