"""002-T5 · `reporte/textos.py`: dinero, fechas, horas y frases de «Para revisar».

Los datos son de prueba. Aun así, las comparaciones de texto usan
`ayudas_texto`, que al fallar no imprimen el texto (spec R7).
"""

from __future__ import annotations

import inspect
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from reporte import textos
from reporte.pruebas import datos_prueba as dp
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual, afirmar_sin_prohibidas

Q = Decimal
D = dp.D
MENOS = "−"
NB = " "


# ------------------------------------------------------------------ dinero


@pytest.mark.parametrize(
    ("valor", "centavos", "esperado"),
    [
        ("1234.00", None, "Q1,234"),
        ("1234.50", None, "Q1,234.50"),
        ("1234.00", True, "Q1,234.00"),
        ("0.00", None, "Q0"),
        ("-50.00", None, f"{MENOS}Q50"),
        ("-0.75", None, f"{MENOS}Q0.75"),
        ("1234567.05", None, "Q1,234,567.05"),
    ],
)
def test_dinero(valor, centavos, esperado):
    afirmar_igual(textos.dinero(Q(valor), centavos), esperado, f"dinero de un caso de {valor[:1]}…")


def test_un_bloque_con_centavos_los_lleva_en_todas_sus_cifras():
    afirmar(not textos.con_centavos(Q("575.00"), Q("309.00"), None), "bloque entero sin centavos")
    afirmar(textos.con_centavos(Q("575.00"), Q("0.50")), "bloque con una cifra con centavos")
    afirmar_igual(textos.resta(Q("309.00"), True), f"{MENOS} Q309.00", "resta con centavos")


def test_el_dinero_no_acepta_flotantes():
    with pytest.raises(TypeError):
        textos.dinero(1.5)


@pytest.mark.parametrize(("pct", "esperado"), [(12, "+12%"), (-5, f"{MENOS}5%"), (0, "0%")])
def test_porcentaje(pct, esperado):
    afirmar_igual(textos.porcentaje(pct), esperado, "porcentaje")


# ------------------------------------------------------------------ fechas y horas


def test_fechas_en_espanol():
    afirmar_igual(textos.fecha_larga(D), "Miércoles 18 de noviembre de 2026", "fecha larga")
    afirmar_igual(textos.dia_mes(date(2026, 11, 19)), "jueves 19 de noviembre", "día y mes")
    afirmar_igual(textos.dia_corto(date(2026, 11, 16), D), "lunes 16", "día corto, mismo mes")
    afirmar_igual(textos.dia_corto(date(2026, 10, 30), D), "viernes 30 de octubre", "día corto, otro mes")
    afirmar_igual(textos.dia_corto(date(2025, 12, 31), date(2026, 1, 2)), "miércoles 31 de diciembre de 2025",
                  "día corto, otro año")


@pytest.mark.parametrize(
    ("h", "m", "esperado"),
    [(0, 5, f"12:05{NB}a.{NB}m."), (2, 15, f"2:15{NB}a.{NB}m."), (11, 59, f"11:59{NB}a.{NB}m."),
     (12, 0, f"12:00{NB}p.{NB}m."), (23, 48, f"11:48{NB}p.{NB}m.")],
)
def test_horas(h, m, esperado):
    afirmar_igual(textos.hora(dp.hora(D, h, m)), esperado, f"hora {h}:{m:02d}")


def test_la_hora_es_la_de_guatemala_aunque_llegue_en_utc():
    utc = datetime(2026, 11, 19, 5, 48, tzinfo=timezone.utc)  # 23:48 del 18 en Guatemala
    afirmar_igual(textos.hora(utc), f"11:48{NB}p.{NB}m.", "hora convertida a Guatemala")
    with pytest.raises(ValueError):
        textos.hora(datetime(2026, 11, 18, 23, 48))


