"""005 · El PDF a pedido con el Postgres de prueba y Telegram simulado.

* CA-1: las cifras de un producto en un día son las de los casos de referencia.
* CA-2: las ventas por día de una categoría suman el total, al centavo, tal
  como se leen en el PDF.
* CA-3 y CA-4, de punta a punta con el rol lector.
* CA-11: el reporte general de varios días.

Todo son datos de prueba, y lo que una prueba agrega se deshace al terminar.
Las cuatro muestras de `reporte/muestras/` (y su vista en PNG) salen de aquí:

    GUARDAR_MUESTRAS=1 .venv/bin/python -m pytest db/pruebas/test_pdf_pedido.py -q -k muestras
"""

from __future__ import annotations

import io
import os
import re
import shutil
import subprocess
from datetime import date, datetime, timedelta
from decimal import Decimal
from urllib.parse import parse_qs

import pytest

import reportes_ayudas as ay
from reporte import a_pedido, firma, generar, pdf_pedido, textos_pedido
from reporte.a_pedido import ErrorPedido, Pedido
from reporte.datos import Datos
from reporte.periodos import periodo_general
from reporte.pruebas.ayudas_texto import (
    afirmar, afirmar_contiene, afirmar_dentro_de_margenes, afirmar_igual, afirmar_no_contiene,
    afirmar_sin_comillas_angulares, afirmar_sin_prohibidas, lineas_pdf, paginas, texto_pdf,
)
from reporte.pruebas.telegram_simulado import Simulado
from reportes_base import LECTOR
from test_reporte_pdf import ADMIN, CARLOS, D, DUENOS, GALLO, GT, LIMITE_BYTES, LIMITE_VISTA, MUESTRAS, TOKEN, armar_mes

JUEVES = datetime(2026, 11, 19, 10, 0, tzinfo=GT)  # «ayer» es el día de referencia, miércoles 18
LUNES, DOMINGO = date(2026, 11, 16), date(2026, 11, 22)
DOMINGO_EN_LA_NOCHE = datetime(2026, 11, 22, 22, 15, tzinfo=GT)  # «esta semana» va del lunes 16 a hoy
DICIEMBRE = datetime(2026, 12, 1, 10, 0, tzinfo=GT)  # noviembre ya terminó
SECRETO = "secreto-de-prueba-0123456789abcdef"


def _ids(con, tabla: str, *nombres: str) -> tuple[int, ...]:
    consulta = {"productos": "SELECT producto_id AS id FROM reportes.productos() WHERE nombre = %s",
                "categorias": "SELECT DISTINCT categoria_id AS id FROM reportes.productos() WHERE categoria = %s"}[tabla]
    return tuple(con.execute(consulta, (nombre,)).fetchone()["id"] for nombre in nombres)


def _pdf(con, pedido: Pedido, ahora: datetime, *, muestra: bool = False) -> bytes:
    contenido = textos_pedido.armar(a_pedido.leer(Datos(con, {}), pedido), pedido.desde, pedido.hasta, ahora,
                                    muestra=muestra)
    return pdf_pedido.dibujar(contenido)


def _gallo_de_ayer(con, *, muestra: bool = False) -> bytes:
    return _pdf(con, Pedido((GALLO,), (), D, D), JUEVES, muestra=muestra)


