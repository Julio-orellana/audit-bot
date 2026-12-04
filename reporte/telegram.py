"""Envío por la API de bots de Telegram con httpx (002 `plan.md` §5).

* `sendDocument` (multipart) para el PDF, con `caption` de 1024 caracteres
  como máximo; `sendMessage` para el aviso de falla a Julio.
* Ante **429** se espera `parameters.retry_after`. Ante **5xx** o un error de
  red, hasta **3 reintentos** con espera creciente (2, 4 y 8 s).
* Un **403** (el dueño bloqueó el bot) y cualquier otro 4xx no se reintentan.

Nada de lo que sale de aquí (errores, registros) lleva el token, la URL de
la API, los chats ni el contenido enviado (spec R6 y R7). La URL lleva el
token, así que nunca se muestra; y httpx anota cada solicitud con su URL en
el registro `httpx`, que `silenciar_httpx()` sube a WARNING.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass

import httpx

from reporte.comillas import rectas

API = "https://api.telegram.org"
REINTENTOS = 3
ESPERA_BASE_S = 2
ESPERA_MAXIMA_S = 60  # un retry_after mayor no se espera: el flujo tiene 10 min
LARGO_LEYENDA = 1024
LARGO_MENSAJE = 4096
# Un bot puede enviar documentos de hasta 50 MB. Se cuenta en bytes y con el megabyte de
# 1,000,000, el menor de los dos que se usan: lo que pase de aquí no se intenta enviar.
MAX_DOCUMENTO = 50_000_000
TIEMPO_LIMITE = httpx.Timeout(30.0, connect=10.0)


def silenciar_httpx() -> None:
    """httpx anota en INFO cada solicitud con su URL completa, que lleva el token."""
    for nombre in ("httpx", "httpcore"):
        logging.getLogger(nombre).setLevel(logging.WARNING)


class ErrorTelegram(RuntimeError):
    """No se pudo enviar. El mensaje no trae token, URL ni chat."""

    def __init__(self, mensaje: str, *, codigo: int | None = None, reintentable: bool = False):
        super().__init__(mensaje)
        self.codigo = codigo
        self.reintentable = reintentable


@dataclass(frozen=True)
class Resultado:
    ok: bool
    intentos: int
    respuesta: dict


class Telegram:
    def __init__(
        self,
        token: str,
        *,
        cliente: httpx.Client | None = None,
        esperar: Callable[[float], object] = time.sleep,
        reintentos: int = REINTENTOS,
    ):
        if not token:
            raise ErrorTelegram("Falta el token del bot.")
        self._token = token
        self._cliente = cliente or httpx.Client(timeout=TIEMPO_LIMITE)
        self._esperar = esperar
        self._reintentos = reintentos
        silenciar_httpx()

    def _url(self, metodo: str) -> str:
        return f"{API}/bot{self._token}/{metodo}"

    def _una_vez(self, metodo: str, *, data: dict, files: dict | None) -> tuple[httpx.Response | None, str]:
        try:
            return self._cliente.post(self._url(metodo), data=data, files=files), ""
        except httpx.TransportError as error:
            # Solo el tipo: el texto de httpx puede traer la URL (y en ella el token).
            return None, type(error).__name__

    def _llamar(self, metodo: str, *, data: dict, files: dict | None = None) -> Resultado:
        intento = 0
        while True:
            intento += 1
            respuesta, error_red = self._una_vez(metodo, data=data, files=files)
            if respuesta is None:
                motivo, codigo, espera = f"error de red ({error_red})", None, ESPERA_BASE_S * 2 ** (intento - 1)
            else:
                cuerpo = _json(respuesta)
                codigo = respuesta.status_code
                if codigo == 200 and cuerpo.get("ok") is True:
                    return Resultado(True, intento, cuerpo)
                if codigo == 429:
                    espera = _retry_after(cuerpo)
                    if espera is None:
                        espera = ESPERA_BASE_S * 2 ** (intento - 1)
                    if espera > ESPERA_MAXIMA_S:
                        raise ErrorTelegram(
                            f"Telegram pidió esperar {espera} s antes de reintentar {metodo}; es demasiado.",
                            codigo=429)
                    motivo = "429 (demasiadas solicitudes)"
                elif codigo >= 500 or codigo == 200:  # 200 sin «ok: true»: respuesta rara, se reintenta
                    motivo, espera = f"{codigo} (respuesta no válida de Telegram)", ESPERA_BASE_S * 2 ** (intento - 1)
                else:
                    raise ErrorTelegram(_motivo_4xx(metodo, codigo), codigo=codigo)
            if intento > self._reintentos:
                raise ErrorTelegram(
                    f"{metodo} falló {intento} veces; la última por {motivo}.",
                    codigo=codigo, reintentable=True)
            self._esperar(espera)

    def enviar_documento(self, chat_id: str, nombre: str, contenido: bytes, leyenda: str = "") -> Resultado:
        data = {"chat_id": chat_id}
        if leyenda:
            data["caption"] = rectas(leyenda)[:LARGO_LEYENDA]
        archivos = {"document": (nombre, contenido, "application/pdf")}
        return self._llamar("sendDocument", data=data, files=archivos)

    def enviar_mensaje(self, chat_id: str, texto: str) -> Resultado:
        return self._llamar("sendMessage", data={"chat_id": chat_id, "text": rectas(texto)[:LARGO_MENSAJE]})

    def cerrar(self) -> None:
        self._cliente.close()


def _json(respuesta: httpx.Response) -> dict:
    try:
        cuerpo = respuesta.json()
    except ValueError:
        return {}
    return cuerpo if isinstance(cuerpo, dict) else {}


def _retry_after(cuerpo: dict) -> int | None:
    parametros = cuerpo.get("parameters")
    if isinstance(parametros, dict):
        valor = parametros.get("retry_after")
        if isinstance(valor, int) and not isinstance(valor, bool) and valor >= 0:
            return valor
    return None


def _motivo_4xx(metodo: str, codigo: int) -> str:
    if codigo == 403:
        return f"{metodo}: 403, el chat bloqueó al bot o nunca le escribió /start."
    if codigo == 401:
        return f"{metodo}: 401, el token del bot no es válido."
    if codigo == 400:
        return f"{metodo}: 400, Telegram rechazó la solicitud (¿chat que no existe?)."
    return f"{metodo}: {codigo}, Telegram rechazó la solicitud."


NADA_ENVIADO = "Nadie recibió el PDF de este intento."


def aviso_de_falla(etapa: str, tipo: str, fecha: str, causa: str, envio: str = NADA_ENVIADO) -> str:
    """Texto para Julio: qué falló y de qué reporte, sin cifras ni datos de conexión."""
    return (
        f"No se pudo completar el reporte {tipo} del {fecha}.\n"
        f"Etapa: {etapa}.\n"
        f"Causa: {causa}.\n"
        f"{envio} Revise el registro del flujo."
    )
