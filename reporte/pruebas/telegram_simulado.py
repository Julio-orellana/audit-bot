"""Telegram simulado con `httpx.MockTransport`: nunca se habla con la API real."""

from __future__ import annotations

import json

import httpx

RUTA_RECLAMO = "/interno/reclamar-pdf"


class Simulado:
    """Telegram simulado: responde con la lista `respuestas` en orden y anota cada llamada.

    También hace de bot para el reclamo de un PDF a pedido (auditoría A5-13), aparte de
    `llamadas`: anota quién reclamó cada `pedido_id` y solo a ese le dice que sí.
    """

    def __init__(self, *respuestas):
        self.respuestas = list(respuestas)
        self.llamadas: list[httpx.Request] = []
        self.reclamos: list[httpx.Request] = []
        self.reclamados: dict[str, str] = {}

    def __call__(self, solicitud: httpx.Request) -> httpx.Response:
        if solicitud.url.path == RUTA_RECLAMO:
            self.reclamos.append(solicitud)
            cuerpo = json.loads(solicitud.content)
            quien = self.reclamados.setdefault(cuerpo["pedido_id"], cuerpo["reclamante"])
            return httpx.Response(200, json={"reclamado": quien == cuerpo["reclamante"]})
        self.llamadas.append(solicitud)
        r = self.respuestas.pop(0) if self.respuestas else (200, {"ok": True, "result": {}})
        if isinstance(r, Exception):
            raise r
        codigo, cuerpo = r
        return httpx.Response(codigo, json=cuerpo)

    def cliente(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))


OK = (200, {"ok": True, "result": {"message_id": 1}})
