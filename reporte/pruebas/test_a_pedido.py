"""005 · `reporte/a_pedido.py` sin base: datos de prueba y Telegram simulado.

Firma y destino (CA-4), entradas raras, R2 y CA-3 (registros sin datos), R4
(solo el chat que lo pidió), R5 (avisos) y R6 (no toca las marcas del diario).
Con la base de verdad: `db/pruebas/test_pdf_pedido.py`.
"""

from __future__ import annotations

import io
import json
import logging
import re
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

import httpx
import pytest

from reporte import a_pedido, aviso_pedido, firma, generar, pdf, pdf_pedido, telegram, textos_pedido
from reporte import datos as modulo_datos
from reporte.a_pedido import ErrorPedido, validar
from reporte.periodos import periodo_general
from reporte.pruebas import datos_prueba as dp
from reporte.pruebas.ayudas_texto import (
    afirmar, afirmar_contiene, afirmar_dentro_de_margenes, afirmar_igual, afirmar_sin_comillas_angulares,
    afirmar_sin_prohibidas, contenido_crudo, operador_color, paginas, texto_pdf,
)
from reporte.pruebas.telegram_simulado import Simulado
from reporte.pruebas.test_generar import ADMIN, DUENOS, ENTORNO, JUEVES, TOKEN, URL, DatosFalsos

Q = Decimal
D = dp.D
SECRETO = "secreto-de-prueba-que-no-debe-salir"
PEDIDO_ID = "pedido-de-prueba-00001"  # 22 caracteres, como los que firma el bot
BIEN = {"productos": "1", "categorias": "", "desde": D.isoformat(), "hasta": D.isoformat(), "pedido_id": PEDIDO_ID}
BOT_URL = "https://bot.ejemplo/interno/proponer"
INTERNO = "interno-de-prueba-que-no-debe-salir"
AVISOS = [("sendMessage", ADMIN, aviso_pedido.PARA_JULIO),
          ("sendMessage", DUENOS[0], "No pude generar el PDF. Ya le avisé a Julio.")]
COMPLETOS = "aviso_julio=enviado\naviso_chat=enviado\navisos=completos\n"  # lo que se le anota al flujo
NO, RARO = (403, {"ok": False}), (200, {"ok": False})
FUERA_DE_TIEMPO = ("sendMessage", ADMIN, "Un PDF a pedido no se generó: el pedido llegó vencido o con la hora "
                   "adelantada. El detalle está en el registro del flujo PDF a pedido, en GitHub.")
HACE_UN_MINUTO = firma.escribir_emitido(JUEVES - timedelta(minutes=1))  # la hora del pedido: el flujo corre a JUEVES


def _inventario(producto_id, nombre, base, existencias=None, alcanza=None, **cambios) -> dict:
    return {"producto_id": producto_id, "producto_base_id": base, "producto": nombre, "activo": True,
            "es_derivado": producto_id != base, "con_inventario": True, "existencias": existencias,
            "alcanza_para": alcanza, **cambios}


class DatosPedido(DatosFalsos):
    """Gallo con su cubetazo y Corona; la categoría 7 tiene los tres."""

    def consulta(self, nombre, **valores):
        if nombre == "existencias" and valores["orden"] is None:
            self.pedidas.append((nombre, valores))
            return [_inventario(1, "Gallo", 1, 70), _inventario(2, "Cubetazo gallo", 1, alcanza=11),
                    _inventario(3, "Corona", 3, 9)]
        propias = {
            "categorias": [{"categoria_id": 7, "categoria": "Cervezas"}],
            "ventas_unidades_base": [self._venta(1, "Gallo", 1, 10, 10, "200.00"),
                                     self._venta(2, "Cubetazo gallo", 1, 2, 12, "300.50")],
            "ventas_por_categoria": [self._venta(2, "Cubetazo gallo", 1, 2, 12, "300.50"),
                                     self._venta(1, "Gallo", 1, 10, 10, "200.00")],
            "ventas_por_dia": self._dias(valores),
            "perdidas": [{"producto_id": 1, "fecha": D, "origen": "merma", "producto": "Gallo", "cantidad": 4,
                          "motivo": "«quebradas»", "costo": Q("48.00")},
                         {"producto_id": 99, "fecha": D, "origen": "merma", "producto": "Otro", "cantidad": 1,
                          "motivo": "vencido", "costo": Q("9.00")}],
        }
        if nombre in propias:
            self.pedidas.append((nombre, valores))
            return propias[nombre]
        return super().consulta(nombre, **valores)

    @staticmethod
    def _venta(producto_id, nombre, base, cantidad, unidades, importe) -> dict:
        return {"producto_id": producto_id, "producto": nombre, "producto_base_id": base, "producto_base": "Gallo",
                "es_derivado": producto_id != base, "cantidad": cantidad, "unidades_base": unidades,
                "importe": Q(importe), "base_unidades": 22, "base_importe": Q("500.50"), "categoria_id": 7,
                "categoria_cantidad": 12, "categoria_unidades_base": 22, "categoria_importe": Q("500.50")}

    @staticmethod
    def _dias(valores) -> list[dict]:
        if "desde" not in valores:
            return []
        dias = [date.fromordinal(n) for n in range(valores["desde"].toordinal(), valores["hasta"].toordinal() + 1)]
        return [{"fecha": d, "importe": Q("500.50") if d == D else Q("0.00"), "total_cantidad": 12,
                 "total_unidades_base": 22, "total_importe": Q("500.50"), "mejor_dia": d == D} for d in dias]


class Corrida:
    """Una o varias ejecuciones del paso, con Telegram y el bot simulados.

    El bot (`POST /interno/reclamar-pdf`, auditoría A5-13) hace lo mismo que el de verdad:
    anota quién reclamó cada `pedido_id` y solo a ese le dice que sí. `reclamo` cambia lo que
    contesta: una lista de respuestas (o excepciones) que se usan en orden antes de eso.
    """

    def __init__(self, tmp_path, *, error=None, telegram=None, reclamo=()):
        self.datos = DatosPedido(dp.referencia())
        self.error, self.telegram = error, telegram or Simulado()
        self.salida, self.abierta = io.StringIO(), 0
        self.resultado = tmp_path / "salida-del-paso"
        self.reclamos: list[httpx.Request] = []  # las peticiones al bot, aparte de las de Telegram
        self.reclamados: dict[str, str] = {}
        self.respuestas_del_bot = list(reclamo)
        self.abierta_al_reclamar: list[int] = []

    def _red(self, solicitud: httpx.Request) -> httpx.Response:
        if solicitud.url.host != "bot.ejemplo":
            return self.telegram(solicitud)
        self.reclamos.append(solicitud)
        self.abierta_al_reclamar.append(self.abierta)
        if self.respuestas_del_bot:
            respuesta = self.respuestas_del_bot.pop(0)
            if isinstance(respuesta, Exception):
                raise respuesta
            return httpx.Response(respuesta[0], json=respuesta[1])
        cuerpo = json.loads(solicitud.content)
        quien = self.reclamados.setdefault(cuerpo["pedido_id"], cuerpo["reclamante"])
        return httpx.Response(200, json={"reclamado": quien == cuerpo["reclamante"]})

    def abrir(self, url, rol, **_):
        self.abierta += 1
        if self.error:
            raise self.error
        return self.datos

    def __call__(self, chat=DUENOS[0], entorno=None, ahora=JUEVES, **entradas) -> int:
        valores = {**BIEN, "destino_ref": firma.referencia(SECRETO, chat),
                   "emitido": firma.escribir_emitido(ahora - timedelta(minutes=1)), **entradas}
        completo = {**ENTORNO, "PDF_FIRMA_SECRETO": SECRETO, "GITHUB_OUTPUT": str(self.resultado),
                    "BOT_INTERNO_URL": BOT_URL, "INTERNO_SECRETO": INTERNO,
                    "ENTRADA_FIRMA": firma.firmar(SECRETO, valores),
                    **{f"ENTRADA_{k.upper()}": v for k, v in valores.items()}, **(entorno or {})}
        return a_pedido.main(entorno=completo, ahora=ahora, abrir=self.abrir, salida=self.salida,
                             cliente_http=httpx.Client(transport=httpx.MockTransport(self._red)), esperar=lambda _s: None)

    @property
    def enviados(self) -> list[tuple[str, str, str]]:
        """(método, chat, texto) de cada llamada a Telegram, en orden."""
        resultado = []
        for s in self.telegram.llamadas:
            metodo, cuerpo = s.url.path.rsplit("/", 1)[1], s.read()
            if metodo == "sendMessage":
                campos = parse_qs(cuerpo.decode())
                resultado.append((metodo, campos["chat_id"][0], campos["text"][0]))
            else:
                chat = re.search(rb'name="chat_id"\r\n\r\n(-?\d+)', cuerpo).group(1).decode()
                resultado.append((metodo, chat, ""))
        return resultado

    def texto(self) -> str:
        return texto_pdf(re.search(rb"%PDF.*%%EOF", self.telegram.llamadas[0].read(), re.S).group(0))


