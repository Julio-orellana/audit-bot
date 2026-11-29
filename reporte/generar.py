"""Punto de entrada del reporte: lee la base, arma el PDF y lo envía por Telegram.

    python -m reporte.generar [--fecha AAAA-MM-DD] [--tipo auto|diario|semanal|mensual]
                              [--destino julio|duenos] [--forzar] [--solo-pdf [RUTA]]

* `--fecha`: el día del reporte. Por defecto, «ayer» en America/Guatemala
  según la hora de ejecución (`reporte/fechas.py`, spec R2).
* `--tipo`: por ahora solo existe el **diario**. `semanal` y `mensual`
  terminan con «todavía no disponible» (código 2). `auto` (por defecto)
  decide qué toca según el día (CA-7) y, mientras tanto, envía solo el diario
  y deja dicho en el registro qué resumen faltó.
* `--destino`: `julio` (por defecto) envía solo a `TELEGRAM_CHAT_ID_ADMIN`;
  `duenos`, a cada chat de `TELEGRAM_CHAT_IDS`.
* `--forzar`: vuelve a enviar aunque ya conste como enviado (R4).
* `--solo-pdf`: guarda el PDF y no envía nada (no necesita Telegram).

R1: **este script no calcula ninguna cifra de negocio.** Todas salen de
`db/consultas/*.sql`; `textos.py` solo les da formato.

R5: el PDF se arma completo antes de enviarlo; si algo falla, Julio recibe
un aviso de texto sin cifras ni datos de conexión y el proceso termina con
error (código 1).

R6 y R7 (repositorio público): el registro solo dice pasos, la fecha, el
tipo y si salió bien. Nunca el token, la URL de la base, los chats, cifras,
nombres de productos o de personas, ni texto del PDF.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from collections.abc import Callable, Mapping
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import TextIO

import httpx
import psycopg

from reporte import datos as modulo_datos
from reporte import pdf, textos
from reporte.consultas import ventana_registros_tardios
from reporte.fechas import GUATEMALA, resolver_periodo
from reporte.telegram import ErrorTelegram, Telegram, aviso_de_falla, silenciar_httpx

TOKEN_ENV = "TELEGRAM_BOT_TOKEN"
CHATS_ENV = "TELEGRAM_CHAT_IDS"
ADMIN_ENV = "TELEGRAM_CHAT_ID_ADMIN"

ENVIADOS = Path(__file__).resolve().parent / "enviados"
NO_DISPONIBLE = {"semanal": "El resumen semanal", "mensual": "El resumen mensual"}

SALIO_BIEN, FALLO, USO = 0, 1, 2


# ------------------------------------------------------------------ qué reportes tocan


def fecha_de_ayer(ahora: datetime | None = None) -> date:
    """«Ayer» en Guatemala, con la misma regla que el bot (`fechas.resolver_periodo`)."""
    periodo = resolver_periodo({"tipo": "ayer"}, ahora or datetime.now(GUATEMALA))
    return date.fromisoformat(periodo["desde"])


def tipos_del_dia(dia: date) -> list[str]:
    """Qué reportes salen la mañana siguiente a `dia` (spec §1, CA-7).

    Se envían el día después: el lunes llega el diario del domingo y el
    semanal; el día 1, el diario del último día del mes y el mensual.
    """
    envio = dia + timedelta(days=1)
    tipos = ["diario"]
    if envio.weekday() == 0:
        tipos.append("semanal")
    if envio.day == 1:
        tipos.append("mensual")
    return tipos


# ------------------------------------------------------------------ datos y PDF


def leer_diario(datos: modulo_datos.Datos, dia: date) -> dict:
    """Las consultas del diario (plan §2), todas en la misma transacción."""
    semana_antes = dia - timedelta(days=7)
    return {
        "comparado": datos.una("resumen_comparado", desde=dia, hasta=dia,
                               desde_ant=semana_antes, hasta_ant=semana_antes),
        "mas_vendido": datos.consulta("ventas_por_producto", desde=dia, hasta=dia, orden="mas",
                                      limite=pdf.MAX_MAS_VENDIDO),
        "perdidas": datos.consulta("perdidas", desde=dia, hasta=dia),
        "confirmadas": datos.consulta("confirmadas_despues", desde_evento=dia, hasta_evento=dia),  # D3 = A
        "revisar": datos.consulta("para_revisar", desde=dia, hasta=dia),
        "tardios": datos.consulta("registros_tardios", **ventana_registros_tardios(dia)),
        "corte": datos.una("corte"),
    }


def armar_pdf(leido: Mapping, dia: date, *, muestra: bool = False) -> tuple[textos.ContenidoDiario, bytes]:
    contenido = textos.armar_diario(leido, dia, muestra=muestra)
    return contenido, pdf.dibujar(contenido)


# ------------------------------------------------------------------ registro sin secretos


class Registro:
    """Escribe en stderr y tapa cualquier secreto conocido, por si acaso (R6)."""

    def __init__(self, salida: TextIO, secretos: list[str]):
        self._salida = salida
        self._secretos = sorted({s for s in secretos if s and len(s) >= 4}, key=len, reverse=True)

    def __call__(self, mensaje: str) -> None:
        for secreto in self._secretos:
            mensaje = mensaje.replace(secreto, "***")
        print(f"[reporte] {mensaje}", file=self._salida, flush=True)


def causa_segura(error: BaseException) -> str:
    """Qué falló, en palabras que se pueden mostrar: sin datos de conexión ni del negocio."""
    if isinstance(error, modulo_datos.ErrorConfiguracion):
        return str(error)
    if isinstance(error, modulo_datos.ErrorConexion):
        return "no se pudo conectar a la base (la base está caída o no responde)"
    if isinstance(error, modulo_datos.ErrorVerificacion):
        texto = str(error)
        if "rol" in texto:
            return "la conexión no es del rol lector de reportes"
        if "solo lectura" in texto:
            return "la transacción no es de solo lectura"
        return "la versión del contrato de reportes en la base no es la que espera este código"
    if isinstance(error, (ErrorTelegram, pdf.ErrorPagina)):
        return str(error)
    if isinstance(error, psycopg.Error):
        return f"la base dio un error al leer ({type(error).__name__})"
    if isinstance(error, modulo_datos.ErrorDatos):
        return f"no se pudo leer la base ({type(error).__name__})"
    return f"error inesperado ({type(error).__name__})"


# ------------------------------------------------------------------ marca de «ya enviado» (R4)


def marca(carpeta: Path, tipo: str, dia: date, destino: str) -> Path:
    return carpeta / f"enviado-{tipo}-{dia.isoformat()}-{destino}.txt"


def escribir_marca(ruta: Path, tipo: str, dia: date, destino: str, ahora: datetime) -> None:
    """Solo fecha, tipo, destino y hora (plan §6, R7): nada del contenido."""
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_text(
        f"tipo={tipo}\nfecha={dia.isoformat()}\ndestino={destino}\n"
        f"enviado_en={ahora.astimezone(GUATEMALA).isoformat(timespec='seconds')}\n",
        encoding="utf-8",
    )


# ------------------------------------------------------------------ línea de comandos


def _fecha(valor: str) -> date:
    try:
        return date.fromisoformat(valor)
    except ValueError:
        raise argparse.ArgumentTypeError(f"fecha no válida: {valor!r} (use AAAA-MM-DD)") from None


def _argumentos(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="python -m reporte.generar", description="Reporte diario en PDF por Telegram.")
    p.add_argument("--fecha", type=_fecha, help="día del reporte, AAAA-MM-DD (por defecto, ayer en Guatemala)")
    p.add_argument("--tipo", choices=("auto", "diario", "semanal", "mensual"), default="auto")
    p.add_argument("--destino", choices=("julio", "duenos"), default="julio")
    p.add_argument("--forzar", action="store_true", help="enviar aunque ya conste como enviado")
    p.add_argument("--solo-pdf", nargs="?", const="", default=None, metavar="RUTA",
                   help="guardar el PDF y no enviar (por defecto, reporte-AAAA-MM-DD.pdf aquí)")
    p.add_argument("--enviados", type=Path, default=ENVIADOS, help=argparse.SUPPRESS)
    return p.parse_args(argv)


def _chats(valor: str | None) -> list[str]:
    return [c.strip() for c in (valor or "").split(",") if c.strip()]


def main(
    argv: list[str] | None = None,
    *,
    entorno: Mapping[str, str] | None = None,
    ahora: datetime | None = None,
    abrir: Callable[..., modulo_datos.Datos] = modulo_datos.abrir,
    cliente_http: httpx.Client | None = None,
    esperar: Callable[[float], object] = time.sleep,
    salida: TextIO | None = None,
) -> int:
    entorno = os.environ if entorno is None else entorno
    ahora = ahora or datetime.now(GUATEMALA)
    args = _argumentos(argv)
    silenciar_httpx()

    token = entorno.get(TOKEN_ENV, "")
    admin = entorno.get(ADMIN_ENV, "").strip()
    chats = _chats(entorno.get(CHATS_ENV))
    url = entorno.get(modulo_datos.URL_ENV, "")
    rol = entorno.get(modulo_datos.ROL_ENV, "")
    registro = Registro(salida or sys.stderr, [token, url, admin, *chats])

    if args.tipo in NO_DISPONIBLE:
        registro(f"{NO_DISPONIBLE[args.tipo]} todavía no está disponible. Por ahora solo existe el diario.")
        return USO

    dia = args.fecha or fecha_de_ayer(ahora)
    tipo = "diario"
    if args.tipo == "auto":
        for otro in tipos_del_dia(dia)[1:]:
            registro(f"{NO_DISPONIBLE[otro]} todavía no está disponible: hoy se envía solo el diario.")
    registro(f"Reporte {tipo} del {dia.isoformat()} (destino: {args.destino}).")

    telegram = None
    destinos: list[str] = []
    if args.solo_pdf is None:
        faltan = [n for n, v in ((TOKEN_ENV, token), (ADMIN_ENV, admin)) if not v]
        if args.destino == "duenos" and not chats:
            faltan.append(CHATS_ENV)
        if faltan:
            registro(f"Falta la configuración de Telegram: {', '.join(faltan)}. No se generó nada.")
            return FALLO
        destinos = [admin] if args.destino == "julio" else chats
        ruta_marca = marca(args.enviados, tipo, dia, args.destino)
        if ruta_marca.exists() and not args.forzar:
            registro("Ya se había enviado este reporte; no se vuelve a enviar (use --forzar).")
            return SALIO_BIEN
        telegram = Telegram(token, cliente=cliente_http, esperar=esperar)

    def fallar(etapa: str, error: BaseException, nota: str = "") -> int:
        causa = causa_segura(error)
        registro(f"Falló: {etapa}: {causa}.")
        if telegram is not None:
            texto = aviso_de_falla(etapa, tipo, dia.isoformat(), causa, *([nota] if nota else []))
            try:
                telegram.enviar_mensaje(admin, texto)
                registro("Se avisó a Julio.")
            except ErrorTelegram as error_aviso:
                registro(f"Tampoco se pudo avisar a Julio: {error_aviso}")
        return FALLO

    etapa = "leer la base"
    try:
        registro("Paso 1 de 3: leer la base.")
        with abrir(url or None, rol or None, esperar=esperar) as abiertos:
            leido = leer_diario(abiertos, dia)
        etapa = "armar el PDF"
        registro("Paso 2 de 3: armar el PDF.")
        contenido, documento = armar_pdf(leido, dia)
    except Exception as error:  # noqa: BLE001 — cualquier falla avisa a Julio
        return fallar(etapa, error)

    if args.solo_pdf is not None:
        ruta = Path(args.solo_pdf or textos.nombre_archivo(dia))
        ruta.write_bytes(documento)
        registro("Paso 3 de 3: PDF guardado; no se envió nada (--solo-pdf).")
        return SALIO_BIEN

    registro(f"Paso 3 de 3: enviar a {len(destinos)} {textos.plural(len(destinos), 'chat', 'chats')}.")
    enviados = 0
    for numero, chat in enumerate(destinos, 1):
        try:
            telegram.enviar_documento(chat, textos.nombre_archivo(dia), documento, contenido.leyenda)
            enviados += 1
            registro(f"Chat {numero} de {len(destinos)}: enviado.")
        except ErrorTelegram as error:
            registro(f"Chat {numero} de {len(destinos)}: no se pudo enviar.")
            ultimo = error
    if enviados < len(destinos):
        nota = f"Se envió a {enviados} de {len(destinos)} chats."
        return fallar("enviar por Telegram", ultimo, nota)

    escribir_marca(marca(args.enviados, tipo, dia, args.destino), tipo, dia, args.destino, ahora)
    registro("Listo: enviado a todos los chats.")
    return SALIO_BIEN


if __name__ == "__main__":
    sys.exit(main())
