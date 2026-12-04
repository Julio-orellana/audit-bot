"""004-T6 · `python -m reporte.apodos`: pide los apodos con los ids y nada más (bot y Telegram simulados)."""

from __future__ import annotations

import io
import json
from urllib.parse import parse_qs

import httpx
import pytest

from reporte import apodos
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.telegram_simulado import OK, Simulado

URL = "https://bot.ejemplo/interno/proponer"
SECRETO, TOKEN, ADMIN = "interno-inventado", "000000:token-inventado", "5550003333"
ENTORNO = {"BOT_INTERNO_URL": URL, "INTERNO_SECRETO": SECRETO,
           "TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID_ADMIN": ADMIN}


esperas: list[float] = []


@pytest.fixture(autouse=True)
def archivo(tmp_path, monkeypatch):
    ruta = tmp_path / "nuevos.txt"
    ruta.write_text("12,15")
    monkeypatch.setitem(apodos.main.__kwdefaults__, "archivo", ruta)
    return ruta


def correr(red: Simulado, **cambios) -> tuple[int, str]:
    salida = io.StringIO()
    esperas.clear()
    codigo = apodos.main(entorno={**ENTORNO, **cambios}, cliente_http=red.cliente(), salida=salida, esperar=esperas.append)
    registro = salida.getvalue()
    for dato in (URL, "bot.ejemplo", SECRETO, TOKEN, ADMIN, "12", "15"):
        afirmar(dato not in registro, "el registro es público: sin URL, secretos ni ids")
    return codigo, registro


def test_manda_solo_los_ids_con_el_secreto():
    red = Simulado((200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    (pedido,) = red.llamadas
    afirmar_igual((str(pedido.url), pedido.headers["X-Interno-Secreto"]), (URL, SECRETO), "al bot")
    afirmar_igual(json.loads(pedido.content), {"ids": [12, 15]}, "solo ids")


def test_vuelve_a_mandar_los_que_faltaron():
    red = Simulado((200, {"faltan": [15]}), (200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15], [15]], "solo lo que faltó")


@pytest.mark.parametrize("cambios", [{"BOT_INTERNO_URL": ""}, {"INTERNO_SECRETO": ""}, {"BOT_INTERNO_URL": "http://bot.ejemplo"}])
def test_sin_configurar_no_hace_nada(cambios):
    red = Simulado()
    afirmar_igual((correr(red, **cambios)[0], red.llamadas), (0, []), "ni llama al bot ni avisa")


def test_sin_productos_nuevos_tambien_llama_al_bot(archivo):
    """El bot revisa las palabras no encontradas todos los días."""
    archivo.unlink()
    red = Simulado((200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content) for p in red.llamadas], [{"ids": []}], "una petición, sin ids y sin avisos")


FALLAS = [(503, {}), (401, {}), (200, {"otra": 1}), (200, []), httpx.ReadTimeout(f"lento {URL}")]


@pytest.mark.parametrize("falla", FALLAS)
def test_una_falla_se_reintenta_una_vez_a_los_30_s(falla):
    red = Simulado(falla, (200, {"faltan": []}))
    afirmar_igual((correr(red)[0], esperas), (0, [30]), "el segundo intento sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15]] * 2, "los mismos ids, sin aviso")


def test_el_reintento_manda_solo_lo_que_no_quedo_entregado():
    red = Simulado((503, {"faltan": [15]}), (200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15], [15]], "sin repetir el 12")


@pytest.mark.parametrize("falla", FALLAS)
def test_si_vuelve_a_fallar_avisa_a_julio_con_el_texto_fijo(falla):
    red = Simulado(falla, falla, OK)
    afirmar_igual((correr(red)[0], esperas), (1, [30]), "un solo reintento")
    afirmar_igual(len(red.llamadas), 3, "dos peticiones al bot y un aviso")
    formulario = parse_qs(red.llamadas[2].content.decode())
    afirmar_igual((formulario["chat_id"], formulario["text"]), ([ADMIN], [apodos.AVISO_FALLA]), "solo al administrador")


def test_deja_de_insistir_cuando_se_acaba_el_tiempo():
    red = Simulado(*[(200, {"faltan": [15]})] * 9)
    reloj = iter([0.0, 100.0, 131.0])
    afirmar_igual(apodos.pedir(red.cliente(), URL, SECRETO, [15], esperas.append, lambda: next(reloj)), "no alcanzó el tiempo", "lo dice")
    afirmar_igual(len(red.llamadas), 2, "dos rondas")


def test_los_textos_llevan_comillas_rectas():
    afirmar("«" not in apodos.AVISO_FALLA and "»" not in apodos.AVISO_FALLA, "regla del proyecto")
