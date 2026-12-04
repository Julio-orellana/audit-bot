"""R5 de 005: los avisos cuando un PDF a pedido falla.

    python -m reporte.aviso_pedido

`a_pedido.py` avisa él mismo si algo falla mientras corre. Este comando es el
respaldo del flujo para lo que pasa fuera de él: la instalación de las
dependencias o el tiempo límite. Por eso **solo usa la biblioteca estándar**,
y vuelve a comprobar la firma antes de escribirle a nadie.

Los textos son fijos: sin productos, cifras, fechas ni la causa (R2, R5).

El resultado se lleva por destinatario (auditoría A4a-04): Julio y el chat.
Un aviso solo consta como enviado si Telegram responde un JSON con
`ok: true` (A4a-06); si no, se intenta una vez más. Lo que quede pendiente se
le anota al flujo, y este comando, cuando corre de respaldo, reintenta solo
eso: `AVISO_JULIO` y `AVISO_CHAT` le dicen qué salió ya.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import TextIO

from reporte import firma
from reporte.comillas import rectas


@dataclass(frozen=True)
class Textos:
    """Los textos fijos de un aviso: a Julio, al chat, y al chat si el de Julio no consta."""

    julio: str
    chat: str
    chat_sin_julio: str  # si el aviso a Julio no salió, no se dice que sí


PARA_JULIO = "Falló un PDF a pedido. El detalle está en el registro del flujo PDF a pedido, en GitHub."
PARA_EL_CHAT = "No pude generar el PDF. Ya le avisé a Julio."
SIN_AVISO_A_JULIO = "No pude generar el PDF."
FALLA = Textos(PARA_JULIO, PARA_EL_CHAT, SIN_AVISO_A_JULIO)

# El PDF salió, pero pasa del límite de Telegram para un documento (auditoría A4a-08).
_GRANDE = "El PDF salió demasiado grande para enviarlo por Telegram. Pruebe con un período más corto."
GRANDE = Textos("Un PDF a pedido salió demasiado grande para Telegram y no se envió. "
                "El detalle está en el registro del flujo PDF a pedido, en GitHub.",
                f"{_GRANDE} Ya le avisé a Julio.", _GRANDE)

# El pedido llegó vencido o con la hora adelantada (decisión de la auditoría A4a-01): solo a
# Julio, desde `a_pedido.py`. Sin nada del pedido: ni quién, ni qué, ni cuándo.
FUERA_DE_TIEMPO = ("Un PDF a pedido no se generó: el pedido llegó vencido o con la hora adelantada. "
                   "El detalle está en el registro del flujo PDF a pedido, en GitHub.")

# El respaldo corre al final del flujo, que ya aceptó el pedido cuando era
# reciente: se le suma lo que puede durar el flujo (su `timeout-minutes`).
GRACIA = timedelta(minutes=12)

API = "https://api.telegram.org"
TIEMPO_LIMITE_S = 10  # dos destinatarios y dos intentos caben en el minuto del paso
INTENTOS = 2  # el aviso y un reintento
MAX_RESPUESTA = 64 * 1024  # bytes que se leen de la respuesta de Telegram

ENVIADO, PENDIENTE, SIN_CHAT, NO_CORRESPONDE = "enviado", "pendiente", "sin-chat", "no-corresponde"


@dataclass(frozen=True)
class Avisos:
    """Qué consta de cada aviso: `enviado` o `pendiente`. El chat, además, `sin-chat` si no se sabe cuál fue."""

    julio: str
    chat: str

    @property
    def completos(self) -> bool:
        return self.julio == ENVIADO and self.chat != PENDIENTE

    def lineas(self) -> list[str]:
        """Para el registro: una línea por destinatario, sin decir quién es el chat."""
        como = {ENVIADO: "enviado", PENDIENTE: "no se pudo confirmar", SIN_CHAT: "no se sabe qué chat fue"}
        return [f"Aviso a Julio: {como[self.julio]}.", f"Aviso al chat: {como[self.chat]}."]

    def salidas(self) -> dict[str, str]:
        return {"aviso_julio": self.julio, "aviso_chat": self.chat,
                "avisos": "completos" if self.completos else "pendientes"}


def anotar(entorno: Mapping[str, str], salidas: Mapping[str, str]) -> None:
    """Le deja al flujo (`GITHUB_OUTPUT`) qué avisos constan, para que el respaldo reintente solo los que faltan."""
    ruta = entorno.get("GITHUB_OUTPUT")
    if ruta:
        with open(ruta, "a", encoding="utf-8") as archivo:
            archivo.writelines(f"{clave}={valor}\n" for clave, valor in salidas.items())


def chats_autorizados(entorno: Mapping[str, str]) -> tuple[str, list[str]]:
    """El chat de los avisos técnicos y, aparte, los chats que pueden pedir un PDF, sin repetidos.

    `TELEGRAM_CHAT_IDS` es la única lista de chats que reciben datos del negocio, la misma
    que usa el bot (decisión de Julio, 3/12/2026). `TELEGRAM_CHAT_ID_ADMIN` no entra en ella:
    recibe solo los textos fijos de este módulo. Si Julio quiere pedir un PDF, su chat va
    también en `TELEGRAM_CHAT_IDS`.
    """
    admin = entorno.get("TELEGRAM_CHAT_ID_ADMIN", "").strip()
    chats = [c.strip() for c in entorno.get("TELEGRAM_CHAT_IDS", "").split(",")]
    return admin, [c for c in dict.fromkeys(chats) if c]


def intentar(enviar: Callable[[str, str], object], destino: str, texto: str) -> bool:
    """Un mensaje con un reintento. `True` solo si Telegram lo confirmó. Nunca lanza una excepción."""
    for _intento in range(INTENTOS):
        try:
            if enviar(destino, texto) is True:
                return True
        except Exception:  # noqa: BLE001, S112 — el texto del error puede llevar la URL y, en ella, el token
            continue
    return False


def avisar(enviar: Callable[[str, str], object], admin: str, chat: str | None, *,
           antes: Mapping[str, str] | None = None, textos: Textos = FALLA) -> Avisos:
    """Primero a Julio y después al chat, cada uno con un reintento. Nunca lanza una excepción.

    `enviar(destino, texto)` devuelve `True` solo si Telegram confirmó el mensaje. `antes` trae lo
    que ya consta de un intento anterior (`aviso_julio`, `aviso_chat`): eso no se repite.
    """
    antes = antes or {}
    julio = antes.get("aviso_julio") == ENVIADO or (bool(admin) and intentar(enviar, admin, textos.julio))
    if chat is None:
        estado_chat = SIN_CHAT
    elif antes.get("aviso_chat") == ENVIADO or intentar(enviar, chat, textos.chat if julio else textos.chat_sin_julio):
        estado_chat = ENVIADO
    else:
        estado_chat = PENDIENTE
    return Avisos(ENVIADO if julio else PENDIENTE, estado_chat)


def confirmado(respuesta) -> bool:
    """Si la respuesta de Telegram es un JSON con `ok: true`. Vacía, cortada o con otra cosa, no cuenta."""
    cuerpo = respuesta.read(MAX_RESPUESTA + 1)
    if len(cuerpo) > MAX_RESPUESTA:
        return False
    try:
        datos = json.loads(cuerpo)
    except ValueError:
        return False
    return isinstance(datos, dict) and datos.get("ok") is True


def main(
    *,
    entorno: Mapping[str, str] | None = None,
    ahora: datetime | None = None,
    abrir_url: Callable[..., object] = urllib.request.urlopen,
    salida: TextIO | None = None,
) -> int:
    entorno = os.environ if entorno is None else entorno
    ahora = ahora or datetime.now(timezone.utc)
    salida = salida or sys.stderr
    admin, chats = chats_autorizados(entorno)
    try:
        chat = firma.chat_del_pedido(entorno, chats, ahora, gracia=GRACIA)
    except firma.PedidoAjeno as error:
        print(f"[reporte] No se avisó a nadie: {error}.", file=salida)
        anotar(entorno, {"aviso_julio": NO_CORRESPONDE, "aviso_chat": NO_CORRESPONDE, "avisos": "completos"})
        return 0
    except firma.ErrorSecreto:
        chat = None  # sin el secreto no se sabe qué chat fue: solo se entera Julio

    def enviar(destino: str, texto: str) -> bool:
        datos = urllib.parse.urlencode({"chat_id": destino, "text": rectas(texto)}).encode()
        url = f"{API}/bot{entorno.get('TELEGRAM_BOT_TOKEN', '')}/sendMessage"
        with abrir_url(url, data=datos, timeout=TIEMPO_LIMITE_S) as respuesta:
            return confirmado(respuesta)

    avisos = avisar(enviar, admin, chat, antes={"aviso_julio": entorno.get("AVISO_JULIO", ""),
                                                "aviso_chat": entorno.get("AVISO_CHAT", "")})
    for linea in avisos.lineas():
        print(f"[reporte] {linea}", file=salida)
    anotar(entorno, avisos.salidas())
    return 0 if avisos.completos else 1


if __name__ == "__main__":
    sys.exit(main())