@pytest.fixture
def corrida(tmp_path):
    return Corrida(tmp_path)


# ------------------------------------------------------------------ a quién le llega (CA-4, R4)


@pytest.mark.parametrize("chat", [ADMIN, *DUENOS], ids=["Julio", "un dueño", "el otro dueño"])
def test_r4_llega_solo_al_chat_que_lo_pidio(corrida, chat):
    afirmar(corrida(chat) == 0, "termina bien")
    afirmar_igual(corrida.enviados, [("sendDocument", chat, "")], "un documento, a ese chat")


def test_a4b_01_el_chat_de_julio_no_sirve_si_no_esta_en_la_lista(corrida):
    """`TELEGRAM_CHAT_IDS` es la única lista de destinatarios de datos: el administrador no entra por serlo."""
    afirmar(corrida(ADMIN, entorno={"TELEGRAM_CHAT_IDS": ",".join(DUENOS)}) == 0, "termina con código 0")
    afirmar(not corrida.telegram.llamadas and not corrida.abierta, "ni Telegram ni la base")
    afirmar_igual(corrida.salida.getvalue(), "[reporte] Destino desconocido. No se envió nada.\n", "una sola línea")


def test_a4b_01_una_sola_lista_de_destinatarios_de_datos():
    admin, chats = aviso_pedido.chats_autorizados({"TELEGRAM_CHAT_ID_ADMIN": f" {ADMIN} ",
                                                   "TELEGRAM_CHAT_IDS": f"{DUENOS[0]}, {DUENOS[1]},,{DUENOS[0]}"})
    afirmar_igual((admin, chats), (ADMIN, DUENOS), "el administrador va aparte y no se suma a la lista")


@pytest.mark.parametrize(("chat", "entorno", "causa"), [
    (DUENOS[0], {"ENTRADA_PRODUCTOS": "2"}, "Firma inválida"),
    (DUENOS[0], {"ENTRADA_FIRMA": ""}, "Firma inválida"),
    (DUENOS[0], {"PDF_FIRMA_SECRETO": "otro-secreto-de-prueba-0123456789ab"}, "Firma inválida"),
    ("999999999", {}, "Destino desconocido"),
], ids=["entrada alterada", "sin firma", "otro secreto", "chat no autorizado"])
def test_ca4_termina_sin_leer_ni_enviar_nada(corrida, chat, entorno, causa):
    afirmar(corrida(chat, entorno=entorno) == 0, "termina con código 0")
    afirmar(not corrida.telegram.llamadas and not corrida.abierta, "ni Telegram ni la base")
    afirmar_igual(corrida.salida.getvalue(), f"[reporte] {causa}. No se envió nada.\n", "una sola línea en el registro")


@pytest.mark.parametrize(("despues", "causa"), [
    (timedelta(minutes=16), "Pedido vencido"), (timedelta(days=30), "Pedido vencido"),
    (-timedelta(minutes=4), "Pedido con la hora adelantada"),
], ids=["16 minutos después", "30 días después", "con la hora adelantada"])
def test_a4a_01_el_mismo_pedido_no_sirve_mas_tarde(corrida, despues, causa):
    """Las mismas entradas y la misma firma: a su hora llega el PDF; después, solo se entera Julio."""
    afirmar(corrida(emitido=HACE_UN_MINUTO) == 0 and len(corrida.enviados) == 1, "a su hora, llega")
    afirmar(corrida(emitido=HACE_UN_MINUTO, ahora=JUEVES + despues) == 0, "termina con código 0")
    afirmar(corrida.abierta == 1, "ni otra lectura de la base")
    afirmar_igual(corrida.enviados[1:], [FUERA_DE_TIEMPO], "ningún otro documento: solo el aviso a Julio, no al chat")
    afirmar_igual(corrida.salida.getvalue().splitlines()[-2:],
                  [f"[reporte] {causa}. No se leyó la base ni se le escribió al chat.",
                   "[reporte] Aviso a Julio: enviado."], "el registro")


def test_el_aviso_de_pedido_vencido_es_un_texto_fijo_sin_datos_del_pedido(corrida):
    vencido = firma.escribir_emitido(JUEVES - timedelta(hours=2))
    corrida(emitido=vencido, productos="987654", desde="2026-03-04", hasta="2026-03-05")
    corrida(emitido=vencido, productos="", categorias="321")
    afirmar_igual(corrida.enviados, [FUERA_DE_TIEMPO] * 2, "el mismo texto, sea cual sea el pedido")
    for dato in ("987654", "321", "2026", DUENOS[0], vencido):
        afirmar(dato not in aviso_pedido.FUERA_DE_TIEMPO and dato not in corrida.salida.getvalue(), "sin datos")
    afirmar(not corrida.abierta and not corrida.resultado.exists(), "sin leer la base ni dejarle nada al respaldo")


@pytest.mark.parametrize("respuestas", [(NO, NO), (RARO,) * 8], ids=["Telegram lo rechaza", "200 sin ok: true"])
def test_si_el_aviso_de_pedido_vencido_no_sale_no_se_da_por_hecho(tmp_path, respuestas):
    corrida = Corrida(tmp_path, telegram=Simulado(*respuestas))
    afirmar(corrida(emitido=firma.escribir_emitido(JUEVES - timedelta(hours=2))) == 0, "termina con código 0")
    afirmar(all(c == ADMIN for _m, c, _t in corrida.enviados) and len(corrida.enviados) >= 2,
            "se reintenta, siempre solo a Julio")
    afirmar_igual(corrida.salida.getvalue().splitlines()[-1], "[reporte] Aviso a Julio: no se pudo confirmar.",
                  "el registro lo dice")


@pytest.mark.parametrize(("entorno", "entradas"), [
    ({"ENTRADA_FIRMA": "x" * 43}, {}), ({}, {"emitido": "2026-11-19T06:00:00+00:00"}),
], ids=["vencido y con la firma mal", "hora con otro formato"])
def test_solo_un_pedido_bien_firmado_y_con_hora_valida_avisa(corrida, entorno, entradas):
    entradas = {"emitido": firma.escribir_emitido(JUEVES - timedelta(hours=2)), **entradas}
    afirmar(corrida(entorno=entorno, **entradas) == 0, "termina con código 0")
    afirmar(not corrida.telegram.llamadas and not corrida.abierta, "ni Telegram ni la base")


# ------------------------------------------------------------------ entradas (aunque vengan firmadas)


@pytest.mark.parametrize("entradas", [
    {"productos": "1;ls"}, {"productos": "$(id)"}, {"productos": "1 2"}, {"productos": "1\n2"}, {"productos": "1\n"},
    {"productos": "１２"}, {"productos": "-1"}, {"productos": "0"}, {"productos": "1,"}, {"productos": "1.0"},
    {"productos": "9" * 19}, {"productos": "Gallo"}, {"productos": "1,2,3,4,5,6"},
    {"productos": "", "categorias": "1,2,3,4"}, {"productos": "1", "categorias": "7"},
    {"productos": "", "categorias": "7 OR 1=1"}, {"desde": "2026-13-01"}, {"desde": "2026-11-1"},
    {"desde": "20261118"}, {"desde": "2026-11-18\n"}, {"desde": "ayer"}, {"desde": ""}, {"hasta": "2026-W47-3"},
    {"desde": "2026-11-19"}, {"desde": "2026-08-18"}, {"productos": "", "desde": "2026-08-18"},
], ids=repr)
def test_entradas_que_no_pasan(corrida, entradas):
    with pytest.raises(ErrorPedido):
        validar({**BIEN, **entradas})
    afirmar(corrida(**entradas) == 1, "termina con error")
    afirmar(not corrida.abierta, "no llega a la base")
    afirmar_igual([m for m, _c, _t in corrida.enviados], ["sendMessage"] * 2, "solo los avisos de R5")
    for valor in entradas.values():
        afirmar(len(valor) < 5 or valor not in corrida.salida.getvalue(), "el registro no repite lo que llegó")


