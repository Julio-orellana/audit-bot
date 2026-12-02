"""Idempotencia del flujo de GitHub Actions (002 R4, plan §6, CA-9).

El flujo no tiene base de datos propia. Cuando un reporte sale bien, sube
un artefacto `enviado-<tipo>-<clave>` (retención 7 días) que solo contiene
la marca de texto de `generar.escribir_marca`: tipo, fecha, destino y hora
(spec R7: el repositorio es público y cualquiera descarga los artefactos).
La clave es la del período: la fecha del diario, la del lunes del semanal
o `AAAA-MM` del mensual (`reporte/periodos.py`).

Antes de generar, este módulo ve qué días y qué tipos tocan y busca el
artefacto de cada uno con la API de GitHub. Solo se generan los que faltan;
si están todos y no se pidió forzar, el flujo termina en verde sin enviar
nada.

**Sin huecos (2/12/2026).** Cada ejecución calcula «ayer» con la hora en que
arranca: si GitHub la atrasa un día entero, ese día se saltaba. Por eso, sin
fecha y con tipo `auto` (los horarios, el disparo del Worker y la ejecución
manual con la fecha vacía), se revisan los días de ayer − 2 a ayer en hora
de Guatemala, y se envía cada uno al que le falte su marca, del más viejo al
más nuevo, con su semanal o mensual si le toca (`periodos.tipos_del_dia`). Un
reporte que sale tarde (de antes de ayer, o el de ayer desde el mediodía) va
con la nota «enviado con retraso» en el mensaje de Telegram; el PDF no
cambia. Con fecha, con un tipo que no es `auto` o con `forzar`, se revisa un
solo día, como antes, y sin la nota.

    python -m reporte.idempotencia

Lee las entradas del flujo de variables de entorno, nunca interpoladas en el
shell: `ENTRADA_FECHA` (AAAA-MM-DD o vacía = de ayer − 2 a ayer en Guatemala),
`ENTRADA_TIPO`, `ENTRADA_DESTINO` y `ENTRADA_FORZAR` (`true`/`false`). De
GitHub usa `GITHUB_TOKEN`, `GITHUB_REPOSITORY` y `GITHUB_API_URL`. Escribe
en `GITHUB_OUTPUT`: `destino`, `forzar`, `enviar` (`true`/`false`),
`envios` (JSON en una línea: una entrada por día, del más viejo al más
nuevo, con `fecha`, `tipos` y `retraso`; lo lee `reporte/pendientes.py`) y,
por cada reporte que hay que enviar, `artefacto_<n>` y `marca_<n>`, con `n`
de 1 a `MARCAS` (el flujo tiene un paso «Guardar la marca» por cada `n`).

El registro solo dice la fecha, el tipo, el destino y el nombre del
artefacto (R7). Si la API de GitHub falla, termina con error **sin enviar**:
el siguiente disparo (el horario de respaldo o el del día siguiente, que
también revisa los días anteriores) lo vuelve a intentar.
"""

from __future__ import annotations

import json
import os
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import TextIO

import httpx

from reporte.fechas import DIA, GUATEMALA, resolver_periodo
from reporte.periodos import TIPOS as TIPOS_REPORTE
from reporte.periodos import periodo, tipos_del_dia

TIPOS = ("auto", "diario", "semanal", "mensual")
DESTINOS = ("julio", "duenos")
ENVIADOS = Path("reporte") / "enviados"  # donde `generar.py` deja la marca, relativo a la raíz del repo
INTENTOS = 3
DIAS_HACIA_ATRAS = 2  # sin fecha se revisan ayer − 2, ayer − 1 y ayer
HORA_CON_RETRASO = 12  # el reporte de ayer que sale desde el mediodía ya va con retraso
# Lo más que se puede enviar en una ejecución: 3 diarios, a lo sumo un domingo (semanal) y
# a lo sumo un fin de mes (mensual) entre tres días seguidos. Con fecha, 3 tipos como mucho.
MARCAS = 5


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


def ayer(ahora: datetime) -> date:
    return resolver_fecha("", ahora)