def _cervezas_de_la_semana(con, *, muestra: bool = False) -> bytes:
    """Esta semana, con datos inventados: el martes 17 sin ventas, un cubetazo con centavos y una pérdida."""
    categoria = ay.categoria(con, "Cervezas de prueba")
    nacional = ay.producto(con, "Cerveza nacional de prueba", categoria, precio="20.00")
    importada = ay.producto(con, "Cerveza importada de prueba", categoria, precio="30.00")
    cubetazo = ay.producto(con, "Cubetazo nacional de prueba", categoria, precio="110.50", base=nacional, factor=6)
    for producto_id, costo in ((nacional, "11.00"), (importada, "18.00")):
        ay.compra(con, producto_id, date(2026, 10, 31), 300, costo, por=CARLOS)
    for dia, ventas in {16: (9, 4, 0), 18: (12, 5, 1), 19: (14, 7, 1), 20: (26, 11, 3), 21: (31, 12, 4),
                        22: (15, 6, 0)}.items():
        fecha = date(2026, 11, dia)
        for producto_id, cantidad, precio in zip((nacional, importada, cubetazo), ventas, ("20.00", "30.00", "110.50")):
            if cantidad:
                ay.salida(con, producto_id, fecha, "venta", cantidad, precio=precio, costo="11.00", por=CARLOS,
                          ocurrido_en=datetime(2026, 11, dia, 21, 40, tzinfo=GT))
    ay.salida(con, nacional, date(2026, 11, 20), "merma", 2, costo="11.00", motivo="se quebraron", por=CARLOS,
              ocurrido_en=datetime(2026, 11, 20, 22, tzinfo=GT))
    return _pdf(con, Pedido((), (categoria,), LUNES, DOMINGO), DOMINGO_EN_LA_NOCHE, muestra=muestra)


def test_ca1_un_producto_en_un_dia(dueno):
    documento = _gallo_de_ayer(dueno)
    afirmar_contiene(texto_pdf(documento), {
        "título y período": "Gallo Ayer, miércoles 18 de noviembre",
        "ventas del período": "VENDIÓ Q500", "unidades": "UNIDADES 22",
        "el producto": "Gallo 10 10 Q200", "su presentación": "Cubetazo gallo 2 12 Q300",
        "pérdidas": "Faltó en el conteo (ya revisado) 6 Q72", "pérdidas, la otra": "Quebradas 4 Q48",
        "pie": "Generado a pedido de este chat.",
    })
    afirmar_no_contiene(texto_pdf(documento), {"ventas por día en un solo día": "VENTAS POR DÍA",
                                               "otros productos": "Michelada", "pérdidas de otros": "Gallo lata"})
    afirmar(paginas(documento) == 1, "un producto en un día cabe en una página")


def test_lo_que_queda_es_lo_de_existencias(dueno):
    filas = Datos(dueno, {}).consulta("existencias", producto_ids=[GALLO], categoria_ids=None, orden=None, limite=None)
    afirmar_contiene(texto_pdf(_gallo_de_ayer(dueno)), {"QUEDAN": f"QUEDAN {filas[0]['existencias']} hoy"})


def test_pedir_una_presentacion_es_pedir_su_producto(dueno):
    cubetazo = _ids(dueno, "productos", "Cubetazo gallo")[0]
    afirmar(_pdf(dueno, Pedido((cubetazo, GALLO), (), D, D), JUEVES) == _gallo_de_ayer(dueno),
            "Gallo y su cubetazo dan el mismo PDF que Gallo")


def test_ca2_las_ventas_por_dia_suman_el_total(dueno):
    documento = _cervezas_de_la_semana(dueno)
    lineas = lineas_pdf(documento)
    dias = [Decimal(m.group(1).replace(",", "")) for linea in lineas[lineas.index("VENTAS POR DÍA"):]
            if (m := re.fullmatch(r"(?:Lun|Mar|Mié|Jue|Vie|Sáb|Dom) \d+ Q([\d,.]+)", linea))]
    total = re.search(r"VENDIÓ Q([\d,]+\.\d\d)", texto_pdf(documento))
    afirmar_igual(len(dias), 7, "una barra por día de la semana")
    afirmar(dias[1] == 0, "el martes sin ventas sale en cero")
    afirmar(total is not None and sum(dias) == Decimal(total.group(1).replace(",", "")), "suman el total, al centavo")
    afirmar_contiene(texto_pdf(documento), {"período": "Esta semana, del lunes 16 al domingo 22"})


