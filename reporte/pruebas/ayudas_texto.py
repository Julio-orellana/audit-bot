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
from dataclasses import dataclass
from decimal import Decimal

import pytest
from pypdf import PdfReader
from reportlab.pdfbase.pdfmetrics import stringWidth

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


def afirmar_sin_comillas_angulares(texto: str, que: str) -> None:
    """Ningún texto de un PDF lleva « ni » (005 spec, «Estilo de los PDF», 2/12/2026)."""
    __tracebackhide__ = True
    if "«" in texto or "»" in texto:
        _fallar(f"{que}: tiene comillas angulares.", texto)


# ------------------------------------------------------------------ leer el PDF


def _plano(s: str) -> str:
    return " ".join(s.replace(textos.ESPACIO_FIJO, " ").split())


def texto_pdf(documento: bytes) -> str:
    """Todo el texto del PDF en una línea, con los espacios normalizados."""
    lector = PdfReader(io.BytesIO(documento))
    return _plano(" ".join(p.extract_text() or "" for p in lector.pages))


def lineas_pdf(documento: bytes, pagina: int | None = None) -> list[str]:
    """Las líneas del texto (de una página, contando desde 1, o de todas)."""
    lector = PdfReader(io.BytesIO(documento))
    paginas_ = lector.pages if pagina is None else [lector.pages[pagina - 1]]
    return [_plano(linea) for p in paginas_ for linea in (p.extract_text() or "").splitlines()]


def texto_pagina(documento: bytes, pagina: int) -> str:
    return _plano(" ".join(lineas_pdf(documento, pagina)))


def paginas(documento: bytes) -> int:
    return len(PdfReader(io.BytesIO(documento)).pages)


@dataclass(frozen=True)
class Trozo:
    """Un trozo de texto del PDF con su caja, leído con pypdf (sin pasar por `pdf.py`)."""

    pagina: int
    x0: float
    y0: float
    x1: float
    y1: float
    tamano: float
    fuente: str


def trozos(documento: bytes) -> list[Trozo]:
    """Cada trozo de texto visible con su posición, tamaño y fuente.

    El ancho se mide con la fuente que dice el PDF (`/BaseFont`, sin el
    prefijo de subconjunto), así que no depende de lo que `pdf.py` creyó medir.
    """
    lector = PdfReader(io.BytesIO(documento))
    resultado: list[Trozo] = []
    for numero, p in enumerate(lector.pages, 1):
        def visitor(texto, cm, tm, fuente, tamano, numero=numero):
            if not texto.strip():
                return
            nombre = str((fuente or {}).get("/BaseFont", "")).lstrip("/").split("+")[-1]
            escala = abs(tm[3] * cm[3]) or 1
            size = tamano * escala
            x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
            y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
            try:
                ancho = stringWidth(texto.strip(), nombre, size)
            except KeyError:
                ancho = stringWidth(texto.strip(), "Helvetica", size)
            resultado.append(Trozo(numero, x, y - 0.25 * size, x + ancho, y + 0.75 * size, size, nombre))

        p.extract_text(visitor_text=visitor)
    return resultado


def contenido_crudo(documento: bytes, pagina: int = 1) -> bytes:
    """El flujo de dibujo de una página (para buscar colores)."""
    return PdfReader(io.BytesIO(documento)).pages[pagina - 1].get_contents().get_data()


def operador_color(color) -> bytes:
    """Cómo escribe reportlab un color de relleno en el PDF: `r g b rg`."""
    from reportlab.pdfgen.canvas import Canvas
    c = Canvas(io.BytesIO())
    c.setFillColor(color)
    codigo = c._code[-1]
    return codigo.encode()


def afirmar_cuatro_paginas_dentro_de_margenes(documento: bytes, que: str) -> None:
    """CA-2 del reporte diario: siempre 4 páginas."""
    __tracebackhide__ = True
    afirmar(paginas(documento) == pdf.PAGINAS, f"{que}: exactamente 4 páginas")
    afirmar_dentro_de_margenes(documento, que)


def afirmar_dentro_de_margenes(documento: bytes, que: str) -> None:
    """Páginas A4; ningún texto fuera de los márgenes ni de menos de 9 pt; todo en Montserrat."""
    __tracebackhide__ = True
    lector = PdfReader(io.BytesIO(documento))
    for p in lector.pages:
        ancho, alto = float(p.mediabox.width), float(p.mediabox.height)
        afirmar(abs(ancho - pdf.W) < 0.5 and abs(alto - pdf.H) < 0.5, f"{que}: cada página es A4")
    todos = trozos(documento)
    afirmar(all(sum(t.pagina == n for t in todos) > 0 for n in range(1, len(lector.pages) + 1)), f"{que}: ninguna página en blanco")
    tolerancia = 0.5
    fuera = [t for t in todos if t.x0 < pdf.M - tolerancia or t.x1 > pdf.W - pdf.M + tolerancia
             or t.y0 < pdf.M - tolerancia or t.y1 > pdf.H - pdf.M + tolerancia]
    afirmar(not fuera, f"{que}: ningún texto fuera de los márgenes ({len(fuera)} fuera)")
    afirmar(min(t.tamano for t in todos) >= pdf.TAMANO_MINIMO - 0.01, f"{que}: ningún texto de menos de 9 pt")
    afirmar(all(t.fuente.startswith("Montserrat-") for t in todos), f"{que}: todo el texto en Montserrat")


_CIFRA = r"(\u2212?Q[\d,]+(?:\.\d\d)?)"  # «Q575» o «−Q1,245.75»


def _cifra(texto: str) -> Decimal:
    negativo = texto.startswith(textos.MENOS)
    valor = Decimal(texto.lstrip(textos.MENOS).lstrip("Q").replace(",", ""))
    return -valor if negativo else valor


def cuenta_del_pdf(documento: bytes) -> dict[str, Decimal]:
    """Las 4 cifras de la franja ASÍ SE CALCULÓ LA GANANCIA, leídas del texto (CA-5).

    La franja se lee en una línea: «Q575 − Q309 − Q120 = Q146».
    """
    lineas = lineas_pdf(documento, 1)
    inicio = lineas.index("ASÍ SE CALCULÓ LA GANANCIA")
    patron = re.compile(rf"{_CIFRA} {textos.MENOS} {_CIFRA} {textos.MENOS} {_CIFRA} = {_CIFRA}")
    coincide = next((patron.fullmatch(l) for l in lineas[inicio:] if patron.fullmatch(l)), None)
    afirmar(coincide is not None, "la franja de la cuenta se lee en una línea: vendió − costó − perdido = ganancia")
    vendio, costo, perdida, ganancia = (_cifra(g) for g in coincide.groups())
    return {"vendio": vendio, "costo": costo, "perdida": perdida, "ganancia": ganancia}