def test_entradas_que_si_pasan():
    pedido = validar({**BIEN, "productos": "5,2,5", "desde": "2026-08-19"})
    afirmar_igual((pedido.productos, (pedido.hasta - pedido.desde).days + 1), ((5, 2), 92), "sin repetidos y 92 días")
    afirmar_igual(validar({**BIEN, "productos": "", "categorias": "7,8,9"}).categorias, (7, 8, 9), "tres categorías")


# ------------------------------------------------------------------ A4a-03: fechas sin datos

SIN_DATOS = "No hay datos para esas fechas. El primer día con datos es el jueves 1 de enero de 2026."
CASI_MEDIANOCHE = datetime(2026, 11, 20, 5, 59, tzinfo=timezone.utc)  # en Guatemala todavía es jueves 19


@pytest.mark.parametrize("entradas", [
    {"desde": "2026-11-20", "hasta": "2026-11-20"}, {"desde": "2026-11-16", "hasta": "2026-11-22"},
    {"desde": "2025-12-31", "hasta": "2025-12-31"}, {"desde": "2025-12-31", "hasta": "2026-01-02"},
    {"desde": "2000-01-01", "hasta": "2000-01-01"},
    {"productos": "", "categorias": "7", "desde": "2026-11-20", "hasta": "2026-11-20"},
    {"productos": "", "desde": "2026-11-20", "hasta": "2026-11-20"},
    {"productos": "", "desde": "2000-01-01", "hasta": "2000-01-01"},
], ids=["mañana", "una semana que no ha terminado", "la víspera del primer día", "empieza antes del primer día",
        "el año 2000", "una categoría, mañana", "el diario de mañana", "el diario del año 2000"])
def test_a4a_03_un_dia_sin_datos_no_da_un_pdf_en_cero(corrida, entradas):
    afirmar(corrida(**entradas) == 0, "no es una falla")
    afirmar_igual(corrida.enviados, [("sendMessage", DUENOS[0], SIN_DATOS)], "un texto fijo y solo al chat; ningún PDF")
    afirmar(not corrida.datos.pedidas, "no se consulta ninguna cifra")
    afirmar(not corrida.resultado.exists(), "sin avisos de falla")
    afirmar_igual(corrida.salida.getvalue().splitlines()[1:], [
        "[reporte] No hay datos para esas fechas: no se arma el PDF. Paso 2 de 2: decírselo al chat que lo pidió.",
        "[reporte] Listo."], "el registro, sin fechas")


@pytest.mark.parametrize(("dia", "ahora"), [("2026-11-19", JUEVES), ("2026-01-01", JUEVES),
                                            ("2026-11-19", CASI_MEDIANOCHE)],
                         ids=["hoy", "el primer día con datos", "hoy, un minuto antes de la medianoche"])
def test_a4a_03_los_dias_del_borde_si_tienen_pdf(corrida, dia, ahora):
    afirmar(corrida(desde=dia, hasta=dia, ahora=ahora) == 0, "termina bien")
    afirmar_igual([m for m, _c, _t in corrida.enviados], ["sendDocument"], "llega el PDF")


def test_a4a_03_el_dia_futuro_se_mide_con_la_hora_de_guatemala(corrida):
    """En UTC ya es viernes 20, pero en el bar todavía es jueves: el viernes no ha empezado."""
    afirmar(corrida(desde="2026-11-20", hasta="2026-11-20", ahora=CASI_MEDIANOCHE) == 0, "no es una falla")
    afirmar_igual(corrida.enviados, [("sendMessage", DUENOS[0], SIN_DATOS)], "el texto fijo")


def test_a4a_03_una_base_sin_historial(corrida):
    corrida.datos.primer = None
    afirmar(corrida() == 0, "no es una falla")
    afirmar_igual(corrida.enviados, [("sendMessage", DUENOS[0], "No hay datos para esas fechas. Todavía no hay "
                                      "ningún día con datos.")], "sin inventar una fecha")


def test_a4a_03_si_ese_texto_no_sale_es_una_falla(tmp_path):
    corrida = Corrida(tmp_path, telegram=Simulado((403, {"ok": False})))
    afirmar(corrida(desde="2026-11-20", hasta="2026-11-20") == 1, "termina con error")
    afirmar_igual(corrida.enviados[1:], AVISOS, "después del intento, los avisos de R5")


# ------------------------------------------------------------------ período sin movimientos (R11)

# El pedido se hace el jueves 19 a las 6:47 a. m. y lo último llegó el miércoles 18: se dice el día.
SIN_MOVIMIENTOS_AYER = ("No hay movimientos registrados en ese período todavía. "
                        "Lo último llegó el miércoles 18 a las 11:48\u00a0p.\u00a0m.")


@pytest.mark.parametrize("entradas", [
    {},
    {"productos": "1,3"},
    {"productos": "", "categorias": "7"},
    {"productos": ""},
    {"productos": "", "desde": "2026-11-12", "hasta": D.isoformat()},
    {"desde": "2026-08-19", "hasta": D.isoformat()},
], ids=["un producto", "dos productos", "una categoría", "el diario de un día", "el general de una semana",
        "un producto en 92 días"])
def test_r11_un_periodo_sin_movimientos_no_da_un_pdf_vacio(corrida, entradas):
    corrida.datos.dias_con_datos = 0
    afirmar(corrida(**entradas) == 0, "no es una falla")
    afirmar_igual(corrida.enviados, [("sendMessage", DUENOS[0], SIN_MOVIMIENTOS_AYER)],
                  "un texto y solo al chat que lo pidió; ningún PDF y nada para Julio")
    pedidas = corrida.datos.pedidas
    afirmar_igual([n for n, _ in pedidas], ["resumen", "corte"], "solo se pregunta si hubo movimientos y la hora del corte")
    esperado = {"desde": date.fromisoformat(entradas.get("desde", D.isoformat())),
                "hasta": date.fromisoformat(entradas.get("hasta", D.isoformat()))}
    afirmar_igual(pedidas[0][1], esperado, "del período pedido, entero")
    afirmar(not corrida.resultado.exists(), "sin avisos de falla")
    afirmar_igual(corrida.salida.getvalue().splitlines()[1:], [
        "[reporte] No hay movimientos registrados en ese período: no se arma el PDF. "
        "Paso 2 de 2: decírselo al chat que lo pidió.",
        "[reporte] Listo."], "el registro, sin fechas ni horas")


def test_r11_con_movimientos_en_el_periodo_el_pdf_sale_aunque_lo_pedido_no_haya_vendido(corrida):
    """`resumen.sql` mira el período entero: con un solo día con datos ya hay PDF."""
    corrida.datos.dias_con_datos = 1
    afirmar(corrida() == 0, "termina bien")
    afirmar_igual([m for m, _c, _t in corrida.enviados], ["sendDocument"], "llega el PDF")
    afirmar_igual(corrida.datos.pedidas[0][0], "resumen", "lo primero que se pregunta")


@pytest.mark.parametrize(("ultimo", "ahora", "frase"), [
    (dp.hora(D, 23, 48), datetime(2026, 11, 18, 23, 55, tzinfo=dp.GT), "a las 11:48\u00a0p.\u00a0m."),
    (dp.hora(D, 9, 5), datetime(2026, 11, 18, 10, 0, tzinfo=dp.GT), "a las 9:05\u00a0a.\u00a0m."),
    (dp.hora(D, 23, 48), JUEVES, "el miércoles 18 a las 11:48\u00a0p.\u00a0m."),
    (dp.hora(date(2026, 11, 16), 20, 0), JUEVES, "el lunes 16 a las 8:00\u00a0p.\u00a0m."),
    (dp.hora(date(2026, 10, 30), 20, 0), JUEVES, "el viernes 30 de octubre a las 8:00\u00a0p.\u00a0m."),
    # Las 5:30 UTC del jueves son las 11:30 p. m. del miércoles en Guatemala.
    (datetime(2026, 11, 19, 5, 30, tzinfo=timezone.utc), datetime(2026, 11, 18, 23, 59, tzinfo=dp.GT),
     "a las 11:30\u00a0p.\u00a0m."),
], ids=["hoy en la noche", "hoy en la mañana", "ayer", "el lunes", "otro mes", "en UTC ya es otro día"])
def test_r11_la_hora_es_la_del_ultimo_dato_que_llego(corrida, ultimo, ahora, frase):
    """El texto de Julio: «…todavía. Lo último llegó a las <hora>.» Si no llegó hoy, dice también el día."""
    corrida.datos.dias_con_datos = 0
    corrida.datos.leido["corte"]["ultimo_en_servidor"] = ultimo
    dia = ahora.astimezone(dp.GT).date().isoformat()
    afirmar(corrida(desde=dia, hasta=dia, ahora=ahora) == 0, "no es una falla")
    afirmar_igual(corrida.enviados, [("sendMessage", DUENOS[0], f"No hay movimientos registrados en ese período "
                                      f"todavía. Lo último llegó {frase}")], "el texto, con un solo punto final")


