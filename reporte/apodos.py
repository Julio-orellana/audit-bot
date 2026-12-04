"""Le pide al bot que proponga apodos para los productos nuevos (004-T6).

    python -m reporte.apodos

Lo corre el flujo diario después de `reporte.catalogo`, todos los días. Manda
únicamente los ids de los productos nuevos (o ninguno) a `POST
/interno/proponer` del Worker, que lee los nombres de la base, revisa también
las palabras no encontradas y le escribe a Julio si hay algo que proponer.
Los ids que el bot no alcanzó a empezar vuelven en `faltan` y se mandan otra vez.

Si una petición falla se reintenta una vez, a los 30 s. Si vuelve a fallar,
Julio recibe un texto fijo. El registro (el repositorio es público, 002 R7) solo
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
TIEMPO_LIMITE = httpx.Timeout(130.0, connect=10.0)
REINTENTO_S = 30
ULTIMA_RONDA_S = 130  # pasado este tiempo no se manda otra; el paso del flujo tiene 8 minutos

AVISO_FALLA = (
    "No pude pedirle al bot los apodos de todos los productos nuevos de hoy. "
    "El bot los encuentra por su nombre. Revise el registro del flujo."
)


def _mandar(cliente: httpx.Client, url: str, secreto: str, ids: list[int]) -> tuple[str, list[int]]:
    """Una petición: la causa si falló (sin datos) y los ids que faltan."""
    try:
        respuesta = cliente.post(url, headers={ENCABEZADO: secreto}, json={"ids": ids}, timeout=TIEMPO_LIMITE)
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        return f"error de red ({type(error).__name__})", ids  # el texto de httpx puede traer la URL
    causa = "" if respuesta.status_code == 200 else f"el bot contestó {respuesta.status_code}"
    try:
        return causa, [int(i) for i in respuesta.json()["faltan"]]
    except (ValueError, KeyError, TypeError):
        return causa or "el bot contestó algo que no se entiende", ids


def pedir(cliente: httpx.Client, url: str, secreto: str, ids: list[int], esperar: Callable[[float], None],
          reloj: Callable[[], float] = time.monotonic) -> str:
    """Manda los ids hasta que no falte ninguno, con un solo reintento. Devuelve la causa si no se pudo."""
    inicio = reloj()
    reintentado = False
    while True:
        causa, ids = _mandar(cliente, url, secreto, ids)
        if causa:
            if reintentado:
                return causa
            reintentado = True
            esperar(REINTENTO_S)
        elif not ids:
            return ""
        elif reloj() - inicio >= ULTIMA_RONDA_S:
            return "no alcanzó el tiempo"


def main(*, entorno: Mapping[str, str] | None = None, cliente_http: httpx.Client | None = None,
         salida: TextIO | None = None, esperar: Callable[[float], None] = time.sleep,
         archivo: Path = catalogo.ESTADO.with_name(catalogo.NUEVOS)) -> int:
    entorno = os.environ if entorno is None else entorno
    silenciar_bibliotecas()
    ids = [int(i) for i in archivo.read_text(encoding="utf-8").split(",") if i] if archivo.exists() else []
    url, secreto = entorno.get(URL_ENV, "").strip(), entorno.get(SECRETO_ENV, "").strip()
    token, admin = entorno.get(TOKEN_ENV, ""), entorno.get(ADMIN_ENV, "").strip()
    registro = Registro(salida or sys.stderr, [url, secreto, token, admin])
    if not url.startswith("https://") or not secreto:
        registro(f"apodos: no se piden: falta {URL_ENV} (con https) o {SECRETO_ENV}.")
        return SALIO_BIEN

    cliente = cliente_http or httpx.Client()
    causa = pedir(cliente, url, secreto, ids, esperar)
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