def test_no_depende_del_locale():
    fuente = inspect.getsource(textos)
    afirmar("import locale" not in fuente and ".strftime(" not in fuente, "textos.py no usa locale ni strftime")


# ------------------------------------------------------------------ frases (plan §4)


def _frase(fila):
    return textos.frase_revisar(fila, D)


def test_venta_eliminada():
    fila = dp.revisar("venta_eliminada", 1, 1, momento=dp.hora(D, 23, 48), producto="Michelada", cantidad=3,
                      monto="105.00", quien="Ana López", motivo="se registró dos veces",
                      detalle={"registro": "venta"})
    afirmar_igual(_frase(fila), "Se borró una venta de 3 Michelada (Q105). La borró Ana López a las "
                  f"11:48{NB}p.{NB}m. y escribió: «se registró dos veces».", "venta_eliminada")


def test_registro_editado():
    fila = dp.revisar("registro_editado", 1, 1, momento=dp.hora(D, 21, 2), producto="Gallo", cantidad=10,
                      quien="Ana López", motivo="me equivoqué",
                      detalle={"registro": "venta", "cambios": ["cantidad"], "antes": {"cantidad": 10},
                               "despues": {"cantidad": 6}})
    afirmar_igual(_frase(fila), "Se cambió una venta de Gallo: de 10 a 6 unidades. Lo hizo Ana López a las "
                  f"9:02{NB}p.{NB}m.: «me equivoqué».", "registro_editado")


def test_registro_editado_con_varios_cambios():
    fila = dp.revisar("registro_editado", 1, 1, momento=dp.hora(D, 21, 2), producto="Gallo", quien="Ana",
                      detalle={"registro": "venta", "cambios": ["cantidad", "fecha", "precio_venta_unitario"],
                               "antes": {"cantidad": 10, "precio_venta_unitario": "20.00", "fecha": "2026-11-17"},
                               "despues": {"cantidad": 1, "precio_venta_unitario": "18.50",
                                           "fecha": "2026-11-18"}})
    afirmar_igual(_frase(fila), "Se cambió una venta de Gallo: de 10 a 1 unidad; el precio, de Q20 a Q18.50; "
                  f"la fecha, del martes 17 al miércoles 18. Lo hizo Ana a las 9:02{NB}p.{NB}m.",
                  "registro_editado con varios cambios")


def test_faltante_y_sobrante_sin_revisar():
    base = dict(producto="Gallo", quien="Carlos", detalle={"fecha_conteo": "2026-11-16"}, abierto=True)
    afirmar_igual(_frase(dp.revisar("faltante_sin_revisar", 3, 1, cantidad=3, monto="36.00", **base)),
                  "En el conteo del lunes 16 faltan 3 Gallo (Q36). Todavía no se ha revisado, por eso no está "
                  "sumado en la pérdida.", "faltante_sin_revisar")
    afirmar_igual(_frase(dp.revisar("sobrante_sin_revisar", 3, 1, cantidad=2, monto="24.00", **base)),
                  "En el conteo del lunes 16 sobran 2 Gallo. Todavía no se ha revisado.", "sobrante_sin_revisar")
    afirmar_igual(_frase(dp.revisar("faltante_sin_revisar", 3, 1, cantidad=1, monto="12.00", **base)),
                  "En el conteo del lunes 16 falta 1 Gallo (Q12). Todavía no se ha revisado, por eso no está "
                  "sumado en la pérdida.", "faltante_sin_revisar de 1")


