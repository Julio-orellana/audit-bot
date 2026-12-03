"""R5 de 005: los avisos cuando un PDF a pedido falla.

    python -m reporte.aviso_pedido

`a_pedido.py` avisa él mismo si algo falla mientras corre. Este comando es el
respaldo del flujo para lo que pasa fuera de él: la instalación de las
dependencias o el tiempo límite. Por eso **solo usa la biblioteca estándar**,
y vuelve a comprobar la firma antes de escribirle a nadie.

Los textos son fijos: sin productos, cifras, fechas ni la causa (R2, R5).
"""

from __future__ import annotations

import os
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from datetime import datetime, timedelta, timezone
from typing import TextIO

from reporte import firma

PARA_JULIO = "Falló un PDF a pedido. El detalle está en el registro del flujo PDF a pedido, en GitHub."
PARA_EL_CHAT = "No pude generar el PDF. Ya le avisé a Julio."
SIN_AVISO_A_JULIO = "No pude generar el PDF."  # si el aviso a Julio no salió, no se dice que sí

# El respaldo corre al final del flujo, que ya aceptó el pedido cuando era
# reciente: se le suma lo que puede durar el flujo (su `timeout-minutes`).
GRACIA = timedelta(minutes=12)

API = "https://api.telegram.org"
TIEMPO_LIMITE_S = 15


def chats_autorizados(entorno: Mapping[str, str]) -> tuple[str, list[str]]:
    """El chat de Julio y todos los que pueden pedir un PDF, sin repetidos."""
    admin = entorno.get("TELEGRAM_CHAT_ID_ADMIN", "").strip()
    chats = [c.strip() for c in entorno.get("TELEGRAM_CHAT_IDS", "").split(",")]
    return admin, [c for c in dict.fromkeys([*chats, admin]) if c]


def avisar(enviar: Callable[[str, str], object], admin: str, chat: str | None) -> bool:
    """Primero a Julio y después al chat. Dice si salieron todos; nunca lanza una excepción."""

    def intentar(destino: str, texto: str) -> bool:
        try:
            enviar(destino, texto)
        except Exception:  # noqa: BLE001 — el texto del error puede llevar la URL y, en ella, el token
            return False
        return True

    julio = bool(admin) and intentar(admin, PARA_JULIO)
    return (chat is None or intentar(chat, PARA_EL_CHAT if julio else SIN_AVISO_A_JULIO)) and julio


def main(
    *,
    entorno: Mapping[str, str] | None = None,
    ahora: datetime | None = None,
    abrir_url: Callable[..., object] = urllib.request.urlopen,
    salida: TextIO | None = None,
) -> int:
    entorno = os.environ if entorno is None else entorno
    ahora = ahora or datetime.now(timezone.utc)
    admin, chats = chats_autorizados(entorno)
    try:
        chat = firma.chat_del_pedido(entorno, chats, ahora, gracia=GRACIA)
    except firma.PedidoAjeno as error:
        print(f"[reporte] No se avisó a nadie: {error}.", file=salida or sys.stderr)
        return 0
    except firma.ErrorSecreto:
        chat = None  # sin el secreto no se sabe qué chat fue: solo se entera Julio

    def enviar(destino: str, texto: str) -> None:
        datos = urllib.parse.urlencode({"chat_id": destino, "text": texto}).encode()
        url = f"{API}/bot{entorno.get('TELEGRAM_BOT_TOKEN', '')}/sendMessage"
        with abrir_url(url, data=datos, timeout=TIEMPO_LIMITE_S):
            pass

    salieron = avisar(enviar, admin, chat)
    print(f"[reporte] {'Avisos enviados.' if salieron else 'No salieron todos los avisos.'}", file=salida or sys.stderr)
    return 0 if salieron else 1


if __name__ == "__main__":
    sys.exit(main())
