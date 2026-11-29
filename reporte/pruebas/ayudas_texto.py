"""Ayudas de las pruebas del reporte que **no muestran el contenido** (002 spec R7).

El repositorio es público y cualquiera puede leer el registro de CI. Por eso,
cuando una comparación falla, estas ayudas dicen solo **qué** falló (una
etiqueta), nunca el texto del PDF, cifras en quetzales ni nombres de
productos o de personas, aunque sean datos de prueba. Fallan con
`pytest.fail(..., pytrace=False)`, que tampoco imprime las líneas de código
con los valores esperados.

Para ver el detalle en el equipo propio: `PRUEBAS_MOSTRAR_TEXTO=1`.
"""

from __future__ import annotations

import difflib
import io
import os
import re
from collections.abc import Mapping
from decimal import Decimal

import pytest
from pypdf import PdfReader

from reporte import pdf, textos

MOSTRAR = os.environ.get("PRUEBAS_MOSTRAR_TEXTO") == "1"


def _fallar(mensaje: str, detalle: str = "") -> None:
    __tracebackhide__ = True
    if MOSTRAR and detalle:
        mensaje += "\n" + detalle
    elif detalle:
        mensaje += " (detalle oculto; PRUEBAS_MOSTRAR_TEXTO=1 lo muestra en local)"
    pytest.fail(mensaje, pytrace=False)


def afirmar_igual(obtenido: object, esperado: object, que: str) -> None:
    __tracebackhide__ = True
    if obtenido != esperado:
        detalle = "\n".join(difflib.ndiff([str(esperado)], [str(obtenido)]))
        _fallar(f"No es lo esperado: {que}.", detalle)


def afirmar(condicion: bool, que: str) -> None:
    __tracebackhide__ = True
    if not condicion:
        _fallar(f"No se cumple: {que}.")


def afirmar_contiene(texto: str, esperadas: Mapping[str, str]) -> None:
    """Cada frase de `esperadas` (etiqueta → frase) está en `texto`."""
    __tracebackhide__ = True
    faltan = [etiqueta for etiqueta, frase in esperadas.items() if frase not in texto]
    if faltan:
        _fallar("Falta en el texto: " + ", ".join(faltan) + ".", texto)


def afirmar_no_contiene(texto: str, ausentes: Mapping[str, str]) -> None:
    __tracebackhide__ = True
    sobran = [etiqueta for etiqueta, frase in ausentes.items() if frase in texto]
    if sobran:
        _fallar("Sobra en el texto: " + ", ".join(sobran) + ".", texto)


def afirmar_sin_prohibidas(texto: str, que: str) -> None:
    __tracebackhide__ = True
    encontradas = textos.prohibidas_en(texto)
    if encontradas:
        # Las palabras prohibidas sí se pueden nombrar: son de la spec, no del negocio.
        _fallar(f"{que}: tiene palabras prohibidas: {', '.join(encontradas)}.", texto)


# ------------------------------------------------------------------ leer el PDF


def _plano(s: str) -> str:
    return " ".join(s.replace(textos.ESPACIO_FIJO, " ").split())


def texto_pdf(documento: bytes) -> str:
    """Todo el texto del PDF en una línea, con los espacios normalizados."""
    lector = PdfReader(io.BytesIO(documento))
    return _plano(" ".join(p.extract_text() or "" for p in lector.pages))


def lineas_pdf(documento: bytes) -> list[str]:
    lector = PdfReader(io.BytesIO(documento))
    return [_plano(linea) for p in lector.pages for linea in (p.extract_text() or "").splitlines()]


def paginas(documento: bytes) -> int:
    return len(PdfReader(io.BytesIO(documento)).pages)


def lo_mas_bajo(documento: bytes) -> float:
    """La `y` más baja de cualquier texto, restándole lo que baja una «p» o una «g»."""
    lector = PdfReader(io.BytesIO(documento))
    minimo = float("inf")

    def visitor(texto, cm, tm, _fuente, tamano):
        nonlocal minimo
        if not texto.strip():
            return
        y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
        escala = abs(tm[3] * cm[3]) or 1
        minimo = min(minimo, y - 0.25 * tamano * escala)

    for p in lector.pages:
        p.extract_text(visitor_text=visitor)
    return minimo


def contenido_crudo(documento: bytes) -> bytes:
    """El flujo de dibujo de la página (para buscar colores)."""
    return PdfReader(io.BytesIO(documento)).pages[0].get_contents().get_data()


def operador_color(color) -> bytes:
    """Cómo escribe reportlab un color de relleno en el PDF: `r g b rg`."""
    from reportlab.pdfgen.canvas import Canvas
    c = Canvas(io.BytesIO())
    c.setFillColor(color)
    codigo = c._code[-1]
    return codigo.encode()


def afirmar_una_pagina_dentro_del_margen(documento: bytes, que: str) -> None:
    __tracebackhide__ = True
    afirmar(paginas(documento) == 1, f"{que}: una sola página")
    afirmar(lo_mas_bajo(documento) >= pdf.M, f"{que}: nada por debajo del margen inferior")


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
            afirmar(signo == textos.MENOS, f"«{etiqueta}» lleva el signo menos")  # se resta
        cifras[clave] = -valor if (signo and clave in ("vendio", "ganancia")) else valor
    return cifras
