"""Dibujo del PDF con reportlab: diseño del 29/11/2026 (002 spec §3, plan §3).

A4 vertical, márgenes de 40 pt y **siempre 4 páginas**: Resumen, Ventas,
Inventario y pérdidas, Para revisar. El estilo sale de la plantilla de Canva
que eligió Julio (azul marino, verde menta, Montserrat, tarjetas con barra
de color, líneas onduladas), pero nada se copia de ella: las líneas
onduladas, la dona y el gráfico se dibujan aquí.

El texto llega ya escrito en un `textos.Contenido`. **Aquí no se calcula
ninguna cifra del negocio (R1):** solo se miden textos y se ubican cosas.
Las únicas cuentas son de geometría (el ángulo de cada porción de la dona,
la escala del gráfico).

Antes de dibujar se mide: cada página se recorre sin pintar con un
`_Lienzo` sin canvas, que anota la caja de todo lo que se dibujaría. Lo que
puede crecer se ajusta a lo que cabe (plan §3):

* página 1: el gráfico toma el alto que queda; si ni así cabe, «Lo más
  importante» muestra menos frases (todas siguen en la página 4);
* página 3: las pérdidas que quepan, con «Y N más: …»;
* página 4: hasta 25 frases de «Para revisar», las que quepan, con «Y N más: …».

Ninguna tabla se parte entre páginas: cada una se dibuja entera en la suya.
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass, field, replace
from decimal import Decimal
from pathlib import Path

from reportlab.lib.colors import Color, HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

from reporte.textos import MENOS, Contenido, Fila, dinero, resto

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
ROJO = HexColor("#C0392B")
ROJO_SUAVE = HexColor("#FBEAE8")
TENUE = HexColor("#585A8C")  # texto secundario, azul marino apagado
REJILLA = HexColor("#D9DAEC")
AMBAR = HexColor("#B7791F")  # solo el sello de «MUESTRA»
PORCIONES = (MENTA, AZUL, NAVY, HexColor("#8FF9DC"), HexColor("#9CC8DF"), HexColor("#8B8CC0"),
             HexColor("#C5C6E3"), HexColor("#CDEFE5"))
GRIS_PORCION = HexColor("#BDBDC6")  # las categorías que no caben en la leyenda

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
MAX_CATEGORIAS = 8  # filas de la leyenda, una por color (todas van en la dona)
MAX_IMPORTANTE = 3
ALTO_MINIMO_GRAFICO = 110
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


def _encabezado(l: _Lienzo, k: Contenido, numero: int) -> float:
    _ondas(l.c)
    l.texto(M, Y_MARCA, "AY LUPITA", 14, SEMI, NAVY, espaciado=1.6)
    x = M + _ancho("AY LUPITA", SEMI, 14) + 1.6 * 8 + 14
    if k.muestra:
        ancho = _ancho(k.muestra, SEMI, 9) + 16
        l.rect(x, Y_MARCA - 4, ancho, 17, AMBAR, radio=4)
        l.texto(x + ancho / 2, Y_MARCA + 1, k.muestra, 9, SEMI, white, "center")
    pagina = f"Página {numero} de {PAGINAS}"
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


def _titulo_seccion(l: _Lienzo, y: float, titulo: str) -> float:
    """«VENTAS», en mayúsculas finas con una raya debajo, como en la plantilla."""
    l.texto(M, y, titulo.upper(), 20, LIGERA, NAVY, espaciado=0.6)
    l.raya(M, y - 10, W - M, y - 10, NAVY, 0.9)
    return y - 34


def _subtitulo(l: _Lienzo, y: float, titulo: str, nota: str = "") -> float:
    l.texto(M, y, titulo, 12, SEMI, NAVY)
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


def _anchos(columnas: list[Columna], ancho_total: float) -> list[float]:
    fijos = sum(c.ancho for c in columnas if c.ancho)
    libres = [c for c in columnas if not c.ancho]
    return [c.ancho or (ancho_total - fijos) / len(libres) for c in columnas]


_PAD = 8
_LEADING = 11.5


def _lineas_fila(fila: Fila, columnas: list[Columna], anchos: list[float]) -> list[list[str]]:
    return [_lineas(texto, ancho - 2 * _PAD, 9.5, NORMAL, col.max_lineas)
            for texto, col, ancho in zip(fila.celdas, columnas, anchos)]


def _alto_fila(lineas: list[list[str]]) -> float:
    return 9 + max(len(x) for x in lineas) * _LEADING


def _tabla(l: _Lienzo, x: float, y: float, ancho_total: float, columnas: list[Columna], filas, vacio: str) -> float:
    """Tabla con encabezado azul marino y rayas finas, como la de la plantilla. Devuelve la `y` de abajo."""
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
        cx = x
        for texto_lineas, col, ancho in zip(lineas, columnas, anchos):
            yy = y - 15
            for linea in texto_lineas:
                color = TENUE if fila.tono == "gris" else NAVY
                if (col.rojo and fila.tono != "gris") or linea.startswith(MENOS):  # pérdidas y negativos
                    color = ROJO
                fuente = SEMI if col.alinear == "right" and fila.tono != "gris" else NORMAL
                if col.alinear == "right":
                    l.texto(cx + ancho - _PAD, yy, linea, 9.5, fuente, color, "right")
                else:
                    l.texto(cx + _PAD, yy, linea, 9.5, NORMAL, color)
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
    l.texto(M, y, _cortar(k.periodo_texto, ANCHO, 13, SEMI), 13, SEMI, NAVY)
    return y - 20


def _franja_sin_ventas(l: _Lienzo, k: Contenido, y: float) -> float:
    if not k.sin_ventas:
        return y
    lineas = _lineas(k.sin_ventas, ANCHO - 28, 10, SEMI)
    alto = 14 + len(lineas) * 13
    l.rect(M, y - alto, ANCHO, alto, ROJO_SUAVE, radio=6)
    yy = y - 17
    for linea in lineas:
        l.texto(M + 14, yy, linea, 10, SEMI, ROJO)
        yy -= 13
    return y - alto - 14


def _tarjetas(l: _Lienzo, k: Contenido, y: float) -> float:
    hueco = 14
    cw = (ANCHO - 2 * hueco) / 3
    bajo = y
    for i, t in enumerate(k.tarjetas):
        x = M + i * (cw + hueco)
        # Barra: cuadro azul marino con un símbolo y el título sobre menta.
        l.rect(x, y - 30, 30, 30, NAVY)
        l.texto(x + 15, y - 20.5, t.simbolo, 15, SEMI, white, "center")
        l.rect(x + 30, y - 30, cw - 30, 30, MENTA)
        size = _tamano_que_cabe(t.titulo, NORMAL, 10.5, cw - 42)
        l.texto(x + 30 + (cw - 30) / 2, y - 18.5, t.titulo, size, NORMAL, NAVY, "center")
        # Cifra grande sobre gris.
        l.rect(x, y - 92, cw, 62, GRIS_CLARO)
        size = _tamano_que_cabe(t.valor, NORMAL, 25, cw - 20, 14)
        l.texto(x + cw / 2, y - 68, t.valor, size, NORMAL, ROJO if t.rojo else NAVY, "center")
        # Línea de apoyo.
        yy = l.parrafo(x, y - 106, t.nota, cw, 9.5, SEMI, NAVY, leading=12)
        bajo = min(bajo, yy + 12 - 9.5 * 0.25)
    return bajo - 16


def _cuenta(l: _Lienzo, k: Contenido, y: float) -> float:
    """Franja «Así se calculó la ganancia»: vendió − costó − perdido = ganancia, en una línea."""
    alto = 76
    l.rect(M, y - alto, ANCHO, alto, GRIS)
    l.texto(M + 14, y - 20, "Así se calculó la ganancia", 10.5, SEMI, NAVY)
    operadores = [MENOS, MENOS, "="]
    hueco = 26
    ancho_cifra = (ANCHO - 28 - 3 * hueco) / 4
    centros = [M + 14 + i * (ancho_cifra + hueco) + ancho_cifra / 2 for i in range(4)]
    # Primero las cuatro etiquetas y después la línea de cifras, de izquierda a
    # derecha: así el texto del PDF trae la cuenta en una sola línea (CA-5).
    for centro, (etiqueta, _valor) in zip(centros, k.calculo):
        l.texto(centro, y - 40, _cortar(etiqueta, ancho_cifra, 9), 9, NORMAL, TENUE, "center")
    rojos = (False, False, k.perdida_rojo, k.ganancia_negativa)
    for i, (centro, (_etiqueta, valor)) in enumerate(zip(centros, k.calculo)):
        size = _tamano_que_cabe(valor, SEMI, 15, ancho_cifra, 10)
        l.texto(centro, y - 60, valor, size, SEMI, ROJO if rojos[i] else NAVY, "center")
        if i < 3:
            l.texto(centro + ancho_cifra / 2 + hueco / 2, y - 60, operadores[i], 16, LIGERA, NAVY, "center")
    y -= alto + 14
    return l.parrafo(M, y, k.gastos, ANCHO, 9, NORMAL, TENUE) - 4


def _escala(valores: list[float]) -> tuple[float, float, float]:
    """Mínimo, máximo y paso «redondos» del eje del gráfico (geometría, no cifras del negocio)."""
    bajo, alto = min(0.0, *valores), max(0.0, *valores)
    if alto - bajo <= 0:
        return 0.0, 100.0, 25.0
    crudo = (alto - bajo) / 4
    magnitud = 10 ** math.floor(math.log10(crudo))
    paso = next(m * magnitud for m in (1, 2, 2.5, 5, 10) if m * magnitud >= crudo)
    return math.floor(bajo / paso) * paso, math.ceil(alto / paso) * paso, paso


def _etiqueta_eje(valor: float) -> str:
    return dinero(Decimal(str(round(valor, 2))))


def _grafico(l: _Lienzo, k: Contenido, arriba: float, abajo: float) -> None:
    """Gráfico de línea de `resumen_por_dia`: lo que vendió y la ganancia de cada día."""
    # Encabezado menta con la leyenda.
    l.rect(M, arriba - 26, ANCHO, 26, MENTA)
    l.texto(M + 12, arriba - 17, k.grafico_titulo, 10.5, NORMAL, NAVY)
    x = W - M - 12
    for nombre, color in (("Ganancia", AZUL), ("Vendió", NAVY)):
        ancho = _ancho(nombre, SEMI, 9)
        l.texto(x, arriba - 17, nombre, 9, SEMI, NAVY, "right")
        l.raya(x - ancho - 22, arriba - 14, x - ancho - 6, arriba - 14, color, 2)
        x -= ancho + 34
    puntos = k.grafico
    if not puntos:
        return
    valores = [float(p.vendio) for p in puntos] + [float(p.ganancia) for p in puntos]
    minimo, maximo, paso = _escala(valores)
    marcas = [minimo + i * paso for i in range(int(round((maximo - minimo) / paso)) + 1)]
    ancho_eje = max(_ancho(_etiqueta_eje(v), NORMAL, 9) for v in marcas) + 8
    x0, x1 = M + ancho_eje, W - M - 4
    y_alto, y_bajo = arriba - 26 - 16, abajo + 16  # deja lugar a los días abajo

    def y_de(v: float) -> float:
        return y_bajo + (v - minimo) / (maximo - minimo) * (y_alto - y_bajo)

    paso_x = (x1 - x0) / len(puntos)

    def x_de(i: int) -> float:
        return x0 + paso_x * (i + 0.5)

    for i, p in enumerate(puntos):  # el día del reporte, resaltado en menta
        if p.resaltado:
            l.rect(x_de(i) - paso_x * 0.32, y_bajo, paso_x * 0.64, y_alto - y_bajo + 4, MENTA, radio=3)
    for v in marcas:
        l.raya(x0, y_de(v), x1, y_de(v), NAVY if v == 0 else REJILLA, 0.9 if v == 0 else 0.6)
        l.texto(x0 - 6, y_de(v) - 3, _etiqueta_eje(v), 9, NORMAL, TENUE, "right")
    for i, p in enumerate(puntos):
        fuente = SEMI if p.resaltado else NORMAL
        l.texto(x_de(i), abajo + 2.5, p.etiqueta, 9, fuente, NAVY, "center")
    lado = 5 if len(puntos) <= 10 else 3.6
    for serie, color in (("ganancia", AZUL), ("vendio", NAVY)):
        coordenadas = [(x_de(i), y_de(float(getattr(p, serie)))) for i, p in enumerate(puntos)]
        for (xa, ya), (xb, yb) in zip(coordenadas, coordenadas[1:]):
            l.raya(xa, ya, xb, yb, color, 1.6)
        for (xp, yp), p in zip(coordenadas, puntos):
            if serie == "vendio":
                grande = lado + 2 if p.resaltado else lado
                l.rect(xp - grande / 2, yp - grande / 2, grande, grande, NAVY)
            else:
                l.circulo(xp, yp, lado / 2.2, AZUL)


def _contenido_importante(k: Contenido, n: int) -> list[tuple[str, str]]:
    """(tipo, texto) de lo que va en «Lo más importante»: destacados, frases y remisión."""
    partes = [("destacado", d) for d in k.destacados]
    if not k.revisar:
        partes.append(("nada", k.importante()[0]))
    else:
        partes += [("frase", f) for f in k.revisar[:n]]
        if len(k.revisar) > n:
            partes.append(("remite", f"Vea los {len(k.revisar)} en la página 4."))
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
    l.texto(M + 14, y - 22, "Lo más importante", 11.5, SEMI, NAVY)
    yy = y - 42
    for i, (tipo, texto) in enumerate(_contenido_importante(k, n)):
        if tipo == "frase":
            numero = k.revisar.index(texto) + 1 if texto in k.revisar else i + 1
            l.circulo(M + 22, yy + 3.2, 7.5, NAVY)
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


COLUMNAS_VENTAS = [Columna("Producto", None), Columna("Cantidad", 78, "right", 1), Columna("Vendió", 96, "right", 1)]


def _color_porcion(i: int) -> Color:
    return PORCIONES[i] if i < len(PORCIONES) else GRIS_PORCION


def _dona(l: _Lienzo, k: Contenido, x: float, y: float, ancho: float) -> float:
    """Recuadro «Ventas por categoría»: encabezado menta, dona y montos de la consulta (R1)."""
    l.rect(x, y - 28, ancho, 28, MENTA)
    l.texto(x + ancho / 2, y - 18, "Ventas por categoría", 10.5, NORMAL, NAVY, "center")
    porciones = k.categorias
    total = float(k.categorias_total)
    if not porciones or total <= 0:
        alto = 28 + 50
        l.rect(x, y - alto, ancho, alto - 28, GRIS_CLARO)
        l.parrafo(x + 12, y - 52, k.categorias_vacio, ancho - 24, 9.5, NORMAL, TENUE)
        return y - alto
    visibles = porciones[:MAX_CATEGORIAS]
    radio = 54
    alto = 28 + 16 + 2 * radio + 18 + len(visibles) * 14.5 + (14.5 if len(porciones) > len(visibles) else 0) + 8
    l.rect(x, y - alto, ancho, alto - 28, GRIS_CLARO)
    cx, cy = x + ancho / 2, y - 28 - 16 - radio
    l.caja.incluir(cx - radio, cy - radio, cx + radio, cy + radio)
    if l.c is not None:
        inicio = 90.0
        for i, p in enumerate(porciones):
            extension = -360 * float(p.valor) / total  # en el sentido del reloj, desde arriba
            l.c.setFillColor(_color_porcion(i))
            l.c.setStrokeColor(GRIS_CLARO)
            l.c.setLineWidth(1.2)
            if len(porciones) == 1:
                l.c.circle(cx, cy, radio, stroke=0, fill=1)
            else:
                l.c.wedge(cx - radio, cy - radio, cx + radio, cy + radio, inicio, extension, stroke=1, fill=1)
            inicio += extension
    l.circulo(cx, cy, radio * 0.56, GRIS_CLARO)
    yy = cy - radio - 22
    for i, p in enumerate(visibles):
        l.rect(x + 14, yy, 8, 8, _color_porcion(i))
        ancho_monto = _ancho(p.monto, SEMI, 9)
        l.texto(x + 28, yy, _cortar(p.categoria, ancho - 52 - ancho_monto, 9), 9, NORMAL, NAVY)
        l.texto(x + ancho - 14, yy, p.monto, 9, SEMI, NAVY, "right")
        yy -= 14.5
    if len(porciones) > len(visibles):
        l.rect(x + 14, yy, 8, 8, GRIS_PORCION)
        l.texto(x + 28, yy, f"Y {len(porciones) - len(visibles)} más, en gris en la dona.", 9, NORMAL, TENUE)
    return y - alto


def _pagina_ventas(l: _Lienzo, k: Contenido, _d: Disposicion) -> None:
    y = _encabezado(l, k, 2) - 46
    y = _titulo_seccion(l, y, "Ventas")
    y = _subtitulo(l, y, "Lo que más se vendió") - 8
    y = _tabla(l, M, y, ANCHO, COLUMNAS_VENTAS, k.mas_vendido[:MAX_MAS_VENDIDO], k.mas_vendido_vacio) - 26
    ancho_dona = 212
    ancho_tabla = ANCHO - ancho_dona - 20
    yy = _subtitulo(l, y, "Lo que menos se vendió") - 8
    columnas = [Columna("Producto", None), Columna("Cantidad", 70, "right", 1), Columna("Vendió", 78, "right", 1)]
    _tabla(l, M, yy, ancho_tabla, columnas, k.menos_vendido[:MAX_MENOS_VENDIDO], k.menos_vendido_vacio)
    _dona(l, k, W - M - ancho_dona, y + 12, ancho_dona)
    _pie(l, k)


# ------------------------------------------------------------------ página 3 · Inventario y pérdidas


COLUMNAS_SE_ACABA = [Columna("Producto", None), Columna("Quedan", 78, "right", 1),
                     Columna("Último conteo", 170, "left", 1)]
COLUMNAS_PERDIDAS = [Columna("Producto", 150), Columna("Motivo", None, max_lineas=3),
                     Columna("Cantidad", 70, "right", 1), Columna("Costo", 82, "right", 1, rojo=True)]


def _pagina_inventario(l: _Lienzo, k: Contenido, d: Disposicion) -> None:
    y = _encabezado(l, k, 3) - 46
    y = _titulo_seccion(l, y, "Inventario y pérdidas")
    y = _subtitulo(l, y, "Se está acabando", k.se_acaba_nota) - 8
    y = _tabla(l, M, y, ANCHO, COLUMNAS_SE_ACABA, k.se_acaba[:MAX_SE_ACABA], k.se_acaba_vacio) - 26
    y = _subtitulo(l, y, k.perdidas_titulo) - 8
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
    y = _titulo_seccion(l, y, f"Para revisar ({len(k.revisar)})")
    if not k.revisar:
        l.rect(M, y - 40, ANCHO, 40, GRIS)
        l.texto(M + 14, y - 24, k.importante()[0], 10.5, SEMI, NAVY)
    for i, frase in enumerate(k.revisar[:d.revisar], 1):
        l.circulo(M + 9, y + 3.2, 8.5, NAVY)
        l.texto(M + 9, y + 0.1, str(i), 9, SEMI, white, "center")
        y = l.parrafo(M + 28, y, frase, ANCHO - 28, 9.5, NORMAL, NAVY, leading=11.8) - 5
    mas = resto(len(k.revisar), d.revisar)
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