def test_r11_el_texto_no_lleva_comillas_angulares_ni_cifras_del_negocio():
    texto = a_pedido.texto_sin_movimientos(dp.hora(D, 23, 48), D)
    afirmar_igual(texto, "No hay movimientos registrados en ese período todavía. Lo último llegó a las 11:48\u00a0p.\u00a0m.",
                  "el texto que pidió Julio")
    afirmar("«" not in texto and "Q" not in texto and not texto.endswith(".."), "sin comillas, sin dinero y un solo punto")
    afirmar_igual(a_pedido.texto_sin_movimientos(None, D), "No hay movimientos registrados en ese período todavía.",
                  "si la base no dice cuándo llegó lo último, no se inventa una hora")


def test_r11_primero_las_fechas_sin_datos_y_despues_los_movimientos(corrida):
    """Un día futuro sigue contestando lo de R7, sin preguntar por movimientos."""
    corrida.datos.dias_con_datos = 0
    afirmar(corrida(desde="2026-11-20", hasta="2026-11-20") == 0, "no es una falla")
    afirmar_igual(corrida.enviados, [("sendMessage", DUENOS[0], SIN_DATOS)], "el texto de R7")
    afirmar(not corrida.datos.pedidas, "no se consulta nada")


def test_r11_si_ese_texto_no_sale_es_una_falla(tmp_path):
    corrida = Corrida(tmp_path, telegram=Simulado((403, {"ok": False})))
    corrida.datos.dias_con_datos = 0
    afirmar(corrida() == 1, "termina con error")
    afirmar_igual(corrida.enviados[1:], AVISOS, "después del intento, los avisos de R5")


# ------------------------------------------------------------------ contenido


def test_un_producto_en_un_dia(corrida):
    corrida()
    texto = corrida.texto()
    afirmar_contiene(texto, {"título": "Gallo Ayer, miércoles 18 de noviembre", "vendió": "VENDIÓ Q500.50",
                             "presentación": "Cubetazo gallo 2 12 Q300.50", "queda": "QUEDAN 70",
                             "alcanza": "Cubetazo gallo 11", "pérdida": "Quebradas 4 Q48"})
    afirmar("Corona" not in texto and "Otro" not in texto and "VENTAS POR DÍA" not in texto, "nada de otros productos")


def test_varios_dias_llevan_una_barra_por_dia(corrida):
    corrida(desde="2026-11-16", hasta="2026-11-19", ahora=JUEVES)
    afirmar_contiene(corrida.texto(), {"período": "Esta semana, del lunes 16 al jueves 19", "barras":
                                       "VENTAS POR DÍA Lun 16 Q0.00 Mar 17 Q0.00 Mié 18 Q500.50 Jue 19 Q0.00"})


# ------------------------------------------------------------------ el reporte general (R8)

VARIOS_DIAS = {"productos": "", "desde": "2026-11-16", "hasta": "2026-11-19"}
VIERNES = JUEVES + timedelta(days=1)  # esos días ya terminaron


def _con_anterior(corrida) -> None:
    corrida.datos = DatosFalsos(dp.referencia())
    corrida.datos.leido["comparado"] |= {
        "vendio_ant": Q("500.00"), "vendio_dif": Q("75.00"), "vendio_pct": 15, "costo_ant": Q("280.00"),
        "perdida_ant": Q("30.00"), "ganancia_ant": Q("190.00"), "dias_con_datos_ant": 4}


def test_r8_varios_dias_sin_producto_es_el_reporte_general(corrida):
    _con_anterior(corrida)
    afirmar(corrida(**VARIOS_DIAS, ahora=VIERNES) == 0, "termina bien")
    afirmar_igual(corrida.enviados, [("sendDocument", DUENOS[0], "")], "un documento, solo a ese chat")
    texto = corrida.texto()
    afirmar_contiene(texto, {
        "título": "REPORTE GENERAL DEL LUNES 16 AL JUEVES 19 DE NOVIEMBRE DE 2026",
        "comparación": "que en los 4 días anteriores (+15%)",
        "las cuatro cifras de antes": "Antes Q500 Antes Q280 Antes Q30 Antes Q190",
        "cuáles son": "Antes: del jueves 12 al domingo 15 de noviembre de 2026.",
        "por día": "VENTAS DE CADA DÍA", "categorías": "VENTAS POR CATEGORÍA", "más vendido": "LO QUE MÁS SE VENDIÓ",
        "inventario": "SE ESTÁ ACABANDO", "pérdidas": "LO QUE SE PERDIÓ", "revisar": "PARA REVISAR (4)"})
    afirmar_sin_comillas_angulares(texto, "general")
    afirmar_sin_prohibidas(texto, "general")
    comparado = dict(corrida.datos.pedidas)["resumen_comparado"]
    afirmar_igual((comparado["desde_ant"], comparado["hasta_ant"]), (date(2026, 11, 12), date(2026, 11, 15)),
                  "contra los mismos días, justo antes")
    afirmar("resumen_por_semana" not in dict(corrida.datos.pedidas), "hasta 31 días, por día")
    cuerpo = corrida.telegram.llamadas[0].read()
    afirmar(b"general-2026-11-16-a-2026-11-19.pdf" in cuerpo, "el nombre del archivo")
    afirmar("Del lunes 16 al jueves 19 de noviembre de 2026: ganancia".encode() in cuerpo, "el mensaje de Telegram")


def test_r8_un_periodo_anterior_sin_datos_completos_no_se_compara(corrida):
    _con_anterior(corrida)
    corrida.datos.primer = date(2026, 11, 13)  # el período anterior empieza el 12
    afirmar(corrida(**VARIOS_DIAS, ahora=VIERNES) == 0, "termina bien")
    texto = corrida.texto()
    afirmar_contiene(texto, {"lo dice": "no hay datos completos de los 4 días anteriores"})
    afirmar("Antes" not in texto and "(+15%)" not in texto, "sin cifras de un período a medias")


@pytest.mark.parametrize("ahora", [JUEVES, CASI_MEDIANOCHE], ids=["hoy", "hoy, un minuto antes de la medianoche"])
def test_r8_un_periodo_que_incluye_hoy_no_se_compara(corrida, ahora):
    _con_anterior(corrida)
    afirmar(corrida(**VARIOS_DIAS, ahora=ahora) == 0, "termina bien")
    texto = corrida.texto()
    linea = "Sin comparación: el período incluye hoy, que todavía no termina."
    afirmar_igual(texto.count(linea), 1, "lo dice una vez")
    afirmar(all(s not in texto for s in ("Antes", "(+15%)", "días anteriores", "▲", "▼")), "sin ninguna comparación")