def _octubre(con) -> None:
    """Unas ventas de octubre, para que noviembre tenga con qué compararse (datos inventados)."""
    producto = ay.producto(con, "Cerveza de octubre de prueba", ay.categoria(con, "Octubre de prueba"), precio="22.00")
    ay.compra(con, producto, date(2026, 9, 30), 2000, "12.00", por=CARLOS)
    for dia in range(1, 32):
        fecha = date(2026, 10, dia)
        ay.salida(con, producto, fecha, "venta", 25 + dia % 5 * 4, precio="22.00", costo="12.00", por=CARLOS,
                  ocurrido_en=datetime(2026, 10, dia, 21, tzinfo=GT))


def _general(con, desde: date, hasta: date, *, muestra: bool = False) -> bytes:
    p = periodo_general(desde, hasta)
    return generar.armar_pdf(generar.leer(Datos(con, {}), p), p, muestra=muestra)[1]


def test_ca13_las_cifras_del_general_son_las_de_las_consultas(dueno):
    armar_mes(dueno)
    _octubre(dueno)
    datos, pedido = Datos(dueno, {}), Pedido((), (), date(2026, 11, 1), date(2026, 11, 30))
    nombre, documento, _ = a_pedido.armar(datos, pedido, DICIEMBRE, date(2026, 10, 1))
    afirmar_igual(nombre, "general-2026-11-01-a-2026-11-30.pdf", "el archivo")
    total = datos.una("resumen_comparado", desde=pedido.desde, hasta=pedido.hasta,
                      desde_ant=date(2026, 10, 2), hasta_ant=date(2026, 10, 31))
    cifras = [f"Q{total[m]:,.0f}" for m in ("vendio", "costo", "perdida", "ganancia")]
    antes = [f"Antes Q{total[f'{m}_ant']:,.0f}" for m in ("vendio", "costo", "perdida", "ganancia")]
    afirmar(total["vendio"] > 0 and total["vendio_ant"] > 0, "hay con qué comparar")
    afirmar_contiene(texto_pdf(documento), {
        "título": "REPORTE GENERAL DEL DOMINGO 1 AL LUNES 30 DE NOVIEMBRE DE 2026",
        "la cuenta": "{} − {} − {} = {}".format(*cifras), "el período anterior": " ".join(antes)})


def test_ca13_las_semanas_suman_el_total_al_centavo(dueno):
    armar_mes(dueno)
    _octubre(dueno)
    datos, rango = Datos(dueno, {}), dict(desde=date(2026, 10, 7), hasta=date(2026, 12, 1))
    semanas = datos.consulta("resumen_por_semana", **rango)
    afirmar_igual((semanas[0]["desde"], semanas[-1]["hasta"], len(semanas)), (*rango.values(), 9), "recortadas al rango")
    afirmar_igual(sum(s["vendio"] for s in semanas), datos.una("resumen", **rango)["vendio"], "suman el total")
    afirmar_contiene(texto_pdf(_general(dueno, **rango)), {"una barra por semana": "VENTAS DE CADA SEMANA 7 al 11 oct Q"})


def test_un_dia_sin_ventas(dueno):
    texto = texto_pdf(_pdf(dueno, Pedido((GALLO,), (), date(2026, 11, 19), date(2026, 11, 19)), JUEVES))
    afirmar_contiene(texto, {"período": "Hoy, jueves 19 de noviembre", "vendió": "VENDIÓ Q0",
                             "ventas": "Este día no hay ventas registradas.",
                             "pérdidas": "Este día no se registró nada perdido."})


def test_92_dias_de_varias_categorias_dentro_de_los_margenes(dueno):
    armar_mes(dueno)
    categorias = _ids(dueno, "categorias", "Cervezas de prueba", "Gaseosas de prueba", "Comida de prueba")
    documento = _pdf(dueno, Pedido((), categorias, date(2026, 9, 1), date(2026, 12, 1)), JUEVES)
    afirmar_dentro_de_margenes(documento, "92 días")
    afirmar(len(documento) < LIMITE_BYTES, "pesa menos de 400 KB")
    afirmar_sin_comillas_angulares(texto_pdf(documento), "92 días")
    afirmar_sin_prohibidas(texto_pdf(documento), "92 días")


@pytest.mark.parametrize("pedido", [Pedido((999999,), (), D, D), Pedido((), (999999,), D, D)],
                         ids=["producto", "categoría"])
