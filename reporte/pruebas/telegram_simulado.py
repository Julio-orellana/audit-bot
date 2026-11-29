"""Telegram simulado con `httpx.MockTransport`: nunca se habla con la API real."""

from __future__ import annotations

import httpx


class Simulado:
    """Telegram simulado: responde con la lista `respuestas` en orden y anota cada llamada."""

    def __init__(self, *respuestas):
        self.respuestas = list(respuestas)
        self.llamadas: list[httpx.Request] = []

    def __call__(self, solicitud: httpx.Request) -> httpx.Response:
        self.llamadas.append(solicitud)
        r = self.respuestas.pop(0) if self.respuestas else (200, {"ok": True, "result": {}})
        if isinstance(r, Exception):
            raise r
        codigo, cuerpo = r
        return httpx.Response(codigo, json=cuerpo)

    def cliente(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))


OK = (200, {"ok": True, "result": {"message_id": 1}})