def test_descartado_reducido_y_revisar_de_nuevo():
    descartado = dp.revisar("faltante_descartado", 2, 1, producto="Gallo lata", cantidad=1, monto="9.00",
                            quien="Ana López", motivo="(nota)", detalle={"fecha_conteo": "2026-11-16"})
    afirmar_igual(_frase(descartado), "Se revisó un faltante de 1 Gallo lata del lunes 16 y se decidió no "
                  "contarlo. Lo hizo Ana López: «(nota)».", "faltante_descartado")
    reducido = dp.revisar("faltante_reducido", 2, 1, producto="Gallo", cantidad=6, monto="48.00",
                          quien="Ana López", detalle={"fecha_conteo": "2026-11-16", "cantidad_confirmada": 2})
    afirmar_igual(_frase(reducido), "En el conteo del lunes 16 faltaban 6 Gallo, pero solo se confirmaron 2. "
                  "Lo hizo Ana López.", "faltante_reducido")
    reducido["detalle"]["cantidad_confirmada"] = 0
    afirmar(_frase(reducido).startswith("En el conteo del lunes 16 faltaban 6 Gallo, pero no se confirmó ninguno."),
            "faltante_reducido a cero")
    de_nuevo = dp.revisar("revisar_de_nuevo", 4, 1, producto="Gallo", cantidad=3,
                          detalle={"fecha_conteo": "2026-11-16", "diferencia": -3})
    afirmar_igual(_frase(de_nuevo), "El faltante de Gallo del lunes 16 cambió porque llegaron registros "
                  "atrasados. Hay que volver a revisarlo.", "revisar_de_nuevo")


def test_registro_eliminado_no_dice_ajuste():
    fila = dp.revisar("registro_eliminado", 1, 1, momento=dp.hora(D, 20), producto="Gallo", cantidad=6,
                      monto="72.00", quien="Ana", motivo="", detalle={"registro": "ajuste"})
    afirmar_igual(_frase(fila), f"Se borró un faltante confirmado de 6 Gallo (Q72). Lo hizo Ana a las "
                  f"8:00{NB}p.{NB}m.", "registro_eliminado de un faltante confirmado")


def test_reloj_mal_puesto_en_una_sola_frase():
    una = [dp.revisar("reloj_mal_puesto", 5, 1, detalle={"registro": "venta"})]
    afirmar_igual(textos.frase_reloj(una), "Una venta se registró con la hora de la computadora mal puesta.",
                  "reloj, una")
    varias = una * 2 + [dp.revisar("reloj_mal_puesto", 5, 3, detalle={"registro": "compra"})]
    afirmar_igual(textos.frase_reloj(varias), "2 ventas y 1 compra se registraron con la hora de la "
                  "computadora mal puesta.", "reloj, varias")


def test_registro_tardio_de_ventas_y_de_perdida():
    martes, lunes = date(2026, 11, 24), date(2026, 11, 23)
    ventas = dp.tardio("venta", lunes, "Ana López", 5, 7, "363.00", dp.hora(martes, 11, 2), dp.hora(martes, 11, 52))
    afirmar_igual(textos.frase_tardio(ventas, martes),
                  f"El martes 24, entre las 11:02 y las 11:52{NB}a.{NB}m., Ana López registró 5 ventas del lunes "
                  "23 (Q363). Llegaron después del reporte de ese día, así que no aparecen en él.",
                  "registro_tardio de 5 ventas")
    merma = dp.tardio("merma", lunes, "Ana López", 1, 1, "40.00", dp.hora(martes, 9, 10), dp.hora(martes, 9, 10))
    afirmar_igual(textos.frase_tardio(merma, martes),
                  f"El martes 24 a las 9:10{NB}a.{NB}m., Ana López registró una pérdida del lunes 23 (Q40). "
                  "Llegó después del reporte de ese día.", "registro_tardio de una pérdida")


