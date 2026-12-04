"""004-T6 · `python -m reporte.apodos`: pide los apodos con los ids y nada más (bot y Telegram simulados)."""

from __future__ import annotations

import io
import json
from datetime import date
from urllib.parse import parse_qs

import httpx
import pytest

from reporte import apodos, catalogo
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.telegram_simulado import OK, Simulado

URL = "https://bot.ejemplo/interno/proponer"
SECRETO, TOKEN, ADMIN = "interno-inventado", "000000:token-inventado", "5550003333"
ENTORNO = {"BOT_INTERNO_URL": URL, "INTERNO_SECRETO": SECRETO,
           "TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID_ADMIN": ADMIN}


esperas: list[float] = []


PRODUCTO = catalogo.Producto(1, "Producto de prueba", "producto de prueba", "Categoría de prueba", True, False, 1,
                             "Producto de prueba", 1)


def guardar_cola(ruta, cola: dict[int, int]) -> None:
    catalogo.guardar_estado(ruta, TOKEN, catalogo.Estado(date(2026, 12, 4), {1: PRODUCTO}, cola))


def cola(ruta) -> dict[int, int]:
    """La cola como quedó en la lista cifrada."""
    estado, motivo = catalogo.leer_estado(ruta, TOKEN)
    afirmar(estado is not None, f"la lista se puede leer ({motivo})")
    afirmar_igual(estado.productos, {1: PRODUCTO}, "los productos conocidos no se tocan")
    return estado.apodos


@pytest.fixture(autouse=True)
def archivo(tmp_path, monkeypatch):
    """La lista cifrada que dejó `reporte.catalogo`, con dos productos esperando apodos."""
    ruta = tmp_path / "catalogo.bin"
    guardar_cola(ruta, {12: 0, 15: 0})
    monkeypatch.setitem(apodos.main.__kwdefaults__, "estado", ruta)
    return ruta


def correr(red: Simulado, **cambios) -> tuple[int, str]:
    salida = io.StringIO()
    esperas.clear()
    codigo = apodos.main(entorno={**ENTORNO, **cambios}, cliente_http=red.cliente(), salida=salida, esperar=esperas.append)
    registro = salida.getvalue()
    for dato in (URL, "bot.ejemplo", SECRETO, TOKEN, ADMIN, "12", "15"):
        afirmar(dato not in registro, "el registro es público: sin URL, secretos ni ids")
    return codigo, registro


def test_manda_solo_los_ids_con_el_secreto(archivo):
    red = Simulado((200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    (pedido,) = red.llamadas
    afirmar_igual((str(pedido.url), pedido.headers["X-Interno-Secreto"]), (URL, SECRETO), "al bot")
    afirmar_igual(json.loads(pedido.content), {"ids": [12, 15]}, "solo ids")
    afirmar_igual(cola(archivo), {}, "atendidos: salen de la cola")


def test_vuelve_a_mandar_los_que_faltaron():
    red = Simulado((200, {"faltan": [15]}), (200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15], [15]], "solo lo que faltó")


@pytest.mark.parametrize("cambios", [{"BOT_INTERNO_URL": ""}, {"INTERNO_SECRETO": ""}, {"BOT_INTERNO_URL": "http://bot.ejemplo"}])
def test_sin_configurar_no_hace_nada(cambios):
    red = Simulado()
    afirmar_igual((correr(red, **cambios)[0], red.llamadas), (0, []), "ni llama al bot ni avisa")


@pytest.mark.parametrize("preparar", [lambda ruta: ruta.unlink(), lambda ruta: ruta.write_bytes(b"no es la lista"),
                                      lambda ruta: guardar_cola(ruta, {})])
def test_sin_productos_nuevos_tambien_llama_al_bot(archivo, preparar):
    """El bot revisa las palabras no encontradas todos los días: sin lista, con una ilegible o con la cola vacía."""
    preparar(archivo)
    antes = archivo.read_bytes() if archivo.exists() else None
    red = Simulado((200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content) for p in red.llamadas], [{"ids": []}], "una petición, sin ids y sin avisos")
    afirmar_igual(archivo.read_bytes() if archivo.exists() else None, antes, "la lista no se toca")


# ------------------------------------------------------------------ auditoría A5-12: la cola entre ejecuciones


def test_a5_12_los_pendientes_del_bot_se_quedan_en_la_cola_y_no_se_repiten_hoy(archivo):
    red = Simulado((200, {"faltan": [], "pendientes": [15]}))
    codigo, registro = correr(red)
    afirmar_igual((codigo, len(red.llamadas)), (0, 1), "sale bien, sin insistirle al bot ni avisar: el bot ya se lo dijo a Julio")
    afirmar_igual(cola(archivo), {15: 1}, "el 12 salió; el 15 espera, con un intento")
    afirmar("queda para la próxima revisión" in registro, "el registro lo dice, sin ids ni cuántos")


