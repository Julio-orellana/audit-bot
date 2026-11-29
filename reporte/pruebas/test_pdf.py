"""002-T7 · `reporte/pdf.py` con datos de prueba, sin base (CA-2 a CA-5).

Las mismas comprobaciones se repiten con la base en
`db/pruebas/test_reporte_pdf.py`, sobre los casos de referencia.
"""

from __future__ import annotations

import re
from decimal import Decimal

import pytest

from reporte import pdf, textos
from reporte.pruebas import datos_prueba as dp
from reporte.pruebas.ayudas_texto import (
    afirmar, afirmar_contiene, afirmar_igual, afirmar_sin_prohibidas, afirmar_una_pagina_dentro_del_margen,
    contenido_crudo, lineas_pdf, operador_color, texto_pdf,
)

D = dp.D
MENOS = "−"
LIMITE_BYTES = 200 * 1024  # CA-11

FRASES_FIJAS = {
    "gastos no incluidos": textos.GASTOS_NO_INCLUIDOS,
    "línea del corte": "Datos registrados en el sistema hasta las",
    "al costo": textos.AL_COSTO,
}


def _pdf(leido, **kw) -> bytes:
    return pdf.dibujar(textos.armar_diario(leido, D, **kw))


ESCENARIOS = {
    "referencia": dp.referencia,
    "extremo": dp.extremo,
    "extremo con 30 para revisar y 15 pérdidas": lambda: dp.extremo(revisar_n=30, perdidas_n=15),
    "sin ventas": dp.sin_ventas,
}


@pytest.fixture(params=list(ESCENARIOS), ids=list(ESCENARIOS))
def escenario(request):
    return request.param, _pdf(ESCENARIOS[request.param]())


def test_ca2_una_pagina_y_nada_bajo_el_margen(escenario):
    nombre, documento = escenario
    afirmar_una_pagina_dentro_del_margen(documento, nombre)
    afirmar(len(documento) < LIMITE_BYTES, f"{nombre}: pesa menos de 200 KB")


def test_ca3_sin_palabras_prohibidas(escenario):
    nombre, documento = escenario
    afirmar_sin_prohibidas(texto_pdf(documento), nombre)


def test_ca4_frases_fijas(escenario):
    nombre, documento = escenario
    afirmar_contiene(texto_pdf(documento), FRASES_FIJAS)


_CIFRA = r"(\u2212?)\s*Q([\d,]+(?:\.\d\d)?)"  # «Q575», «− Q309» (se resta) o «−Q1,245.75»


def cuenta_del_pdf(documento: bytes) -> dict[str, Decimal]:
    """Las 4 cifras del bloque «Así se calculó la ganancia», leídas del texto (CA-5)."""
    renglones = {
        "vendio": "Lo que vendió",
        "costo": "Menos lo que le costó ese producto",
        "perdida": "Menos lo que se perdió",
        "ganancia": "Ganancia del día",
    }
    lineas = lineas_pdf(documento)
    inicio = lineas.index("Así se calculó la ganancia")
    cifras = {}
    for clave, etiqueta in renglones.items():
        linea = next(l for l in lineas[inicio:] if l.startswith(etiqueta + " "))
        signo, numero = re.fullmatch(re.escape(etiqueta) + r"\s+" + _CIFRA, linea).groups()
        valor = Decimal(numero.replace(",", ""))
        if clave in ("costo", "perdida"):
            afirmar(signo == MENOS, f"«{etiqueta}» lleva el signo menos")  # se resta
        cifras[clave] = -valor if (signo and clave in ("vendio", "ganancia")) else valor
    return cifras


def test_ca5_la_cuenta_cuadra_tal_como_se_ve(escenario):
    nombre, documento = escenario
    c = cuenta_del_pdf(documento)
    afirmar(c["vendio"] - c["costo"] - c["perdida"] == c["ganancia"], f"{nombre}: vendió − costo − pérdida = ganancia")


def test_mismo_contenido_mismos_bytes():
    afirmar(_pdf(dp.referencia()) == _pdf(dp.referencia()), "el PDF es reproducible")


# ------------------------------------------------------------------ recorte por prioridad


def test_dia_normal_no_recorta_nada():
    k = textos.armar_diario(dp.referencia(), D)
    afirmar_igual(pdf.disponer(k), pdf.Disposicion(mas_vendido=3, perdidas=2, revisar=4), "disposición")