@pytest.mark.parametrize(("desde", "puntos", "en_columnas"), [
    (date(2026, 11, 5), 14, False), (date(2026, 11, 4), 15, True), (date(2026, 10, 19), 31, True),
    (date(2026, 10, 18), 6, False), (date(2026, 8, 19), 14, False),
], ids=["14 días", "15 días", "31 días", "32 días", "92 días"])
def test_r8_por_dia_hasta_31_dias_y_por_semana_si_es_mas_largo(desde, puntos, en_columnas):
    p = periodo_general(desde, D)
    leido = {**dp.extremo(40, 30), "por_dia": dp.resumen("", desde, D)["por_dia"], "por_semana": []}
    leido["comparado"] = {**dp.comparado("1234567.50", "1500000.00", "98000.25", "-363432.75", vendio_ant="1300.00",
                                         productos=48000, lineas=20, dia=D),
                          "costo_ant": Q("1500.00"), "perdida_ant": Q("0.00"), "ganancia_ant": Q("-200.00"),
                          "dias_con_datos_ant": 9}
    lunes = desde - timedelta(desde.weekday())
    while p.por_semana and lunes <= D:
        leido["por_semana"].append({"desde": max(lunes, desde), "hasta": min(lunes + timedelta(6), D),
                                    "vendio": Q("12345.50"), "lineas_venta": 3})
        lunes += timedelta(7)
    contenido, documento = generar.armar_pdf(dp.completar(leido), p)
    afirmar_igual((len(contenido.grafico), contenido.en_columnas), (puntos, en_columnas), "el gráfico")
    afirmar_dentro_de_margenes(documento, f"{p.dias} días")
    texto = texto_pdf(documento)
    afirmar_contiene(texto, {"título del gráfico": "VENTAS DE CADA SEMANA" if p.por_semana else "VENTAS DE CADA DÍA",
                             "negativo completo": "Antes −Q200.00"})
    afirmar("Reporte general · del " in texto and f"{D.day}/{D.month}/{D.year}" in texto, "el encabezado, completo")
    if p.por_semana:
        afirmar_igual(texto.count("Q12,345.50"), puntos, "cada semana con su monto")


def test_a4b_16_el_dia_resaltado_es_el_que_marca_la_consulta():
    """`ventas_por_dia.sql` dice cuál es el mejor día: aquí no se comparan importes."""
    filas = [{"fecha": D - timedelta(2 - i), "importe": Q(f"{100 * (i + 1)}.00"), "mejor_dia": i == 0} for i in range(3)]
    afirmar_igual([p.resaltado for p in textos_pedido._por_dia(filas, False)], [True, False, False],
                  "el que marcó la consulta, aunque otro tenga más")
    sin_marcar = [{**f, "mejor_dia": False} for f in filas]
    afirmar_igual([p.resaltado for p in textos_pedido._por_dia(sin_marcar, False)], [False, False, False], "ninguno")


def test_varios_productos_no_suman_sus_unidades(corrida):
    corrida(productos="1,3")
    texto = corrida.texto()
    afirmar_contiene(texto, {"título": "Gallo y Corona", "total del grupo": "Gallo 22 Q500.50"})
    afirmar("# UNIDADES" not in texto and "= QUEDAN" not in texto, "sin totales de productos distintos (CONTRATO §3.7)")


def test_una_categoria(corrida):
    corrida(productos="", categorias="7")
    afirmar_contiene(corrida.texto(), {"título": "Cervezas", "cantidad": "CANTIDAD 12 equivalen a 22 unidades",
                                       "por producto": "VENTAS POR PRODUCTO"})


def test_a4a_07_una_categoria_sin_ventas_no_lleva_ceros_que_nadie_calculo(corrida):
    """La consulta solo trae filas de Cervezas: de Preparadas no hay total, y Python no lo inventa."""
    leido = a_pedido.leer(corrida.datos, a_pedido.Pedido((), (7,), D, D))
    leido["categorias"] = {7: "Cervezas", 8: "Preparadas"}
    contenido = textos_pedido.armar(leido, D, D, JUEVES)
    filas = [(f.tono, f.celdas) for f in contenido.ventas]
    afirmar_igual(filas[0], ("fuerte", ("Cervezas", "12", "22", "Q500.50")), "el total que sí trae la consulta")
    afirmar_igual(filas[-2:], [("fuerte", ("Preparadas", "", "", "")), ("gris", ("Sin ventas registradas", "", "", ""))],
                  "la categoría sin filas: su nombre y un texto, sin cifras")
    texto = texto_pdf(pdf_pedido.dibujar(contenido))
    afirmar_contiene(texto, {"en el PDF": "Preparadas Sin ventas registradas En UNIDADES"})
    afirmar(re.search(r"Preparadas (0|Q0)", texto) is None, "ningún cero al lado de Preparadas")


def test_sin_producto_es_el_reporte_diario_sin_tocar_sus_marcas(corrida, monkeypatch):
    """R6: el mismo PDF de siempre, solo a ese chat; nada de idempotencia."""
    def prohibido(*_a, **_k):
        raise AssertionError("no se tocan las marcas del reporte diario")

    monkeypatch.setattr(generar, "marca", prohibido)
    monkeypatch.setattr(generar, "escribir_marca", prohibido)
    corrida.datos = DatosFalsos(dp.referencia())
    afirmar(corrida(productos="") == 0, "termina bien")
    afirmar_igual([c for _m, c, _t in corrida.enviados], [DUENOS[0]], "solo a ese chat")
    afirmar_contiene(corrida.texto(), {"el reporte diario": "REPORTE DEL DÍA Miércoles 18 de noviembre de 2026"})


@pytest.mark.parametrize(("desde", "hasta", "esperado"), [
    ("2026-11-19", "2026-11-19", "Hoy, jueves 19 de noviembre"),
    ("2026-11-18", "2026-11-18", "Ayer, miércoles 18 de noviembre"),
    ("2026-11-03", "2026-11-03", "Martes 3 de noviembre de 2026"),
    ("2026-11-09", "2026-11-15", "La semana pasada, del lunes 9 al domingo 15 de noviembre de 2026"),
    ("2026-11-01", "2026-11-19", "Este mes, del domingo 1 al jueves 19 de noviembre de 2026"),
    ("2026-10-01", "2026-10-31", "El mes pasado, del jueves 1 al sábado 31 de octubre de 2026"),
    ("2026-10-30", "2026-11-02", "Del viernes 30 de octubre al lunes 2 de noviembre de 2026"),
])
def test_el_periodo_en_palabras(desde, hasta, esperado):
    afirmar_igual(textos_pedido.periodo_en_palabras(date.fromisoformat(desde), date.fromisoformat(hasta), JUEVES),
                  esperado, "período")


def _documento(datos, *, desde=D, perdidas=True, **pedido) -> bytes:
    leido = a_pedido.leer(datos, a_pedido.Pedido(pedido.get("productos", ()), pedido.get("categorias", ()), desde, D))
    if not perdidas:
        leido["perdidas"] = []
    return pdf_pedido.dibujar(textos_pedido.armar(leido, desde, D, JUEVES, muestra=True))


@pytest.mark.parametrize(("pedido", "desde"), [({"productos": (1,)}, D), ({"productos": (1, 3)}, date(2026, 8, 19)),
                                               ({"categorias": (7,)}, date(2026, 11, 12))],
                         ids=["un día", "92 días", "una semana"])
def test_estilo_margenes_y_palabras(corrida, pedido, desde):
    documento = _documento(corrida.datos, desde=desde, **pedido)
    afirmar_dentro_de_margenes(documento, "PDF a pedido")
    afirmar_sin_comillas_angulares(texto_pdf(documento), "PDF a pedido")  # el motivo de prueba las trae
    afirmar_sin_prohibidas(texto_pdf(documento), "PDF a pedido")
    afirmar_contiene(texto_pdf(documento), {"páginas": f"Página 1 de {paginas(documento)}"})


def _en_rojo(leido) -> tuple[list[str], bytes]:
    """Los textos que `pdf_pedido` escribe en rojo, y el PDF."""
    rojos = []
    original = pdf._Lienzo.texto

    def anotar(self, x, y, s, size=9.5, font=pdf.NORMAL, color=pdf.NAVY, *a, **kw):
        if color == pdf.ROJO and self.c is not None:  # sin la pasada que solo mide
            rojos.append(s)
        return original(self, x, y, s, size, font, color, *a, **kw)

    with patch.object(pdf._Lienzo, "texto", anotar):
        documento = pdf_pedido.dibujar(textos_pedido.armar(leido, D, D, JUEVES))
    return rojos, documento


def test_a4a_10_un_nombre_que_empieza_con_menos_no_va_en_rojo(corrida):
    """Sin pérdidas ni negativos, nada va en rojo: tampoco un nombre como «− Edición especial»."""
    leido = a_pedido.leer(corrida.datos, a_pedido.Pedido((1,), (), D, D))
    leido["perdidas"] = []
    for fila in (leido["ventas"][1], leido["existencias"][1]):
        fila["producto"] = "− Edición especial"
    rojos, documento = _en_rojo(leido)
    afirmar("− Edición especial 2 12 Q300.50" in texto_pdf(documento), "el nombre está en la tabla de ventas")
    afirmar_igual(rojos, [], "y nada sale en rojo")
    afirmar(operador_color(pdf.ROJO) not in contenido_crudo(documento, 1), "ni un solo trazo rojo en la página")


