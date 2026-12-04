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
from reporte.periodos import periodo, periodo_general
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
                  f"11:48{NB}p.{NB}m. y escribió: se registró dos veces.", "venta_eliminada")


def test_registro_editado():
    fila = dp.revisar("registro_editado", 1, 1, momento=dp.hora(D, 21, 2), producto="Gallo", cantidad=10,
                      quien="Ana López", motivo="me equivoqué",
                      detalle={"registro": "venta", "cambios": ["cantidad"], "antes": {"cantidad": 10},
                               "despues": {"cantidad": 6}})
    afirmar_igual(_frase(fila), "Se cambió una venta de Gallo: de 10 a 6 unidades. Lo hizo Ana López a las "
                  f"9:02{NB}p.{NB}m.: me equivoqué.", "registro_editado")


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


def test_un_faltante_sin_monto_dice_sin_valorar():
    """001 T42: la base no pudo valorarlo (A14). La frase lo dice donde iría el monto."""
    base = dict(producto="Gallo", quien="Carlos", detalle={"fecha_conteo": "2026-11-16"}, abierto=True)
    afirmar_igual(_frase(dp.revisar("faltante_sin_revisar", 3, 1, cantidad=3, monto=None, **base)),
                  "En el conteo del lunes 16 faltan 3 Gallo (sin valorar). Todavía no se ha revisado, por eso no "
                  "está sumado en la pérdida.", "sin monto")
    cero = _frase(dp.revisar("faltante_sin_revisar", 3, 1, cantidad=3, monto="0.00", **base))
    afirmar("(Q0)" in cero and "sin valorar" not in cero, "un monto de cero sí es un valor: no es lo mismo que nulo")
    # Las demás frases de una discrepancia nunca llevan monto: sin monto quedan igual.
    for tipo, prioridad in (("sobrante_sin_revisar", 3), ("revisar_de_nuevo", 4), ("faltante_descartado", 2),
                            ("faltante_reducido", 2)):
        con = _frase(dp.revisar(tipo, prioridad, 1, cantidad=3, monto="36.00", **base))
        sin = _frase(dp.revisar(tipo, prioridad, 1, cantidad=3, monto=None, **base))
        afirmar(con == sin and "sin valorar" not in sin, "no cambia")


def test_descartado_reducido_y_revisar_de_nuevo():
    descartado = dp.revisar("faltante_descartado", 2, 1, producto="Gallo lata", cantidad=1, monto="9.00",
                            quien="Ana López", motivo="(nota)", detalle={"fecha_conteo": "2026-11-16"})
    afirmar_igual(_frase(descartado), "Se revisó un faltante de 1 Gallo lata del lunes 16 y se decidió no "
                  "contarlo. Lo hizo Ana López: (nota).", "faltante_descartado")
    reducido = dp.revisar("faltante_reducido", 2, 1, producto="Gallo", cantidad=6, monto="48.00",
                          quien="Ana López", detalle={"fecha_conteo": "2026-11-16", "cantidad_confirmada": 2})
    afirmar_igual(_frase(reducido), "En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo se confirmaron 2. "
                  "Lo cerró Ana López.", "faltante_reducido")
    reducido["detalle"]["cantidad_confirmada"] = 0
    afirmar_igual(_frase(reducido), "En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo no se confirmó ninguno. "
                  "Lo cerró Ana López.", "faltante_reducido a cero")
    reducido["detalle"]["cantidad_confirmada"] = 1
    afirmar_igual(_frase(dict(reducido, motivo="Se encontró una caja.")),
                  "En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo se confirmó 1. "
                  "Lo cerró Ana López: Se encontró una caja.", "faltante_reducido con nota")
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
    leido["categorias"][0]["categoria"] = "Mermas varias"
    k = textos.armar_diario(leido, D)
    todo = " ".join([
        k.titulo, k.periodo_texto, k.titulo_corto, k.gastos, k.grafico_titulo, k.perdidas_titulo, k.perdidas_nota,
        k.pie, k.leyenda, k.se_acaba_nota, k.mas_vendido_vacio, k.menos_vendido_vacio, k.categorias_vacio,
        k.se_acaba_vacio, k.perdidas_vacio, k.remite_a_pagina_4(), *k.importante(), *k.destacados,
        *(t.titulo + " " + t.valor + " " + t.nota for t in k.tarjetas), *(e + " " + v for e, v in k.calculo),
        *(" ".join(f.celdas) for f in (*k.mas_vendido, *k.menos_vendido, *k.se_acaba, *k.perdidas)),
        *(c.categoria for c in k.categorias), *k.revisar, textos.resto(30, 5),
    ])
    afirmar_sin_prohibidas(todo, "frases del día extremo")


