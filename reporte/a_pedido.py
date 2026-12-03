"""PDF a pedido (005): el bot lo pide y llega al mismo chat en uno o dos minutos.

    python -m reporte.a_pedido

Lo corre `.github/workflows/pdf-a-pedido.yml`. Las entradas llegan por el `env` de
este paso, después de que el primer paso del flujo comprobó su forma:
`ENTRADA_PRODUCTOS`, `ENTRADA_CATEGORIAS`, `ENTRADA_DESDE`, `ENTRADA_HASTA`,
`ENTRADA_EMITIDO`, `ENTRADA_DESTINO_REF` y `ENTRADA_FIRMA`. El orden importa
(plan §1.4):

1. Se comprueba la firma, que el pedido sea reciente (`emitido`) y se busca el
   chat. Si algo no coincide, termina con código 0, sin leer la base ni
   escribirle a nadie (CA-4). La única excepción: a un pedido bien firmado
   que llega vencido o con la hora adelantada le sigue un aviso a Julio, con
   un texto fijo y sin nada del pedido; al chat no se le escribe.
2. Se validan las entradas: ids numéricos, fechas ISO y hasta 92 días.
3. Si el período tiene un día futuro (en la hora de Guatemala) o empieza antes
   del primer día con datos, no hay PDF: el chat recibe un texto fijo que lo
   dice, y el proceso termina con código 0 (auditoría A4a-03).
4. Se lee la base, se arma el PDF completo y se envía **solo a ese chat** (R4).
   Si el PDF pasa del límite de Telegram, no se intenta enviar (A4a-08).
5. Si algo de 2 a 4 falla, Julio y el chat reciben un texto fijo (R5) y el
   proceso termina con código 1.

Sin producto ni categoría y con un solo día, es el reporte diario de ese día,
solo para ese chat. No lee ni escribe las marcas `enviado-…` (R6).

R1: las cifras salen de `db/consultas/*.sql`. R2 (repositorio público): el
registro solo dice los pasos; nunca nombres, cifras ni chats. Las bibliotecas
tampoco: su registro queda en WARNING o más alto (auditoría A4a-11).
"""

from __future__ import annotations

import logging
import os
import re
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
from typing import TextIO

import httpx

from reporte import aviso_pedido, firma, generar, pdf_pedido, textos, textos_pedido
from reporte import datos as modulo_datos
from reporte.fechas import GUATEMALA
from reporte.periodos import periodo
from reporte.telegram import MAX_DOCUMENTO, Telegram

MAX_PRODUCTOS = 5
MAX_CATEGORIAS = 3
MAX_DIAS = 92

SALIO_BIEN, FALLO = 0, 1

_ID = re.compile(r"[1-9][0-9]{0,17}")  # cabe en un bigint
_FECHA = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


class ErrorPedido(ValueError):
    """Un pedido bien firmado que no se puede atender. El mensaje no repite lo que llegó (R2)."""


class DocumentoGrande(RuntimeError):
    """El PDF pasa del límite de Telegram para un documento. El mensaje no dice de qué es ni cuánto pesa."""


@dataclass(frozen=True)
class Pedido:
    productos: tuple[int, ...]
    categorias: tuple[int, ...]
    desde: date
    hasta: date


# ------------------------------------------------------------------ validar


def _ids(valor: str, maximo: int, que: str) -> tuple[int, ...]:
    if not valor:
        return ()
    partes = valor.split(",")
    if len(partes) > maximo:
        raise ErrorPedido(f"demasiados ids de {que}")
    if not all(_ID.fullmatch(p) for p in partes):
        raise ErrorPedido(f"los ids de {que} no son números")
    return tuple(dict.fromkeys(int(p) for p in partes))


def _fecha(valor: str) -> date:
    try:
        if _FECHA.fullmatch(valor):
            return date.fromisoformat(valor)
    except ValueError:
        pass
    raise ErrorPedido("una fecha no es válida")


def validar(entradas: Mapping[str, str]) -> Pedido:
    """Ids numéricos, fechas AAAA-MM-DD y un rango de hasta 92 días. Nada más pasa."""
    pedido = Pedido(
        productos=_ids(entradas["productos"], MAX_PRODUCTOS, "productos"),
        categorias=_ids(entradas["categorias"], MAX_CATEGORIAS, "categorías"),
        desde=_fecha(entradas["desde"]),
        hasta=_fecha(entradas["hasta"]),
    )
    if pedido.desde > pedido.hasta:
        raise ErrorPedido("el período está al revés")
    if (pedido.hasta - pedido.desde).days + 1 > MAX_DIAS:
        raise ErrorPedido(f"el período pasa de {MAX_DIAS} días")
    if pedido.productos and pedido.categorias:
        raise ErrorPedido("llegaron productos y categorías a la vez")
    if not (pedido.productos or pedido.categorias) and pedido.desde != pedido.hasta:
        raise ErrorPedido("sin producto ni categoría, el período es de un solo día")
    return pedido


