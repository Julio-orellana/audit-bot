"""Idempotencia del flujo de GitHub Actions (002 R4, plan §6, CA-9).

El flujo no tiene base de datos propia. Cuando un reporte sale bien, sube
un artefacto `enviado-<tipo>-<clave>` (retención 7 días) que solo contiene
la marca de texto de `generar.escribir_marca`: tipo, fecha, destino y hora
(spec R7: el repositorio es público y cualquiera descarga los artefactos).
La clave es la del período: la fecha del diario, la del lunes del semanal
o `AAAA-MM` del mensual (`reporte/periodos.py`).

Antes de generar, este módulo ve qué tipos tocan (con `auto`: el lunes,
diario y semanal; el día 1, diario y mensual) y busca el artefacto de cada
uno con la API de GitHub. Solo se generan los que faltan; si están todos y
no se pidió forzar, el flujo termina en verde sin enviar nada.

    python -m reporte.idempotencia

Lee las entradas del flujo de variables de entorno, nunca interpoladas en el
shell: `ENTRADA_FECHA` (AAAA-MM-DD o vacía = ayer en Guatemala),
`ENTRADA_TIPO`, `ENTRADA_DESTINO` y `ENTRADA_FORZAR` (`true`/`false`). De
GitHub usa `GITHUB_TOKEN`, `GITHUB_REPOSITORY` y `GITHUB_API_URL`. Escribe
en `GITHUB_OUTPUT`: `fecha`, `destino`, `forzar`, `tipos` (los que hay
que enviar, separados por comas), `enviar` (`true`/`false`) y, por cada
tipo que hay que enviar, `artefacto_<tipo>` y `marca_<tipo>`.

El registro solo dice la fecha, el tipo, el destino y el nombre del
artefacto (R7). Si la API de GitHub falla, termina con error **sin enviar**:
el segundo horario (7:27) lo vuelve a intentar.
"""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Callable, Mapping
from datetime import date, datetime
from pathlib import Path
from typing import TextIO

import httpx

from reporte.fechas import GUATEMALA, resolver_periodo
from reporte.periodos import TIPOS as TIPOS_REPORTE
from reporte.periodos import periodo, tipos_del_dia

TIPOS = ("auto", "diario", "semanal", "mensual")
DESTINOS = ("julio", "duenos")
ENVIADOS = Path("reporte") / "enviados"  # donde `generar.py` deja la marca, relativo a la raíz del repo
INTENTOS = 3


class ErrorEntrada(ValueError):
    """Una entrada del flujo no es válida."""


class ErrorGitHub(RuntimeError):
    """La API de GitHub no respondió como se esperaba."""


# ------------------------------------------------------------------ entradas


def resolver_fecha(valor: str, ahora: datetime) -> date:
    """La fecha pedida o, si viene vacía, «ayer» en Guatemala (spec R2)."""
    valor = valor.strip()
    if not valor:
        return date.fromisoformat(resolver_periodo({"tipo": "ayer"}, ahora)["desde"])
    try:
        return date.fromisoformat(valor)
    except ValueError:
        raise ErrorEntrada("la fecha no es válida (use AAAA-MM-DD)") from None


def tipos_que_tocan(tipo: str, dia: date) -> list[str]:
    """Los tipos de reporte de esta ejecución: con `auto`, según el día (CA-7)."""
    if tipo not in TIPOS:
        raise ErrorEntrada(f"tipo no válido (use {', '.join(TIPOS)})")
    return tipos_del_dia(dia) if tipo == "auto" else [tipo]


def _clave(tipo: str, dia: date | str) -> str:
    if tipo not in TIPOS_REPORTE:
        raise ErrorEntrada(f"tipo no válido (use {', '.join(TIPOS_REPORTE)})")
    return dia if isinstance(dia, str) else periodo(tipo, dia).clave


def nombre_artefacto(tipo: str, dia: date | str, destino: str) -> str:
    """`enviado-<tipo>-<clave>` para los dueños; con `-julio` al final para las pruebas de Julio.

    Separados para que una prueba manual con `destino=julio` no impida el
    envío automático a los dueños del mismo día, ni al revés.
    """
    if destino not in DESTINOS:
        raise ErrorEntrada(f"destino no válido (use {', '.join(DESTINOS)})")
    nombre = f"enviado-{tipo}-{_clave(tipo, dia)}"
    return nombre if destino == "duenos" else f"{nombre}-{destino}"


def ruta_marca(tipo: str, dia: date | str, destino: str) -> Path:
    """La misma ruta que `generar.marca` usa en el runner."""
    return ENVIADOS / f"enviado-{tipo}-{_clave(tipo, dia)}-{destino}.txt"


