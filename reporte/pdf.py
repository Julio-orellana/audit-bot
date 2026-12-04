"""Dibujo del PDF con reportlab: diseño del 29/11/2026 (002 spec §3, plan §3).

A4 vertical, márgenes de 40 pt y **siempre 4 páginas**: Resumen, Ventas,
Inventario y pérdidas, Para revisar. El estilo sale de la plantilla de Canva
que eligió Julio (azul marino, verde menta, Montserrat, tarjetas con barra
de color, líneas onduladas), pero nada se copia de ella: las líneas
onduladas y las gráficas de barras se dibujan aquí.

El texto llega ya escrito en un `textos.Contenido`. **Aquí no se calcula
ninguna cifra del negocio (R1):** solo se miden textos y se ubican cosas.
Las únicas cuentas son de geometría: el largo de cada barra, en proporción
a la más larga. Los montos que se escriben junto a las barras llegan hechos.

Antes de dibujar se mide: cada página se recorre sin pintar con un
`_Lienzo` sin canvas, que anota la caja de todo lo que se dibujaría. Lo que
puede crecer se ajusta a lo que cabe (plan §3):

* página 1: el gráfico de barras toma el alto que queda; si ni así cabe, «Lo más
  importante» muestra menos frases (todas siguen en la página 4);
* página 3: las pérdidas que quepan, con «Y N más: …»;
* página 4: hasta 25 frases de «Para revisar», las que quepan, con «Y N más: …».

Ninguna tabla se parte entre páginas: cada una se dibuja entera en la suya.

**Rojo y mayúsculas** (005 spec, «Estilo de los PDF», 2/12/2026; valen para
este reporte y para el PDF a pedido de `pdf_pedido.py`): el rojo es solo para
pérdidas, faltantes, avisos, cosas para revisar y la flecha ▼. Si no hay nada
de eso, la página no tiene nada en rojo. Los títulos, los rótulos de las
cifras y los avisos van en mayúsculas; los párrafos, nunca.
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass, field, replace
from decimal import Decimal
from pathlib import Path
from typing import Sequence

from reportlab.lib.colors import Color, HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

from reporte.textos import BAJA, MENOS, SIN_VENTAS, SUBE, Contenido, Fila, Punto, resto

W, H = A4  # 595.28 × 841.89 pt
M = 40  # margen en los cuatro lados (CA-2)
PAGINAS = 4
TAMANO_MINIMO = 9  # ningún texto más chico (spec §3)

# Colores (spec §3)
NAVY = HexColor("#16177B")
MENTA = HexColor("#00F4B2")
AZUL = HexColor("#2D8BBA")
GRIS = HexColor("#EDEDED")
GRIS_CLARO = HexColor("#F4F4F4")
ROJO = HexColor("#D92D20")  # solo pérdidas, faltantes, avisos, para revisar y ▼
ROJO_SUAVE = HexColor("#FDECEA")  # el fondo de esos mismos casos
TENUE = HexColor("#585A8C")  # texto secundario, azul marino apagado
REJILLA = HexColor("#D9DAEC")
AMBAR = HexColor("#B7791F")  # solo el sello de «MUESTRA»
NAVY_SUAVE = HexColor("#8B8CC0")  # las barras de los días que no se resaltan
VERDE = HexColor("#0E8A5F")  # ▲ cuando subió (el menta no se lee como texto sobre blanco)

# Fuentes: Montserrat (OFL), en reporte/fuentes/ con su licencia.
FUENTES = Path(__file__).resolve().parent / "fuentes"
LIGERA, NORMAL, SEMI = "Montserrat-Light", "Montserrat-Regular", "Montserrat-SemiBold"
for _nombre in (LIGERA, NORMAL, SEMI):
    if _nombre not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(_nombre, str(FUENTES / f"{_nombre}.ttf")))

MAX_MAS_VENDIDO = 10  # spec §3, página 2
MAX_MENOS_VENDIDO = 5
MAX_SE_ACABA = 10  # página 3
MAX_REVISAR = 25  # página 4
MAX_CATEGORIAS = 8  # barras de «Ventas por categoría»; las demás, en «Y N más»
MAX_IMPORTANTE = 3
ALTO_MINIMO_GRAFICO = 110
MAX_BARRAS_SEGUIDAS = 7  # las que caben una debajo de otra con el gráfico más bajo
ELIPSIS = "…"
ANCHO = W - 2 * M


class ErrorPagina(RuntimeError):
    """Ni recortando lo recortable cabe una página. No debería pasar."""


@dataclass(frozen=True)
class Disposicion:
    """Cuánto se dibuja de lo que puede crecer."""

    importante: int  # frases de «Para revisar» en la página 1
    perdidas: int  # filas de «Lo que se perdió»
    revisar: int  # frases de la página 4


@dataclass
class Caja:
    """Lo que ocupa el contenido de una página (sin el adorno de líneas onduladas)."""

    x0: float = math.inf
    y0: float = math.inf
    x1: float = -math.inf
    y1: float = -math.inf
    tamano_minimo: float = math.inf

    def incluir(self, x0: float, y0: float, x1: float, y1: float) -> None:
        self.x0, self.y0 = min(self.x0, x0), min(self.y0, y0)
        self.x1, self.y1 = max(self.x1, x1), max(self.y1, y1)


@dataclass
class _Lienzo:
    """El canvas de reportlab, o nada cuando solo se mide. Anota la caja de cada página."""

    c: canvas.Canvas | None
    cajas: list[Caja] = field(default_factory=lambda: [Caja()])  # contenido de cada página
    cajas_pie: list[Caja] = field(default_factory=lambda: [Caja()])  # pie de cada página
    pisos: list[float] = field(default_factory=lambda: [M])  # la raya del pie de cada página
    en_pie: bool = False

    @property
    def caja(self) -> Caja:
        return self.cajas_pie[-1] if self.en_pie else self.cajas[-1]

    def pagina_nueva(self) -> None:
        if self.c is not None:
            self.c.showPage()
        self.cajas.append(Caja())
        self.cajas_pie.append(Caja())
        self.pisos.append(M)

    # -- texto

    def texto(self, x, y, s, size=9.5, font=NORMAL, color=NAVY, align="left", espaciado=0.0):
        ancho = stringWidth(s, font, size) + espaciado * max(len(s) - 1, 0)
        x0 = x - ancho if align == "right" else x - ancho / 2 if align == "center" else x
        self.caja.incluir(x0, y - 0.25 * size, x0 + ancho, y + 0.75 * size)
        self.caja.tamano_minimo = min(self.caja.tamano_minimo, size)
        if self.c is None or not s:
            return
        objeto = self.c.beginText(x0, y)
        objeto.setFont(font, size)
        objeto.setFillColor(color)
        objeto.setCharSpace(espaciado)  # siempre: en PDF el espaciado sigue vigente en el texto siguiente
        objeto.textOut(s)
        self.c.drawText(objeto)

    def parrafo(self, x, y, s, ancho, size=9.5, font=NORMAL, color=NAVY, leading=None, max_lineas=None):
        """Escribe `s` partido en líneas; devuelve la `y` de la línea siguiente."""
        leading = leading or size * 1.32
        for linea in _lineas(s, ancho, size, font, max_lineas):
            self.texto(x, y, linea, size, font, color)
            y -= leading
        return y

    # -- figuras

    def rect(self, x, y, w, h, color: Color, radio=0.0, borde: Color | None = None, grosor=0.8):
        self.caja.incluir(x, y, x + w, y + h)
        if self.c is None:
            return
        self.c.setFillColor(color)
        if borde is not None:
            self.c.setStrokeColor(borde)
            self.c.setLineWidth(grosor)
        if radio:
            self.c.roundRect(x, y, w, h, radio, stroke=1 if borde else 0, fill=1)
        else:
            self.c.rect(x, y, w, h, stroke=1 if borde else 0, fill=1)

    def raya(self, x1, y1, x2, y2, color: Color = NAVY, grosor=0.8):
        self.caja.incluir(min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
        if self.c is None:
            return
        self.c.setStrokeColor(color)
        self.c.setLineWidth(grosor)
        self.c.line(x1, y1, x2, y2)

    def circulo(self, x, y, r, color: Color, borde: Color | None = None, grosor=1.0):
        self.caja.incluir(x - r, y - r, x + r, y + r)
        if self.c is None:
            return
        self.c.setFillColor(color)
        if borde is not None:
            self.c.setStrokeColor(borde)
            self.c.setLineWidth(grosor)
        self.c.circle(x, y, r, stroke=1 if borde else 0, fill=1)


# ------------------------------------------------------------------ medir y partir texto


def _ancho(s: str, font=NORMAL, size=9.5) -> float:
    return stringWidth(s, font, size)


def _cortar(s: str, ancho: float, size=9.5, font=NORMAL) -> str:
    """Corta con «…» para que quepa en `ancho`."""
    if _ancho(s, font, size) <= ancho:
        return s
    while s and _ancho(s + ELIPSIS, font, size) > ancho:
        s = s[:-1]
    return s.rstrip() + ELIPSIS


def _lineas(s: str, ancho: float, size=9.5, font=NORMAL, max_lineas: int | None = None) -> list[str]:
    """Parte un texto en líneas que caben en `ancho`.

    Solo corta en espacios normales: el espacio fijo de «11:48 p. m.» no se
    parte. Una palabra que sola no cabe se corta por letras, para que nunca
    se salga del margen. Con `max_lineas`, la última se corta con «…».
    """
    lineas: list[str] = []
    actual = ""
    for palabra in s.split(" "):
        while _ancho(palabra, font, size) > ancho:
            corte = len(palabra)
            while corte > 1 and _ancho(palabra[:corte], font, size) > ancho:
                corte -= 1
            if actual:
                lineas.append(actual)
                actual = ""
            lineas.append(palabra[:corte])
            palabra = palabra[corte:]
        prueba = f"{actual} {palabra}" if actual else palabra
        if not actual or _ancho(prueba, font, size) <= ancho:
            actual = prueba
        else:
            lineas.append(actual)
            actual = palabra
    if actual:
        lineas.append(actual)
    if max_lineas is not None and len(lineas) > max_lineas:
        lineas = lineas[:max_lineas]
        lineas[-1] = _cortar(lineas[-1] + ELIPSIS, ancho, size, font)
    return lineas


def _tamano_que_cabe(s: str, font: str, maximo: float, ancho: float, minimo: float = TAMANO_MINIMO) -> float:
    size = maximo
    while size > minimo and _ancho(s, font, size) > ancho:
        size -= 0.5
    return size


Y_MARCA = H - M - 14
Y_LINEA_TITULO = Y_MARCA - 66  # la línea fina bajo el título grande de la página 1

# La esquina de las líneas onduladas: a la derecha del título más largo y encima de su línea.
ONDAS_X0 = 428
ONDAS_Y0 = Y_LINEA_TITULO + 6
ONDAS_ALCANCE = 118  # cuánto crece el radio de la primera curva a la última
ONDAS_ESTIRE = 1.35  # las curvas son más anchas que altas


# ------------------------------------------------------------------ adorno: líneas onduladas


def _curvas_ondas() -> list[list[tuple[float, float]]]:
    """Los puntos de las curvas concéntricas y onduladas de la esquina de arriba a la derecha.

    Se calculan aquí (no son una imagen). El centro queda fuera de la hoja; lo
    que se ve no pasa a la izquierda de `ONDAS_X0` ni baja de `ONDAS_Y0`, así
    que no cruza el título grande ni su línea fina (spec §3).
    """
    cx, cy = W + 36, H + 30
    n, pasos = 26, 64
    curvas = []
    for i in range(n):
        t = i / (n - 1)
        r = 30 + t * ONDAS_ALCANCE
        puntos = []
        for k in range(pasos + 1):
            angulo = math.pi + (math.pi / 2) * k / pasos  # de la izquierda hacia abajo
            onda = 1 + 0.07 * math.sin(3.2 * angulo + 2.4 * t) + 0.03 * math.sin(7 * angulo - 1.3 * t)
            puntos.append((cx + ONDAS_ESTIRE * r * onda * math.cos(angulo), cy + r * onda * math.sin(angulo)))
        curvas.append(puntos)
    return curvas


def _ondas(c: canvas.Canvas | None) -> None:
    """Dibuja las líneas onduladas. Es el único dibujo que llega al borde de la hoja."""
    if c is None:
        return
    curvas = _curvas_ondas()
    c.saveState()
    c.setLineWidth(0.55)
    for i, puntos in enumerate(curvas):
        c.setStrokeColor(NAVY, alpha=0.85 - 0.6 * i / (len(curvas) - 1))
        camino = c.beginPath()
        camino.moveTo(*puntos[0])
        for punto in puntos[1:]:
            camino.lineTo(*punto)
        c.drawPath(camino, stroke=1, fill=0)
    c.restoreState()


# ------------------------------------------------------------------ encabezado y pie (todas las páginas)


def _encabezado(l: _Lienzo, k: Contenido, numero: int, paginas: int = PAGINAS) -> float:
    _ondas(l.c)
    l.texto(M, Y_MARCA, "AY LUPITA", 14, SEMI, NAVY, espaciado=1.6)
    x = M + _ancho("AY LUPITA", SEMI, 14) + 1.6 * 8 + 14
    if k.muestra:
        ancho = _ancho(k.muestra, SEMI, 9) + 16
        l.rect(x, Y_MARCA - 4, ancho, 17, AMBAR, radio=4)
        l.texto(x + ancho / 2, Y_MARCA + 1, k.muestra, 9, SEMI, white, "center")
    pagina = f"Página {numero} de {paginas}"
    ancho = _ancho(pagina, SEMI, 9) + 16
    l.rect(W - M - ancho, Y_MARCA - 4, ancho, 17, white, radio=8)  # para que se lea sobre las líneas
    l.texto(W - M - ancho / 2, Y_MARCA + 1, pagina, 9, SEMI, NAVY, "center")
    if numero == 1:
        return Y_MARCA
    l.texto(M, Y_MARCA - 17, _cortar(k.titulo_corto, ANCHO - 150, 9.5), 9.5, NORMAL, TENUE)
    return Y_MARCA - 17


def _lineas_pie(k: Contenido) -> list[tuple[str, str]]:
    lineas = [(linea, NORMAL) for linea in _lineas(k.pie, ANCHO, 9)]
    if k.pie_muestra:
        lineas += [(linea, SEMI) for linea in _lineas(k.pie_muestra, ANCHO, 9)]
    return lineas


def _pie(l: _Lienzo, k: Contenido) -> None:
    """El pie va pegado al margen inferior; su raya es el piso del contenido de la página."""
    lineas = _lineas_pie(k)
    y = M + 2.5 + 11.5 * (len(lineas) - 1)
    techo = y + 9 + 6
    l.en_pie = True
    l.raya(M, techo, W - M, techo, GRIS, 1)
    for texto, fuente in lineas:
        l.texto(M, y, texto, 9, fuente, TENUE)
        y -= 11.5
    l.en_pie = False
    l.pisos[-1] = techo


def _piso(k: Contenido) -> float:
    lienzo = _Lienzo(None)
    _pie(lienzo, k)
    return lienzo.pisos[-1]


def _titulo_seccion(l: _Lienzo, y: float, titulo: str, color: Color = NAVY) -> float:
    """«VENTAS», en mayúsculas finas con una raya debajo, como en la plantilla."""
    l.texto(M, y, titulo, 20, LIGERA, color, espaciado=0.6)
    l.raya(M, y - 10, W - M, y - 10, NAVY, 0.9)
    return y - 34


def _subtitulo(l: _Lienzo, y: float, titulo: str, nota: str = "", color: Color = NAVY) -> float:
    l.texto(M, y, titulo, 12, SEMI, color)
    if nota:
        l.texto(M + _ancho(titulo, SEMI, 12) + 10, y, nota, 9, NORMAL, TENUE)
    return y - 12


# ------------------------------------------------------------------ tablas


@dataclass(frozen=True)
class Columna:
    titulo: str
    ancho: float | None  # None = el resto
    alinear: str = "left"  # left | right
    max_lineas: int = 2
    rojo: bool = False  # cifras en rojo (pérdidas)

    @property
    def cifra(self) -> bool:
        """Las cantidades y los importes van a la derecha; los nombres y los textos, a la izquierda."""
        return self.alinear == "right"


def _anchos(columnas: list[Columna], ancho_total: float) -> list[float]:
    fijos = sum(c.ancho for c in columnas if c.ancho)
    libres = [c for c in columnas if not c.ancho]
    return [c.ancho or (ancho_total - fijos) / len(libres) for c in columnas]


_PAD = 8
_LEADING = 11.5
ANCHO_MINIMO_TEXTO = 60  # lo menos que le queda a una columna de texto cuando una de cifras crece


def _fuente_celda(col: Columna, tono: str) -> str:
    if col.cifra:
        return NORMAL if tono == "gris" else SEMI
    return SEMI if tono == "fuerte" else NORMAL


def _ajustar(columnas: Sequence[Columna], filas: Sequence[Fila], ancho_total: float) -> list[Columna]:
    """Una cifra nunca se corta (auditoría A4a-09): si no cabe en su columna, la columna crece.

    El ancho sale de las columnas de texto sin ancho fijo, que conservan al menos
    `ANCHO_MINIMO_TEXTO`. Con cifras normales devuelve las mismas columnas. Se llama una vez con
    todas las filas de la tabla, para que una tabla que sigue en otra página no cambie de anchos.
    """
    columnas = list(columnas)
    libres = sum(1 for c in columnas if not c.ancho)
    disponible = ancho_total - sum(c.ancho for c in columnas if c.ancho) - ANCHO_MINIMO_TEXTO * libres
    for i, col in enumerate(columnas):
        if not (col.cifra and col.ancho) or disponible <= 0:
            continue
        necesario = max((_ancho(fila.celdas[i], _fuente_celda(col, fila.tono)) for fila in filas), default=0)
        falta = math.ceil(necesario + 2 * _PAD - col.ancho)
        if falta > 0:
            crece = min(falta, disponible)
            columnas[i] = replace(col, ancho=col.ancho + crece)
            disponible -= crece
    return columnas


def _lineas_fila(fila: Fila, columnas: list[Columna], anchos: list[float]) -> list[list[str]]:
    """Las líneas de cada celda. Un texto largo termina en «…»; una cifra, nunca: si ni con
    `_ajustar` cabe en una línea, sigue completa en la de abajo."""
    return [_lineas(texto, ancho - 2 * _PAD, 9.5, _fuente_celda(col, fila.tono) if col.cifra else NORMAL,
                    None if col.cifra else col.max_lineas)
            for texto, col, ancho in zip(fila.celdas, columnas, anchos)]


def _alto_fila(lineas: list[list[str]]) -> float:
    return 9 + max(len(x) for x in lineas) * _LEADING


def _tabla(l: _Lienzo, x: float, y: float, ancho_total: float, columnas: list[Columna], filas, vacio: str) -> float:
    """Tabla con encabezado azul marino y rayas finas, como la de la plantilla. Devuelve la `y` de abajo."""
    columnas = _ajustar(columnas, filas, ancho_total)
    anchos = _anchos(columnas, ancho_total)
    alto_encabezado = 24
    l.rect(x, y - alto_encabezado, ancho_total, alto_encabezado, NAVY)
    cx = x
    for col, ancho in zip(columnas, anchos):
        titulo = _cortar(col.titulo, ancho - 2 * _PAD, 9.5, SEMI)
        if col.alinear == "right":
            l.texto(cx + ancho - _PAD, y - 15.5, titulo, 9.5, SEMI, white, "right")
        else:
            l.texto(cx + _PAD, y - 15.5, titulo, 9.5, SEMI, white)
        cx += ancho
    y -= alto_encabezado
    arriba = y
    if not filas:
        l.texto(x + _PAD, y - 16.5, _cortar(vacio, ancho_total - 2 * _PAD), 9.5, NORMAL, TENUE)
        y -= 26
    for fila in filas:
        lineas = _lineas_fila(fila, columnas, anchos)
        alto = _alto_fila(lineas)
        if fila.tono == "fuerte":
            l.rect(x, y - alto, ancho_total, alto, GRIS)
        cx = x
        for celda, texto_lineas, col, ancho in zip(fila.celdas, lineas, columnas, anchos):
            # El rojo sale de lo que la celda significa, nunca de cómo empieza un texto (A4a-10):
            # la columna de pérdidas, o una cifra en negativo (existencias que no cuadran: un aviso).
            # Un nombre que empiece con «−» va del color de siempre.
            if col.rojo or (col.cifra and celda.startswith(MENOS)):
                color = ROJO
            else:
                color = TENUE if fila.tono == "gris" else NAVY
            fuente = _fuente_celda(col, fila.tono)
            yy = y - 15
            for linea in texto_lineas:
                if col.cifra:
                    l.texto(cx + ancho - _PAD, yy, linea, 9.5, fuente, color, "right")
                else:
                    l.texto(cx + _PAD, yy, linea, 9.5, fuente, color)
                yy -= _LEADING
            cx += ancho
        y -= alto
        l.raya(x, y, x + ancho_total, y, NAVY, 0.6)
    # Bordes de afuera y divisiones entre columnas.
    l.raya(x, arriba, x, y, NAVY, 0.8)
    l.raya(x + ancho_total, arriba, x + ancho_total, y, NAVY, 0.8)
    if filas:
        cx = x
        for ancho in anchos[:-1]:
            cx += ancho
            l.raya(cx, arriba, cx, y, NAVY, 0.6)
    else:
        l.raya(x, y, x + ancho_total, y, NAVY, 0.6)
    return y


# ------------------------------------------------------------------ página 1 · Resumen


def _titulo_grande(l: _Lienzo, k: Contenido, y: float) -> float:
    y -= 52
    size = _tamano_que_cabe(k.titulo, LIGERA, 31, ANCHO - 150)
    l.texto(M, y, k.titulo, size, LIGERA, NAVY, espaciado=0.8)
    l.raya(M, Y_LINEA_TITULO, M + ANCHO * 0.78, Y_LINEA_TITULO, NAVY, 0.9)
    y -= 36
    l.texto(M, y, k.periodo_texto, _tamano_que_cabe(k.periodo_texto, SEMI, 13, ANCHO), SEMI, NAVY)
    return y - 20


def _franja_sin_ventas(l: _Lienzo, k: Contenido, y: float) -> float:
    if not k.sin_ventas:
        return y
    return _aviso(l, y, SIN_VENTAS, k.sin_ventas) - 14


def _aviso(l: _Lienzo, y: float, titulo: str, texto: str) -> float:
    """Franja roja suave: el título del aviso en mayúsculas rojas y su explicación en azul marino."""
    lineas = _lineas(texto, ANCHO - 28, 9.5)
    alto = 28 + len(lineas) * 12.5
    l.rect(M, y - alto, ANCHO, alto, ROJO_SUAVE, radio=6)
    l.texto(M + 14, y - 17, titulo, 10, SEMI, ROJO)
    yy = y - 31
    for linea in lineas:
        l.texto(M + 14, yy, linea, 9.5, NORMAL, NAVY)
        yy -= 12.5
    return y - alto


# ▲ y ▼ de Montserrat miden 0.43 em de alto: al tamaño del texto casi no se ven.
TAMANO_FLECHA = 14
HOLGURA_FLECHA = 3  # lo que la flecha grande ocupa de más al partir la línea


def _linea_con_flecha(l: _Lienzo, x: float, y: float, linea: str, size: float, font: str) -> None:
    """Una línea en azul marino; la flecha, si la hay, más grande y en verde (▲) o en rojo (▼)."""
    for flecha, color in ((SUBE, VERDE), (BAJA, ROJO)):
        antes, hay, despues = linea.partition(flecha)
        if hay:
            l.texto(x, y, antes, size, font, NAVY)
            x += _ancho(antes, font, size)
            l.texto(x, y, flecha, TAMANO_FLECHA, font, color)
            l.texto(x + _ancho(flecha, font, TAMANO_FLECHA), y, despues, size, font, NAVY)
            return
    l.texto(x, y, linea, size, font, NAVY)


def _tarjetas(l: _Lienzo, k: Contenido, y: float) -> float:
    hueco = 14
    cw = (ANCHO - 2 * hueco) / 3
    bajo = y
    for i, t in enumerate(k.tarjetas):
        x = M + i * (cw + hueco)
        # Barra: cuadro azul marino con un símbolo y el título sobre menta.
        # Con pérdidas o ganancia negativa, la barra va en rojo suave: el rótulo rojo no se lee sobre menta.
        l.rect(x, y - 30, 30, 30, ROJO if t.rojo else NAVY)
        l.texto(x + 15, y - 20.5, t.simbolo, 15, SEMI, white, "center")
        l.rect(x + 30, y - 30, cw - 30, 30, ROJO_SUAVE if t.rojo else MENTA)
        size = _tamano_que_cabe(t.titulo, SEMI, 10.5, cw - 42)
        l.texto(x + 30 + (cw - 30) / 2, y - 18.5, t.titulo, size, SEMI, ROJO if t.rojo else NAVY, "center")
        # Cifra grande sobre gris.
        l.rect(x, y - 92, cw, 62, GRIS_CLARO)
        # La cifra nunca se corta ni se sale de la tarjeta: baja de tamaño hasta el mínimo que se lee (A4a-09).
        size = _tamano_que_cabe(t.valor, NORMAL, 25, cw - 20)
        l.texto(x + cw / 2, y - 68, t.valor, size, NORMAL, ROJO if t.rojo else NAVY, "center")
        # Línea de apoyo, con ▲ verde o ▼ roja si la comparación la trae.
        yy = y - 106
        for linea in _lineas(t.nota, cw - HOLGURA_FLECHA, 9.5, SEMI):
            _linea_con_flecha(l, x, yy, linea, 9.5, SEMI)
            yy -= 12
        bajo = min(bajo, yy + 12 - 9.5 * 0.25)
    return bajo - 16


def _cuenta(l: _Lienzo, k: Contenido, y: float) -> float:
    """Franja ASÍ SE CALCULÓ LA GANANCIA: vendió − costó − perdido = ganancia, en una línea.

    El reporte general lleva debajo de cada cifra la del período anterior, o una línea que dice por qué no.
    """
    alto = 92 if k.anterior or k.sin_comparacion else 76
    l.rect(M, y - alto, ANCHO, alto, GRIS)
    l.texto(M + 14, y - 20, "ASÍ SE CALCULÓ LA GANANCIA", 10.5, SEMI, NAVY)
    operadores = [MENOS, MENOS, "="]
    hueco = 26
    ancho_cifra = (ANCHO - 28 - 3 * hueco) / 4
    centros = [M + 14 + i * (ancho_cifra + hueco) + ancho_cifra / 2 for i in range(4)]
    # Primero las cuatro etiquetas y después la línea de cifras, de izquierda a
    # derecha: así el texto del PDF trae la cuenta en una sola línea (CA-5).
    rojos = (False, False, k.perdida_rojo, k.ganancia_negativa)
    for centro, (etiqueta, _valor), rojo in zip(centros, k.calculo, rojos):
        l.texto(centro, y - 40, _cortar(etiqueta, ancho_cifra, 9), 9, NORMAL, ROJO if rojo else TENUE, "center")
    for i, (centro, (_etiqueta, valor)) in enumerate(zip(centros, k.calculo)):
        size = _tamano_que_cabe(valor, SEMI, 15, ancho_cifra, 10)
        l.texto(centro, y - 60, valor, size, SEMI, ROJO if rojos[i] else NAVY, "center")
        if i < 3:
            l.texto(centro + ancho_cifra / 2 + hueco / 2, y - 60, operadores[i], 16, LIGERA, NAVY, "center")
    for centro, (valor, rojo) in zip(centros, k.anterior):
        texto = f"Antes {valor}"
        l.texto(centro, y - 79, texto, _tamano_que_cabe(texto, NORMAL, 9.5, ancho_cifra), NORMAL,
                ROJO if rojo else TENUE, "center")
    if k.sin_comparacion:
        l.texto(M + ANCHO / 2, y - 79, k.sin_comparacion, 9.5, NORMAL, TENUE, "center")
    y -= alto + 14
    return l.parrafo(M, y, k.gastos, ANCHO, 9, NORMAL, TENUE) - 4


def _proporcion(valor: Decimal, maximo: Decimal) -> float:
    """Qué parte del largo total le toca a una barra (geometría, no una cifra del negocio)."""
    return float(valor) / float(maximo) if maximo > 0 and valor > 0 else 0.0


BARRA_MINIMA = 2.0  # un día o una categoría en Q0 se ve igual, como una raya


def _encabezado_grafico(l: _Lienzo, x: float, y: float, ancho: float, titulo: str) -> float:
    l.rect(x, y - 26, ancho, 26, MENTA)
    l.texto(x + 12, y - 17, titulo, 10.5, NORMAL, NAVY)
    return y - 26


def _barras_dias(l: _Lienzo, puntos: Sequence[Punto], arriba: float, abajo: float,
                 maximo: Decimal | None = None, x: float = M, ancho: float = ANCHO) -> None:
    """Diario y semanal: una barra horizontal por día, sin ejes, cuadrícula ni leyenda.

    El día a la izquierda («Mié 18») y lo que vendió al final de la barra. El
    día del reporte (diario) o el mejor día (semanal) va en menta. `maximo` es
    la barra más larga cuando los días siguen en otra página (PDF a pedido).
    """
    alto_fila = min((arriba - abajo - 8) / len(puntos), 24)
    grueso = min(alto_fila * 0.62, 14)
    x_barra = x + max(_ancho(p.etiqueta, SEMI, 9.5) for p in puntos) + 10
    ancho_monto = max(_ancho(p.monto, SEMI, 9.5) for p in puntos) + 8
    largo_total = x + ancho - ancho_monto - x_barra
    maximo = max(p.vendio for p in puntos) if maximo is None else maximo
    y = arriba - 8
    for p in puntos:
        centro = y - alto_fila / 2
        fuente = SEMI if p.resaltado else NORMAL
        l.texto(x, centro - 3.2, p.etiqueta, 9.5, fuente, NAVY)
        largo = max(BARRA_MINIMA, largo_total * _proporcion(p.vendio, maximo))
        l.rect(x_barra, centro - grueso / 2, largo, grueso, MENTA if p.resaltado else NAVY_SUAVE, radio=2)
        l.texto(x_barra + largo + 6, centro - 3.2, p.monto, 9.5, SEMI, NAVY)
        y -= alto_fila


def _columnas_mes(l: _Lienzo, k: Contenido, arriba: float, abajo: float) -> None:
    """Mensual: una columna por día, sin números encima, salvo el mejor y el peor día.

    Esos dos llevan su monto y su fecha en una franja de arriba, con una
    raya fina hasta su columna. Abajo, solo los días 1, 8, 15, 22 y 29.
    """
    puntos = k.grafico
    franja = 26  # dos líneas de 9 pt
    y_base, y_techo = abajo + 14, arriba - 8 - franja
    paso = ANCHO / len(puntos)
    grueso = paso * 0.66
    maximo = max(p.vendio for p in puntos)

    def centro(i: int) -> float:
        return M + paso * (i + 0.5)

    for i, p in enumerate(puntos):
        alto = max(1.5, (y_techo - y_base) * _proporcion(p.vendio, maximo))
        l.rect(centro(i) - grueso / 2, y_base, grueso, alto, MENTA if p.resaltado else NAVY_SUAVE)
        if p.etiqueta:
            l.texto(centro(i), abajo + 2.5, p.etiqueta, 9, NORMAL, NAVY, "center")

    marcados = [(i, p) for i, p in enumerate(puntos) if p.nota]
    anchos = [max(_ancho(p.monto, SEMI, 9), _ancho(p.nota, NORMAL, 9)) for _, p in marcados]
    xs = [min(max(centro(i), M + a / 2), W - M - a / 2) for (i, _), a in zip(marcados, anchos)]
    if len(xs) == 2:  # si quedan encimados, se separan
        (xa, aa), (xb, ab) = sorted(zip(xs, anchos))
        falta = (aa + ab) / 2 + 8 - (xb - xa)
        if falta > 0:
            xa, xb = xa - falta / 2, xb + falta / 2
            if xa - aa / 2 < M:
                xa, xb = M + aa / 2, xb + (M + aa / 2 - xa)
            if xb + ab / 2 > W - M:
                xa, xb = xa - (xb + ab / 2 - (W - M)), W - M - ab / 2
        orden = sorted(range(2), key=lambda n: xs[n])
        xs[orden[0]], xs[orden[1]] = xa, xb
    for ((i, p), x) in zip(marcados, xs):
        l.texto(x, arriba - 8 - 9, p.monto, 9, SEMI, NAVY, "center")
        l.texto(x, arriba - 8 - 20, p.nota, 9, NORMAL, TENUE, "center")
        tope = y_base + max(1.5, (y_techo - y_base) * _proporcion(p.vendio, maximo))
        if y_techo + 1 - tope > 2:
            l.raya(centro(i), y_techo + 1, centro(i), tope + 2, TENUE, 0.5)


def _grafico(l: _Lienzo, k: Contenido, arriba: float, abajo: float) -> None:
    """Lo que vendió cada día (`resumen_por_dia`): barras en el diario y el semanal, columnas en el mensual."""
    arriba = _encabezado_grafico(l, M, arriba, ANCHO, k.grafico_titulo)
    if not k.grafico:
        return
    if k.en_columnas:
        _columnas_mes(l, k, arriba, abajo)
        return
    if len(k.grafico) <= MAX_BARRAS_SEGUIDAS:
        _barras_dias(l, k.grafico, arriba, abajo)
        return
    # El general, hasta 14 barras: en dos mitades, una al lado de la otra y con la misma escala.
    mitad, ancho = (len(k.grafico) + 1) // 2, (ANCHO - 24) / 2
    maximo = max(p.vendio for p in k.grafico)
    _barras_dias(l, k.grafico[:mitad], arriba, abajo, maximo, M, ancho)
    resto_alto = (arriba - 8 - abajo) * (len(k.grafico) - mitad) / mitad  # renglones del mismo alto
    _barras_dias(l, k.grafico[mitad:], arriba, arriba - 8 - resto_alto, maximo, M + ancho + 24, ancho)


def _contenido_importante(k: Contenido, n: int) -> list[tuple[str, str]]:
    """(tipo, texto) de lo que va en «Lo más importante»: destacados, frases y remisión."""
    partes = [("destacado", d) for d in k.destacados]
    if not k.revisar:
        partes.append(("nada", k.importante()[0]))
    else:
        partes += [("frase", f) for f in k.revisar[:n]]
        if len(k.revisar) > n:  # no cupieron todos; cuántos son lo dice la consulta (`k.asuntos`)
            partes.append(("remite", f"Vea los {k.asuntos} en la página 4."))
    return partes


def _alto_importante(k: Contenido, n: int) -> float:
    alto = 40
    for tipo, texto in _contenido_importante(k, n):
        sangria = 26 if tipo == "frase" else 14 if tipo == "destacado" else 0
        alto += len(_lineas(texto, ANCHO - 28 - sangria, 9.5)) * 12.2 + 5
    return alto + 6


def _importante(l: _Lienzo, k: Contenido, y: float, n: int) -> float:
    alto = _alto_importante(k, n)
    l.rect(M, y - alto, ANCHO, alto, GRIS)
    l.texto(M + 14, y - 22, "LO MÁS IMPORTANTE", 11.5, SEMI, NAVY)
    yy = y - 42
    for i, (tipo, texto) in enumerate(_contenido_importante(k, n)):
        if tipo == "frase":
            numero = k.revisar.index(texto) + 1 if texto in k.revisar else i + 1
            l.circulo(M + 22, yy + 3.2, 7.5, ROJO)
            l.texto(M + 22, yy + 0.1, str(numero), 9, SEMI, white, "center")
            yy = l.parrafo(M + 40, yy, texto, ANCHO - 54, 9.5, NORMAL, NAVY, leading=12.2)
        elif tipo == "destacado":
            l.rect(M + 15, yy + 0.5, 5, 5, MENTA)
            yy = l.parrafo(M + 28, yy, texto, ANCHO - 42, 9.5, SEMI, NAVY, leading=12.2)
        else:
            yy = l.parrafo(M + 14, yy, texto, ANCHO - 28, 9.5, SEMI, NAVY, leading=12.2)
        yy -= 5
    return y - alto


def _pagina_resumen(l: _Lienzo, k: Contenido, d: Disposicion) -> None:
    y = _encabezado(l, k, 1)
    y = _titulo_grande(l, k, y)
    y = _franja_sin_ventas(l, k, y)
    y = _tarjetas(l, k, y)
    y = _cuenta(l, k, y)
    _pie(l, k)
    arriba_caja = l.pisos[-1] + 14 + _alto_importante(k, d.importante)
    _grafico(l, k, y - 4, arriba_caja + 18)
    _importante(l, k, arriba_caja, d.importante)


# ------------------------------------------------------------------ página 2 · Ventas


COLUMNAS_VENTAS = [Columna("PRODUCTO", None), Columna("CANTIDAD", 78, "right", 1), Columna("VENDIÓ", 96, "right", 1)]


def _categorias(l: _Lienzo, k: Contenido, x: float, y: float, ancho: float) -> float:
    """Recuadro «Ventas por categoría»: barras de mayor a menor con el monto de la consulta (R1).

    Sin porcentajes. Cada categoría lleva su nombre arriba y su barra con el
    monto al final.
    """
    l.rect(x, y - 28, ancho, 28, MENTA)
    l.texto(x + ancho / 2, y - 18, "VENTAS POR CATEGORÍA", 10.5, NORMAL, NAVY, "center")
    porciones = k.categorias
    if not porciones or porciones[0].valor <= 0:
        alto = 28 + 50
        l.rect(x, y - alto, ancho, alto - 28, GRIS_CLARO)
        l.parrafo(x + 12, y - 52, k.categorias_vacio, ancho - 24, 9.5, NORMAL, TENUE)
        return y - alto
    visibles = porciones[:MAX_CATEGORIAS]
    mas = resto(len(porciones), len(visibles))
    lineas_mas = _lineas(mas, ancho - 28, 9) if mas else []
    alto_fila = 29
    alto = 28 + 12 + len(visibles) * alto_fila + len(lineas_mas) * 12 + 6
    l.rect(x, y - alto, ancho, alto - 28, GRIS_CLARO)
    ancho_monto = max(_ancho(p.monto, SEMI, 9) for p in visibles) + 6
    largo_total = ancho - 28 - ancho_monto
    maximo = porciones[0].valor  # vienen de mayor a menor
    yy = y - 28 - 12
    for p in visibles:
        l.texto(x + 14, yy - 9, _cortar(p.categoria, ancho - 28, 9), 9, NORMAL, NAVY)
        largo = max(BARRA_MINIMA, largo_total * _proporcion(p.valor, maximo))
        l.rect(x + 14, yy - 23, largo, 9, AZUL, radio=2)
        l.texto(x + 14 + largo + 6, yy - 21.5, p.monto, 9, SEMI, NAVY)
        yy -= alto_fila
    for linea in lineas_mas:
        l.texto(x + 14, yy - 9, linea, 9, NORMAL, TENUE)
        yy -= 12
    return y - alto


def _pagina_ventas(l: _Lienzo, k: Contenido, _d: Disposicion) -> None:
    y = _encabezado(l, k, 2) - 46
    y = _titulo_seccion(l, y, "VENTAS")
    y = _subtitulo(l, y, "LO QUE MÁS SE VENDIÓ") - 8
    y = _tabla(l, M, y, ANCHO, COLUMNAS_VENTAS, k.mas_vendido[:MAX_MAS_VENDIDO], k.mas_vendido_vacio) - 26
    ancho_cajon = 212
    ancho_tabla = ANCHO - ancho_cajon - 20
    yy = _subtitulo(l, y, "LO QUE MENOS SE VENDIÓ") - 8
    columnas = [Columna("PRODUCTO", None), Columna("CANTIDAD", 78, "right", 1), Columna("VENDIÓ", 78, "right", 1)]
    _tabla(l, M, yy, ancho_tabla, columnas, k.menos_vendido[:MAX_MENOS_VENDIDO], k.menos_vendido_vacio)
    _categorias(l, k, W - M - ancho_cajon, y + 12, ancho_cajon)
    _pie(l, k)


# ------------------------------------------------------------------ página 3 · Inventario y pérdidas


COLUMNAS_SE_ACABA = [Columna("PRODUCTO", None), Columna("QUEDAN", 78, "right", 1),
                     Columna("ÚLTIMO CONTEO", 170, "left", 1)]
COLUMNAS_PERDIDAS = [Columna("PRODUCTO", 150), Columna("MOTIVO", None, max_lineas=3),
                     Columna("CANTIDAD", 78, "right", 1), Columna("COSTO", 82, "right", 1, rojo=True)]


def _pagina_inventario(l: _Lienzo, k: Contenido, d: Disposicion) -> None:
    y = _encabezado(l, k, 3) - 46
    y = _titulo_seccion(l, y, "INVENTARIO Y PÉRDIDAS")
    y = _subtitulo(l, y, "SE ESTÁ ACABANDO", k.se_acaba_nota) - 8
    y = _tabla(l, M, y, ANCHO, COLUMNAS_SE_ACABA, k.se_acaba[:MAX_SE_ACABA], k.se_acaba_vacio) - 26
    y = _subtitulo(l, y, k.perdidas_titulo, color=ROJO if k.perdida_rojo else NAVY) - 8
    y = _tabla(l, M, y, ANCHO, COLUMNAS_PERDIDAS, k.perdidas[:d.perdidas], k.perdidas_vacio) - 16
    mas = resto(len(k.perdidas), d.perdidas)
    if mas:
        l.texto(M, y, mas, 9.5, SEMI, NAVY)
        y -= 14
    l.texto(M, y, k.perdidas_nota, 9, NORMAL, TENUE)
    _pie(l, k)


# ------------------------------------------------------------------ página 4 · Para revisar


def _pagina_revisar(l: _Lienzo, k: Contenido, d: Disposicion) -> None:
    y = _encabezado(l, k, 4) - 46
    y = _titulo_seccion(l, y, f"PARA REVISAR ({k.asuntos})", ROJO if k.revisar else NAVY)
    if not k.revisar:
        l.rect(M, y - 40, ANCHO, 40, GRIS)
        l.texto(M + 14, y - 24, k.importante()[0], 10.5, SEMI, NAVY)
    for i, frase in enumerate(k.revisar[:d.revisar], 1):
        l.circulo(M + 9, y + 3.2, 8.5, ROJO)
        l.texto(M + 9, y + 0.1, str(i), 9, SEMI, white, "center")
        y = l.parrafo(M + 28, y, frase, ANCHO - 28, 9.5, NORMAL, NAVY, leading=11.8) - 5
    mas = resto(k.asuntos, d.revisar)
    if mas:
        l.texto(M, y - 4, mas, 10, SEMI, NAVY)
    _pie(l, k)


# ------------------------------------------------------------------ medir, ajustar y dibujar


_PAGINAS = (_pagina_resumen, _pagina_ventas, _pagina_inventario, _pagina_revisar)


def _cabe(k: Contenido, d: Disposicion, numero: int) -> bool:
    """El contenido de la página queda dentro de los márgenes y sin pisar el pie."""
    lienzo = _Lienzo(None)
    _PAGINAS[numero - 1](lienzo, k, d)
    caja, piso = lienzo.cajas[-1], lienzo.pisos[-1]
    return caja.y0 >= piso + 6 and caja.x0 >= M - 0.01 and caja.x1 <= W - M + 0.01 and caja.y1 <= H - M + 0.01


def _alto_del_grafico(k: Contenido, d: Disposicion) -> float:
    lienzo = _Lienzo(None)
    y = _encabezado(lienzo, k, 1)
    y = _titulo_grande(lienzo, k, y)
    y = _franja_sin_ventas(lienzo, k, y)
    y = _tarjetas(lienzo, k, y)
    y = _cuenta(lienzo, k, y)
    arriba_caja = _piso(k) + 14 + _alto_importante(k, d.importante)
    return (y - 4) - (arriba_caja + 18)


def disponer(k: Contenido) -> Disposicion:
    """Cuánto de lo que puede crecer cabe en su página (plan §3)."""
    d = Disposicion(importante=MAX_IMPORTANTE, perdidas=len(k.perdidas), revisar=min(len(k.revisar), MAX_REVISAR))
    while _alto_del_grafico(k, d) < ALTO_MINIMO_GRAFICO or not _cabe(k, d, 1):
        if d.importante == 0:
            raise ErrorPagina("La página 1 no cabe ni con el gráfico más bajo.")
        d = replace(d, importante=d.importante - 1)
    while not _cabe(k, d, 3):
        if d.perdidas == 0:
            raise ErrorPagina("La página 3 no cabe ni sin filas de pérdidas.")
        d = replace(d, perdidas=d.perdidas - 1)
    while not _cabe(k, d, 4):
        if d.revisar == 0:
            raise ErrorPagina("La página 4 no cabe ni sin frases.")
        d = replace(d, revisar=d.revisar - 1)
    if not _cabe(k, d, 2):
        raise ErrorPagina("La página 2 no cabe.")
    return d


def medir(k: Contenido) -> list[Caja]:
    """La caja de todo lo dibujado en cada página, pie incluido y sin el adorno (CA-2)."""
    d = disponer(k)
    lienzo = _Lienzo(None)
    for numero, pagina in enumerate(_PAGINAS, 1):
        if numero > 1:
            lienzo.pagina_nueva()
        pagina(lienzo, k, d)
    cajas = []
    for contenido, pie in zip(lienzo.cajas, lienzo.cajas_pie):
        caja = Caja(tamano_minimo=min(contenido.tamano_minimo, pie.tamano_minimo))
        caja.incluir(contenido.x0, contenido.y0, contenido.x1, contenido.y1)
        caja.incluir(pie.x0, pie.y0, pie.x1, pie.y1)
        cajas.append(caja)
    return cajas


def dibujar(k: Contenido) -> bytes:
    """El PDF de 4 páginas, en bytes. Mismo contenido → mismos bytes."""
    d = disponer(k)
    salida = io.BytesIO()
    c = canvas.Canvas(salida, pagesize=A4, invariant=1, pageCompression=1)
    c.setTitle(f"{k.titulo_corto}")
    c.setAuthor("audit-bot")
    c.setCreator("audit-bot")
    c.setSubject(k.nombre_archivo)
    lienzo = _Lienzo(c)
    for numero, pagina in enumerate(_PAGINAS, 1):
        if numero > 1:
            lienzo.pagina_nueva()
        pagina(lienzo, k, d)
    c.showPage()
    c.save()
    return salida.getvalue()
