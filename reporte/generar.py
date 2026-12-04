"""Punto de entrada del reporte: lee la base, arma los PDF y los envía por Telegram.

    python -m reporte.generar [--fecha AAAA-MM-DD] [--tipo auto|diario|semanal|mensual|LISTA]
                              [--destino julio|duenos] [--forzar] [--solo-pdf [RUTA]]

* `--fecha`: el último día que entra. Por defecto, «ayer» en America/Guatemala
  según la hora de ejecución (`reporte/fechas.py`, spec R2).
* `--tipo`: `auto` (por defecto) decide qué toca según el día (CA-7): el
  lunes, diario + semanal; el día 1, diario + mensual; un lunes 1, los tres.
  También acepta un tipo o una lista separada por comas (`diario,semanal`),
  que es lo que le pasa el flujo después de ver qué falta enviar. El
  semanal y el mensual cubren el último período **completo** hasta la fecha
  (`reporte/periodos.py`).
* `--destino`: `julio` (por defecto) envía solo a `TELEGRAM_CHAT_ID_ADMIN`;
  `duenos`, a cada chat de `TELEGRAM_CHAT_IDS`. `TELEGRAM_CHAT_IDS` es la
  única lista de chats que reciben datos del negocio (decisión de Julio,
  3/12/2026): con `julio`, el PDF sale solo si el chat de administrador
  está también en esa lista. Si no está, no se lee la base ni se envía
  nada, ese chat recibe un texto fijo que lo explica y el proceso termina
  con código 1.
* `--forzar`: vuelve a enviar aunque ya conste como enviado (R4).
* `--con-retraso`: el reporte sale más tarde de lo debido; el mensaje de
  Telegram empieza con «Reporte del lunes 30 de noviembre · enviado con
  retraso». El PDF es el mismo. Lo pasa `reporte/pendientes.py` cuando el
  flujo se pone al día con un día atrasado.
* `--solo-pdf`: guarda los PDF y no envía nada (no necesita Telegram). La
  ruta puede ser un archivo `.pdf` (con un solo tipo) o una carpeta.

Cada tipo tiene su propia marca de «ya enviado» (R4): si el diario salió y
el semanal falló, la siguiente ejecución envía solo el semanal.

R1: **este script no calcula ninguna cifra de negocio.** Todas salen de
`db/consultas/*.sql`; `textos.py` solo les da formato.

R5: cada PDF se arma completo antes de enviarlo; si algo falla, Julio recibe
un aviso de texto sin cifras ni datos de conexión y el proceso termina con
error (código 1). Un reporte que falla no impide enviar los otros.

R6 y R7 (repositorio público): el registro solo dice pasos, la fecha, el
tipo y si salió bien. Nunca el token, la URL de la base, los chats, cifras,
nombres de productos o de personas, ni texto del PDF. Las bibliotecas tampoco:
su registro queda en WARNING o más alto desde que arranca (decisión de la
auditoría A4a, igual que el PDF a pedido).

La detección de cambios del catálogo (004-a) es `reporte/catalogo.py` y corre
en un paso aparte del flujo, después de este. Usa de aquí el registro y las
causas seguras; **este módulo no la importa**, para que ninguna falla suya
llegue al envío del reporte.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime
from pathlib import Path
from typing import TextIO

import httpx
import psycopg

from reporte import datos as modulo_datos
from reporte import pdf, textos
from reporte.consultas import ventana_registros_tardios
from reporte.fechas import GUATEMALA, resolver_periodo
from reporte.periodos import TIPOS, Periodo, nombre_archivo, periodo
from reporte.periodos import tipos_del_dia as _tipos_del_dia
from reporte.telegram import ErrorTelegram, Telegram, aviso_de_falla

TOKEN_ENV = "TELEGRAM_BOT_TOKEN"
CHATS_ENV = "TELEGRAM_CHAT_IDS"
ADMIN_ENV = "TELEGRAM_CHAT_ID_ADMIN"

ENVIADOS = Path(__file__).resolve().parent / "enviados"

SALIO_BIEN, FALLO, USO = 0, 1, 2


# ------------------------------------------------------------------ qué reportes tocan


def fecha_de_ayer(ahora: datetime | None = None) -> date:
    """«Ayer» en Guatemala, con la misma regla que el bot (`fechas.resolver_periodo`)."""
    periodo_ayer = resolver_periodo({"tipo": "ayer"}, ahora or datetime.now(GUATEMALA))
    return date.fromisoformat(periodo_ayer["desde"])


def tipos_del_dia(dia: date) -> list[str]:
    """Qué reportes salen la mañana siguiente a `dia` (spec §1, CA-7)."""
    return _tipos_del_dia(dia)


def tipos_pedidos(valor: str, dia: date) -> list[str]:
    """`auto`, un tipo o una lista separada por comas, en el orden de envío (diario primero)."""
    if valor == "auto":
        return tipos_del_dia(dia)
    pedidos = {t.strip() for t in valor.split(",") if t.strip()}
    if not pedidos or pedidos - set(TIPOS):
        raise ValueError(f"tipo no válido: use auto, {', '.join(TIPOS)} o una lista separada por comas")
    return [t for t in TIPOS if t in pedidos]


# ------------------------------------------------------------------ datos y PDF


def leer(datos: modulo_datos.Datos, p: Periodo) -> dict:
    """Las consultas de un reporte (plan §2), todas en la misma transacción."""
    rango = {"desde": p.desde, "hasta": p.hasta}
    categorias = [c["categoria_id"] for c in datos.consulta("categorias")]
    return {
        "comparado": datos.una("resumen_comparado", **rango, desde_ant=p.desde_ant, hasta_ant=p.hasta_ant),
        "por_dia": datos.consulta("resumen_por_dia", desde=p.grafico_desde, hasta=p.grafico_hasta),
        "por_semana": datos.consulta("resumen_por_semana", **rango) if p.por_semana else [],
        "mas_vendido": datos.consulta("ventas_por_producto", **rango, orden="mas", limite=pdf.MAX_MAS_VENDIDO),
        "menos_vendido": datos.consulta("ventas_por_producto", **rango, orden="menos",
                                        limite=pdf.MAX_MENOS_VENDIDO),
        "categorias": (datos.consulta("ventas_por_categoria", **rango, categoria_ids=categorias, limite=None)
                       if categorias else []),
        "existencias": datos.consulta("existencias", producto_ids=None, categoria_ids=None, orden="menos",
                                      limite=pdf.MAX_SE_ACABA),
        "perdidas": datos.consulta("perdidas", **rango),
        "confirmadas": datos.consulta("confirmadas_despues", desde_evento=p.desde, hasta_evento=p.hasta),  # D3 = A
        "revisar": datos.consulta("para_revisar", **rango),
        "tardios": datos.consulta("registros_tardios", **ventana_registros_tardios(p.desde, p.hasta)),
        # Cuántos asuntos son, contados por la base con las mismas dos fuentes (auditoría A4b-16).
        "asuntos": datos.una("asuntos_para_revisar", **rango,
                             **ventana_registros_tardios(p.desde, p.hasta))["asuntos"],
        "corte": datos.una("corte"),
    }


def leer_diario(datos: modulo_datos.Datos, dia: date) -> dict:
    return leer(datos, periodo("diario", dia))


def armar_pdf(leido: Mapping, p: Periodo | date, *, muestra: bool = False) -> tuple[textos.Contenido, bytes]:
    if isinstance(p, date):
        p = periodo("diario", p)
    contenido = textos.armar(leido, p, muestra=muestra)
    return contenido, pdf.dibujar(contenido)


# ------------------------------------------------------------------ registro sin secretos

# Las que usan este comando y el PDF a pedido. psycopg anota en DEBUG cada intento de conexión con el
# servidor y el puerto; httpx, en INFO, cada solicitud con su URL, que lleva el token del bot.
BIBLIOTECAS = ("psycopg", "psycopg.pq", "psycopg.pool", "httpx", "httpcore", "reportlab", "PIL", "asyncio", "urllib3")


def silenciar_bibliotecas() -> None:
    """Ningún registro de Python queda por debajo de WARNING (auditoría A4a-11).

    Estos comandos no usan `logging`: escriben con `Registro`. Así que lo único que puede salir
    por ahí es lo que anotan las bibliotecas, y por debajo de WARNING eso incluye datos de
    conexión. Se sube el nivel de la raíz, el de cada biblioteca conocida y el de cualquier otro
    registro que alguien haya bajado.
    """
    raiz = logging.getLogger()
    if raiz.level < logging.WARNING:
        raiz.setLevel(logging.WARNING)
    for nombre in BIBLIOTECAS:
        logging.getLogger(nombre).setLevel(logging.WARNING)
    for registro in list(raiz.manager.loggerDict.values()):
        if isinstance(registro, logging.Logger) and logging.NOTSET < registro.level < logging.WARNING:
            registro.setLevel(logging.WARNING)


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
    if isinstance(error, modulo_datos.ErrorVersionVieja):
        return str(error)  # solo dos números de versión: Julio ve cuál falta migrar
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


def _clave(tipo: str, dia: date | str) -> str:
    return dia if isinstance(dia, str) else periodo(tipo, dia).clave


def marca(carpeta: Path, tipo: str, dia: date | str, destino: str) -> Path:
    """`enviado-<tipo>-<clave>-<destino>.txt`; la clave es la del período (`periodos.Periodo.clave`)."""
    return carpeta / f"enviado-{tipo}-{_clave(tipo, dia)}-{destino}.txt"


def escribir_marca(ruta: Path, tipo: str, dia: date | str, destino: str, ahora: datetime) -> None:
    """Solo fecha, tipo, destino y hora (plan §6, R7): nada del contenido."""
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_text(
        f"tipo={tipo}\nfecha={_clave(tipo, dia)}\ndestino={destino}\n"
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
    p.add_argument("--tipo", default="auto", help="auto, diario, semanal, mensual o una lista: diario,semanal")
    p.add_argument("--destino", choices=("julio", "duenos"), default="julio")
    p.add_argument("--forzar", action="store_true", help="enviar aunque ya conste como enviado")
    p.add_argument("--con-retraso", action="store_true",
                   help="el mensaje de Telegram dice que el reporte sale con retraso (el PDF no cambia)")
    p.add_argument("--solo-pdf", nargs="?", const="", default=None, metavar="RUTA",
                   help="guardar los PDF y no enviar (un archivo .pdf o una carpeta; por defecto, aquí)")
    p.add_argument("--enviados", type=Path, default=ENVIADOS, help=argparse.SUPPRESS)
    return p.parse_args(argv)


def _chats(valor: str | None) -> list[str]:
    return [c.strip() for c in (valor or "").split(",") if c.strip()]


# `TELEGRAM_CHAT_IDS` es la única lista de chats que reciben datos del negocio (decisión de Julio,
# 3/12/2026, auditoría A4b-01). El chat de administrador recibe un PDF o los nombres del catálogo
# solo si además está en esa lista; por ser el de administrador, solo avisos de texto fijo.
ADMIN_FUERA_DE_LA_LISTA = (
    "no se envió: el chat de administrador (TELEGRAM_CHAT_ID_ADMIN) no está en TELEGRAM_CHAT_IDS, "
    "la lista de chats que reciben datos del negocio. Agréguelo a esa lista y vuelva a intentarlo."
)
REPORTE_NEGADO = f"El reporte {ADMIN_FUERA_DE_LA_LISTA}"


def chats_con_datos(entorno: Mapping[str, str]) -> list[str]:
    """Los chats de `TELEGRAM_CHAT_IDS`: los únicos que reciben datos del negocio."""
    return _chats(entorno.get(CHATS_ENV))


def admin_recibe_datos(admin: str, chats: Sequence[str]) -> bool:
    """¿El chat de administrador está también en la lista de los que reciben datos?"""
    return bool(admin) and admin in chats


def negar(telegram: Telegram, admin: str, texto: str, registro: Callable[[str], None]) -> None:
    """Deja el texto en el registro y se lo manda al administrador: es fijo y no lleva datos."""
    registro(texto)
    try:
        telegram.enviar_mensaje(admin, texto)
        registro("Se avisó a Julio.")
    except Exception as error:  # noqa: BLE001 — una traza podría mostrar la URL con el token
        registro(f"También falló el aviso a Julio: {causa_segura(error)}.")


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
    silenciar_bibliotecas()

    token = entorno.get(TOKEN_ENV, "")
    admin = entorno.get(ADMIN_ENV, "").strip()
    chats = chats_con_datos(entorno)
    url = entorno.get(modulo_datos.URL_ENV, "")
    rol = entorno.get(modulo_datos.ROL_ENV, "")
    registro = Registro(salida or sys.stderr, [token, url, admin, *chats])

    dia = args.fecha or fecha_de_ayer(ahora)
    try:
        tipos = tipos_pedidos(args.tipo.strip(), dia)
    except ValueError as error:
        registro(f"{error}.")
        return USO
    periodos = {tipo: periodo(tipo, dia) for tipo in tipos}
    ruta_pdf = Path(args.solo_pdf) if args.solo_pdf else None
    if ruta_pdf is not None and ruta_pdf.suffix.lower() == ".pdf" and len(tipos) > 1:
        registro("Con varios tipos, --solo-pdf necesita una carpeta, no un archivo .pdf.")
        return USO
    for tipo in tipos:
        registro(f"Reporte {tipo} {periodos[tipo].clave} (destino: {args.destino}).")

    telegram = None
    destinos: list[str] = []
    if args.solo_pdf is None:
        faltan = [n for n, v in ((TOKEN_ENV, token), (ADMIN_ENV, admin)) if not v]
        if args.destino == "duenos" and not chats:
            faltan.append(CHATS_ENV)
        if faltan:
            registro(f"Falta la configuración de Telegram: {', '.join(faltan)}. No se generó nada.")
            return FALLO
        if args.destino == "julio" and not admin_recibe_datos(admin, chats):
            negar(Telegram(token, cliente=cliente_http, esperar=esperar), admin, REPORTE_NEGADO, registro)
            return FALLO
        destinos = [admin] if args.destino == "julio" else chats
        pendientes = []
        for tipo in tipos:
            if marca(args.enviados, tipo, periodos[tipo].clave, args.destino).exists() and not args.forzar:
                registro(f"Ya se había enviado el {tipo}; no se vuelve a enviar (use --forzar).")
            else:
                pendientes.append(tipo)
        tipos = pendientes
        if not tipos:
            return SALIO_BIEN
        telegram = Telegram(token, cliente=cliente_http, esperar=esperar)

    fallas = 0

    def fallar(etapa: str, cuales: list[str], error: BaseException, nota: str = "") -> None:
        nonlocal fallas
        fallas += 1
        causa = causa_segura(error)
        nombre = " y ".join(cuales)
        registro(f"Falló ({nombre}): {etapa}: {causa}.")
        if telegram is not None:
            fecha = periodos[cuales[0]].clave if len(cuales) == 1 else dia.isoformat()
            texto = aviso_de_falla(etapa, nombre, fecha, causa, *([nota] if nota else []))
            try:
                telegram.enviar_mensaje(admin, texto)
                registro("Se avisó a Julio.")
            except ErrorTelegram as error_aviso:
                registro(f"También falló el aviso a Julio: {error_aviso}")

    # Paso 1: todo se lee en una sola conexión (y en la misma foto de la base).
    try:
        registro("Paso 1 de 3: leer la base.")
        with abrir(url or None, rol or None, esperar=esperar) as abiertos:
            leidos = {tipo: leer(abiertos, periodos[tipo]) for tipo in tipos}
    except Exception as error:  # noqa: BLE001 — cualquier falla avisa a Julio
        fallar("leer la base", tipos, error)
        return FALLO

    # Paso 2: cada PDF por separado; si uno falla, los demás siguen.
    registro("Paso 2 de 3: armar los PDF.")
    armados: dict[str, tuple[textos.Contenido, bytes]] = {}
    for tipo in tipos:
        try:
            armados[tipo] = armar_pdf(leidos[tipo], periodos[tipo])
            registro(f"PDF {tipo} listo.")
        except Exception as error:  # noqa: BLE001
            fallar("armar el PDF", [tipo], error)

    if args.solo_pdf is not None:
        for tipo, (_contenido, documento) in armados.items():
            if ruta_pdf is not None and ruta_pdf.suffix.lower() == ".pdf":
                destino_pdf = ruta_pdf
            else:
                carpeta = ruta_pdf or Path(".")
                carpeta.mkdir(parents=True, exist_ok=True)
                destino_pdf = carpeta / nombre_archivo(periodos[tipo])
            destino_pdf.write_bytes(documento)
        registro("Paso 3 de 3: PDF guardados; no se envió nada (--solo-pdf).")
        return FALLO if fallas else SALIO_BIEN

    # Paso 3: enviar en orden (diario, semanal, mensual) y marcar cada uno.
    registro(f"Paso 3 de 3: enviar a {len(destinos)} {textos.plural(len(destinos), 'chat', 'chats')}.")
    for tipo, (contenido, documento) in armados.items():
        leyenda = textos.leyenda_con_retraso(contenido) if args.con_retraso else contenido.leyenda
        enviados = 0
        ultimo: ErrorTelegram | None = None
        for numero, chat in enumerate(destinos, 1):
            try:
                telegram.enviar_documento(chat, contenido.nombre_archivo, documento, leyenda)
                enviados += 1
                registro(f"{tipo.capitalize()}, chat {numero} de {len(destinos)}: enviado.")
            except ErrorTelegram as error:
                registro(f"{tipo.capitalize()}, chat {numero} de {len(destinos)}: no se pudo enviar.")
                ultimo = error
        if enviados < len(destinos):
            fallar("enviar por Telegram", [tipo], ultimo, f"Se envió a {enviados} de {len(destinos)} chats.")
            continue
        escribir_marca(marca(args.enviados, tipo, periodos[tipo].clave, args.destino), tipo,
                       periodos[tipo].clave, args.destino, ahora)
        registro(f"Listo el {tipo}: enviado a todos los chats.")
    return FALLO if fallas else SALIO_BIEN


if __name__ == "__main__":
    sys.exit(main())
