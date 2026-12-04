"""La firma del PDF a pedido (005 plan §1): de dónde viene el pedido y a qué chat va.

El repositorio es público y las entradas del flujo se ven, así que el chat no
viaja: viaja `destino_ref`, que solo se puede resolver con el secreto y la
lista de chats autorizados. `firma` cubre todas las entradas.

Un pedido vale poco tiempo: `emitido` es la hora en que el bot lo firmó, y el
flujo no atiende uno de más de 15 minutos ni uno con la hora adelantada más
de 2 (auditoría A4a-01). Así, volver a ejecutar un pedido viejo no envía nada.

Y vale una sola vez: `pedido_id` es la identidad del pedido, también firmada.
`a_pedido.py` la reclama en el bot antes de leer la base, y un pedido que ya
está reclamado no envía nada, aunque su firma siga vigente (auditoría A5-13).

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
import re
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta, timezone

SECRETO_ENV = "PDF_FIRMA_SECRETO"
SECRETO_MINIMO = 32  # caracteres
LARGO_REF = 22  # 132 bits del HMAC: no se adivina ni se prueba chat por chat sin el secreto

# Las entradas que se firman, en orden alfabético: el orden del mensaje.
ENTRADAS = ("categorias", "desde", "destino_ref", "emitido", "hasta", "pedido_id", "productos")

# `pedido_id`: 22 caracteres de base64url, como `destino_ref`. El bot lo saca del chat y del
# mensaje que pidió el PDF; aquí es un valor opaco que solo se compara.
_PEDIDO_ID = re.compile(r"[A-Za-z0-9_-]{22}")

# `emitido`: UTC, ISO 8601 al segundo y con «Z». Ni milisegundos ni «+00:00».
FORMATO_EMITIDO = "%Y-%m-%dT%H:%M:%SZ"
_EMITIDO = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
MAX_ANTIGUEDAD = timedelta(minutes=15)
MAX_ADELANTO = timedelta(minutes=2)  # por si el reloj del bot va un poco adelantado

# La normalización del secreto (plan §1.1), la misma de `bot/src/firma.ts`. De los extremos se
# recortan SOLO el espacio ASCII (U+0020) y los saltos de línea (U+000A y U+000D).
RECORTE = " \n\r"
# Lo que no puede quedar en un extremo después de recortar: controles (también el tabulador),
# espacios que no son el ASCII y caracteres que no se ven. Es una lista explícita de códigos, y
# no una categoría de Unicode, para que los dos lenguajes decidan igual con cualquier versión.
_INVISIBLES = (r"\u0000-\u001f\u007f-\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f"
               r"\u205f-\u206f\u3000\ufeff\ufff9-\ufffb")
_EXTREMO_INVALIDO = re.compile(rf"\A[{_INVISIBLES}]|[{_INVISIBLES}]\Z")
# Un byte que no es UTF-8 llega del entorno como sustituto suelto: no tiene una sola escritura.
_SUSTITUTO_SUELTO = re.compile(r"[\ud800-\udfff]")


class ErrorSecreto(RuntimeError):
    """`PDF_FIRMA_SECRETO` no sirve: falta, es demasiado corto o sus extremos no son los que se aceptan.

    El mensaje dice solo el motivo, nunca el valor.
    """


class PedidoAjeno(RuntimeError):
    """No lo firmó el bot, o va a un chat que no está autorizado: no se envía nada (CA-4)."""


class PedidoFueraDeTiempo(PedidoAjeno):
    """Bien firmado, pero vencido o con la hora adelantada: no se atiende y se le avisa a Julio."""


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


def identidad_del_pedido(secreto: str, chat: str, mensaje: str) -> str:
    """`pedido_id` como lo calcula el bot (`identidadDelPedido`): del chat y del mensaje que pidió el PDF.

    El flujo no lo calcula: no conoce el mensaje. Está aquí para los vectores de prueba.
    """
    return _hmac(secreto, _bytes(f"pedido:{chat}:{mensaje}"))[:LARGO_REF]


def pedido_id_de(entorno: Mapping[str, str]) -> str:
    """La identidad del pedido, ya firmada. Se usa solo después de `chat_del_pedido`."""
    return entorno.get("ENTRADA_PEDIDO_ID", "")


def escribir_emitido(instante: datetime) -> str:
    """La hora de un pedido tal como se firma: `2026-12-02T15:04:05Z`."""
    return instante.astimezone(timezone.utc).strftime(FORMATO_EMITIDO)


def leer_emitido(valor: str) -> datetime | None:
    """El instante de `emitido`, o nada si no tiene exactamente ese formato."""
    if not _EMITIDO.fullmatch(valor):
        return None
    try:
        return datetime.strptime(valor, FORMATO_EMITIDO).replace(tzinfo=timezone.utc)
    except ValueError:  # el mes 13, el día 31 de un mes de 30…
        return None


def secreto_de(entorno: Mapping[str, str]) -> str:
    """El secreto normalizado, igual que `secretoDeFirma` del bot (plan §1.1). Si no sirve, no se sigue.

    De los extremos se recortan solo el espacio ASCII y los saltos de línea. Cualquier otro
    carácter que no se ve en un extremo es un error de configuración y no se adivina: con
    `str.strip()` aquí y `trim()` allá, el mismo secreto daba dos firmas (auditoría A4b-13).
    """
    secreto = entorno.get(SECRETO_ENV, "").strip(RECORTE)
    if not secreto:
        raise ErrorSecreto(f"falta {SECRETO_ENV}")
    if _SUSTITUTO_SUELTO.search(secreto):
        raise ErrorSecreto(f"{SECRETO_ENV} no es texto UTF-8 válido")
    if _EXTREMO_INVALIDO.search(secreto):
        raise ErrorSecreto(f"{SECRETO_ENV} empieza o termina con un carácter que no se ve "
                           "(solo se recortan espacios y saltos de línea)")
    if len(secreto) < SECRETO_MINIMO:
        raise ErrorSecreto(f"{SECRETO_ENV} tiene menos de {SECRETO_MINIMO} caracteres")
    return secreto


def entradas_de(entorno: Mapping[str, str]) -> dict[str, str]:
    """Las entradas del flujo, que llegan por `env` (nunca dentro de un comando)."""
    return {clave: entorno.get(f"ENTRADA_{clave.upper()}", "") for clave in ENTRADAS}


def chat_del_pedido(entorno: Mapping[str, str], chats: Iterable[str], ahora: datetime, *,
                    gracia: timedelta = timedelta(0)) -> str:
    """El chat que hizo el pedido.

    Primero la firma, después la hora del pedido y al final el destino. La
    firma y el destino se comparan en tiempo constante. `ahora` lleva su zona.
    `gracia` alarga la antigüedad permitida: la usa el aviso de respaldo, que
    corre al final de un flujo que ya aceptó el pedido.
    """
    secreto = secreto_de(entorno)
    entradas = entradas_de(entorno)
    if not hmac.compare_digest(_bytes(firmar(secreto, entradas)), _bytes(entorno.get("ENTRADA_FIRMA", ""))):
        raise PedidoAjeno("firma inválida")
    emitido = leer_emitido(entradas["emitido"])
    if emitido is None:
        raise PedidoAjeno("hora del pedido inválida")
    if not _PEDIDO_ID.fullmatch(entradas["pedido_id"]):
        raise PedidoAjeno("identidad del pedido inválida")
    if ahora - emitido > MAX_ANTIGUEDAD + gracia:
        raise PedidoFueraDeTiempo("pedido vencido")
    if emitido - ahora > MAX_ADELANTO:
        raise PedidoFueraDeTiempo("pedido con la hora adelantada")
    recibida = _bytes(entradas["destino_ref"])
    encontrado = None
    for chat in chats:  # sin salir antes: tarda igual esté donde esté
        if hmac.compare_digest(_bytes(referencia(secreto, chat)), recibida):
            encontrado = chat
    if encontrado is None:
        raise PedidoAjeno("destino desconocido")
    return encontrado