# ------------------------------------------------------------------ armar el día (R1: solo formato)


def _tarjetas(k):
    return {t.titulo: t for t in k.tarjetas}


def test_armar_el_dia_de_referencia():
    k = textos.armar_diario(dp.referencia(), D)
    tarjetas = _tarjetas(k)
    afirmar_igual([(t.titulo, t.valor) for t in k.tarjetas],
                  [("VENDIÓ", "Q575"), ("GANANCIA", "Q146"), ("PÉRDIDAS", "Q120")],
                  "las tres tarjetas")
    afirmar_igual([v for _e, v in k.calculo], ["Q575", "Q309", "Q120", "Q146"], "cuenta")
    afirmar_igual(tarjetas["VENDIÓ"].nota, "17 productos · El miércoles pasado no hubo ventas registradas",
                  "la semana pasada vendió Q0: sin «QX más que…» ni porcentaje")
    afirmar_igual((tarjetas["GANANCIA"].nota, tarjetas["PÉRDIDAS"].nota),
                  ("ya restado lo perdido", "producto quebrado o faltante"), "líneas de apoyo")
    afirmar_igual(k.leyenda, "Miércoles 18: ganancia Q146 · pérdida Q120 · 4 cosas para revisar", "leyenda")
    afirmar(k.sin_ventas is None and not k.ganancia_negativa and k.perdida_rojo, "día normal")
    afirmar_igual((k.titulo, k.periodo_texto), ("REPORTE DEL DÍA", "Miércoles 18 de noviembre de 2026"), "título")
    afirmar_igual(textos.nombre_archivo(D), "reporte-2026-11-18.pdf", "nombre del archivo")
    afirmar_igual(k.nombre_archivo, "reporte-2026-11-18.pdf", "nombre del archivo en el contenido")
    afirmar_igual([f.celdas for f in k.mas_vendido],
                  [("Cubetazo gallo", "2", "Q300"), ("Gallo", "10", "Q200"), ("Gallo lata", "5", "Q75")],
                  "lo más vendido: producto, cantidad y lo que vendió")
    afirmar_igual([(c.categoria, c.monto) for c in k.categorias], [("Cubetazos", "Q300"), ("Cervezas", "Q275")],
                  "una porción por categoría, con el monto de la consulta")
    afirmar_igual([f.celdas for f in k.se_acaba], [("Gallo", "4", "21 (miércoles 18)"),
                                                   ("Agua pura", "12", "Nunca se ha contado")], "se está acabando")
    afirmar_igual([p.etiqueta for p in k.grafico], ["Jue 12", "Vie 13", "Sáb 14", "Dom 15", "Lun 16", "Mar 17",
                                                    "Mié 18"], "los últimos 7 días")
    afirmar_igual([p.resaltado for p in k.grafico], [False] * 6 + [True], "el día del reporte resaltado")
    afirmar_igual(k.destacados, (), "el diario no lleva mejor ni peor día")