def test_registro_tardio_entre_dos_dias_y_entre_a_m_y_p_m():
    martes = date(2026, 11, 24)
    noche = dp.tardio("venta", date(2026, 11, 23), "Ana", 2, 2, "40.00", dp.hora(martes, 23, 30),
                      dp.hora(martes + timedelta(1), 1, 5))
    afirmar(textos.frase_tardio(noche, martes).startswith(
        f"Entre el martes 24 a las 11:30{NB}p.{NB}m. y el miércoles 25 a las 1:05{NB}a.{NB}m., Ana registró "
        "2 ventas"), "tardío que cruza la medianoche")
    mediodia = dp.tardio("venta", date(2026, 11, 23), "Ana", 2, 2, "40.00", dp.hora(martes, 11, 30),
                         dp.hora(martes, 12, 10))
    afirmar(textos.frase_tardio(mediodia, martes).startswith(
        f"El martes 24, entre las 11:30{NB}a.{NB}m. y las 12:10{NB}p.{NB}m.,"), "tardío entre a. m. y p. m.")


def test_orden_de_para_revisar():
    """Borrados y cambios → atrasados → descartados y reducidos → sin revisar → de nuevo → reloj."""
    leido = dp.extremo()
    frases = textos.ordenar_revisar(leido["revisar"], leido["tardios"], D)
    afirmar(len(frases) == 12, "12 frases")
    inicios = [f.split(" ", 3)[:3] for f in frases]
    esperado = [
        ["Se", "borró", "una"], ["Se", "cambió", "una"], ["Se", "borró", "una"], ["Se", "cambió", "una"],
        ["El", "miércoles", "18,"], ["El", "miércoles", "18"],
    ]
    afirmar_igual(inicios[:6], esperado, "primero borrados y cambios, luego los atrasados por monto")
    afirmar(frases[6].startswith("Se revisó un faltante") and frases[7].startswith("En el conteo del lunes 16 faltaban"),
            "luego descartados y reducidos")
    afirmar(frases[8].startswith("En el conteo") and frases[9].startswith("En el conteo"), "luego sin revisar")
    afirmar(frases[10].startswith("El faltante"), "luego revisar de nuevo")
    afirmar(frases[11].endswith("con la hora de la computadora mal puesta."), "el reloj al final")


# ------------------------------------------------------------------ palabras prohibidas


@pytest.mark.parametrize(
    ("entrada", "esperado"),
    [
        ("Merma por rotura", "Pérdida por rotura"),
        ("se registraron dos MERMAS", "se registraron dos PÉRDIDAS"),
        ("Ajuste confirmado por revisión de la discrepancia #2", "Corrección confirmado por revisión de la diferencia #2"),
        ("sin stock", "sin existencias"),
        ("valor teórico", "valor del sistema"),
        ("quebradas", "quebradas"),
        ("", ""),
        (None, ""),
    ],
)
def test_limpiar_texto_libre(entrada, esperado):
    afirmar_igual(textos.limpiar(entrada), esperado, "texto libre limpio")


def test_ninguna_frase_tiene_palabras_prohibidas():
    leido = dp.extremo()
    for fila in leido["revisar"]:
        fila["motivo"] = "merma por ajuste del stock teórico"
    leido["perdidas"][0]["motivo"] = "MERMA"
    contenido = textos.armar_diario(leido, D)
    todo = " ".join([
        contenido.ganancia, contenido.perdida, contenido.productos_y_comparacion, contenido.gastos,
        contenido.perdidas_titulo, contenido.perdidas_nota, contenido.pie, contenido.leyenda,
        *(r.texto for r in contenido.perdidas), *(r.texto for r in contenido.calculo),
        *contenido.revisar, contenido.resto_revisar(5),
    ])
    afirmar_sin_prohibidas(todo, "frases del día extremo")


# ------------------------------------------------------------------ armar el día (R1: solo formato)


