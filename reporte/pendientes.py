"""Envía, del más viejo al más nuevo, los reportes que `idempotencia.py` dejó pendientes.

    python -m reporte.pendientes

Lee de variables de entorno (nunca interpoladas en el shell): `ENVIOS`, el
JSON de la salida `envios` de `idempotencia.py` (una entrada por día, con
`fecha`, `tipos` y `retraso`), `DESTINO` y `FORZAR` (`true`/`false`). Por
cada día llama a `generar.main` con `--fecha`, `--tipo` (la lista de tipos
que faltan), `--destino`, `--forzar` si se pidió y `--con-retraso` si el día
sale tarde. Las variables de Telegram y de la base las lee `generar.py`.

Si un día falla, los siguientes se envían igual (cada uno deja su marca) y
el proceso termina con error al final, para que la ejecución quede en rojo.
El registro solo dice la fecha y si salió bien (R7).
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Callable, Mapping
from datetime import date
from typing import TextIO

from reporte import generar
from reporte.periodos import TIPOS

SALIO_BIEN, FALLO, USO = 0, 1, 2


class ErrorEnvios(ValueError):
    """`ENVIOS` no tiene la forma que deja `idempotencia.py`."""


def leer_envios(texto: str) -> list[tuple[date, list[str], bool]]:
    """`[(fecha, tipos, retraso), …]` en el orden recibido; valida todo antes de enviar nada."""
    try:
        datos = json.loads(texto)
    except json.JSONDecodeError:
        raise ErrorEnvios("ENVIOS no es JSON") from None
    if not isinstance(datos, list):
        raise ErrorEnvios("ENVIOS debe ser una lista")
    envios = []
    for entrada in datos:
        if not isinstance(entrada, dict):
            raise ErrorEnvios("cada envío debe ser un objeto")
        try:
            dia = date.fromisoformat(entrada.get("fecha", ""))
        except (TypeError, ValueError):
            raise ErrorEnvios("fecha no válida en ENVIOS") from None
        tipos = entrada.get("tipos")
        if not isinstance(tipos, list) or not tipos or not all(t in TIPOS for t in tipos):
            raise ErrorEnvios("tipos no válidos en ENVIOS")
        retraso = entrada.get("retraso", False)
        if not isinstance(retraso, bool):
            raise ErrorEnvios("retraso debe ser true o false")
        envios.append((dia, tipos, retraso))
    fechas = [dia for dia, _, _ in envios]
    if fechas != sorted(set(fechas)):
        raise ErrorEnvios("los días deben ir del más viejo al más nuevo, sin repetirse")
    return envios


def main(
    *,
    entorno: Mapping[str, str] | None = None,
    enviar: Callable[[list[str]], int] = generar.main,
    salida: TextIO | None = None,
) -> int:
    entorno = os.environ if entorno is None else entorno
    salida = salida or sys.stderr

    def registro(mensaje: str) -> None:
        print(f"[pendientes] {mensaje}", file=salida, flush=True)

    destino = entorno.get("DESTINO", "").strip()
    forzar = entorno.get("FORZAR", "false").strip() == "true"
    try:
        envios = leer_envios(entorno.get("ENVIOS", ""))
    except ErrorEnvios as error:
        registro(f"{error}. No se envió nada.")
        return USO
    if destino not in ("julio", "duenos"):
        registro("DESTINO debe ser julio o duenos. No se envió nada.")
        return USO

    fallas = 0
    for numero, (dia, tipos, retraso) in enumerate(envios, 1):
        argumentos = ["--fecha", dia.isoformat(), "--tipo", ",".join(tipos), "--destino", destino]
        if forzar:
            argumentos.append("--forzar")
        if retraso:
            argumentos.append("--con-retraso")
        registro(f"Día {numero} de {len(envios)}: {dia.isoformat()}{' (con retraso)' if retraso else ''}.")
        codigo = enviar(argumentos)
        if codigo != SALIO_BIEN:
            fallas += 1
            registro(f"El del {dia.isoformat()} no salió completo; se sigue con el siguiente.")
    if fallas:
        registro(f"{fallas} de {len(envios)} {'día' if len(envios) == 1 else 'días'} con fallas.")
        return FALLO
    return SALIO_BIEN


if __name__ == "__main__":
    sys.exit(main())