def test_no_recalcula_nada_aunque_las_cifras_no_cuadren():
    """R1: si SQL dijera una ganancia que no cuadra, el PDF la muestra tal cual."""
    leido = dp.referencia()
    leido["comparado"] = dp.comparado("100.00", "10.00", "10.00", "5.00", vendio_ant="50.00", vendio_dif="7.00",
                                     vendio_pct=3)
    leido["categorias"] = [dp.categoria_vendida(1, "Cervezas", "40.00", "999.00")]
    k = textos.armar_diario(leido, D)
    tarjetas = _tarjetas(k)
    afirmar_igual((tarjetas["GANANCIA"].valor, tarjetas["VENDIÓ"].valor), ("Q5", "Q100"),
                  "cifras tal como llegan")
    nota = tarjetas["VENDIÓ"].nota
    afirmar(f"▲{textos.ESPACIO_FIJO}Q7 más " in nota and "(+3%)" in nota, "diferencia y porcentaje tal como llegan")
    afirmar_igual([(c.categoria, c.monto) for c in k.categorias], [("Cervezas", "Q40")],
                  "la barra usa el monto de la consulta, sin sumar ni porcentajes")


def test_comparacion_menos_igual_y_con_porcentaje():
    menos = dp.comparado("900.00", vendio_ant="1000.00", vendio_pct=-10)
    k = textos.armar_diario({**dp.referencia(), "comparado": menos}, D)
    afirmar(_tarjetas(k)["VENDIÓ"].nota.endswith(
        f"▼{textos.ESPACIO_FIJO}Q100 menos que el miércoles pasado ({MENOS}10%)"), "vendió menos: flecha hacia abajo")
    igual = dp.comparado("575.00", vendio_ant="575.00", vendio_pct=0)
    k = textos.armar_diario({**dp.referencia(), "comparado": igual}, D)
    nota = _tarjetas(k)["VENDIÓ"].nota
    afirmar(nota.endswith("igual que el miércoles pasado") and "▲" not in nota and "▼" not in nota,
            "vendió igual: sin flecha")


def test_dia_sin_ventas_y_ganancia_negativa():
    k = textos.armar_diario(dp.sin_ventas(), D)
    afirmar_igual(k.sin_ventas, "No hay ventas registradas para el miércoles 18. Si el bar abrió, puede que las "
                  "ventas no hayan llegado al sistema.", "aviso de día sin ventas")
    afirmar_igual((k.menos_vendido, k.menos_vendido_vacio), ((), "Este día no hubo ventas."),
                  "sin ventas, «lo que menos se vendió» no lista ceros")
    k = textos.armar_diario(dp.extremo(), D)
    ganancia = _tarjetas(k)["GANANCIA"]
    afirmar(k.ganancia_negativa and ganancia.rojo and ganancia.valor == f"{MENOS}Q1,245.75",
            "ganancia negativa con signo menos y en rojo")
    afirmar_igual(k.calculo[0][1], "Q1,234.50", "con centavos, todo el bloque con dos decimales")
    afirmar_igual(_tarjetas(k)["VENDIÓ"].valor, "Q1,234.50", "mismo formato en la tarjeta")


def test_perdidas_con_faltante_confirmado_y_confirmadas_despues():
    leido = dp.referencia()
    leido["confirmadas"] = [{"producto": "Gallo", "cantidad": 2, "costo": Q("24.00"), "fecha": date(2026, 11, 16)}]
    k = textos.armar_diario(leido, D)
    afirmar_igual([f.celdas for f in k.perdidas], [
        ("Gallo", "Faltó en el conteo (ya revisado)", "6", "Q72"),
        ("Gallo", "Quebradas", "4", "Q48"),
        ("Gallo", "Faltó en el conteo del lunes 16; se confirmó este día y ya está sumado a ese día", "2", "Q24"),
    ], "filas de lo que se perdió")
    afirmar_igual(k.perdidas_titulo, "LO QUE SE PERDIÓ (Q120)", "el total no suma lo confirmado después")
    afirmar_igual(k.perdidas[-1].tono, "gris", "lo confirmado después va en gris")


# ------------------------------------------------------------------ semanal y mensual


