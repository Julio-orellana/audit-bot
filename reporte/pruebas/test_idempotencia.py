"""002-T12 · `reporte/idempotencia.py`: buscar el artefacto `enviado-…` antes de enviar (R4, CA-9).

La API de GitHub está simulada con `httpx.MockTransport`: nada sale a la red.
"""

from __future__ import annotations

import io
from datetime import date, datetime
from pathlib import Path

import httpx
import pytest

from reporte import generar, idempotencia
from reporte.fechas import GUATEMALA
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

REPO = "dueno/audit-bot"
TOKEN = "ghs_token-de-prueba-que-no-debe-salir"
# Domingo 29 de noviembre de 2026, 6:47 a. m. en Guatemala: «ayer» es el sábado 28.
AHORA = datetime(2026, 11, 29, 6, 47, tzinfo=GUATEMALA)


class GitHubSimulado:
    """Responde `GET /repos/{repo}/actions/artifacts?name=…` con los artefactos dados."""

    def __init__(self, artefactos=(), estados=()):
        self.artefactos = list(artefactos)
        self.estados = list(estados)  # códigos HTTP a devolver antes de responder bien
        self.pedidos: list[httpx.Request] = []

    def __call__(self, pedido: httpx.Request) -> httpx.Response:
        self.pedidos.append(pedido)
        if self.estados:
            return httpx.Response(self.estados.pop(0), json={"message": "simulado"})
        nombre = pedido.url.params.get("name")
        encontrados = [a for a in self.artefactos if a["name"] == nombre]
        return httpx.Response(200, json={"total_count": len(encontrados), "artifacts": encontrados})

    def cliente(self) -> httpx.Client:
        return httpx.Client(base_url="https://api.github.test", transport=httpx.MockTransport(self))


def _artefacto(nombre: str, vencido: bool = False) -> dict:
    return {"id": 1, "name": nombre, "expired": vencido, "size_in_bytes": 80}


def _correr(tmp_path: Path, github: GitHubSimulado, **entradas) -> tuple[int, dict, str]:
    salida_gh = tmp_path / "salida.txt"
    entorno = {
        "ENTRADA_FECHA": "", "ENTRADA_TIPO": "auto", "ENTRADA_DESTINO": "duenos", "ENTRADA_FORZAR": "false",
        "GITHUB_REPOSITORY": REPO, "GITHUB_TOKEN": TOKEN, "GITHUB_OUTPUT": str(salida_gh),
        **{f"ENTRADA_{k.upper()}": v for k, v in entradas.items()},
    }
    registro = io.StringIO()
    codigo = idempotencia.main(entorno=entorno, ahora=AHORA, cliente=github.cliente(),
                               esperar=lambda _s: None, salida=registro)
    valores = {}
    if salida_gh.exists():
        valores = dict(linea.split("=", 1) for linea in salida_gh.read_text().splitlines())
    return codigo, valores, registro.getvalue()


# ------------------------------------------------------------------ nombres


def test_nombre_del_artefacto():
    dia = date(2026, 11, 28)
    afirmar_igual(idempotencia.nombre_artefacto("diario", dia, "duenos"), "enviado-diario-2026-11-28",
                  "el de los dueños es exactamente enviado-<tipo>-<fecha>")
    afirmar_igual(idempotencia.nombre_artefacto("diario", dia, "julio"), "enviado-diario-2026-11-28-julio",
                  "el de las pruebas de Julio no choca con el de los dueños")


def test_auto_queda_como_diario():
    afirmar_igual(idempotencia.tipo_enviado("auto"), "diario", "auto envía solo el diario por ahora")
    afirmar_igual(idempotencia.tipo_enviado("semanal"), "semanal", "los demás tipos quedan igual")
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.tipo_enviado("anual")


def test_la_marca_es_la_misma_que_escribe_generar():
    dia = date(2026, 11, 28)
    raiz = Path(generar.__file__).resolve().parents[1]
    afirmar_igual(raiz / idempotencia.ruta_marca("diario", dia, "duenos"),
                  generar.marca(generar.ENVIADOS, "diario", dia, "duenos"),
                  "el flujo sube el archivo que generar.py deja")


def test_entradas_no_validas():
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.resolver_fecha("28/11/2026", AHORA)
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.nombre_artefacto("diario", date(2026, 11, 28), "todos")


# ------------------------------------------------------------------ decisión