def ponerse_al_dia(fecha: str, tipo: str, forzar: bool) -> bool:
    """Sin fecha, con `auto` y sin forzar se revisan varios días; si no, uno solo, como antes."""
    return not fecha.strip() and tipo == "auto" and not forzar


def dias_a_revisar(fecha: str, tipo: str, forzar: bool, ahora: datetime) -> list[date]:
    """Del más viejo al más nuevo: de ayer − 2 a ayer, o solo el día pedido (o ayer)."""
    if not ponerse_al_dia(fecha, tipo, forzar):
        return [resolver_fecha(fecha, ahora)]
    ultimo = ayer(ahora)
    return [ultimo - n * DIA for n in range(DIAS_HACIA_ATRAS, -1, -1)]


def con_retraso(dia: date, ahora: datetime) -> bool:
    """El reporte de `dia` debía salir la mañana siguiente: ¿sale después?"""
    ultimo = ayer(ahora)
    return dia < ultimo or (dia == ultimo and ahora.astimezone(GUATEMALA).hour >= HORA_CON_RETRASO)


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


@dataclass(frozen=True)
class Reporte:
    dia: date
    tipo: str
    artefacto: str
    marca: Path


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
        fecha = entorno.get("ENTRADA_FECHA", "")
        tipo = entorno.get("ENTRADA_TIPO", "auto").strip() or "auto"
        destino = entorno.get("ENTRADA_DESTINO", "").strip()
        forzar = _si_no(entorno.get("ENTRADA_FORZAR", ""))
        varios = ponerse_al_dia(fecha, tipo, forzar)
        dias = dias_a_revisar(fecha, tipo, forzar, ahora)
        reportes = [
            Reporte(dia, t, nombre_artefacto(t, dia, destino), ruta_marca(t, dia, destino))
            for dia in dias for t in tipos_que_tocan(tipo, dia)
        ]
        repositorio = entorno.get("GITHUB_REPOSITORY", "")
        if not repositorio:
            raise ErrorEntrada("falta GITHUB_REPOSITORY")
        cliente = cliente or cliente_github(entorno)
        existen = [ya_enviado(cliente, repositorio, r.artefacto, esperar=esperar) for r in reportes]
    except (ErrorEntrada, ErrorGitHub) as error:
        registro(f"Falló: {error}. No se envió nada.")
        return 1

    if varios:
        registro(f"Sin fecha: se revisan los días del {dias[0].isoformat()} al {dias[-1].isoformat()} "
                 f"(destino: {destino}).")
    pendientes: list[Reporte] = []
    for r, existe in zip(reportes, existen):
        registro(f"Reporte {r.tipo} del {r.dia.isoformat()} (destino: {destino}); artefacto {r.artefacto}.")
        if existe and not forzar:
            registro(f"El {r.tipo} ya se había enviado: no se vuelve a enviar (pida forzar para repetirlo).")
        else:
            if existe:
                registro(f"El {r.tipo} ya se había enviado, pero se pidió forzar: se vuelve a enviar.")
            else:
                registro(f"El {r.tipo} todavía no se ha enviado: se genera y se envía.")
            pendientes.append(r)
    if len(pendientes) > MARCAS:  # no pasa: lo más son 5 (ver MARCAS)
        registro(f"Falló: hay {len(pendientes)} reportes pendientes y el flujo guarda {MARCAS} marcas. "
                 "No se envió nada.")
        return 1

    envios = []
    for dia in dias:
        tipos = [r.tipo for r in pendientes if r.dia == dia]
        if tipos:
            retraso = varios and con_retraso(dia, ahora)
            if retraso:
                registro(f"El del {dia.isoformat()} sale con retraso: el mensaje lo dice.")
            envios.append({"fecha": dia.isoformat(), "tipos": tipos, "retraso": retraso})

    valores = {
        "destino": destino,
        "forzar": "true" if forzar else "false",
        "enviar": "true" if envios else "false",
        "envios": json.dumps(envios, separators=(",", ":")),
    }
    for numero, r in enumerate(pendientes, 1):
        valores[f"artefacto_{numero}"] = r.artefacto
        valores[f"marca_{numero}"] = r.marca.as_posix()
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
