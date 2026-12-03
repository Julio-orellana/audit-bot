"""Dibujo del PDF a pedido (005 spec): un producto, una categoría o varios, en un período.

Usa las piezas y el estilo de `pdf.py` (A4, Montserrat, colores, rojo solo
para pérdidas y avisos). La diferencia: las secciones van una debajo de otra y
el PDF tiene las páginas que hagan falta. Un día de un producto cabe en una;
92 días de una categoría, en varias. Una tabla larga sigue en la página
siguiente con su encabezado repetido; una fila nunca se parte.

Aquí tampoco se calcula ninguna cifra del negocio (R1).
"""

from __future__ import annotations

import io
from typing import Sequence

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

from reporte import pdf
from reporte.pdf import ANCHO, LIGERA, M, NAVY, NORMAL, ROJO, SEMI, TENUE, Columna
from reporte.textos import Fila
from reporte.textos_pedido import ContenidoPedido

AIRE = 6  # entre el contenido y la raya del pie
ENCABEZADO_TABLA = 24
ENTRE_SECCIONES = 22


class _Flujo:
    """Va poniendo bloques de arriba hacia abajo y cambia de página cuando el siguiente no cabe."""

    def __init__(self, l: pdf._Lienzo, k: ContenidoPedido, paginas: int):
        self.l, self.k, self.paginas = l, k, paginas
        self.numero = 0
        self.y = 0.0
        self.pagina()

    def pagina(self) -> None:
        if self.numero:
            self.l.pagina_nueva()
        self.numero += 1
        self.y = pdf._encabezado(self.l, self.k, self.numero, self.paginas) - (0 if self.numero == 1 else 46)
        pdf._pie(self.l, self.k)

    @property
    def espacio(self) -> float:
        return self.y - self.l.pisos[-1] - AIRE

    def reservar(self, alto: float) -> None:
        if self.espacio < alto:
            self.pagina()

    def titulo(self, texto: str, color=NAVY) -> None:
        self.reservar(14 + ENCABEZADO_TABLA + 36)  # un título nunca queda solo al final de la página
        self.y = pdf._subtitulo(self.l, self.y, texto, color=color) - 2

    def tabla(self, columnas: Sequence[Columna], filas: Sequence[Fila], vacio: str) -> None:
        columnas = pdf._ajustar(columnas, filas, ANCHO)  # con todas las filas: los mismos anchos en cada página
        anchos = pdf._anchos(columnas, ANCHO)
        pendientes = list(filas)
        while True:
            caben, alto = 0, ENCABEZADO_TABLA
            for fila in pendientes:
                alto += pdf._alto_fila(pdf._lineas_fila(fila, columnas, anchos))
                if alto > self.espacio:
                    break
                caben += 1
            if pendientes and not caben:
                self.pagina()
                continue
            self.y = pdf._tabla(self.l, M, self.y, ANCHO, columnas, pendientes[:caben], vacio)
            pendientes = pendientes[caben:]
            if not pendientes:
                return
            self.pagina()

    def nota(self, texto: str, font=NORMAL, color=TENUE) -> None:
        if texto:
            self.reservar(20)
            self.y = self.l.parrafo(M, self.y - 14, texto, ANCHO, 9, font, color)

    def barras(self) -> None:
        puntos = list(self.k.por_dia)
        alto_fila = 15.5 if len(puntos) <= 31 else 13.5
        maximo = max(p.vendio for p in puntos)
        self.reservar(26 + 8 + 5 * alto_fila)
        while puntos:
            arriba = pdf._encabezado_grafico(self.l, M, self.y, ANCHO, "VENTAS POR DÍA")
            caben = min(len(puntos), int((self.espacio - 26 - 8) // alto_fila))
            self.y = arriba - 8 - caben * alto_fila
            pdf._barras_dias(self.l, puntos[:caben], arriba, self.y, maximo)
            puntos = puntos[caben:]
            if puntos:
                self.pagina()


def _portada(f: _Flujo) -> None:
    """El nombre tal cual, el período en palabras y hasta cuándo hay datos."""
    l, k = f.l, f.k
    ancho = ANCHO - 150  # a la derecha están las líneas onduladas
    size = pdf._tamano_que_cabe(k.titulo, LIGERA, 31, ancho, 22)
    y = f.y - 52
    for i, linea in enumerate(pdf._lineas(k.titulo, ancho, size, LIGERA, 3)):
        y -= size * 1.15 if i else 0
        l.texto(M, y, linea, size, LIGERA, NAVY, espaciado=0.4)
    l.raya(M, y - 14, M + ANCHO * 0.78, y - 14, NAVY, 0.9)
    y = l.parrafo(M, y - 36, k.periodo_texto, ANCHO, 13, SEMI, NAVY)
    l.texto(M, y, k.datos_hasta, 9.5, NORMAL, TENUE)
    f.y = y - 22


def _columnas_ventas(con_unidades: bool) -> list[Columna]:
    unidades = [Columna("UNIDADES", 82, "right", 1)] if con_unidades else []
    return [Columna("PRODUCTO", None), Columna("CANTIDAD", 82, "right", 1), *unidades,
            Columna("VENDIÓ", 100, "right", 1)]


COLUMNAS_EXISTENCIAS = [Columna("PRODUCTO", None), Columna("QUEDAN", 90, "right", 1),
                        Columna("ALCANZA PARA", 120, "right", 1)]


def _secciones(f: _Flujo) -> None:
    k = f.k
    _portada(f)
    f.y = pdf._tarjetas(f.l, k, f.y) - 12

    f.titulo(k.ventas_titulo)
    f.tabla(_columnas_ventas(k.ventas_con_unidades), k.ventas, k.ventas_vacio)
    f.nota(k.ventas_nota)
    f.y -= ENTRE_SECCIONES

    if k.por_dia:
        f.y += 10  # su encabezado es una franja: pide menos aire que un título
        f.barras()
        f.y -= ENTRE_SECCIONES

    f.titulo("EXISTENCIAS DE HOY")
    f.tabla(COLUMNAS_EXISTENCIAS, k.existencias, k.existencias_vacio)
    f.y -= ENTRE_SECCIONES

    f.titulo("PÉRDIDAS", ROJO if k.perdidas else NAVY)
    fecha = [Columna("FECHA", 92, max_lineas=2)] if k.perdidas_con_fecha else []
    f.tabla([*fecha, *pdf.COLUMNAS_PERDIDAS], k.perdidas, k.perdidas_vacio)
    f.nota(k.perdidas_mas, SEMI, NAVY)
    f.nota(k.perdidas_nota if k.perdidas else "")


def dibujar(k: ContenidoPedido) -> bytes:
    """El PDF en bytes. Se recorre una vez sin pintar para saber cuántas páginas tiene."""
    medida = _Flujo(pdf._Lienzo(None), k, 1)
    _secciones(medida)

    salida = io.BytesIO()
    c = canvas.Canvas(salida, pagesize=A4, invariant=1, pageCompression=1)
    c.setTitle(k.titulo_corto)
    c.setAuthor("audit-bot")
    c.setCreator("audit-bot")
    c.setSubject(k.nombre_archivo)
    _secciones(_Flujo(pdf._Lienzo(c), k, medida.numero))
    c.showPage()
    c.save()
    return salida.getvalue()