def test_armar_el_semanal():
    p = periodo("semanal", date(2026, 11, 22))
    leido = dp.resumen("semanal", p.desde, p.hasta)
    k = textos.armar(leido, p)
    afirmar_igual((k.titulo, k.periodo_texto), ("REPORTE DE LA SEMANA", "Del lunes 16 al domingo 22 de noviembre de 2026"),
                  "título y período")
    afirmar_igual([t.titulo for t in k.tarjetas], ["VENDIÓ", "GANANCIA", "PÉRDIDAS"],
                  "tarjetas")
    afirmar(_tarjetas(k)["VENDIÓ"].nota.endswith("más que la semana anterior (+12%)"), "comparación")
    afirmar_igual(k.destacados, ("Mejor día: domingo 22, vendió Q522.50.", "Peor día: lunes 16, vendió Q300.50.",
                                 "1 día sin ventas registradas: miércoles 18."), "mejor, peor y sin ventas")
    afirmar_igual(len(k.grafico), 7, "7 días en el gráfico")
    afirmar_igual([pt.resaltado for pt in k.grafico], [False] * 6 + [True], "el mejor día (domingo 22) en menta")
    afirmar_igual([pt.monto for pt in k.grafico][:3], ["Q300.50", "Q337.50", "Q0.00"],
                  "lo que vendió cada día, con el mismo formato en todo el gráfico")
    afirmar(all(pt.nota == "" for pt in k.grafico), "sin notas encima: eso es del mensual")
    afirmar(k.leyenda.startswith("Semana del lunes 16 al domingo 22 de noviembre de 2026: ganancia "), "leyenda")
    afirmar_igual(k.nombre_archivo, "semana-2026-11-16.pdf", "nombre con la fecha del lunes")
    afirmar_igual(k.perdidas_vacio, "Esta semana no se registró nada perdido.", "frase de «no hubo»")


def test_armar_el_mensual():
    p = periodo("mensual", date(2026, 11, 30))
    k = textos.armar(dp.resumen("mensual", p.desde, p.hasta), p)
    afirmar_igual((k.titulo, k.periodo_texto), ("REPORTE DEL MES", "Noviembre de 2026"), "título y período")
    afirmar(_tarjetas(k)["VENDIÓ"].nota.endswith("más que en octubre (+12%)"), "comparación con octubre")
    afirmar_igual([pt.etiqueta for pt in k.grafico],
                  [str(n) if n in (1, 8, 15, 22, 29) else "" for n in range(1, 31)], "solo algunos días abajo")
    marcados = [(n, pt.nota, pt.monto, pt.resaltado) for n, pt in enumerate(k.grafico, 1) if pt.nota]
    mejor, peor = (d for d in k.destacados[:2])
    afirmar_igual(len(marcados), 2, "solo el mejor y el peor día llevan nota")
    afirmar(all(m[2] in mejor + peor for m in marcados), "con el monto que dicen «Mejor día» y «Peor día»")
    afirmar_igual([m[3] for m in marcados if m[2] in mejor], [True], "el mejor, en menta")
    afirmar(k.destacados[-1].startswith("5 días sin ventas registradas."), "más de 3 días sin ventas: solo cuántos")
    afirmar_igual(k.nombre_archivo, "mes-2026-11.pdf", "nombre del archivo")
    afirmar(k.leyenda.startswith("Noviembre de 2026: ganancia "), "leyenda")
    afirmar(k.pie.endswith("aparecerá en PARA REVISAR de los próximos reportes."), "pie de los resúmenes")


def test_mejor_y_peor_dia_solo_eligen_filas():
    p = periodo("semanal", date(2026, 11, 22))
    filas = [dp.dia_resumen(p.desde + timedelta(i), "100.00", "10.00", 3) for i in range(7)]
    filas[3] = dp.dia_resumen(p.desde + timedelta(3), "100.00", "50.00", 3)
    k = textos.armar({**dp.resumen("semanal", p.desde, p.hasta), "por_dia": dp.destacar(filas)}, p)
    afirmar_igual(k.destacados, ("Mejor día: lunes 16, vendió Q100.", "Peor día: lunes 16, vendió Q100."),
                  "con empate gana el primero; nada se suma")
    sin_nada = dp.destacar([dp.dia_resumen(p.desde + timedelta(i)) for i in range(7)])
    k = textos.armar({**dp.sin_ventas(), "por_dia": sin_nada}, p)
    afirmar_igual(k.destacados, (), "sin ventas en toda la semana no hay mejor ni peor día")
    afirmar(k.sin_ventas.startswith("No hay ventas registradas para la semana del lunes 16 al domingo 22"),
            "aviso de semana sin ventas")


