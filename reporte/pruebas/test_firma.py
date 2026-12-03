"""005 · La firma del PDF a pedido: los vectores del plan §1.1 y lo que no pasa (CA-4).

El bot comprueba los mismos vectores en TypeScript: si aquí cambia uno, el bot
deja de poder pedir un PDF.

Auditoría A4a-01: la hora del pedido (`emitido`) va firmada y un pedido viejo
o con la hora adelantada no se atiende.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from reporte import firma
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

SECRETO = "secreto-de-prueba-0123456789abcdef"
PLAN = Path(__file__).resolve().parents[2] / "spec/features/005-pdf-a-pedido/plan.md"

# (chat, entradas sin destino_ref, destino_ref, firma)
VECTORES = [
    ("123456789", {"productos": "12,34", "categorias": "", "desde": "2026-12-01", "hasta": "2026-12-01",
                   "emitido": "2026-12-02T15:04:05Z"},
     "FdL4GEfE_VWdFFYjvuYHxx", "YOrq4YAf_3XSBcJWNhtyNEP0M0Y4J1F5ud24HviS5H8"),
    ("-1001234567890", {"productos": "", "categorias": "7", "desde": "2026-11-30", "hasta": "2026-12-02",
                        "emitido": "2026-12-03T03:59:58Z"},
     "fnkwuHDOtWWVfGevgH36Sn", "VyMjfymwOiRMcmiJQcDRnpGNRyQ2E3njyL3c6dBRkJw"),
]
EMITIDO = datetime(2026, 12, 2, 15, 4, 5, tzinfo=timezone.utc)  # el del vector 1
UN_MINUTO_DESPUES = EMITIDO + timedelta(minutes=1)


def _entorno(chat="123456789", secreto=SECRETO, emitido=None, **cambios) -> dict:
    """El vector 1 bien firmado. `emitido` cambia la hora y se firma con ella; `cambios` van sin volver a firmar."""
    entradas = {**VECTORES[0][1], "destino_ref": firma.referencia(SECRETO, chat)}
    if emitido is not None:
        entradas["emitido"] = emitido
    entorno = {f"ENTRADA_{k.upper()}": v for k, v in entradas.items()}
    return {**entorno, "ENTRADA_FIRMA": firma.firmar(SECRETO, entradas), "PDF_FIRMA_SECRETO": secreto, **cambios}


@pytest.mark.parametrize(("chat", "entradas", "ref", "esperada"), VECTORES, ids=["productos", "categoría"])
def test_vectores_del_plan(chat, entradas, ref, esperada):
    afirmar_igual(firma.referencia(SECRETO, chat), ref, "destino_ref")
    afirmar_igual(firma.firmar(SECRETO, {**entradas, "destino_ref": ref}), esperada, "firma")
    plan = PLAN.read_text(encoding="utf-8")
    afirmar(all(f"`{valor}`" in plan for valor in (SECRETO, chat, ref, esperada, entradas["emitido"])),
            "el plan trae el mismo vector")


def test_el_mensaje_es_el_del_plan():
    mensaje = firma.mensaje({**VECTORES[0][1], "destino_ref": VECTORES[0][2]}).decode()
    afirmar(f"```text\n{mensaje}\n```" in PLAN.read_text(encoding="utf-8"), "el mensaje que se firma, tal cual")


def test_encuentra_el_chat_que_lo_pidio():
    chats = ["111111111", "123456789", "222222222"]
    afirmar_igual(firma.chat_del_pedido(_entorno(), chats, UN_MINUTO_DESPUES), "123456789", "el chat del pedido")
    afirmar_igual(firma.chat_del_pedido(_entorno(PDF_FIRMA_SECRETO=f" {SECRETO}\n"), chats, UN_MINUTO_DESPUES),
                  "123456789", "los espacios en los extremos del secreto no cuentan")


@pytest.mark.parametrize("cambio", [
    {"ENTRADA_PRODUCTOS": "12,35"}, {"ENTRADA_CATEGORIAS": "1"}, {"ENTRADA_DESDE": "2026-11-01"},
    {"ENTRADA_HASTA": "2026-12-02"}, {"ENTRADA_EMITIDO": "2026-12-02T15:04:06Z"},
    {"ENTRADA_DESTINO_REF": firma.referencia(SECRETO, "222222222")},
    {"ENTRADA_FIRMA": ""}, {"ENTRADA_FIRMA": VECTORES[0][3][:-1] + "l"}, {"ENTRADA_FIRMA": VECTORES[0][3] + "="},
    {"ENTRADA_FIRMA": "ñ"}, {"ENTRADA_FIRMA": "\udcff"}, {"ENTRADA_PRODUCTOS": "\udcff"},
    {"PDF_FIRMA_SECRETO": SECRETO[::-1]},
], ids=lambda c: next(iter(c)).removeprefix("ENTRADA_").lower())
def test_ca4_cualquier_cambio_la_invalida(cambio):
    with pytest.raises(firma.PedidoAjeno, match="firma inválida"):
        firma.chat_del_pedido(_entorno(**cambio), ["123456789", "222222222"], UN_MINUTO_DESPUES)


def test_ca4_un_chat_que_no_esta_autorizado():
    with pytest.raises(firma.PedidoAjeno, match="destino desconocido"):
        firma.chat_del_pedido(_entorno(), ["111111111", "222222222"], UN_MINUTO_DESPUES)


# ------------------------------------------------------------------ A4a-01: cuánto vale un pedido


def test_la_hora_del_pedido_va_firmada():
    afirmar("emitido" in firma.ENTRADAS and list(firma.ENTRADAS) == sorted(firma.ENTRADAS), "seis entradas, en orden")
    afirmar_igual(firma.escribir_emitido(datetime(2026, 12, 2, 9, 4, 5, 987654, tzinfo=timezone(timedelta(hours=-6)))),
                  VECTORES[0][1]["emitido"], "en UTC, al segundo y con Z")
    afirmar_igual(firma.leer_emitido(VECTORES[0][1]["emitido"]), EMITIDO, "y se lee igual")


@pytest.mark.parametrize(("despues", "gracia"), [
    (timedelta(0), timedelta(0)), (timedelta(minutes=15), timedelta(0)), (-timedelta(minutes=2), timedelta(0)),
    (timedelta(minutes=25), timedelta(minutes=10)),
], ids=["en el momento", "a los 15 minutos", "2 minutos adelantado", "el respaldo, a los 25 minutos"])
def test_un_pedido_reciente_pasa(despues, gracia):
    afirmar_igual(firma.chat_del_pedido(_entorno(), ["123456789"], EMITIDO + despues, gracia=gracia), "123456789",
                  "se atiende")


@pytest.mark.parametrize(("despues", "gracia", "causa"), [
    (timedelta(minutes=15, seconds=1), timedelta(0), "pedido vencido"),
    (timedelta(days=30), timedelta(0), "pedido vencido"),
    (timedelta(minutes=25, seconds=1), timedelta(minutes=10), "pedido vencido"),
    (-timedelta(minutes=2, seconds=1), timedelta(0), "pedido con la hora adelantada"),
    (-timedelta(minutes=2, seconds=1), timedelta(minutes=10), "pedido con la hora adelantada"),
], ids=["15 minutos y 1 segundo", "30 días", "el respaldo, pasado su margen", "adelantado", "adelantado, en el respaldo"])
def test_a4a_01_un_pedido_viejo_o_adelantado_no_pasa(despues, gracia, causa):
    with pytest.raises(firma.PedidoAjeno, match=causa):
        firma.chat_del_pedido(_entorno(), ["123456789"], EMITIDO + despues, gracia=gracia)


@pytest.mark.parametrize("emitido", [
    "", "2026-12-02", "2026-12-02T15:04:05", "2026-12-02T15:04:05.000Z", "2026-12-02T15:04:05+00:00",
    "2026-12-02 15:04:05Z", "2026-12-02t15:04:05z", "2026-13-02T15:04:05Z", "2026-11-31T15:04:05Z",
    "2026-12-02T24:00:00Z", "2026-12-02T15:04:60Z", "2026-12-02T15:04:05Z\n", "２０２６-12-02T15:04:05Z", "1764687845",
], ids=repr)
def test_a4a_01_la_hora_en_otro_formato_no_pasa_aunque_venga_firmada(emitido):
    afirmar(firma.leer_emitido(emitido) is None, "no es una hora del pedido")
    with pytest.raises(firma.PedidoAjeno, match="hora del pedido inválida"):
        firma.chat_del_pedido(_entorno(emitido=emitido), ["123456789"], UN_MINUTO_DESPUES)


def test_a4a_01_primero_la_firma_y_despues_la_hora():
    """Sin el secreto nadie averigua si un pedido viejo sigue vigente: la respuesta es «firma inválida»."""
    with pytest.raises(firma.PedidoAjeno, match="firma inválida"):
        firma.chat_del_pedido(_entorno(ENTRADA_FIRMA="x"), ["123456789"], EMITIDO + timedelta(days=30))


@pytest.mark.parametrize("secreto", ["", "   ", "corto"])
def test_sin_un_secreto_de_verdad_no_se_acepta_nada(secreto):
    """Con un secreto vacío cualquiera podría firmar."""
    with pytest.raises(firma.ErrorSecreto):
        firma.chat_del_pedido(_entorno(secreto=secreto), ["123456789"], UN_MINUTO_DESPUES)
