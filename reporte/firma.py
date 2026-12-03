"""La firma del PDF a pedido (005 plan §1): de dónde viene el pedido y a qué chat va.

El repositorio es público y las entradas del flujo se ven, así que el chat no
viaja: viaja `destino_ref`, que solo se puede resolver con el secreto y la
lista de chats autorizados. `firma` cubre todas las entradas.

El bot calcula lo mismo en `bot/`: el formato exacto y los vectores de prueba
están en `spec/features/005-pdf-a-pedido/plan.md` §1.1. Si algo cambia aquí,
cambia allá.

Solo usa la biblioteca estándar: `aviso_pedido.py` la necesita cuando la
instalación de dependencias es lo que falló.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
from collections.abc import Iterable, Mapping

SECRETO_ENV = "PDF_FIRMA_SECRETO"
SECRETO_MINIMO = 32  # caracteres
LARGO_REF = 22  # 132 bits del HMAC: no se adivina ni se prueba chat por chat sin el secreto

# Las entradas que se firman, en orden alfabético: el orden del mensaje.
ENTRADAS = ("categorias", "desde", "destino_ref", "hasta", "productos")


class ErrorSecreto(RuntimeError):
    """Falta `PDF_FIRMA_SECRETO` en el entorno, o es demasiado corto."""


class PedidoAjeno(RuntimeError):
    """No lo firmó el bot, o va a un chat que no está autorizado: no se envía nada (CA-4)."""


def _bytes(texto: str) -> bytes:
    # `surrogatepass`: en Linux, un byte que no es UTF-8 llega del entorno como
    # sustituto. Tiene que dar una firma distinta, no una excepción.
    return texto.encode("utf-8", "surrogatepass")


def _hmac(secreto: str, mensaje: bytes) -> str:
    """HMAC-SHA256 en base64url sin relleno (43 caracteres)."""
    resumen = hmac.new(_bytes(secreto), mensaje, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(resumen).rstrip(b"=").decode("ascii")


def mensaje(entradas: Mapping[str, str]) -> bytes:
    """Lo que se firma: una línea `clave=valor` por entrada, también las vacías, sin salto final."""
    return _bytes("\n".join(f"{clave}={entradas[clave]}" for clave in ENTRADAS))


def firmar(secreto: str, entradas: Mapping[str, str]) -> str:
    return _hmac(secreto, mensaje(entradas))


def referencia(secreto: str, chat: str) -> str:
    """`destino_ref`: el chat id como texto decimal, firmado y recortado."""
    return _hmac(secreto, _bytes(chat))[:LARGO_REF]


def secreto_de(entorno: Mapping[str, str]) -> str:
    secreto = entorno.get(SECRETO_ENV, "").strip()
    if len(secreto) < SECRETO_MINIMO:
        raise ErrorSecreto(f"falta {SECRETO_ENV} o tiene menos de {SECRETO_MINIMO} caracteres")
    return secreto


def entradas_de(entorno: Mapping[str, str]) -> dict[str, str]:
    """Las entradas del flujo, que llegan por `env` (nunca dentro de un comando)."""
    return {clave: entorno.get(f"ENTRADA_{clave.upper()}", "") for clave in ENTRADAS}


def chat_del_pedido(entorno: Mapping[str, str], chats: Iterable[str]) -> str:
    """El chat que hizo el pedido. Primero la firma y después el destino, los dos en tiempo constante."""
    secreto = secreto_de(entorno)
    entradas = entradas_de(entorno)
    if not hmac.compare_digest(_bytes(firmar(secreto, entradas)), _bytes(entorno.get("ENTRADA_FIRMA", ""))):
        raise PedidoAjeno("firma inválida")
    recibida = _bytes(entradas["destino_ref"])
    encontrado = None
    for chat in chats:  # sin salir antes: tarda igual esté donde esté
        if hmac.compare_digest(_bytes(referencia(secreto, chat)), recibida):
            encontrado = chat
    if encontrado is None:
        raise PedidoAjeno("destino desconocido")
    return encontrado
