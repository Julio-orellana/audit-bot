"""002-T12 · Forma de `.github/workflows/reporte-diario.yml` (plan §6, R4, R6, R7, CA-9, CA-11, CA-12).

Lee el YAML y comprueba lo que se puede comprobar sin ejecutarlo: horarios,
entradas, permisos mínimos, tiempo máximo, concurrencia, que los secretos
solo estén en los pasos que los usan y que el artefacto sea solo la marca de
texto. También los pasos del catálogo (004-a): no bloquean el reporte, solo
conocen el chat de Julio y guardan su lista en la caché. La sintaxis y las expresiones las revisa `actionlint` en
`.github/workflows/flujos.yml`.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml

from reporte import catalogo, idempotencia
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

RAIZ = Path(__file__).resolve().parents[2]
FLUJO = RAIZ / ".github" / "workflows" / "reporte-diario.yml"
SECRETOS = {"REPORTES_DATABASE_URL", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_IDS", "TELEGRAM_CHAT_ID_ADMIN"}
# El catálogo recibe la lista de chats solo para comprobar que el de administrador está en ella
# (decisión de Julio, 3/12/2026): `reporte/catalogo.py` le escribe solo a ese chat (004 CA-3).
# Los apodos no reciben la base ni los chats de los dueños: solo ids, el bot y el aviso a Julio (004-b).
SECRETOS_POR_PASO = {
    "Generar y enviar": SECRETOS,
    "Revisar el catálogo": SECRETOS,
    "Pedir apodos al bot": {"BOT_INTERNO_URL", "INTERNO_SECRETO", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID_ADMIN"},
}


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
    afirmar(0 < trabajo["timeout-minutes"] <= 15, "timeout-minutes de 15 como máximo (hasta 3 días atrasados)")
    afirmar_igual(flujo["concurrency"], {"group": "reporte-diario", "cancel-in-progress": False},
                  "una ejecución a la vez, sin cancelar la que corre")


def test_python_312_con_cache(pasos):
    python = next(p for p in pasos if p.get("uses", "").startswith("actions/setup-python@"))
    afirmar_igual(python["with"], {"python-version": "3.12", "cache": "pip",
                                   "cache-dependency-path": "reporte/requirements.txt"}, "Python y caché")


def test_secretos_solo_en_el_paso_que_los_usa(flujo, pasos):
    """R6: ni en el flujo ni en el trabajo; solo en los dos pasos que los usan."""
    texto = FLUJO.read_text(encoding="utf-8")
    afirmar("env" not in flujo and "env" not in flujo["jobs"]["reporte"], "sin env del flujo ni del trabajo")
    for paso in pasos:
        entorno = paso.get("env", {})
        usados = {k for k, v in entorno.items() if "secrets." in str(v)}
        afirmar_igual(usados, SECRETOS_POR_PASO.get(paso.get("name"), set()), "los secretos de cada paso")
        afirmar("secrets." not in str(paso.get("run", "")) and "secrets." not in str(paso.get("with", "")),
                "los secretos nunca se interpolan en el script ni en `with`")
    afirmar(texto.count("secrets.") == sum(map(len, SECRETOS_POR_PASO.values())), "no hay otros usos")


def test_las_entradas_no_se_interpolan_en_el_shell(pasos):
    """Contra la inyección de scripts: las entradas pasan por env."""
    for paso in pasos:
        afirmar(not re.search(r"\$\{\{", str(paso.get("run", ""))), "ningún `${{ }}` dentro de `run`")


SUBIDAS = {n: f"Guardar la marca {n}" for n in range(1, idempotencia.MARCAS + 1)}


def test_envia_solo_si_hace_falta_y_solo_lo_que_falta(pasos):
    generar = _paso(pasos, "Generar y enviar")
    afirmar_igual(generar.get("if"), "steps.preparar.outputs.enviar == 'true'",
                  "solo si falta algún reporte o se pidió forzar")
    afirmar_igual(generar["env"]["ENVIOS"], "${{ steps.preparar.outputs.envios }}",
                  "envía los días y tipos que dice idempotencia.py")
    afirmar_igual(generar["run"].strip(), "python -m reporte.pendientes", "día por día, del más viejo al más nuevo")
    afirmar(_paso(pasos, "Ver si ya se envió")["env"]["GITHUB_TOKEN"] == "${{ github.token }}",
            "el token de Actions, no un secreto propio")


def test_una_marca_por_reporte_aunque_otro_haya_fallado(pasos):
    """CA-7 y R4: si el diario salió y el semanal falló, la marca del diario se guarda igual."""
    for n, nombre in SUBIDAS.items():
        condicion = _paso(pasos, nombre).get("if", "")
        afirmar("!cancelled()" in condicion, f"{n}: se guarda aunque falle otro reporte")
        afirmar(f"steps.preparar.outputs.artefacto_{n} != ''" in condicion, f"{n}: solo si tocaba")
        afirmar(f"hashFiles(steps.preparar.outputs.marca_{n})" in condicion,
                f"{n}: solo si generar.py dejó la marca (es decir, si se envió)")


def test_el_artefacto_es_solo_la_marca(pasos):
    """R7 y CA-12: cada artefacto es un solo .txt, nunca el PDF."""
    for n, nombre in SUBIDAS.items():
        subir = _paso(pasos, nombre)
        afirmar(subir["uses"].startswith("actions/upload-artifact@"), "upload-artifact")
        afirmar_igual(subir["with"], {
            "name": f"${{{{ steps.preparar.outputs.artefacto_{n} }}}}",
            "path": f"${{{{ steps.preparar.outputs.marca_{n} }}}}",
            "if-no-files-found": "error",
            "retention-days": 7,
        }, f"{n}: un solo archivo, 7 días")
    usos = [p.get("uses", "") for p in pasos]
    afirmar(sum(u.startswith("actions/upload-artifact@") for u in usos) == idempotencia.MARCAS,
            "un paso por cada marca que puede dejar idempotencia.py")


def test_acciones_fijadas_a_una_version(pasos):
    for paso in pasos:
        if "uses" in paso:
            afirmar(re.fullmatch(r"[\w.-]+(/[\w.-]+)+@v\d+\.\d+\.\d+", paso["uses"]) is not None,
                    "cada acción con versión exacta")


def test_sin_modo_depuracion_que_muestre_comandos(pasos):
    for paso in pasos:
        afirmar("set -x" not in str(paso.get("run", "")), "sin `set -x`")


# ------------------------------------------------------------------ 004-a: el catálogo

RECUPERAR = "Recuperar la lista de productos conocidos"
REVISAR = "Revisar el catálogo"
GUARDAR = "Guardar la lista de productos conocidos"
APODOS = "Pedir apodos al bot"
# Los apodos van antes de guardar: sacan de la lista los que el bot ya atendió (auditoría A5-12).
DEL_CATALOGO = [RECUPERAR, REVISAR, APODOS, GUARDAR]


def test_el_catalogo_va_despues_del_reporte_y_de_sus_marcas(pasos):
    nombres = [p.get("name") for p in pasos]
    afirmar_igual(nombres[-4:], DEL_CATALOGO, "los cuatro últimos pasos, en orden")
    ultima_marca = SUBIDAS[idempotencia.MARCAS]
    afirmar(nombres.index("Generar y enviar") < nombres.index(ultima_marca) < nombres.index(RECUPERAR),
            "después de enviar y de guardar las marcas")


def test_una_falla_del_catalogo_no_pone_en_rojo_el_envio(pasos):
    for paso in pasos:
        if paso.get("name") in DEL_CATALOGO:
            afirmar(paso.get("continue-on-error") is True, "el paso no tumba el flujo")
            afirmar(0 < paso["timeout-minutes"] <= (8 if paso["name"] == APODOS else 3), "ni lo deja sin tiempo")
        else:
            afirmar("continue-on-error" not in paso, "las fallas del reporte siguen en rojo")


def test_el_catalogo_no_depende_de_que_toque_enviar(pasos):
    """A las 7:27 el reporte puede estar enviado y la revisión todavía no: la regla de «una vez
    al día» la pone el propio script con el día guardado en la lista."""
    instalar = _paso(pasos, "Instalar dependencias")
    for nombre in (RECUPERAR, REVISAR):
        afirmar_igual(_paso(pasos, nombre)["if"],
                      f"${{{{ !cancelled() && steps.{instalar['id']}.outcome == 'success' }}}}", nombre)
    revisar = _paso(pasos, REVISAR)
    afirmar("python -m reporte.catalogo" in revisar["run"], "corre la revisión")
    afirmar_igual(revisar["env"]["FORZAR"], "${{ inputs.forzar && 'true' || 'false' }}", "forzar a mano")


def test_ca3_solo_la_revision_del_catalogo_recibe_la_lista_de_chats(pasos):
    """La revisión la necesita para negarse si el administrador no está en ella; la caché, no."""
    for nombre in DEL_CATALOGO:
        if nombre != REVISAR:
            afirmar("TELEGRAM_CHAT_IDS" not in str(_paso(pasos, nombre)), f"{nombre}: sin los chats")
    afirmar_igual(_paso(pasos, REVISAR)["env"]["TELEGRAM_CHAT_IDS"], "${{ secrets.TELEGRAM_CHAT_IDS }}", "la lista")


def test_la_lista_vive_en_la_cache_y_no_en_el_repositorio(pasos):
    recuperar, guardar = _paso(pasos, RECUPERAR), _paso(pasos, GUARDAR)
    afirmar(recuperar["uses"].startswith("actions/cache/restore@"), "restaurar")
    afirmar(guardar["uses"].startswith("actions/cache/save@"), "guardar")
    ruta = catalogo.ESTADO.relative_to(RAIZ).as_posix()
    afirmar_igual((recuperar["with"]["path"], guardar["with"]["path"]), (ruta, ruta), "el archivo cifrado")
    afirmar_igual(guardar["with"]["key"], recuperar["with"]["key"], "la misma clave")
    prefijo = recuperar["with"]["restore-keys"]
    afirmar(recuperar["with"]["key"] == prefijo + "${{ github.run_id }}-${{ github.run_attempt }}",
            "una clave nueva por ejecución; se recupera la última por el prefijo")
    afirmar(f"v{catalogo.VERSION_ESTADO}-" in prefijo, "la versión de la lista va en la clave")
    afirmar_igual(guardar["if"], "${{ !cancelled() && steps.catalogo.outputs.guardar == 'true' }}",
                  "solo si la revisión terminó bien")
    afirmar(_paso(pasos, REVISAR)["id"] == "catalogo", "el id que usa la condición")
    afirmar("reporte/estado/" in (RAIZ / ".gitignore").read_text().splitlines(), "ignorada por git")


def test_los_apodos_se_piden_una_vez_al_dia_y_sin_mostrar_ids(pasos):
    paso = _paso(pasos, APODOS)
    afirmar_igual(paso["if"], "${{ !cancelled() && steps.catalogo.outputs.guardar == 'true' }}", "una vez al día, haya o no productos nuevos")
    afirmar("outputs" not in str(paso["env"]), "los ids van en la lista cifrada: GitHub muestra `env` en el registro público")
    afirmar_igual(paso["run"].strip(), "python -m reporte.apodos", "pide los apodos")


def test_a5_12_la_cola_de_apodos_se_guarda_despues_de_pedirlos_y_aunque_ese_paso_falle(pasos):
    nombres = [p.get("name") for p in pasos]
    afirmar(nombres.index(APODOS) < nombres.index(GUARDAR), "primero se piden y después se guarda lo que quedó pendiente")
    apodos, guardar = _paso(pasos, APODOS), _paso(pasos, GUARDAR)
    afirmar(apodos["continue-on-error"] is True and "success()" not in guardar["if"], "guardar no depende de que los apodos salgan")
    afirmar_igual(apodos["env"]["TELEGRAM_BOT_TOKEN"], "${{ secrets.TELEGRAM_BOT_TOKEN }}", "el token cifra la lista")


def test_el_flujo_no_hace_commits(flujo, pasos):
    comandos = " ".join(str(p.get("run", "")) for p in pasos)
    afirmar("git commit" not in comandos and "git push" not in comandos, "sin commit desde Actions")
    afirmar("write" not in flujo["permissions"].values(), "sin permisos de escritura")
    checkout = next(p for p in pasos if p.get("uses", "").startswith("actions/checkout@"))
    afirmar(checkout["with"]["persist-credentials"] is False, "sin credenciales de git en el runner")


# ------------------------------------------------------------------ 002: disparo puntual desde el Worker

WRANGLER = RAIZ / "bot" / "wrangler.toml"
DESPACHAR = RAIZ / "bot" / "src" / "despachar.ts"


def test_el_cron_del_worker_solo_esta_en_produccion_y_a_la_hora_del_flujo(flujo):
    import tomllib

    config = tomllib.loads(WRANGLER.read_text(encoding="utf-8"))
    afirmar("triggers" not in config, "desarrollo no tiene Cron Triggers (no pide el reporte dos veces)")
    crons = config["env"]["produccion"]["triggers"]["crons"]
    afirmar_igual(crons[0], "47 12 * * *", "6:47 a. m. en Guatemala, en producción")
    afirmar(crons[0] in [h["cron"] for h in flujo["on"]["schedule"]], "la misma hora que el primer horario de GitHub")


def test_el_worker_pide_este_flujo_con_entradas_que_existen(flujo):
    codigo = DESPACHAR.read_text(encoding="utf-8")
    afirmar(f"/actions/workflows/{FLUJO.name}/dispatches" in codigo, "el nombre del archivo del flujo")
    afirmar('{ ref: "main", inputs: { tipo: "auto", destino: "duenos" } }' in codigo, "main, auto y duenos")
    entradas = flujo["on"]["workflow_dispatch"]["inputs"]
    afirmar("auto" in entradas["tipo"]["options"] and "duenos" in entradas["destino"]["options"],
            "valores que el flujo acepta")
    afirmar(not entradas["fecha"]["required"] and entradas["fecha"]["default"] == "",
            "sin fecha: el flujo revisa de ayer − 2 a ayer")