def test_a4a_10_el_rojo_sale_del_valor_y_del_significado(corrida):
    """En rojo: las existencias en negativo (un aviso) y las pérdidas. El nombre de al lado, no."""
    leido = a_pedido.leer(corrida.datos, a_pedido.Pedido((1,), (), D, D))
    leido["existencias"][0]["existencias"] = -3
    leido["existencias"][1].update(producto="− Edición especial", alcanza_para=-1)
    rojos, _documento = _en_rojo(leido)
    afirmar_igual(rojos, ["QUEDAN", "−3", "−3", "−1", "PÉRDIDAS", "Q48"],
                  "la tarjeta QUEDAN, la celda de lo que queda, para cuánto alcanza, y las pérdidas con su costo")


def test_rojo_solo_si_hay_perdidas(corrida):
    rojo = operador_color(pdf.ROJO)
    afirmar(rojo in contenido_crudo(_documento(corrida.datos, productos=(1,)), 1), "con pérdidas")
    sin_perdidas = _documento(corrida.datos, productos=(1,), perdidas=False)
    afirmar(rojo not in contenido_crudo(sin_perdidas, 1), "sin pérdidas, nada en rojo")
    afirmar_contiene(texto_pdf(sin_perdidas), {"lo dice": "Este día no se registró nada perdido."})


# ------------------------------------------------------------------ A4a-09: las cifras, completas

GRANDE, ENORME = Q("123456789123.45"), 9_223_372_036_854_775_807  # caben en numeric(14,2) y en bigint


def _tabla_de_ventas(documento: bytes) -> str:
    return texto_pdf(documento).partition("VENTAS POR PRESENTACIÓN")[2].partition("EXISTENCIAS DE HOY")[0]


def test_a4a_09_un_importe_largo_sale_completo(corrida):
    leido = a_pedido.leer(corrida.datos, a_pedido.Pedido((1,), (), D, D))
    leido["ventas"][0]["importe"] = GRANDE
    documento = pdf_pedido.dibujar(textos_pedido.armar(leido, D, D, JUEVES))
    tabla = _tabla_de_ventas(documento)
    afirmar("Q123,456,789,123.45" in tabla, "el importe, con sus centavos")
    afirmar("…" not in tabla, "nada cortado")
    afirmar_dentro_de_margenes(documento, "con un importe largo")


def test_a4a_09_las_cifras_mas_largas_posibles_tambien(corrida):
    leido = a_pedido.leer(corrida.datos, a_pedido.Pedido((1,), (), D, D))
    leido["ventas"][0].update(importe=-Q("999999999999.99"), cantidad=ENORME, unidades_base=-ENORME)
    leido["existencias"][0]["existencias"] = -ENORME
    leido["perdidas"][0].update(cantidad=ENORME, costo=Q("999999999999.99"))
    documento = pdf_pedido.dibujar(textos_pedido.armar(leido, D, D, JUEVES))
    texto = texto_pdf(documento)
    for cifra in ("−Q999,999,999,999.99", "9,223,372,036,854,775,807 −9,223,372,036,854,775,807",
                  "Gallo −9,223,372,036,854,775,807", "9,223,372,036,854,775,807 Q999,999,999,999.99"):
        afirmar(cifra in texto, "cada cifra, completa y en una sola línea")
    afirmar("…" not in _tabla_de_ventas(documento), "nada cortado")
    afirmar("QUEDAN −9,223,372,036,854,775,807 hoy" in texto, "la tarjeta también la trae completa")
    afirmar_dentro_de_margenes(documento, "con las cifras más largas")  # y la letra, de 9 pt o más


def test_a4a_09_si_la_columna_no_puede_crecer_la_cifra_sigue_en_otra_linea():
    """Un texto largo termina en «…»; una cifra no pierde ni un dígito."""
    columnas = [pdf.Columna("PRODUCTO", None, max_lineas=1), pdf.Columna("VENDIÓ", 60, "right", 1)]
    fila = pdf.Fila(("Un nombre de producto demasiado largo para su columna", "Q123,456,789,123.45"))
    nombre, cifra = pdf._lineas_fila(fila, columnas, [100, 60])
    afirmar(len(nombre) == 1 and nombre[0].endswith("…"), "el nombre se corta, como antes")
    afirmar(len(cifra) > 1 and "".join(cifra) == "Q123,456,789,123.45", "la cifra va completa, en más líneas")


def test_a4a_09_la_columna_crece_solo_si_hace_falta():
    columnas = pdf_pedido._columnas_ventas(True)
    normales = [pdf.Fila(("Gallo", "10", "10", "Q200.00")), pdf.Fila(("Cubetazo gallo", "2", "12", "Q300.50"), "gris")]
    afirmar(pdf._ajustar(columnas, normales, pdf.ANCHO) == columnas, "con cifras normales, los anchos de siempre")
    afirmar(pdf._ajustar(columnas, [], pdf.ANCHO) == columnas, "y sin filas")
    largas = [*normales, pdf.Fila(("Gallo", "10", "10", "Q123,456,789,123.45"))]
    ajustadas = pdf._ajustar(columnas, largas, pdf.ANCHO)
    afirmar_igual([c.ancho for c in ajustadas[:3]], [c.ancho for c in columnas[:3]], "las otras columnas no cambian")
    afirmar(columnas[3].ancho < ajustadas[3].ancho < 130, "la del importe crece lo justo")
    afirmar(pdf._ajustar(ajustadas, largas, pdf.ANCHO) == ajustadas, "y ajustar dos veces da lo mismo")
    afirmar(all(ancho >= pdf.ANCHO_MINIMO_TEXTO for ancho in pdf._anchos(
        pdf._ajustar(columnas, [pdf.Fila(("Gallo", "9" * 60, "9" * 60, "9" * 60))], pdf.ANCHO), pdf.ANCHO)),
        "la columna del nombre nunca desaparece")


def test_muchas_perdidas_dicen_cuantas_faltan(corrida):
    leido = a_pedido.leer(corrida.datos, a_pedido.Pedido((1,), (), D, D))
    leido["perdidas"] = leido["perdidas"] * (textos_pedido.MAX_PERDIDAS + 5)
    documento = pdf_pedido.dibujar(textos_pedido.armar(leido, D, D, JUEVES))
    afirmar_dentro_de_margenes(documento, "muchas pérdidas")
    afirmar(paginas(documento) > 1, "la tabla sigue en otra página")
    afirmar_contiene(texto_pdf(documento), {"el resto": "Y 5 más: véalos en Audit App."})


# ------------------------------------------------------------------ R5: fallas


class UrlFalsa:
    """Hace las veces de `urlopen` en el aviso de respaldo: anota cada llamada y responde `cuerpo`."""

    def __init__(self, cuerpo=b'{"ok":true,"result":{"message_id":1}}'):
        self.llamadas, self.cuerpo = [], cuerpo

    def __call__(self, url, data, timeout):
        campos = parse_qs(data.decode())
        self.llamadas.append(("sendMessage", campos["chat_id"][0], campos["text"][0]))
        return io.BytesIO(self.cuerpo)


def _pedido_firmado() -> dict:
    """El entorno del paso de respaldo para un pedido de hace un minuto del primer dueño."""
    valores = {**BIEN, "destino_ref": firma.referencia(SECRETO, DUENOS[0]), "emitido": HACE_UN_MINUTO}
    return {**ENTORNO, "PDF_FIRMA_SECRETO": SECRETO, "ENTRADA_FIRMA": firma.firmar(SECRETO, valores),
            **{f"ENTRADA_{k.upper()}": v for k, v in valores.items()}}



@pytest.mark.parametrize("error", [
    modulo_datos.ErrorConexion("no se pudo conectar a " + URL), RuntimeError("Gallo vendió Q500"), KeyError("Gallo"),
], ids=["base caída", "error inesperado", "dato que falta"])
def test_r5_avisa_a_julio_y_al_chat(tmp_path, error):
    corrida = Corrida(tmp_path, error=error)
    afirmar(corrida() == 1, "termina con error")
    afirmar_igual(corrida.enviados, AVISOS, "dos textos fijos, sin datos ni la causa")
    afirmar_igual(corrida.resultado.read_text(), COMPLETOS, "el paso de respaldo no los repite")
    afirmar_igual(corrida.salida.getvalue().splitlines()[-2:],
                  ["[reporte] Aviso a Julio: enviado.", "[reporte] Aviso al chat: enviado."], "un renglón por destinatario")