def test_a4b_16_el_mejor_y_el_peor_dia_son_los_que_marca_la_consulta():
    """Si Python volviera a comparar importes, elegiría el martes (Q900) y el lunes (Q100)."""
    p = periodo("semanal", date(2026, 11, 22))
    filas = [dp.dia_resumen(p.desde + timedelta(i), f"{100 + 100 * i}.00", "10.00", 3) for i in range(7)]
    filas[1]["vendio"] = Q("900.00")
    for i, fila in enumerate(filas):
        fila.update(mejor_dia=i == 4, peor_dia=i == 5, sin_ventas=False, dias_sin_ventas=0)
    k = textos.armar({**dp.resumen("semanal", p.desde, p.hasta), "por_dia": filas}, p)
    afirmar_igual(k.destacados, ("Mejor día: viernes 20, vendió Q500.", "Peor día: sábado 21, vendió Q600."),
                  "los días que marcó la consulta, con su importe")
    afirmar_igual([pt.resaltado for pt in k.grafico], [i == 4 for i in range(7)], "y en menta, el que marcó como mejor")


def test_a4b_16_los_dias_sin_ventas_son_los_que_cuenta_la_consulta():
    """El número es `dias_sin_ventas`; los nombres, las filas con `sin_ventas`. Aquí no se cuenta `lineas_venta`."""
    p = periodo("semanal", date(2026, 11, 22))
    base = dp.resumen("semanal", p.desde, p.hasta)

    def con(cuantos: int, marcados: tuple[int, ...]) -> tuple[str, ...]:
        filas = [dp.dia_resumen(p.desde + timedelta(i), "100.00", "10.00", 3) for i in range(7)]
        for i, fila in enumerate(filas):
            fila.update(mejor_dia=i == 0, peor_dia=False, sin_ventas=i in marcados, dias_sin_ventas=cuantos)
        return textos.armar({**base, "por_dia": filas}, p).destacados

    afirmar_igual(con(0, ())[-1], "Mejor día: lunes 16, vendió Q100.", "sin días sin ventas no hay frase")
    afirmar_igual(con(1, (2,))[-1], "1 día sin ventas registradas: miércoles 18.", "uno, con su nombre")
    afirmar_igual(con(3, (1, 3, 6))[-1], "3 días sin ventas registradas: martes 17, jueves 19 y domingo 22.", "tres")
    afirmar_igual(con(6, (1, 2, 3, 4, 5, 6))[-1], "6 días sin ventas registradas.", "más de tres: solo cuántos")
    # Todas las filas tienen 3 ventas: si aquí se contara `lineas_venta`, la frase no saldría.
    afirmar_igual(con(4, ())[-1], "4 días sin ventas registradas.", "el número que dice la consulta")


def test_a4b_16_los_asuntos_para_revisar_son_los_que_cuenta_la_consulta():
    """`leido["asuntos"]` viene de `asuntos_para_revisar.sql`: es el número del mensaje y de la página 1."""
    leido = dp.extremo(revisar_n=12)
    frases = len(textos.ordenar_revisar(leido["revisar"], leido["tardios"], D))
    afirmar_igual(leido["asuntos"], frases, "en los datos de prueba, tantos asuntos como frases")
    k = textos.armar(leido, periodo("diario", D))
    afirmar(k.leyenda.endswith(f"· {frases} cosas para revisar"), "la leyenda")
    afirmar_igual(k.remite_a_pagina_4(), f"Vea los {frases} en la página 4.", "la remisión")
    # Un número distinto del de las frases se escribe tal cual: aquí no se cuenta la lista.
    k = textos.armar({**leido, "asuntos": 77}, periodo("diario", D))
    afirmar_igual(k.asuntos, 77, "el de la consulta")
    afirmar(k.leyenda.endswith("· 77 cosas para revisar"), "la leyenda dice el de la consulta")
    afirmar_igual(k.remite_a_pagina_4(), "Vea los 77 en la página 4.", "y la remisión también")
    k = textos.armar({**dp.sin_ventas(), "asuntos": 0}, periodo("diario", D))
    afirmar(k.leyenda.endswith("· nada para revisar"), "con cero")


