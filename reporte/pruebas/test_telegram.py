"""002-T9 · `reporte/telegram.py` con Telegram simulado (`httpx.MockTransport`), CA-8.

Nunca se conecta a la API real: el cliente solo habla con el transporte simulado.
"""

from __future__ import annotations

import logging
import re

import httpx
import pytest

from reporte import telegram as tg
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

TOKEN = "123456:token-de-prueba-que-no-debe-salir"
CHAT = "987654321"


class Simulado:
    """Telegram simulado: responde con la lista `respuestas` en orden y anota cada llamada."""

    def __init__(self, *respuestas):
        self.respuestas = list(respuestas)
        self.llamadas: list[httpx.Request] = []

    def __call__(self, solicitud: httpx.Request) -> httpx.Response:
        self.llamadas.append(solicitud)
        r = self.respuestas.pop(0) if self.respuestas else (200, {"ok": True, "result": {}})
        if isinstance(r, Exception):
            raise r
        codigo, cuerpo = r
        return httpx.Response(codigo, json=cuerpo)

    def cliente(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))


OK = (200, {"ok": True, "result": {"message_id": 1}})


def _bot(simulado, esperas):
    return tg.Telegram(TOKEN, cliente=simulado.cliente(), esperar=esperas.append)


def test_envia_el_documento_como_multipart():
    s, esperas = Simulado(OK), []
    resultado = _bot(s, esperas).enviar_documento(CHAT, "reporte-2026-11-18.pdf", b"%PDF-1.4 prueba", "leyenda")
    afirmar(resultado.ok and resultado.intentos == 1 and esperas == [], "ok al primer intento")
    solicitud = s.llamadas[0]
    afirmar(solicitud.url.path.endswith("/sendDocument"), "usa sendDocument")
    cuerpo = solicitud.read()
    afirmar(solicitud.headers["content-type"].startswith("multipart/form-data"), "multipart")
    afirmar(b'filename="reporte-2026-11-18.pdf"' in cuerpo and b"%PDF-1.4 prueba" in cuerpo, "lleva el archivo")
    afirmar(b'name="chat_id"' in cuerpo and CHAT.encode() in cuerpo, "lleva el chat")


def test_la_leyenda_se_corta_a_1024_caracteres():
    s = Simulado(OK)
    _bot(s, []).enviar_documento(CHAT, "r.pdf", b"x", "a" * 2000)
    afirmar(b"a" * 1024 in s.llamadas[0].read() and b"a" * 1025 not in s.llamadas[0].read(), "caption ≤ 1024")


def test_ante_429_espera_lo_que_dice_retry_after():
    s = Simulado((429, {"ok": False, "error_code": 429, "parameters": {"retry_after": 7}}), OK)
    esperas = []
    resultado = _bot(s, esperas).enviar_documento(CHAT, "r.pdf", b"x")
    afirmar_igual(esperas, [7], "espera de retry_after")
    afirmar(resultado.ok and resultado.intentos == 2, "segundo intento bien")


def test_ante_5xx_reintenta_hasta_3_veces_con_espera_creciente():
    s = Simulado((502, {}), (500, {"ok": False}), (503, {}), OK)
    esperas = []
    resultado = _bot(s, esperas).enviar_documento(CHAT, "r.pdf", b"x")
    afirmar_igual(esperas, [2, 4, 8], "esperas crecientes")
    afirmar(resultado.ok and resultado.intentos == 4, "tres reintentos y el cuarto intento sale bien")


def test_despues_de_3_reintentos_se_rinde():
    s = Simulado((500, {}), (500, {}), (500, {}), (500, {}), OK)
    esperas = []
    with pytest.raises(tg.ErrorTelegram) as error:
        _bot(s, esperas).enviar_documento(CHAT, "r.pdf", b"x")
    afirmar(len(s.llamadas) == 4 and esperas == [2, 4, 8], "1 intento + 3 reintentos")
    afirmar(error.value.reintentable and error.value.codigo == 500, "error de Telegram 500")


def test_un_error_de_red_tambien_se_reintenta():
    s = Simulado(httpx.ConnectError("sin red"), OK)
    esperas = []
    afirmar(_bot(s, esperas).enviar_mensaje(CHAT, "hola").intentos == 2, "reintento tras error de red")


@pytest.mark.parametrize("codigo", [400, 401, 403])
def test_403_y_otros_4xx_no_se_reintentan(codigo):
    s = Simulado((codigo, {"ok": False, "error_code": codigo, "description": f"chat {CHAT}"}))
    esperas = []
    with pytest.raises(tg.ErrorTelegram) as error:
        _bot(s, esperas).enviar_documento(CHAT, "r.pdf", b"x")
    afirmar(len(s.llamadas) == 1 and esperas == [], "un solo intento")
    afirmar(error.value.codigo == codigo and not error.value.reintentable, "código del error")


def test_un_retry_after_demasiado_largo_no_se_espera():
    s = Simulado((429, {"ok": False, "parameters": {"retry_after": 3600}}))
    esperas = []
    with pytest.raises(tg.ErrorTelegram):
        _bot(s, esperas).enviar_documento(CHAT, "r.pdf", b"x")
    afirmar(esperas == [], "no espera una hora")


def test_200_con_ok_false_no_cuenta_como_enviado():
    s = Simulado((200, {"ok": False}), OK)
    afirmar(_bot(s, []).enviar_mensaje(CHAT, "x").intentos == 2, "ok:false en 200 se reintenta")


def test_ningun_error_trae_el_token_ni_el_chat(caplog):
    caplog.set_level(logging.DEBUG)
    fallas = [
        Simulado((403, {"ok": False, "description": f"Forbidden: bot {TOKEN} chat {CHAT}"})),
        Simulado(*(httpx.ConnectError(f"https://api.telegram.org/bot{TOKEN}/sendDocument") for _ in range(4))),
        Simulado(*((500, {"description": TOKEN}) for _ in range(4))),
    ]
    for s in fallas:
        with pytest.raises(tg.ErrorTelegram) as error:
            _bot(s, []).enviar_documento(CHAT, "r.pdf", b"x")
        texto = f"{error.value} {error.value.__cause__} {error.value.__context__}"
        afirmar(TOKEN not in texto and CHAT not in texto and "api.telegram.org" not in texto, "error sin secretos")
    registro = caplog.text
    afirmar(TOKEN not in registro and "api.telegram.org" not in registro, "registro de httpx sin la URL")


def test_aviso_de_falla_sin_datos():
    texto = tg.aviso_de_falla("leer la base", "diario", "2026-11-18", "no se pudo conectar a la base")
    afirmar(texto.startswith("No se pudo completar el reporte diario del 2026-11-18."), "dice qué reporte")
    afirmar(re.search(r"Q\s*\d", texto) is None, "sin cifras en quetzales")


def test_sin_token_no_arranca():
    with pytest.raises(tg.ErrorTelegram, match="Falta el token"):
        tg.Telegram("")
