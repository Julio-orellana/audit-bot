"""Le pide al bot que proponga apodos para los productos nuevos (004-T6).

    python -m reporte.apodos

Lo corre el flujo diario después de `reporte.catalogo`, solo si hubo
productos nuevos. Manda únicamente sus ids a `POST /interno/proponer` del
Worker, que lee los nombres de la base y le escribe a Julio. Los ids que el
bot no alcanzó a empezar vuelven en `faltan` y se mandan otra vez.

Una petición que falló no se repite: el bot pudo haberla atendido. Julio
recibe un texto fijo. El registro (el repositorio es público, 002 R7) solo
dice si salió bien o la causa: ni la URL, ni el secreto, ni cuántos productos.
"""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import TextIO

import httpx

from reporte import catalogo
from reporte.generar import ADMIN_ENV, FALLO, SALIO_BIEN, TOKEN_ENV, Registro, causa_segura, silenciar_bibliotecas
from reporte.telegram import Telegram

URL_ENV = "BOT_INTERNO_URL"
SECRETO_ENV = "INTERNO_SECRETO"
ENCABEZADO = "X-Interno-Secreto"
TIEMPO_LIMITE = httpx.Timeout(150.0, connect=10.0)
ULTIMA_RONDA_S = 130  # pasado este tiempo no se manda otra; el paso del flujo tiene 5 minutos

AVISO_FALLA = (
    "No pude pedirle al bot los apodos de todos los productos nuevos de hoy. "
    "El bot los encuentra por su nombre. Revise el registro del flujo."
)


def pedir(cliente: httpx.Client, url: str, secreto: str, ids: list[int],
          reloj: Callable[[], float] = time.monotonic) -> str:
    """Manda los ids hasta que no falte ninguno. Devuelve la causa si no se pudo, sin datos."""
    inicio = reloj()
    while reloj() - inicio < ULTIMA_RONDA_S:
        try:
            respuesta = cliente.post(url, headers={ENCABEZADO: secreto}, json={"ids": ids}, timeout=TIEMPO_LIMITE)
            if respuesta.status_code != 200:
                return f"el bot contestó {respuesta.status_code}"
            ids = [int(i) for i in respuesta.json()["faltan"]]
        except (httpx.HTTPError, httpx.InvalidURL) as error:
            return f"error de red ({type(error).__name__})"  # el texto de httpx puede traer la URL
        except (ValueError, KeyError, TypeError):
            return "el bot contestó algo que no se entiende"
        if not ids:
            return ""
    return "no alcanzó el tiempo"


def main(*, entorno: Mapping[str, str] | None = None, cliente_http: httpx.Client | None = None,
         salida: TextIO | None = None, archivo: Path = catalogo.ESTADO.with_name(catalogo.NUEVOS)) -> int:
    entorno = os.environ if entorno is None else entorno
    silenciar_bibliotecas()
    ids = [int(i) for i in archivo.read_text(encoding="utf-8").split(",") if i] if archivo.exists() else []
    url, secreto = entorno.get(URL_ENV, "").strip(), entorno.get(SECRETO_ENV, "").strip()
    token, admin = entorno.get(TOKEN_ENV, ""), entorno.get(ADMIN_ENV, "").strip()
    registro = Registro(salida or sys.stderr, [url, secreto, token, admin])
    if not ids:
        return SALIO_BIEN
    if not url.startswith("https://") or not secreto:
        registro(f"apodos: no se piden: falta {URL_ENV} (con https) o {SECRETO_ENV}.")
        return SALIO_BIEN

    cliente = cliente_http or httpx.Client()
    causa = pedir(cliente, url, secreto, ids)
    if not causa:
        registro("apodos: pedidos.")
        return SALIO_BIEN
    registro(f"apodos: no se pudo: {causa}.")
    try:
        Telegram(token, cliente=cliente_http).enviar_mensaje(admin, AVISO_FALLA)
    except Exception as error:  # noqa: BLE001 — una traza podría mostrar la URL con el token
        registro(f"apodos: también falló el aviso a Julio: {causa_segura(error)}.")
    return FALLO


if __name__ == "__main__":
    sys.exit(main())