def test_a4b_16_la_mejor_semana_es_la_que_marca_la_consulta():
    p = periodo_general(date(2026, 8, 19), D)
    semanas = [{"desde": p.desde + timedelta(7 * i), "hasta": p.desde + timedelta(7 * i + 6),
                "vendio": Q(f"{1000 * (i + 1)}.00"), "lineas_venta": 5, "mejor_semana": i == 2} for i in range(5)]
    leido = {**dp.resumen("", p.desde, p.hasta), "por_semana": semanas}
    leido["comparado"] = {**leido["comparado"], "costo_ant": Q("1.00"), "perdida_ant": Q("0.00"),
                          "ganancia_ant": Q("1.00"), "dias_con_datos_ant": 9}
    k = textos.armar(leido, p)
    afirmar_igual([pt.resaltado for pt in k.grafico], [False, False, True, False, False],
                  "resalta la que marcó la consulta, no la que más vendió (la última)")


def test_sin_flecha_si_el_periodo_anterior_no_vendio():
    k = textos.armar_diario({**dp.referencia(), "comparado": dp.comparado(vendio_ant="0.00", vendio_pct=None)}, D)
    nota = _tarjetas(k)["VENDIÓ"].nota
    afirmar("▲" not in nota and "▼" not in nota, "contra Q0 no hay flecha")


def test_un_dia_en_q0_lleva_su_monto():
    k = textos.armar_diario(dp.con_un_dia_en_cero(), D)
    afirmar_igual([pt.monto for pt in k.grafico], ["Q410", "Q620", "Q880", "Q0", "Q300", "Q455", "Q575"],
                  "el día sin ventas dice Q0")
    afirmar_igual([pt.resaltado for pt in k.grafico], [False] * 6 + [True], "en el diario, el día del reporte")


def test_mes_de_31_dias():
    p = periodo("mensual", date(2026, 10, 31))
    k = textos.armar(dp.resumen("mensual", p.desde, p.hasta), p)
    afirmar_igual(len(k.grafico), 31, "una columna por día")
    afirmar_igual([n for n, pt in enumerate(k.grafico, 1) if pt.etiqueta], [1, 8, 15, 22, 29], "días de guía")


def test_las_categorias_van_de_mayor_a_menor():
    leido = dp.referencia()
    leido["categorias"] = [dp.categoria_vendida(1, "B", "10.00", "60.00"), dp.categoria_vendida(2, "A", "50.00", "60.00")]
    k = textos.armar_diario(leido, D)
    afirmar_igual([c.categoria for c in k.categorias], ["A", "B"], "la de más ventas primero")


@pytest.mark.parametrize("confirmadas", [0, 1, 2, 5, None])
@pytest.mark.parametrize("nota", [None, "Se encontró una caja."])
def test_faltante_reducido_no_atribuye_la_reduccion_a_nadie(confirmadas, nota):
    """Auditoría A1, A09: la diferencia entre lo que faltaba y lo confirmado puede venir del
    recálculo por registros atrasados. La frase dice los dos hechos y, aparte, quién lo cerró."""
    fila = dp.revisar("faltante_reducido", 2, 1, producto="Gallo", cantidad=6, monto="48.00", quien="Ana López",
                      motivo=nota, detalle={"fecha_conteo": "2026-11-16", "cantidad_confirmada": confirmadas})
    frase = _frase(fila)
    hechos, _, quien = frase.partition(". ")
    afirmar(hechos.startswith("En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo "), "los dos hechos")
    afirmar(quien.startswith("Lo cerró Ana López"), "quién lo cerró, en su propia oración")
    afirmar("Ana" not in hechos, "la persona no aparece en la oración de las cantidades")
    for palabra in ("redujo", "reduj", "rebaj", "pero", "solo", "sólo", "Lo hizo", "decidió", "quitó"):
        afirmar(palabra not in frase, f"la frase no dice «{palabra}»")