def test_sin_artefacto_se_envia_el_reporte_de_ayer(tmp_path):
    github = GitHubSimulado()
    codigo, valores, _ = _correr(tmp_path, github)
    afirmar_igual(codigo, 0, "termina bien")
    afirmar_igual(valores, {
        "fecha": "2026-11-28", "tipo": "diario", "destino": "duenos", "forzar": "false",
        "artefacto": "enviado-diario-2026-11-28", "marca": "reporte/enviados/enviado-diario-2026-11-28-duenos.txt",
        "enviar": "true",
    }, "salidas para los pasos siguientes")
    pedido = github.pedidos[0]
    afirmar_igual(pedido.url.path, f"/repos/{REPO}/actions/artifacts", "ruta de la API")
    afirmar_igual(pedido.url.params.get("name"), "enviado-diario-2026-11-28", "busca por nombre exacto")


def test_segunda_ejecucion_no_vuelve_a_enviar(tmp_path):
    """CA-9: si el artefacto existe y no se pidió forzar, termina en verde sin enviar."""
    github = GitHubSimulado([_artefacto("enviado-diario-2026-11-28")])
    codigo, valores, registro = _correr(tmp_path, github)
    afirmar(codigo == 0 and valores["enviar"] == "false", "termina en verde y no envía")
    afirmar("no se vuelve a enviar" in registro, "el registro lo dice")


def test_con_forzar_si_vuelve_a_enviar(tmp_path):
    github = GitHubSimulado([_artefacto("enviado-diario-2026-11-28")])
    codigo, valores, _ = _correr(tmp_path, github, forzar="true")
    afirmar(codigo == 0 and valores["enviar"] == "true" and valores["forzar"] == "true", "forzar repite")


def test_un_artefacto_vencido_no_cuenta(tmp_path):
    github = GitHubSimulado([_artefacto("enviado-diario-2026-11-28", vencido=True)])
    _, valores, _ = _correr(tmp_path, github)
    afirmar_igual(valores["enviar"], "true", "vencido = como si no existiera")


def test_la_prueba_de_julio_no_bloquea_a_los_duenos(tmp_path):
    github = GitHubSimulado([_artefacto("enviado-diario-2026-11-28-julio")])
    (tmp_path / "duenos").mkdir()
    (tmp_path / "julio").mkdir()
    _, valores, _ = _correr(tmp_path / "duenos", github, destino="duenos")
    afirmar_igual(valores["enviar"], "true", "los dueños reciben su reporte")
    _, valores, _ = _correr(tmp_path / "julio", github, destino="julio")
    afirmar_igual(valores["enviar"], "false", "la segunda prueba de Julio no se repite")


def test_fecha_pedida_a_mano(tmp_path):
    _, valores, _ = _correr(tmp_path, GitHubSimulado(), fecha="2026-11-18", tipo="diario", destino="julio")
    afirmar_igual((valores["fecha"], valores["artefacto"]), ("2026-11-18", "enviado-diario-2026-11-18-julio"),
                  "fecha y nombre")


# ------------------------------------------------------------------ fallas


def test_reintenta_ante_5xx(tmp_path):
    github = GitHubSimulado(estados=[502, 503])
    codigo, valores, _ = _correr(tmp_path, github)
    afirmar(codigo == 0 and valores["enviar"] == "true" and len(github.pedidos) == 3, "dos 5xx y luego bien")


def test_si_github_no_responde_falla_sin_enviar(tmp_path):
    github = GitHubSimulado(estados=[500, 500, 500])
    codigo, valores, registro = _correr(tmp_path, github)
    afirmar(codigo == 1 and not valores, "termina con error y no deja salidas: no se envía")
    afirmar("HTTP 500" in registro and len(github.pedidos) == 3, "tres intentos")


def test_403_no_se_reintenta(tmp_path):
    github = GitHubSimulado(estados=[403])
    codigo, _, _ = _correr(tmp_path, github)
    afirmar(codigo == 1 and len(github.pedidos) == 1, "403 sin reintento")


def test_entrada_no_valida_falla_sin_consultar(tmp_path):
    github = GitHubSimulado()
    codigo, valores, _ = _correr(tmp_path, github, fecha="ayer")
    afirmar(codigo == 1 and not valores and not github.pedidos, "no consulta ni envía")


def test_el_registro_no_muestra_el_token(tmp_path):
    """R6 y R7: el registro solo dice fecha, tipo, destino y artefacto."""
    for estados in ([], [500, 500, 500]):
        _, _, registro = _correr(tmp_path, GitHubSimulado(estados=estados))
        afirmar(TOKEN not in registro and REPO not in registro, "sin token ni datos de GitHub")


def test_cliente_real_lleva_el_token_solo_en_la_cabecera():
    cliente = idempotencia.cliente_github({"GITHUB_TOKEN": TOKEN, "GITHUB_API_URL": "https://api.github.test"})
    afirmar_igual(cliente.headers["Authorization"], f"Bearer {TOKEN}", "cabecera")
    afirmar(TOKEN not in str(cliente.base_url), "nunca en la URL")
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.cliente_github({})