def test_r5_si_telegram_rechaza_el_documento(tmp_path):
    corrida = Corrida(tmp_path, telegram=Simulado((400, {"ok": False})))
    afirmar(corrida() == 1, "termina con error")
    afirmar_igual(corrida.enviados[1:], AVISOS, "después del intento, los avisos")


def test_r5_no_dice_que_aviso_a_julio_si_no_pudo(tmp_path):
    corrida = Corrida(tmp_path, error=RuntimeError(), telegram=Simulado(NO, NO))
    corrida()
    afirmar_igual(corrida.enviados[2], ("sendMessage", DUENOS[0], "No pude generar el PDF."), "no promete de más")
    afirmar_igual(corrida.resultado.read_text(), "aviso_julio=pendiente\naviso_chat=enviado\navisos=pendientes\n",
                  "y el aviso a Julio queda pendiente")


def test_r5_sin_el_secreto_solo_se_entera_julio(corrida):
    afirmar(corrida(entorno={"PDF_FIRMA_SECRETO": ""}) == 1, "termina con error")
    afirmar_igual(corrida.enviados, AVISOS[:1], "no se sabe qué chat fue")
    afirmar_igual(corrida.resultado.read_text(), "aviso_julio=enviado\naviso_chat=sin-chat\navisos=completos\n",
                  "no queda nada pendiente")
    afirmar_igual(corrida.salida.getvalue().splitlines()[-1], "[reporte] Aviso al chat: no se sabe qué chat fue.",
                  "el registro lo dice")


# ------------------------------------------------------------------ A4a-08: un PDF demasiado grande


def test_a4a_08_un_pdf_que_pasa_del_limite_no_se_intenta_enviar(corrida, monkeypatch):
    grande = b"%PDF-" + bytes(telegram.MAX_DOCUMENTO)  # un byte más de 50 MB ya no cabe
    monkeypatch.setattr(a_pedido, "armar", lambda *_a: ("muestra.pdf", grande, ""))
    afirmar(corrida() == 1, "termina con error")
    afirmar_igual(corrida.enviados, [
        ("sendMessage", ADMIN, "Un PDF a pedido salió demasiado grande para Telegram y no se envió. "
                               "El detalle está en el registro del flujo PDF a pedido, en GitHub."),
        ("sendMessage", DUENOS[0], "El PDF salió demasiado grande para enviarlo por Telegram. "
                                   "Pruebe con un período más corto. Ya le avisé a Julio.")],
        "ningún sendDocument: solo un aviso a Julio y un texto fijo al chat")
    afirmar(max(len(s.read()) for s in corrida.telegram.llamadas) < 1000, "no se transmite el documento")
    afirmar_igual(corrida.salida.getvalue().splitlines()[1], "[reporte] Falló: el PDF pasa del límite de Telegram y "
                                                              "no se envió.", "el registro, con una causa fija")
    afirmar_igual(corrida.resultado.read_text(), COMPLETOS, "los dos avisos constan")


def test_a4a_08_el_limite_es_el_de_telegram_y_justo_en_el_limite_si_sale(corrida, monkeypatch):
    afirmar_igual((telegram.MAX_DOCUMENTO, a_pedido.MAX_DOCUMENTO), (50_000_000, 50_000_000), "50 MB, en bytes")
    documento = _documento(corrida.datos, productos=(1,))
    monkeypatch.setattr(a_pedido, "armar", lambda *_a: ("muestra.pdf", documento, ""))
    monkeypatch.setattr(a_pedido, "MAX_DOCUMENTO", len(documento))
    afirmar(corrida() == 0, "con el tamaño justo, sale")
    afirmar_igual([m for m, _c, _t in corrida.enviados], ["sendDocument"], "el documento")
    monkeypatch.setattr(a_pedido, "MAX_DOCUMENTO", len(documento) - 1)
    afirmar(corrida(pedido_id="otro-pedido-de-prueba1") == 1, "con un byte de más, no")
    afirmar_igual([m for m, _c, _t in corrida.enviados], ["sendDocument", "sendMessage", "sendMessage"],
                  "ningún otro documento")


def test_a4a_08_si_el_aviso_a_julio_no_sale_al_chat_no_se_le_dice_que_si(tmp_path, monkeypatch):
    corrida = Corrida(tmp_path, telegram=Simulado(NO, NO))
    monkeypatch.setattr(a_pedido, "armar", lambda *_a: ("muestra.pdf", b"x" * 10, ""))
    monkeypatch.setattr(a_pedido, "MAX_DOCUMENTO", 9)
    corrida()
    afirmar_igual(corrida.enviados[-1], ("sendMessage", DUENOS[0], "El PDF salió demasiado grande para enviarlo por "
                                         "Telegram. Pruebe con un período más corto."), "no promete de más")


# ------------------------------------------------------------------ A4a-04: el resultado por destinatario


def test_a4a_04_un_aviso_que_no_sale_queda_pendiente_y_no_se_da_por_hecho(tmp_path):
    """Julio recibe el suyo y el del chat falla las dos veces: antes se anotaba todo como avisado."""
    corrida = Corrida(tmp_path, error=RuntimeError(), telegram=Simulado((200, {"ok": True}), NO, NO))
    afirmar(corrida() == 1, "termina con error")
    afirmar_igual(corrida.enviados, [AVISOS[0], AVISOS[1], AVISOS[1]], "a Julio una vez; al chat, el aviso y un reintento")
    afirmar_igual(corrida.resultado.read_text(), "aviso_julio=enviado\naviso_chat=pendiente\navisos=pendientes\n",
                  "el del chat queda pendiente para el paso de respaldo")
    afirmar_igual(corrida.salida.getvalue().splitlines()[-2:],
                  ["[reporte] Aviso a Julio: enviado.", "[reporte] Aviso al chat: no se pudo confirmar."], "el registro")


@pytest.mark.parametrize("respuestas", [(NO,), ((200, {"ok": True}), NO), (RARO,) * 4 + ((200, {"ok": True}),)],
                         ids=["Julio, al segundo intento", "el chat, al segundo intento", "200 sin ok: true"])
def test_a4a_04_lo_pendiente_se_reintenta_una_vez(tmp_path, respuestas):
    corrida = Corrida(tmp_path, error=RuntimeError(), telegram=Simulado(*respuestas))
    afirmar(corrida() == 1, "termina con error")
    afirmar_igual(corrida.resultado.read_text(), COMPLETOS, "con el reintento salieron los dos")
    afirmar_igual(corrida.enviados[-1], AVISOS[1], "y al chat se le dice que Julio ya sabe")


@pytest.mark.parametrize(("antes", "esperados"), [
    ({"AVISO_JULIO": "enviado", "AVISO_CHAT": "pendiente"}, AVISOS[1:]),
    ({"AVISO_JULIO": "pendiente", "AVISO_CHAT": "enviado"}, AVISOS[:1]),
    ({"AVISO_JULIO": "", "AVISO_CHAT": ""}, AVISOS), ({}, AVISOS),
    ({"AVISO_JULIO": "enviado", "AVISO_CHAT": "enviado"}, []),
], ids=["falta el chat", "falta Julio", "el paso anterior no anotó nada", "sin anotaciones", "no falta ninguno"])
def test_a4a_04_el_respaldo_reintenta_solo_lo_pendiente(tmp_path, antes, esperados):
    url, salida, anotado = UrlFalsa(), io.StringIO(), tmp_path / "salida-del-respaldo"
    entorno = {**_pedido_firmado(), **antes, "GITHUB_OUTPUT": str(anotado)}
    afirmar(aviso_pedido.main(entorno=entorno, ahora=JUEVES, abrir_url=url, salida=salida) == 0, "termina bien")
    afirmar_igual(url.llamadas, esperados, "solo los que faltaban, con los mismos textos")
    afirmar_igual(anotado.read_text(), COMPLETOS, "y lo deja anotado")


# ------------------------------------------------------------------ A4a-06: qué cuenta como enviado


