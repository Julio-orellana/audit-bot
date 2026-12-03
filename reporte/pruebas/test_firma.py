"""005 · La firma del PDF a pedido: los vectores del plan §1.1 y lo que no pasa (CA-4).

El bot comprueba los mismos vectores en TypeScript: si aquí cambia uno, el bot
deja de poder pedir un PDF.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from reporte import firma
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

SECRETO = "secreto-de-prueba-0123456789abcdef"
PLAN = Path(__file__).resolve().parents[2] / "spec/features/005-pdf-a-pedido/plan.md"

# (chat, entradas sin destino_ref, destino_ref, firma)
VECTORES = [
    ("123456789", {"productos": "12,34", "categorias": "", "desde": "2026-12-01", "hasta": "2026-12-01"},
     "FdL4GEfE_VWdFFYjvuYHxx", "z2NgONm5cNmXeE4uO1OyPjV9ydHALdI5EKEZ__DMLOk"),
    ("-1001234567890", {"productos": "", "categorias": "7", "desde": "2026-11-30", "hasta": "2026-12-02"},
     "fnkwuHDOtWWVfGevgH36Sn", "ebrqnEfM3bXXbbPDD6F6DnkzrC4xeqdaIzcbhRnEFdU"),
]


def _entorno(chat="123456789", secreto=SECRETO, **cambios) -> dict:
    entradas = {**VECTORES[0][1], "destino_ref": firma.referencia(SECRETO, chat)}
    entorno = {f"ENTRADA_{k.upper()}": v for k, v in entradas.items()}
    return {**entorno, "ENTRADA_FIRMA": firma.firmar(SECRETO, entradas), "PDF_FIRMA_SECRETO": secreto, **cambios}


@pytest.mark.parametrize(("chat", "entradas", "ref", "esperada"), VECTORES, ids=["productos", "categoría"])
def test_vectores_del_plan(chat, entradas, ref, esperada):
    afirmar_igual(firma.referencia(SECRETO, chat), ref, "destino_ref")
    afirmar_igual(firma.firmar(SECRETO, {**entradas, "destino_ref": ref}), esperada, "firma")
    plan = PLAN.read_text(encoding="utf-8")
    afirmar(all(f"`{valor}`" in plan for valor in (SECRETO, chat, ref, esperada)), "el plan trae el mismo vector")


def test_el_mensaje_es_el_del_plan():
    mensaje = firma.mensaje({**VECTORES[0][1], "destino_ref": VECTORES[0][2]}).decode()
    afirmar(f"```text\n{mensaje}\n```" in PLAN.read_text(encoding="utf-8"), "el mensaje que se firma, tal cual")


def test_encuentra_el_chat_que_lo_pidio():
    chats = ["111111111", "123456789", "222222222"]
    afirmar_igual(firma.chat_del_pedido(_entorno(), chats), "123456789", "el chat del pedido")
    afirmar_igual(firma.chat_del_pedido(_entorno(PDF_FIRMA_SECRETO=f" {SECRETO}\n"), chats), "123456789",
                  "los espacios en los extremos del secreto no cuentan")


@pytest.mark.parametrize("cambio", [
    {"ENTRADA_PRODUCTOS": "12,35"}, {"ENTRADA_CATEGORIAS": "1"}, {"ENTRADA_DESDE": "2026-11-01"},
    {"ENTRADA_HASTA": "2026-12-02"}, {"ENTRADA_DESTINO_REF": firma.referencia(SECRETO, "222222222")},
    {"ENTRADA_FIRMA": ""}, {"ENTRADA_FIRMA": VECTORES[0][3][:-1] + "l"}, {"ENTRADA_FIRMA": VECTORES[0][3] + "="},
    {"ENTRADA_FIRMA": "ñ"}, {"ENTRADA_FIRMA": "\udcff"}, {"ENTRADA_PRODUCTOS": "\udcff"},
    {"PDF_FIRMA_SECRETO": SECRETO[::-1]},
], ids=lambda c: next(iter(c)).removeprefix("ENTRADA_").lower())
def test_ca4_cualquier_cambio_la_invalida(cambio):
    with pytest.raises(firma.PedidoAjeno, match="firma inválida"):
        firma.chat_del_pedido(_entorno(**cambio), ["123456789", "222222222"])


def test_ca4_un_chat_que_no_esta_autorizado():
    with pytest.raises(firma.PedidoAjeno, match="destino desconocido"):
        firma.chat_del_pedido(_entorno(), ["111111111", "222222222"])


@pytest.mark.parametrize("secreto", ["", "   ", "corto"])
def test_sin_un_secreto_de_verdad_no_se_acepta_nada(secreto):
    """Con un secreto vacío cualquiera podría firmar."""
    with pytest.raises(firma.ErrorSecreto):
        firma.chat_del_pedido(_entorno(secreto=secreto), ["123456789"])
