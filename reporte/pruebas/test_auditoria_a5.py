"""Auditoría A5-13: el mismo pedido de PDF firmado se atiende una sola vez.

El bot simulado de `Corrida` anota quién reclamó cada `pedido_id`, como el de verdad
(`bot/src/pdf.ts`, `atenderReclamo`; sus pruebas, en `bot/pruebas/auditoria_a5.test.ts`).
"""

from __future__ import annotations

import json
from datetime import timedelta

import httpx
import pytest

from reporte import a_pedido, aviso_pedido
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.test_a_pedido import ADMIN, BOT_URL, DUENOS, HACE_UN_MINUTO, INTERNO, JUEVES, PEDIDO_ID, Corrida

UN_PDF = [("sendDocument", DUENOS[0], "")]
NO_CONTESTA = httpx.ReadTimeout("lento https://bot.ejemplo/interno/reclamar-pdf")


def test_a5_13_el_mismo_pedido_firmado_por_segunda_vez_no_abre_la_base_ni_envia_nada(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida(emitido=HACE_UN_MINUTO) == 0, "la primera vez sale")
    afirmar(corrida(emitido=HACE_UN_MINUTO, ahora=JUEVES + timedelta(minutes=1)) == 0, "la segunda termina con código 0")
    afirmar_igual(corrida.abierta, 1, "la base se abrió una sola vez")
    afirmar_igual(corrida.enviados, UN_PDF, "un solo documento")
    afirmar_igual(corrida.salida.getvalue().splitlines()[-1],
                  "[reporte] Pedido repetido: ya se había reclamado. No se leyó la base ni se envió nada.", "el registro lo dice")
    afirmar(not corrida.resultado.exists(), "sin avisos: no es una falla")


def test_a5_13_el_reclamo_va_antes_de_abrir_la_base_y_solo_lleva_la_identidad(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida(emitido=HACE_UN_MINUTO) == 0, "sale")
    (reclamo,) = corrida.reclamos
    afirmar_igual(corrida.abierta_al_reclamar, [0], "antes de abrir la base")
    afirmar_igual((str(reclamo.url), reclamo.headers["X-Interno-Secreto"]),
                  ("https://bot.ejemplo/interno/reclamar-pdf", INTERNO), "al bot, con el secreto interno")
    cuerpo = json.loads(reclamo.content)
    afirmar_igual(sorted(cuerpo), ["emitido", "pedido_id", "reclamante"], "ni chats, ni productos, ni fechas")
    afirmar_igual((cuerpo["pedido_id"], cuerpo["emitido"]), (PEDIDO_ID, HACE_UN_MINUTO), "la identidad firmada y su hora")
    afirmar(len(cuerpo["reclamante"]) == 32 and int(cuerpo["reclamante"], 16) >= 0, "quién reclama: 32 hexadecimales al azar")
    for secreto in (INTERNO, BOT_URL, "bot.ejemplo", PEDIDO_ID, cuerpo["reclamante"]):
        afirmar(secreto not in corrida.salida.getvalue(), "nada de eso en el registro, que es público")


def test_a5_13_otro_pedido_si_sale(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida(emitido=HACE_UN_MINUTO) == 0 and corrida(emitido=HACE_UN_MINUTO, pedido_id="otro-pedido-de-prueba1") == 0, "los dos")
    afirmar_igual(corrida.enviados, UN_PDF * 2, "dos pedidos, dos documentos")


@pytest.mark.parametrize("perdidas", [[NO_CONTESTA], [(502, {}), (200, {"otra": "cosa"})]],
                         ids=["se pierde la respuesta", "contesta un intermediario"])
def test_a5_13_si_la_respuesta_del_reclamo_se_pierde_se_repite_con_la_misma_identidad(tmp_path, perdidas):
    corrida = Corrida(tmp_path, reclamo=perdidas)
    afirmar(corrida(emitido=HACE_UN_MINUTO) == 0, "termina bien")
    reclamantes = {json.loads(r.content)["reclamante"] for r in corrida.reclamos}
    afirmar_igual((len(corrida.reclamos), len(reclamantes)), (len(perdidas) + 1, 1), "el mismo reclamante en cada intento")
    afirmar_igual(corrida.enviados, UN_PDF, "y el PDF sale una vez")


@pytest.mark.parametrize(("reclamo", "causa"), [
    ([NO_CONTESTA] * 3, "el bot no contestó el reclamo del pedido"),
    ([(503, {})] * 3, "el bot no contestó el reclamo del pedido"),
    ([(401, {})], "el bot no aceptó el reclamo del pedido (contestó 401)"),
    ([(400, {})], "el bot no aceptó el reclamo del pedido (contestó 400)"),
], ids=["sin respuesta", "503", "secreto incorrecto", "cuerpo rechazado"])
def test_a5_13_sin_saber_si_es_repetido_no_se_genera_y_se_avisa(tmp_path, reclamo, causa):
    corrida = Corrida(tmp_path, reclamo=reclamo)
    afirmar(corrida(emitido=HACE_UN_MINUTO) == 1, "termina con error")
    afirmar_igual(corrida.abierta, 0, "sin abrir la base")
    afirmar_igual(len(corrida.reclamos), len(reclamo), "los intentos justos: un rechazo no se repite")
    afirmar_igual(corrida.enviados, [("sendMessage", ADMIN, aviso_pedido.PARA_JULIO),
                                     ("sendMessage", DUENOS[0], aviso_pedido.PARA_EL_CHAT)], "los avisos fijos de R5")
    afirmar(f"[reporte] Falló: {causa}." in corrida.salida.getvalue().splitlines(), "el registro dice la causa, sin la dirección")


@pytest.mark.parametrize("entorno", [{"BOT_INTERNO_URL": ""}, {"INTERNO_SECRETO": " "}, {"BOT_INTERNO_URL": "http://bot.ejemplo/x"}],
                         ids=["sin dirección", "sin secreto", "sin https"])
def test_a5_13_sin_la_configuracion_del_reclamo_tampoco_se_genera(tmp_path, entorno):
    corrida = Corrida(tmp_path)
    afirmar(corrida(emitido=HACE_UN_MINUTO, entorno=entorno) == 1, "termina con error")
    afirmar((corrida.abierta, corrida.reclamos) == (0, []), "ni la base ni el bot")
    afirmar("[reporte] Falló: falta BOT_INTERNO_URL (con https) o INTERNO_SECRETO." in corrida.salida.getvalue().splitlines(),
            "el registro dice qué falta")


def test_a5_13_un_pedido_que_no_pasa_la_firma_no_llega_a_reclamarse(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida(entorno={"ENTRADA_PEDIDO_ID": "otro-pedido-de-prueba1"}) == 0, "termina con código 0")
    afirmar((corrida.abierta, corrida.reclamos, corrida.enviados) == (0, [], []), "ni el bot, ni la base, ni Telegram")
    afirmar_igual(corrida.salida.getvalue(), "[reporte] Firma inválida. No se envió nada.\n", "la identidad va firmada")


def test_a5_13_la_direccion_del_reclamo_sale_de_la_del_bot():
    entorno = {"BOT_INTERNO_URL": " https://bot.ejemplo/interno/proponer?x=1#y ", "INTERNO_SECRETO": INTERNO}
    afirmar_igual(a_pedido.url_del_reclamo(entorno), "https://bot.ejemplo/interno/reclamar-pdf", "el mismo bot, otra ruta")
