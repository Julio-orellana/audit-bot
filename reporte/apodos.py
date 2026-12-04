"""Le pide al bot que proponga apodos para los productos nuevos (004-T6).

    python -m reporte.apodos

Lo corre el flujo diario después de `reporte.catalogo`, todos los días. Manda
únicamente los ids de los productos que esperan apodos (o ninguno) a `POST
/interno/proponer` del Worker, que lee los nombres de la base, revisa también
las palabras no encontradas y le escribe a Julio si hay algo que proponer.

Los ids salen de la cola que `reporte.catalogo` deja dentro de la lista cifrada
de productos conocidos (`Estado.apodos`), y aquí se quitan los que el bot ya
atendió. Los demás se quedan en la cola, que el flujo guarda en la caché después
de este paso: se piden otra vez en la próxima revisión (auditoría A5-12). Se
quedan:

* los que el bot devuelve en `pendientes`: tuvo una falla pasajera con ellos
  (el modelo no contestó, o se acabó el presupuesto de hoy);
* los que no se alcanzaron a mandar, o los de una petición que falló.

Los ids que el bot no alcanzó a empezar vuelven en `faltan` y se mandan otra vez
en esta misma ejecución. Si una petición falla se reintenta una vez, a los 30 s.
Si vuelve a fallar, Julio recibe un texto fijo. Un producto que no sale en
`MAX_EJECUCIONES` revisiones se saca de la cola, y Julio recibe otro texto fijo.

El registro (el repositorio es público, 002 R7) solo dice si salió bien o la
causa: ni la URL, ni el secreto, ni cuántos productos.
"""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import replace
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
MAX_EJECUCIONES = 5  # en cuántas revisiones se pide un mismo producto antes de dejarlo

AVISO_FALLA = (
    "No pude pedirle al bot los apodos de todos los productos nuevos de hoy. "
    "Lo intento otra vez en la próxima revisión; mientras, el bot los encuentra por su nombre. "
    "Revise el registro del flujo."
)
AVISO_ABANDONO = (
    f"Dejé de pedirle al bot los apodos de algunos productos nuevos: no salieron en {MAX_EJECUCIONES} revisiones. "
    "El bot los encuentra por su nombre."
)


def _ids(valor: object) -> list[int]:
    if not isinstance(valor, list):
        raise TypeError("no es una lista")
    return [int(i) for i in valor]


def _mandar(cliente: httpx.Client, url: str, secreto: str, ids: list[int]) -> tuple[str, list[int], list[int]]:
    """Una petición: la causa si falló (sin datos), los ids que faltan y los que quedan pendientes."""
    try:
        respuesta = cliente.post(url, headers={ENCABEZADO: secreto}, json={"ids": ids}, timeout=TIEMPO_LIMITE)
    except (httpx.HTTPError, httpx.InvalidURL) as error:
        return f"error de red ({type(error).__name__})", ids, []  # el texto de httpx puede traer la URL
    causa = "" if respuesta.status_code == 200 else f"el bot contestó {respuesta.status_code}"
    try:
        cuerpo = respuesta.json()
        # Un bot de antes de A5-12 no manda `pendientes`.
        return causa, _ids(cuerpo["faltan"]), _ids(cuerpo.get("pendientes", []))
    except (ValueError, KeyError, TypeError, AttributeError):
        return causa or "el bot contestó algo que no se entiende", ids, []


def pedir(cliente: httpx.Client, url: str, secreto: str, ids: list[int], esperar: Callable[[float], None],
          reloj: Callable[[], float] = time.monotonic) -> tuple[str, list[int]]:
    """Manda los ids hasta que no falte ninguno, con un solo reintento.

    Devuelve la causa si no se pudo y los ids que quedan para la próxima ejecución, sin repetidos.
    """
    inicio = reloj()
    reintentado = False
    quedan: list[int] = []
    while True:
        causa, ids, pendientes = _mandar(cliente, url, secreto, ids)
        quedan += pendientes
        ids = [i for i in ids if i not in pendientes]
        if causa:
            if reintentado:
                return causa, list(dict.fromkeys(quedan + ids))
            reintentado = True
            esperar(REINTENTO_S)
        elif not ids:
            return "", list(dict.fromkeys(quedan))
        elif reloj() - inicio >= ULTIMA_RONDA_S:
            return "no alcanzó el tiempo", list(dict.fromkeys(quedan + ids))


def main(*, entorno: Mapping[str, str] | None = None, cliente_http: httpx.Client | None = None,
         salida: TextIO | None = None, esperar: Callable[[float], None] = time.sleep,
         estado: Path = catalogo.ESTADO) -> int:
    entorno = os.environ if entorno is None else entorno
    silenciar_bibliotecas()
    url, secreto = entorno.get(URL_ENV, "").strip(), entorno.get(SECRETO_ENV, "").strip()
    token, admin = entorno.get(TOKEN_ENV, ""), entorno.get(ADMIN_ENV, "").strip()
    registro = Registro(salida or sys.stderr, [url, secreto, token, admin])
    if not url.startswith("https://") or not secreto:
        registro(f"apodos: no se piden: falta {URL_ENV} (con https) o {SECRETO_ENV}.")
        return SALIO_BIEN

    # La cola está dentro de la lista cifrada. Si no se puede leer, no hay productos que pedir:
    # el bot igual revisa las palabras que no encontró.
    lista, _motivo = catalogo.leer_estado(estado, token)
    cola = dict(lista.apodos) if lista is not None else {}

    cliente = cliente_http or httpx.Client()
    causa, quedan = pedir(cliente, url, secreto, sorted(cola), esperar)

    nueva = {i: cola.get(i, 0) + 1 for i in quedan}
    dejados = [i for i, veces in nueva.items() if veces >= MAX_EJECUCIONES]
    for i in dejados:
        del nueva[i]
    if lista is not None and nueva != cola:
        catalogo.guardar_estado(estado, token, replace(lista, apodos=nueva))

    def avisar(texto: str) -> None:
        try:
            Telegram(token, cliente=cliente_http).enviar_mensaje(admin, texto)
        except Exception as error:  # noqa: BLE001 — una traza podría mostrar la URL con el token
            registro(f"apodos: también falló el aviso a Julio: {causa_segura(error)}.")

    if dejados:
        registro("apodos: se dejó de pedir lo que no salió en varias revisiones.")
        avisar(AVISO_ABANDONO)
    if causa:
        registro(f"apodos: no se pudo: {causa}. Lo que falta queda para la próxima revisión.")
        avisar(AVISO_FALLA)
        return FALLO
    registro("apodos: pedidos; algo queda para la próxima revisión." if nueva else "apodos: pedidos.")
    return SALIO_BIEN


if __name__ == "__main__":
    sys.exit(main())