@pytest.mark.parametrize("cuerpo", [
    b'{"ok":false}', b'{"ok":false,"error_code":403,"description":"Forbidden"}', b"", b"{}", b"ok", b"[]", b"true",
    b'"ok"', b'{"ok":"true"}', b'{"ok":1}', b'{"ok":null}', b'{"ok":true', b"\xff\xfe", b"<html>ok: true</html>",
    b'{"ok":true,"relleno":"' + b"x" * aviso_pedido.MAX_RESPUESTA + b'"}',
], ids=["ok: false", "un error de Telegram", "vacía", "sin ok", "texto suelto", "una lista", "true suelto", "un texto",
        "ok como texto", "ok: 1", "ok nulo", "JSON cortado", "bytes que no son UTF-8", "HTML", "demasiado larga"])
def test_a4a_06_sin_un_json_con_ok_true_el_aviso_no_consta(tmp_path, cuerpo):
    url, salida, anotado = UrlFalsa(cuerpo), io.StringIO(), tmp_path / "salida-del-respaldo"
    entorno = {**_pedido_firmado(), "GITHUB_OUTPUT": str(anotado)}
    afirmar(aviso_pedido.main(entorno=entorno, ahora=JUEVES, abrir_url=url, salida=salida) == 1, "termina con error")
    afirmar_igual(salida.getvalue(), "[reporte] Aviso a Julio: no se pudo confirmar.\n"
                                     "[reporte] Aviso al chat: no se pudo confirmar.\n", "no dice que salieron")
    afirmar_igual(anotado.read_text(), "aviso_julio=pendiente\naviso_chat=pendiente\navisos=pendientes\n", "pendientes")
    afirmar_igual(url.llamadas, [AVISOS[0]] * 2 + [("sendMessage", DUENOS[0], "No pude generar el PDF.")] * 2,
                  "dos intentos a cada uno, y al chat no se le dice que Julio ya sabe")


def test_a4a_06_una_respuesta_con_ok_true_si_consta():
    afirmar(aviso_pedido.confirmado(io.BytesIO(b'{"ok":true,"result":{"message_id":7}}')), "la respuesta normal")


def test_r5_el_aviso_de_respaldo(tmp_path):
    """Si falla la instalación o se acaba el tiempo, avisa el paso que solo usa la biblioteca estándar."""
    entorno = _pedido_firmado()
    url, salida = UrlFalsa(), io.StringIO()
    afirmar(aviso_pedido.main(entorno=entorno, ahora=JUEVES, abrir_url=url, salida=salida) == 0, "termina bien")
    afirmar_igual(url.llamadas, AVISOS, "los mismos textos")
    afirmar_igual(salida.getvalue(), "[reporte] Aviso a Julio: enviado.\n[reporte] Aviso al chat: enviado.\n",
                  "el registro, sin datos")
    ajeno = UrlFalsa()
    aviso_pedido.main(entorno={**entorno, "ENTRADA_PRODUCTOS": "2"}, ahora=JUEVES, abrir_url=ajeno, salida=salida)
    afirmar(not ajeno.llamadas, "con una firma inválida no le escribe a nadie")
    # A4a-01: el respaldo corre al final de un flujo que ya aceptó el pedido, así que tiene su margen.
    tarde = UrlFalsa()
    aviso_pedido.main(entorno=entorno, ahora=JUEVES + timedelta(minutes=20), abrir_url=tarde, salida=salida)
    afirmar_igual(tarde.llamadas, AVISOS, "a los 21 minutos del pedido todavía avisa")
    viejo = UrlFalsa()
    afirmar(aviso_pedido.main(entorno=entorno, ahora=JUEVES + timedelta(days=30), abrir_url=viejo, salida=salida) == 0,
            "un pedido viejo termina bien")
    afirmar(not viejo.llamadas, "y no le escribe a nadie")
    afirmar_igual(salida.getvalue().splitlines()[-1], "[reporte] No se avisó a nadie: pedido vencido.", "el registro")


def test_el_aviso_de_respaldo_no_necesita_dependencias():
    raiz = Path(__file__).resolve().parents[2]
    listo = subprocess.run([sys.executable, "-S", "-c", "import reporte.aviso_pedido"], cwd=raiz, capture_output=True)
    afirmar(listo.returncode == 0, "se importa sin site-packages")


# ------------------------------------------------------------------ CA-3 y R2: registros


@pytest.mark.parametrize("error", [None, RuntimeError("Gallo vendió Q500 " + URL)], ids=["sale bien", "falla"])
def test_ca3_el_registro_no_trae_datos(tmp_path, caplog, capfd, error):
    corrida = Corrida(tmp_path, error=error)
    with caplog.at_level(logging.DEBUG):
        corrida()
    consola = capfd.readouterr()
    todo = corrida.salida.getvalue() + caplog.text + consola.out + consola.err
    for secreto in (TOKEN, URL, SECRETO, ADMIN, *DUENOS, "Gallo", "Cubetazo", "api.telegram.org"):
        afirmar(secreto not in todo, "sin secretos, chats ni nombres")
    afirmar(re.search(r"Q\s*\d", todo) is None, "sin cifras")


# ------------------------------------------------------------------ A4a-11: el registro de las bibliotecas

BIBLIOTECAS = ("psycopg", "psycopg.pq", "httpx", "httpcore")


@pytest.fixture
def registros_en_debug():
    """Como si alguien hubiera bajado el nivel de todo: la raíz y cada biblioteca, en DEBUG y con su manejador."""
    captura = io.StringIO()
    manejador = logging.StreamHandler(captura)
    registros = [logging.getLogger(nombre) for nombre in ("", *BIBLIOTECAS, "otra_biblioteca_de_prueba")]
    niveles = [registro.level for registro in registros]
    for registro in registros:
        registro.setLevel(logging.DEBUG)
        registro.addHandler(manejador)
    yield captura
    for registro, nivel in zip(registros, niveles):
        registro.setLevel(nivel)
        registro.removeHandler(manejador)


def test_a4a_11_una_conexion_fallida_no_deja_el_servidor_en_ningun_registro(tmp_path, registros_en_debug, capfd):
    """Con el controlador de verdad: no hay ningún Postgres en esa carpeta, y la carpeta lleva un nombre."""
    servidor = tmp_path / "PERSONA_DE_PRUEBA"
    corrida = Corrida(tmp_path)
    corrida.abrir = modulo_datos.abrir  # la conexión real de `datos.py`, sin sustituirla
    url = f"host={servidor} port=55704 dbname=postgres user=reportes_lector"
    afirmar(corrida(entorno={"REPORTES_DATABASE_URL": url}) == 1, "termina con error")
    afirmar_igual(corrida.enviados, AVISOS, "y avisa con los textos fijos")
    afirmar_igual(corrida.salida.getvalue().splitlines()[1],
                  "[reporte] Falló: no se pudo conectar a la base (la base está caída o no responde).", "la causa, sin datos")
    consola = capfd.readouterr()
    todo = registros_en_debug.getvalue() + corrida.salida.getvalue() + consola.out + consola.err
    for dato in ("PERSONA_DE_PRUEBA", str(tmp_path), "55704", "reportes_lector", TOKEN, "api.telegram.org"):
        afirmar(dato not in todo, "ni el servidor, ni el puerto, ni el usuario, ni el token")
    afirmar_igual(registros_en_debug.getvalue(), "", "las bibliotecas no anotaron nada")


def test_a4a_11_ningun_registro_queda_por_debajo_de_warning(registros_en_debug):
    severo = logging.getLogger("biblioteca_severa_de_prueba")
    severo.setLevel(logging.ERROR)
    a_pedido.silenciar_bibliotecas()
    for nombre in ("", *BIBLIOTECAS, "otra_biblioteca_de_prueba"):
        afirmar_igual(logging.getLogger(nombre).level, logging.WARNING, f"{nombre or 'la raíz'}, en WARNING")
    afirmar_igual(severo.level, logging.ERROR, "lo que ya estaba más alto no se baja")
    afirmar(set(BIBLIOTECAS) <= set(a_pedido.BIBLIOTECAS), "psycopg y httpx están en la lista")
    logging.getLogger("psycopg").debug("connection failed: host: PERSONA_DE_PRUEBA")
    logging.getLogger("otra_biblioteca_de_prueba.hija").info("PERSONA_DE_PRUEBA")
    afirmar_igual(registros_en_debug.getvalue(), "", "y lo que anoten por debajo no sale")