def test_un_id_que_no_existe_no_da_un_pdf_vacio(dueno, pedido):
    with pytest.raises(ErrorPedido):
        a_pedido.leer(Datos(dueno, {}), pedido)


# ------------------------------------------------------------------ de punta a punta con el rol lector


def _entorno(url: str, productos: str, chat: str, dia: date = D, dias: int = 1) -> dict:
    entradas = {"productos": productos, "categorias": "", "desde": (dia - timedelta(dias - 1)).isoformat(), "hasta": dia.isoformat(),
                "emitido": firma.escribir_emitido(JUEVES), "destino_ref": firma.referencia(SECRETO, chat),
                "pedido_id": "pedido-de-prueba-00001"}
    # El reclamo del pedido (auditoría A5-13) lo contesta el bot simulado de `Simulado`.
    return {"REPORTES_DATABASE_URL": url, "REPORTES_ROL": LECTOR, "TELEGRAM_BOT_TOKEN": TOKEN,
            "BOT_INTERNO_URL": "https://bot.ejemplo/interno/proponer", "INTERNO_SECRETO": "interno-de-prueba",
            "TELEGRAM_CHAT_ID_ADMIN": ADMIN, "TELEGRAM_CHAT_IDS": ",".join(DUENOS), "PDF_FIRMA_SECRETO": SECRETO,
            "ENTRADA_FIRMA": firma.firmar(SECRETO, entradas),
            **{f"ENTRADA_{k.upper()}": v for k, v in entradas.items()}}


@pytest.mark.parametrize(("productos", "dia", "dias", "esperado"), [
    (str(GALLO), D, 1, "VENTAS POR PRESENTACIÓN"), ("", D, 1, "REPORTE DEL DÍA"),
    ("", D + timedelta(1), 2, "REPORTE GENERAL DEL MIÉRCOLES 18 AL JUEVES 19"),
], ids=["un producto", "el reporte diario", "el reporte general"])
def test_llega_solo_al_chat_que_lo_pidio(entorno, productos, dia, dias, esperado):
    telegram, salida = Simulado(), io.StringIO()
    codigo = a_pedido.main(entorno=_entorno(entorno.lector, productos, DUENOS[1], dia, dias), ahora=JUEVES,
                           cliente_http=telegram.cliente(), esperar=lambda _s: None, salida=salida)
    afirmar(codigo == 0, "termina bien")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendDocument"], "un solo documento")
    cuerpo = telegram.llamadas[0].read()
    afirmar(DUENOS[1].encode() in cuerpo and DUENOS[0].encode() not in cuerpo and ADMIN.encode() not in cuerpo,
            "solo el chat que lo pidió")
    afirmar_contiene(texto_pdf(re.search(rb"%PDF.*%%EOF", cuerpo, re.S).group(0)), {"el PDF pedido": esperado})
    registro = salida.getvalue()
    afirmar(all(s not in registro for s in (entorno.lector, TOKEN, SECRETO, ADMIN, *DUENOS, "Gallo", "Q")),
            "registro sin secretos, chats, nombres ni cifras")


def test_a4a_07_una_categoria_pedida_sin_ventas(dueno):
    """`ventas_por_categoria.sql` no trae filas de una categoría sin ventas: el PDF lo dice, sin ceros propios."""
    con_ventas = dueno.execute("SELECT categoria_id AS id, categoria FROM reportes.productos() WHERE producto_id = %s",
                               (GALLO,)).fetchone()
    vacia = ay.categoria(dueno, "Categoría quieta de prueba")
    ay.producto(dueno, "Producto quieto de prueba", vacia, precio="10.00")
    pedido = Pedido((), (con_ventas["id"], vacia), D, D)
    leido = a_pedido.leer(Datos(dueno, {}), pedido)
    afirmar_igual({f["categoria_id"] for f in leido["ventas"]}, {con_ventas["id"]}, "la consulta solo trae la que vendió")
    texto = texto_pdf(_pdf(dueno, pedido, JUEVES))
    afirmar_contiene(texto, {"la categoría sin ventas": "Categoría quieta de prueba Sin ventas registradas"})
    afirmar_no_contiene(texto, {"un cero inventado": "Categoría quieta de prueba 0",
                                "un importe inventado": "Categoría quieta de prueba Q0"})