def test_armar_el_dia_de_referencia():
    k = textos.armar_diario(dp.referencia(), D)
    afirmar_igual((k.ganancia, k.perdida, k.vendio), ("Q146", "Q120", "Q575"), "cifras de las tarjetas")
    afirmar_igual([r.valor for r in k.calculo], ["Q575", f"{MENOS} Q309", f"{MENOS} Q120"], "cuenta")
    afirmar_igual(k.ganancia_renglon.valor, "Q146", "ganancia de la cuenta")
    afirmar_igual(k.productos_y_comparacion, "17 productos · El miércoles pasado no hubo ventas registradas",
                  "la semana pasada vendió Q0: sin «QX más que…» ni porcentaje")
    afirmar_igual(k.tono_comparacion, "gris", "sin ventas la semana pasada no es ni bueno ni malo")
    afirmar_igual(k.leyenda, "Miércoles 18: ganancia Q146 · pérdida Q120 · 4 cosas para revisar", "leyenda")
    afirmar(k.sin_ventas is None and not k.ganancia_negativa, "día normal")
    afirmar_igual(textos.nombre_archivo(D), "reporte-2026-11-18.pdf", "nombre del archivo")


def test_no_recalcula_nada_aunque_las_cifras_no_cuadren():
    """R1: si SQL dijera una ganancia que no cuadra, el PDF la muestra tal cual."""
    leido = dp.referencia()
    leido["comparado"] = dp.comparado("100.00", "10.00", "10.00", "5.00", vendio_ant="50.00", vendio_dif="7.00",
                                     vendio_pct=3)
    k = textos.armar_diario(leido, D)
    afirmar_igual((k.ganancia, k.vendio), ("Q5", "Q100"), "cifras tal como llegan")
    afirmar(" Q7 más " in k.productos_y_comparacion and "(+3%)" in k.productos_y_comparacion,
            "diferencia y porcentaje tal como llegan")


def test_comparacion_menos_igual_y_con_porcentaje():
    menos = dp.comparado("900.00", vendio_ant="1000.00", vendio_pct=-10)
    k = textos.armar_diario({**dp.referencia(), "comparado": menos}, D)
    afirmar(k.productos_y_comparacion.endswith(f"Q100 menos que el miércoles pasado ({MENOS}10%)")
            and k.tono_comparacion == "rojo", "vendió menos")
    igual = dp.comparado("575.00", vendio_ant="575.00", vendio_pct=0)
    k = textos.armar_diario({**dp.referencia(), "comparado": igual}, D)
    afirmar(k.productos_y_comparacion.endswith("igual que el miércoles pasado") and k.tono_comparacion == "gris",
            "vendió igual")


def test_dia_sin_ventas_y_ganancia_negativa():
    k = textos.armar_diario(dp.sin_ventas(), D)
    afirmar_igual(k.sin_ventas, "No hay ventas registradas para el miércoles 18. Si el bar abrió, puede que las "
                  "ventas no hayan llegado al sistema.", "aviso de día sin ventas")
    k = textos.armar_diario(dp.extremo(), D)
    afirmar(k.ganancia_negativa and k.ganancia == f"{MENOS}Q1,245.75", "ganancia negativa con signo menos")
    afirmar(k.ganancia_renglon.tono == "rojo", "ganancia negativa en rojo en la cuenta")
    afirmar_igual(k.calculo[0].valor, "Q1,234.50", "con centavos, todo el bloque con dos decimales")
    afirmar_igual(k.vendio, "Q1,234.50", "mismo formato en «Vendió en total»")


def test_perdidas_con_faltante_confirmado_y_confirmadas_despues():
    leido = dp.referencia()
    leido["confirmadas"] = [{"producto": "Gallo", "cantidad": 2, "costo": Q("24.00"), "fecha": date(2026, 11, 16)}]
    k = textos.armar_diario(leido, D)
    afirmar_igual([r.texto for r in k.perdidas], [
        "6 Gallo que faltaron en el conteo (ya revisado)",
        "4 Gallo: quebradas",
        "2 Gallo que faltaron en el conteo del lunes 16, confirmado este día (ya sumado a ese día)",
    ], "renglones de lo que se perdió")
    afirmar_igual(k.perdidas_titulo, "Lo que se perdió (Q120)", "el total no suma lo confirmado después")
    afirmar_igual(k.perdidas[-1].tono, "gris", "lo confirmado después va en gris")