# ------------------------------------------------------------------ fechas sin datos (A4a-03)


def sin_datos(pedido: Pedido, primer_dia: date | None, hoy: date) -> bool:
    """Si el período pide un día que todavía no llega o uno anterior al primer día con datos.

    Un PDF de esos días saldría en cero, y no se distinguiría de un día sin ventas.
    """
    return primer_dia is None or pedido.desde < primer_dia or pedido.hasta > hoy


def texto_sin_datos(primer_dia: date | None) -> str:
    """El texto fijo para el chat. Solo cambia la fecha, que es la misma para cualquier pedido."""
    if primer_dia is None:
        return "No hay datos para esas fechas. Todavía no hay ningún día con datos."
    fecha = textos.fecha_larga(primer_dia)
    return f"No hay datos para esas fechas. El primer día con datos es el {fecha[0].lower()}{fecha[1:]}."


# ------------------------------------------------------------------ leer


def leer(datos: modulo_datos.Datos, pedido: Pedido) -> dict:
    """Las consultas del PDF de productos o categorías, todas en la misma transacción."""
    rango = {"desde": pedido.desde, "hasta": pedido.hasta}
    inventario = datos.consulta("existencias", producto_ids=None, categoria_ids=None, orden=None, limite=None)
    por_id = {f["producto_id"]: f for f in inventario}

    if pedido.productos:
        if any(i not in por_id for i in pedido.productos):
            raise ErrorPedido("un producto no existe")
        # Igual que la herramienta `ventas` del bot (CONTRATO §4.4): se responde por el producto base.
        bases = list(dict.fromkeys(por_id[i]["producto_base_id"] for i in pedido.productos))
        productos = {b: por_id[b]["producto"] for b in bases}
        categorias = {}
        ventas = datos.consulta("ventas_unidades_base", **rango, producto_base_ids=bases)
        por_dia = datos.consulta("ventas_por_dia", **rango, producto_base_ids=bases, categoria_ids=None)
        con_perdidas = {i for i, f in por_id.items() if f["producto_base_id"] in productos}
    else:
        nombres = {c["categoria_id"]: c["categoria"] for c in datos.consulta("categorias")}
        if any(i not in nombres for i in pedido.categorias):
            raise ErrorPedido("una categoría no existe")
        ids = list(pedido.categorias)
        productos = {}
        categorias = {i: nombres[i] for i in ids}
        ventas = datos.consulta("ventas_por_categoria", **rango, categoria_ids=ids, limite=None)
        por_dia = datos.consulta("ventas_por_dia", **rango, producto_base_ids=None, categoria_ids=ids)
        propios = datos.consulta("existencias", producto_ids=None, categoria_ids=ids, orden=None, limite=None)
        con_perdidas = {f["producto_id"] for f in propios}
        # Lo que queda es de los productos base: los de la categoría y los de sus presentaciones.
        # Sin los que no llevan inventario ni los inactivos que ya no tienen nada.
        candidatos = dict.fromkeys(f["producto_base_id"] for f in propios)
        bases = [b for b in candidatos if b in por_id and por_id[b]["con_inventario"]
                 and (por_id[b]["activo"] or por_id[b]["existencias"])]

    return {
        "productos": productos,
        "categorias": categorias,
        "ventas": ventas,
        "por_dia": por_dia,
        "existencias": [f for f in inventario if f["producto_base_id"] in bases],
        "perdidas": [f for f in datos.consulta("perdidas", **rango) if f["producto_id"] in con_perdidas],
        "corte": datos.una("corte"),
    }


def armar(datos: modulo_datos.Datos, pedido: Pedido, ahora: datetime) -> tuple[str, bytes, str]:
    """(nombre del archivo, PDF, mensaje de Telegram)."""
    if not (pedido.productos or pedido.categorias):
        p = periodo("diario", pedido.hasta)
        contenido, documento = generar.armar_pdf(generar.leer(datos, p), p)
    else:
        contenido = textos_pedido.armar(leer(datos, pedido), pedido.desde, pedido.hasta, ahora)
        documento = pdf_pedido.dibujar(contenido)
    return contenido.nombre_archivo, documento, contenido.leyenda


# ------------------------------------------------------------------ punto de entrada