# ------------------------------------------------------------------ A4a-03: fechas sin datos


def test_a4a_03_el_primer_dia_con_datos(dueno):
    datos = Datos(dueno, {})
    primero = datos.primer_dia()
    afirmar(primero is not None and primero <= D, "los casos de referencia tienen un primer día")
    dias = datos.consulta("resumen_por_dia", desde=primero - timedelta(days=30), hasta=primero)
    afirmar_igual([f["con_datos"] for f in dias], [False] * 30 + [True], "ese día tiene datos y los 30 anteriores no")
    for funcion in ("ventas", "perdidas"):
        antes = dueno.execute(f"SELECT count(*) AS n FROM reportes.{funcion}('-infinity'::date, %s::date - 1)",
                              (primero,)).fetchone()["n"]
        afirmar_igual(antes, 0, f"nada en {funcion} antes de ese día")
    ay.salida(dueno, GALLO, primero - timedelta(days=400), "merma", 1, costo="12.00", motivo="de prueba", por=CARLOS)
    afirmar_igual(datos.primer_dia(), primero - timedelta(days=400), "una pérdida más antigua lo mueve")


@pytest.mark.parametrize("productos", [str(GALLO), ""], ids=["un producto", "el reporte diario"])
@pytest.mark.parametrize("dia", [date(2000, 1, 1), JUEVES.date() + timedelta(days=1)], ids=["el año 2000", "mañana"])
def test_a4a_03_sin_datos_llega_un_texto_y_no_un_pdf(entorno, dueno, productos, dia):
    """Con el rol lector, de punta a punta: antes salía un PDF con VENDIÓ Q0."""
    primero = Datos(dueno, {}).primer_dia()
    telegram, salida = Simulado(), io.StringIO()
    codigo = a_pedido.main(entorno=_entorno(entorno.lector, productos, DUENOS[1], dia), ahora=JUEVES,
                           cliente_http=telegram.cliente(), esperar=lambda _s: None, salida=salida)
    afirmar(codigo == 0, "no es una falla")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendMessage"], "un texto y ningún PDF")
    campos = parse_qs(telegram.llamadas[0].read().decode())
    afirmar_igual((campos["chat_id"], campos["text"]), ([DUENOS[1]], [a_pedido.texto_sin_datos(primero)]),
                  "el texto fijo con el primer día, solo al chat que lo pidió")
    afirmar(a_pedido.texto_sin_datos(primero).startswith("No hay datos para esas fechas. El primer día con datos es el "),
            "con la fecha")


# ------------------------------------------------------------------ muestras para Julio


def _muestras_de_productos(con) -> dict[str, bytes]:
    return {"muestra-6-a-pedido-un-producto-un-dia": _gallo_de_ayer(con, muestra=True),
            "muestra-7-a-pedido-una-categoria-una-semana": _cervezas_de_la_semana(con, muestra=True)}


def _muestras_generales(con) -> dict[str, bytes]:
    armar_mes(con)
    _octubre(con)
    return {"muestra-8-general-una-semana": _general(con, date(2026, 11, 23), date(2026, 11, 29), muestra=True),
            "muestra-9-general-un-mes": _general(con, date(2026, 11, 1), date(2026, 11, 30), muestra=True)}


# ------------------------------------------------------------------ R11: un período sin movimientos