def test_a5_12_los_que_faltan_se_repiten_hoy_y_los_pendientes_no(archivo):
    red = Simulado((200, {"faltan": [15], "pendientes": [12]}), (200, {"faltan": [], "pendientes": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15], [15]], "solo lo que no empezó")
    afirmar_igual(cola(archivo), {12: 1}, "queda el pendiente")


@pytest.mark.parametrize("falla", [(503, {"faltan": [12, 15]}), (401, {}), httpx.ReadTimeout(f"lento {URL}")])
def test_a5_12_si_el_bot_no_contesta_los_ids_no_se_pierden(archivo, falla):
    red = Simulado(falla, falla, OK)
    codigo, registro = correr(red)
    afirmar_igual(codigo, 1, "falla y avisa")
    afirmar_igual(cola(archivo), {12: 1, 15: 1}, "los dos siguen en la cola")
    afirmar("queda para la próxima revisión" in registro, "el registro lo dice")


def test_a5_12_la_siguiente_ejecucion_manda_lo_que_quedo(archivo):
    correr(Simulado((200, {"faltan": [], "pendientes": [15]})))
    red = Simulado((200, {"faltan": [], "pendientes": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[15]], "solo el pendiente de ayer")
    afirmar_igual(cola(archivo), {}, "y sale de la cola")


def test_a5_12_un_producto_que_no_sale_en_cinco_revisiones_se_deja_y_julio_lo_sabe(archivo):
    guardar_cola(archivo, {12: apodos.MAX_EJECUCIONES - 1, 15: 0})
    red = Simulado((200, {"faltan": [], "pendientes": [12, 15]}), OK)
    codigo, registro = correr(red)
    afirmar_igual(codigo, 0, "no es una falla de hoy")
    afirmar_igual(cola(archivo), {15: 1}, "el 12 sale de la cola; el 15 sigue")
    formulario = parse_qs(red.llamadas[1].content.decode())
    afirmar_igual((formulario["chat_id"], formulario["text"]), ([ADMIN], [apodos.AVISO_ABANDONO]), "texto fijo, solo al administrador")


def test_a5_12_un_bot_anterior_sin_pendientes_se_entiende_igual(archivo):
    red = Simulado((200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual(cola(archivo), {}, "sin el campo, nada queda pendiente")


FALLAS = [(503, {}), (401, {}), (200, {"otra": 1}), (200, []), httpx.ReadTimeout(f"lento {URL}")]


@pytest.mark.parametrize("falla", FALLAS)
def test_una_falla_se_reintenta_una_vez_a_los_30_s(falla):
    red = Simulado(falla, (200, {"faltan": []}))
    afirmar_igual((correr(red)[0], esperas), (0, [30]), "el segundo intento sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15]] * 2, "los mismos ids, sin aviso")


def test_el_reintento_manda_solo_lo_que_no_quedo_entregado():
    red = Simulado((503, {"faltan": [15]}), (200, {"faltan": []}))
    afirmar_igual(correr(red)[0], 0, "sale bien")
    afirmar_igual([json.loads(p.content)["ids"] for p in red.llamadas], [[12, 15], [15]], "sin repetir el 12")


@pytest.mark.parametrize("falla", FALLAS)
def test_si_vuelve_a_fallar_avisa_a_julio_con_el_texto_fijo(falla):
    red = Simulado(falla, falla, OK)
    afirmar_igual((correr(red)[0], esperas), (1, [30]), "un solo reintento")
    afirmar_igual(len(red.llamadas), 3, "dos peticiones al bot y un aviso")
    formulario = parse_qs(red.llamadas[2].content.decode())
    afirmar_igual((formulario["chat_id"], formulario["text"]), ([ADMIN], [apodos.AVISO_FALLA]), "solo al administrador")


def test_deja_de_insistir_cuando_se_acaba_el_tiempo():
    red = Simulado(*[(200, {"faltan": [15]})] * 9)
    reloj = iter([0.0, 100.0, 131.0])
    afirmar_igual(apodos.pedir(red.cliente(), URL, SECRETO, [15], esperas.append, lambda: next(reloj)),
                  ("no alcanzó el tiempo", [15]), "lo dice, y el id queda para la próxima")
    afirmar_igual(len(red.llamadas), 2, "dos rondas")


def test_los_textos_llevan_comillas_rectas():
    for texto in (apodos.AVISO_FALLA, apodos.AVISO_ABANDONO):
        afirmar("«" not in texto and "»" not in texto, "regla del proyecto")