# Las que usa este comando. psycopg anota en DEBUG cada intento de conexión con el servidor
# y el puerto; httpx, en INFO, cada solicitud con su URL, que lleva el token del bot.
BIBLIOTECAS = ("psycopg", "psycopg.pq", "psycopg.pool", "httpx", "httpcore", "reportlab", "PIL", "asyncio", "urllib3")


def silenciar_bibliotecas() -> None:
    """Ningún registro de Python queda por debajo de WARNING (auditoría A4a-11).

    Este comando no usa `logging`: escribe con `generar.Registro`. Así que lo único que puede
    salir por ahí es lo que anotan las bibliotecas, y por debajo de WARNING eso incluye datos
    de conexión. Se sube el nivel de la raíz, el de cada biblioteca conocida y el de cualquier
    otro registro que alguien haya bajado.
    """
    raiz = logging.getLogger()
    if raiz.level < logging.WARNING:
        raiz.setLevel(logging.WARNING)
    for nombre in BIBLIOTECAS:
        logging.getLogger(nombre).setLevel(logging.WARNING)
    for registro in list(raiz.manager.loggerDict.values()):
        if isinstance(registro, logging.Logger) and logging.NOTSET < registro.level < logging.WARNING:
            registro.setLevel(logging.WARNING)



def main(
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
    silenciar_bibliotecas()
    token = entorno.get(generar.TOKEN_ENV, "")
    url = entorno.get(modulo_datos.URL_ENV, "")
    admin, chats = aviso_pedido.chats_autorizados(entorno)
    registro = generar.Registro(salida or sys.stderr,
                                [token, url, *chats, entorno.get(firma.SECRETO_ENV, "").strip()])
    chat: str | None = None
    telegram: Telegram | None = None
    try:
        try:
            chat = firma.chat_del_pedido(entorno, chats, ahora)
        except firma.PedidoFueraDeTiempo as error:
            registro(f"{str(error).capitalize()}. No se leyó la base ni se le escribió al chat.")
            julio = bool(token and admin) and aviso_pedido.intentar(
                lambda destino, texto: Telegram(token, cliente=cliente_http, esperar=esperar)
                .enviar_mensaje(destino, texto).ok, admin, aviso_pedido.FUERA_DE_TIEMPO)
            registro(f"Aviso a Julio: {'enviado' if julio else 'no se pudo confirmar'}.")
            return SALIO_BIEN
        except firma.PedidoAjeno as error:
            registro(f"{str(error).capitalize()}. No se envió nada.")
            return SALIO_BIEN
        telegram = Telegram(token, cliente=cliente_http, esperar=esperar)
        pedido = validar(firma.entradas_de(entorno))
        registro("Paso 1 de 2: leer la base y armar el PDF.")
        with abrir(url or None, entorno.get(modulo_datos.ROL_ENV) or None, esperar=esperar) as datos:
            primer_dia = datos.primer_dia()
            hay_datos = not sin_datos(pedido, primer_dia, ahora.astimezone(GUATEMALA).date())
            if hay_datos:
                nombre, documento, leyenda = armar(datos, pedido, ahora)
        if not hay_datos:
            registro("No hay datos para esas fechas: no se arma el PDF. Paso 2 de 2: decírselo al chat que lo pidió.")
            telegram.enviar_mensaje(chat, texto_sin_datos(primer_dia))
            registro("Listo.")
            return SALIO_BIEN
        if len(documento) > MAX_DOCUMENTO:  # antes de transmitir nada: Telegram lo rechazaría entero
            raise DocumentoGrande("el PDF pasa del límite de Telegram y no se envió")
        registro("Paso 2 de 2: enviar al chat que lo pidió.")
        telegram.enviar_documento(chat, nombre, documento, leyenda)
        registro("Listo.")
        return SALIO_BIEN
    except Exception as error:  # noqa: BLE001 — cualquier falla es R5, y un traceback mostraría datos
        propio = isinstance(error, (ErrorPedido, DocumentoGrande, firma.ErrorSecreto))
        registro(f"Falló: {error if propio else generar.causa_segura(error)}.")
        textos_del_aviso = aviso_pedido.GRANDE if isinstance(error, DocumentoGrande) else aviso_pedido.FALLA
    if token:
        telegram = telegram or Telegram(token, cliente=cliente_http, esperar=esperar)
        enviar = telegram.enviar_mensaje
        avisos = aviso_pedido.avisar(lambda destino, texto: enviar(destino, texto).ok, admin, chat,
                                     textos=textos_del_aviso)
        for linea in avisos.lineas():
            registro(linea)
        # Lo que quede pendiente lo reintenta el paso de respaldo del flujo, y solo eso (A4a-04).
        aviso_pedido.anotar(entorno, avisos.salidas())
    return FALLO


if __name__ == "__main__":
    sys.exit(main())