@pytest.mark.parametrize(("productos", "dias"), [(str(GALLO), 1), ("", 1)], ids=["un producto", "el reporte diario"])
def test_r11_un_periodo_sin_movimientos_recibe_un_texto_y_no_un_pdf_vacio(entorno, dueno, productos, dias):
    """Con el rol lector, de punta a punta: «hoy» (jueves 19) todavía no tiene ni una venta ni una pérdida."""
    hoy = JUEVES.date()
    datos = Datos(dueno, {})
    afirmar_igual(datos.una("resumen", desde=hoy, hasta=hoy)["dias_con_datos"], 0, "la base dice que no hay movimientos")
    ultimo = datos.una("corte")["ultimo_en_servidor"]
    telegram, salida = Simulado(), io.StringIO()
    codigo = a_pedido.main(entorno=_entorno(entorno.lector, productos, DUENOS[1], hoy, dias), ahora=JUEVES,
                           cliente_http=telegram.cliente(), esperar=lambda _s: None, salida=salida)
    afirmar(codigo == 0, "no es una falla")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendMessage"], "un texto y ningún PDF")
    campos = parse_qs(telegram.llamadas[0].read().decode())
    esperado = a_pedido.texto_sin_movimientos(ultimo, hoy)
    afirmar_igual((campos["chat_id"], campos["text"]), ([DUENOS[1]], [esperado]), "solo al chat que lo pidió")
    afirmar(esperado.startswith("No hay movimientos registrados en ese período todavía. Lo último llegó "),
            "con la hora del último dato de la base")
    registro = salida.getvalue()
    afirmar(all(s not in registro for s in (entorno.lector, TOKEN, SECRETO, ADMIN, *DUENOS, "Gallo", "Q", "p. m.")),
            "registro sin secretos, chats, nombres, cifras ni la hora")


def test_r11_con_un_solo_movimiento_en_el_periodo_si_hay_pdf(entorno):
    """El miércoles 18 tiene ventas: el período del 18 al 19 tiene movimientos, aunque el 19 esté vacío."""
    telegram = Simulado()
    codigo = a_pedido.main(entorno=_entorno(entorno.lector, str(GALLO), DUENOS[1], JUEVES.date(), 2), ahora=JUEVES,
                           cliente_http=telegram.cliente(), esperar=lambda _s: None, salida=io.StringIO())
    afirmar(codigo == 0, "termina bien")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendDocument"], "llega el PDF")


@pytest.mark.skipif(os.environ.get("GUARDAR_MUESTRAS") != "1", reason="solo con GUARDAR_MUESTRAS=1")
@pytest.mark.parametrize("armar", [_muestras_de_productos, _muestras_generales])
def test_guardar_muestras(dueno, armar):
    """Las 4 muestras del PDF a pedido, con datos inventados (nunca de la base real)."""
    pdftoppm = shutil.which("pdftoppm")
    for nombre, documento in armar(dueno).items():
        afirmar_dentro_de_margenes(documento, nombre)
        afirmar_sin_comillas_angulares(texto_pdf(documento), nombre)
        (MUESTRAS / f"{nombre}.pdf").write_bytes(documento)
        if pdftoppm:
            subprocess.run([pdftoppm, "-png", "-r", "80", "-f", "1", "-l", "1", "-singlefile",
                            str(MUESTRAS / f"{nombre}.pdf"), str(MUESTRAS / "vista" / nombre)], check=True)
            afirmar((MUESTRAS / "vista" / f"{nombre}.png").stat().st_size < LIMITE_VISTA, f"{nombre}.png")


@pytest.mark.parametrize("dias", [2, 7, 31, 32, 92])
def test_a4b_desglose_general_con_centavos(dueno, dias):
    """De la auditoría A4b: los días y las semanas del general suman el total, al centavo."""
    fin = date(2026, 11, 30)
    inicio = fin - timedelta(days=dias - 1)
    producto = ay.producto(dueno, "Fixture A4b", ay.categoria(dueno, "Fixture A4b"))
    for dia in (inicio, fin):
        ay.salida(dueno, producto, dia, "venta", 1, precio="13.41", costo="1.00", por=CARLOS)
    datos = Datos(dueno, {})
    rango = dict(desde=inicio, hasta=fin)
    total = datos.una("resumen", **rango)["vendio"]
    assert total >= Decimal("26.82")
    for consulta in ("resumen_por_dia", "resumen_por_semana"):
        assert sum(f["vendio"] for f in datos.consulta(consulta, **rango)) == total