def _si_no(valor: str) -> bool:
    valor = valor.strip().lower()
    if valor in ("true", "si", "sí", "1"):
        return True
    if valor in ("", "false", "no", "0"):
        return False
    raise ErrorEntrada("forzar debe ser true o false")


# ------------------------------------------------------------------ API de GitHub


def ya_enviado(
    cliente: httpx.Client,
    repositorio: str,
    nombre: str,
    *,
    esperar: Callable[[float], object] = time.sleep,
) -> bool:
    """¿Hay un artefacto vigente (no vencido) con ese nombre en el repositorio?"""
    ruta = f"/repos/{repositorio}/actions/artifacts"
    ultimo = "sin respuesta"
    for intento in range(1, INTENTOS + 1):
        try:
            respuesta = cliente.get(ruta, params={"name": nombre, "per_page": 100})
        except httpx.HTTPError as error:
            ultimo = f"error de red ({type(error).__name__})"
        else:
            if respuesta.status_code == 200:
                artefactos = respuesta.json().get("artifacts", [])
                return any(a.get("name") == nombre and not a.get("expired", False) for a in artefactos)
            ultimo = f"HTTP {respuesta.status_code}"
            if respuesta.status_code < 500 and respuesta.status_code != 429:
                break  # 401, 403, 404: reintentar no lo arregla
        if intento < INTENTOS:
            esperar(2 * intento)
    raise ErrorGitHub(f"no se pudo consultar los artefactos de GitHub: {ultimo}")


def cliente_github(entorno: Mapping[str, str]) -> httpx.Client:
    token = entorno.get("GITHUB_TOKEN", "")
    if not token:
        raise ErrorEntrada("falta GITHUB_TOKEN")
    return httpx.Client(
        base_url=entorno.get("GITHUB_API_URL", "https://api.github.com"),
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        timeout=20,
    )


# ------------------------------------------------------------------ punto de entrada


def main(
    *,
    entorno: Mapping[str, str] | None = None,
    ahora: datetime | None = None,
    cliente: httpx.Client | None = None,
    esperar: Callable[[float], object] = time.sleep,
    salida: TextIO | None = None,
) -> int:
    entorno = os.environ if entorno is None else entorno
    ahora = ahora or datetime.now(GUATEMALA)
    salida = salida or sys.stderr

    def registro(mensaje: str) -> None:
        print(f"[idempotencia] {mensaje}", file=salida, flush=True)

    try:
        dia = resolver_fecha(entorno.get("ENTRADA_FECHA", ""), ahora)
        tipos = tipos_que_tocan(entorno.get("ENTRADA_TIPO", "auto").strip() or "auto", dia)
        destino = entorno.get("ENTRADA_DESTINO", "").strip()
        nombres = {tipo: nombre_artefacto(tipo, dia, destino) for tipo in tipos}
        forzar = _si_no(entorno.get("ENTRADA_FORZAR", ""))
        repositorio = entorno.get("GITHUB_REPOSITORY", "")
        if not repositorio:
            raise ErrorEntrada("falta GITHUB_REPOSITORY")
        cliente = cliente or cliente_github(entorno)
        existen = {tipo: ya_enviado(cliente, repositorio, nombre, esperar=esperar) for tipo, nombre in nombres.items()}
    except (ErrorEntrada, ErrorGitHub) as error:
        registro(f"Falló: {error}. No se envió nada.")
        return 1

    pendientes = []
    for tipo, nombre in nombres.items():
        registro(f"Reporte {tipo} del {dia.isoformat()} (destino: {destino}); artefacto {nombre}.")
        if existen[tipo] and not forzar:
            registro(f"El {tipo} ya se había enviado: no se vuelve a enviar (pida forzar para repetirlo).")
        else:
            if existen[tipo]:
                registro(f"El {tipo} ya se había enviado, pero se pidió forzar: se vuelve a enviar.")
            else:
                registro(f"El {tipo} todavía no se ha enviado: se genera y se envía.")
            pendientes.append(tipo)

    valores = {
        "fecha": dia.isoformat(),
        "destino": destino,
        "forzar": "true" if forzar else "false",
        "tipos": ",".join(pendientes),
        "enviar": "true" if pendientes else "false",
    }
    for tipo in pendientes:
        valores[f"artefacto_{tipo}"] = nombres[tipo]
        valores[f"marca_{tipo}"] = ruta_marca(tipo, dia, destino).as_posix()
    destino_salida = entorno.get("GITHUB_OUTPUT")
    if destino_salida:
        with open(destino_salida, "a", encoding="utf-8") as f:
            f.writelines(f"{clave}={valor}\n" for clave, valor in valores.items())
    else:
        for clave, valor in valores.items():
            print(f"{clave}={valor}", file=salida)
    return 0


if __name__ == "__main__":
    sys.exit(main())