def test_para_revisar_muestra_5_y_dice_cuantos_faltan():
    k = textos.armar_diario(dp.extremo(), D)
    d = pdf.disponer(k)
    afirmar(d.revisar == 5, "«Para revisar» muestra 5")
    afirmar_contiene(texto_pdf(pdf.dibujar(k)), {
        "título con el total": "Para revisar (12)",
        "y N más": f"Y 7 más: {textos.DONDE_VER_MAS}.",
    })


def test_se_recorta_primero_lo_mas_vendido_y_al_final_para_revisar():
    k = textos.armar_diario(dp.extremo(revisar_n=30, perdidas_n=15), D)
    d = pdf.disponer(k)
    afirmar(d.revisar == 5, "«Para revisar» es lo último que se recorta")
    afirmar(d.mas_vendido == 0, "lo más vendido se quita antes que lo perdido")
    afirmar(d.perdidas < len(k.perdidas), "lo perdido se recorta")
    texto = texto_pdf(pdf.dibujar(k))
    afirmar(f"Y {len(k.perdidas) - d.perdidas} más." in texto, "lo perdido dice cuántos faltan")
    afirmar("Lo que más se vendió" not in texto, "sin el bloque de lo más vendido")


def test_si_no_cabe_ni_recortando_avisa():
    k = textos.armar_diario(dp.extremo(), D)
    largo = replace_revisar(k, ["palabra " * 400])
    with pytest.raises(pdf.ErrorPagina):
        pdf.disponer(largo)


def replace_revisar(k, frases):
    from dataclasses import replace
    return replace(k, revisar=frases)


def test_nombres_de_40_caracteres_no_chocan_con_las_columnas():
    k = textos.armar_diario(dp.extremo(), D)
    texto = texto_pdf(pdf.dibujar(k))
    afirmar(pdf.ELIPSIS in texto or dp.NOMBRE_40[:-2] in texto, "los nombres largos se ven o se cortan con «…»")
    ancho = pdf.W - pdf.M - 70 - pdf.stringWidth("10 vendidos", "Helvetica", 9.5) - 10 - pdf.M
    afirmar(pdf.stringWidth(pdf._recortar(dp.NOMBRE_40 * 2, ancho), "Helvetica", 10) <= ancho,
            "un nombre recortado cabe en su columna")


def test_las_lineas_no_parten_la_hora():
    lineas = pdf._lineas("x " * 30 + textos.hora(dp.hora(D, 23, 48)), 120)
    afirmar(all(not l.startswith("p.") for l in lineas), "«p. m.» no queda solo al principio de una línea")
    afirmar(all(pdf.stringWidth(l, "Helvetica", 9.5) <= 120 for l in pdf._lineas("a" * 200, 120)),
            "una palabra larguísima se corta por letras")


# ------------------------------------------------------------------ colores


def test_ganancia_negativa_en_rojo():
    positivo = contenido_crudo(_pdf(dp.referencia()))
    negativo = contenido_crudo(_pdf(dp.extremo()))
    verde_fondo, rojo = operador_color(pdf.GREEN_BG), operador_color(pdf.RED)
    afirmar(verde_fondo in positivo, "ganancia positiva: tarjeta verde")
    afirmar(verde_fondo not in negativo, "ganancia negativa: la tarjeta ya no es verde")
    afirmar(negativo.count(rojo) > positivo.count(rojo), "ganancia negativa: más texto en rojo")
    texto = texto_pdf(_pdf(dp.extremo()))
    afirmar(f"{MENOS}Q1,245.75" in texto, "la ganancia negativa lleva el signo menos")


def test_dia_sin_ventas_en_rojo():
    documento = _pdf(dp.sin_ventas())
    afirmar(operador_color(pdf.RED_BG) in contenido_crudo(documento), "aviso con fondo rojo")
    afirmar_contiene(texto_pdf(documento), {
        "aviso de día sin ventas": "No hay ventas registradas para el miércoles 18.",
    })
    afirmar("Lo que más se vendió" not in texto_pdf(documento), "sin bloque de lo más vendido")


def test_sello_de_muestra():
    afirmar("MUESTRA · datos de prueba" in texto_pdf(_pdf(dp.referencia(), muestra=True)), "con sello")
    afirmar("MUESTRA" not in texto_pdf(_pdf(dp.referencia())), "el reporte real no lleva sello")
