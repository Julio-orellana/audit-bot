"""Dibujo del PDF diario con reportlab, a partir de `referencias/generar_muestra.py`.

Mismo tamaño (400 × 832 pt), colores, márgenes y bloques que la muestra
aprobada. El texto llega ya escrito en un `textos.ContenidoDiario`: aquí
solo se acomoda.

**Una sola página** (002 CA-2). Antes de dibujar se mide: cada bloque se
recorre una vez sin pintar para saber hasta dónde baja. Si algo quedaría
por debajo del margen inferior se recorta por prioridad (plan §3), quitando
filas en este orden:

1. lo que más se vendió (hasta quitar el bloque entero);
2. lo que se perdió (queda el título con el total y «Y N más.»);
3. «Para revisar», hasta dejar una sola frase y «Y N más: …».

Tarjetas, cuenta de la ganancia y pie no se recortan nunca.
"""

from __future__ import annotations

import io
from dataclasses import dataclass, replace

from reportlab.lib.colors import Color, HexColor, white
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas

from reporte.textos import ContenidoDiario

W, H = 400, 832
M = 22  # margen; también el inferior (CA-2)
INK = HexColor("#1F2933")
MUTED = HexColor("#5F6B76")
LINE = HexColor("#D9DEE3")
NAVY = HexColor("#1E2A38")
GREEN = HexColor("#1B8A4B")
GREEN_BG = HexColor("#E7F5EC")
RED = HexColor("#C0392B")
RED_BG = HexColor("#FBEAE8")
AMBER = HexColor("#B7791F")
AMBER_BG = HexColor("#FDF3E1")

TONOS = {"normal": INK, "rojo": RED, "gris": MUTED, "verde": GREEN}

MAX_REVISAR = 5  # spec §3.7: hasta 5 elementos
MAX_MAS_VENDIDO = 5  # spec §3.5
ELIPSIS = "…"


class ErrorPagina(RuntimeError):
    """Ni recortando todo lo recortable cabe en una página. No debería pasar."""


@dataclass(frozen=True)
class Disposicion:
    """Cuántas filas de cada lista se dibujan."""

    mas_vendido: int
    perdidas: int
    revisar: int


class _Lienzo:
    """El canvas de reportlab, o nada cuando solo se mide. Anota lo más bajo que se pinta."""

    def __init__(self, c: canvas.Canvas | None):
        self.c = c
        self.minimo = float(H)

    def _bajo(self, y: float) -> None:
        self.minimo = min(self.minimo, y)

    def texto(self, x, y, s, size=10, font="Helvetica", color=INK, align="left"):
        self._bajo(y - 0.25 * size)  # lo que baja una «p» o una «g»
        if self.c is None:
            return
        self.c.setFont(font, size)
        self.c.setFillColor(color)
        if align == "right":
            self.c.drawRightString(x, y, s)
        elif align == "center":
            self.c.drawCentredString(x, y, s)
        else:
            self.c.drawString(x, y, s)

    def envolver(self, x, y, s, width, size=9.5, font="Helvetica", color=INK, leading=None):
        leading = leading or size * 1.35
        for linea in _lineas(s, width, size, font):
            self.texto(x, y, linea, size, font, color)
            y -= leading
        return y

    def caja(self, x, y, w, h, radio, color: Color):
        self._bajo(y)
        if self.c is not None:
            self.c.setFillColor(color)
            self.c.roundRect(x, y, w, h, radio, stroke=0, fill=1)

    def raya(self, x1, y1, x2, y2, color: Color = LINE, grosor=0.8):
        self._bajo(min(y1, y2))
        if self.c is not None:
            self.c.setStrokeColor(color)
            self.c.setLineWidth(grosor)
            self.c.line(x1, y1, x2, y2)

    def circulo(self, x, y, r, color: Color):
        self._bajo(y - r)
        if self.c is not None:
            self.c.setFillColor(color)
            self.c.circle(x, y, r, stroke=0, fill=1)

    def seccion(self, y, titulo):
        self.texto(M, y, titulo, 12, "Helvetica-Bold", NAVY)
        self.raya(M, y - 6, W - M, y - 6)
        return y - 22


def _lineas(s: str, ancho: float, size=9.5, font="Helvetica") -> list[str]:
    """Parte un texto en líneas que caben en `ancho`.

    Solo corta en espacios normales: el espacio fijo de «11:48 p. m.» no se
    parte (el `simpleSplit` de reportlab sí lo cortaba). Una palabra que sola
    no cabe se corta por letras, para que nunca se salga del margen.
    """
    def mide(x: str) -> float:
        return stringWidth(x, font, size)

    lineas: list[str] = []
    actual = ""
    for palabra in s.split(" "):
        while mide(palabra) > ancho:
            corte = len(palabra)
            while corte > 1 and mide(palabra[:corte]) > ancho:
                corte -= 1
            if actual:
                lineas.append(actual)
                actual = ""
            lineas.append(palabra[:corte])
            palabra = palabra[corte:]
        prueba = f"{actual} {palabra}" if actual else palabra
        if not actual or mide(prueba) <= ancho:
            actual = prueba
        else:
            lineas.append(actual)
            actual = palabra
    if actual:
        lineas.append(actual)
    return lineas


def _recortar(s: str, ancho: float, size=10, font="Helvetica") -> str:
    """Corta un nombre largo con «…» para que no choque con las columnas de la derecha."""
    if stringWidth(s, font, size) <= ancho:
        return s
    while s and stringWidth(s + ELIPSIS, font, size) > ancho:
        s = s[:-1]
    return s.rstrip() + ELIPSIS


# ------------------------------------------------------------------ bloques


def _encabezado(l: _Lienzo, k: ContenidoDiario) -> float:
    l.caja(0, H - 92, W, 92, 0, NAVY)
    l.texto(M, H - 36, k.titulo, 20, "Helvetica-Bold", white)
    l.texto(M, H - 56, k.fecha_larga, 11, "Helvetica", white)
    if k.muestra:
        ancho = stringWidth(k.muestra, "Helvetica-Bold", 8) + 24
        l.caja(M, H - 82, ancho, 16, 4, AMBER)
        l.texto(M + ancho / 2, H - 77, k.muestra, 8, "Helvetica-Bold", white, "center")
    return H - 112


def _tarjetas(l: _Lienzo, k: ContenidoDiario, y: float) -> float:
    cw = (W - 2 * M - 12) / 2
    ganancia_fg, ganancia_bg = (RED, RED_BG) if k.ganancia_negativa else (GREEN, GREEN_BG)
    for i, (titulo, valor, nota, fg, bg) in enumerate([
        ("Ganancia del día", k.ganancia, k.nota_ganancia, ganancia_fg, ganancia_bg),
        ("Pérdida del día", k.perdida, k.nota_perdida, RED, RED_BG),
    ]):
        x = M + i * (cw + 12)
        l.caja(x, y - 84, cw, 84, 8, bg)
        l.texto(x + 12, y - 20, titulo, 10, "Helvetica-Bold", fg)
        size = 26
        while size > 14 and stringWidth(valor, "Helvetica-Bold", size) > cw - 24:
            size -= 1  # una cifra muy larga se achica en vez de salirse de la tarjeta
        l.texto(x + 12, y - 52, valor, size, "Helvetica-Bold", fg)
        l.texto(x + 12, y - 72, nota, 8.5, "Helvetica", MUTED)
    return y - 108


def _vendio(l: _Lienzo, k: ContenidoDiario, y: float) -> float:
    if k.sin_ventas:
        lineas = _lineas(k.sin_ventas, W - 2 * M - 24, 9.5)
        alto = 16 + len(lineas) * 12.8
        l.caja(M, y - alto + 10, W - 2 * M, alto, 8, RED_BG)
        yy = y - 6
        for linea in lineas:
            l.texto(M + 12, yy, linea, 9.5, "Helvetica-Bold", RED)
            yy -= 12.8
        return y - alto - 20
    l.texto(M, y, "Vendió en total:", 11, "Helvetica", INK)
    l.texto(W - M, y, k.vendio, 11, "Helvetica-Bold", INK, "right")
    y -= 17
    y = l.envolver(M, y, k.productos_y_comparacion, W - 2 * M, 9.5, color=TONOS[k.tono_comparacion])
    return y - 17


def _calculo(l: _Lienzo, k: ContenidoDiario, y: float) -> float:
    y = l.seccion(y, "Así se calculó la ganancia")
    for r in k.calculo:
        l.texto(M, y, r.texto, 10, "Helvetica", INK)
        l.texto(W - M, y, r.valor, 10, "Helvetica", TONOS[r.tono], "right")
        y -= 18
    l.raya(W - M - 110, y + 10, W - M, y + 10, INK)
    g = k.ganancia_renglon
    l.texto(M, y - 4, g.texto, 11, "Helvetica-Bold", TONOS[g.tono])
    l.texto(W - M, y - 4, g.valor, 11, "Helvetica-Bold", TONOS[g.tono], "right")
    y -= 22
    return l.envolver(M, y, k.gastos, W - 2 * M, 8.5, color=MUTED)


def _mas_vendido(l: _Lienzo, k: ContenidoDiario, y: float, n: int) -> float:
    if n == 0:
        return y
    y = l.seccion(y - 16, "Lo que más se vendió")
    for nombre, cantidad, importe in k.mas_vendido[:n]:
        x_cantidad = W - M - 70
        ancho_nombre = x_cantidad - stringWidth(cantidad, "Helvetica", 9.5) - 10 - M
        l.texto(M, y, _recortar(nombre, ancho_nombre), 10)
        l.texto(x_cantidad, y, cantidad, 9.5, color=MUTED, align="right")
        l.texto(W - M, y, importe, 10, "Helvetica-Bold", align="right")
        y -= 18
    return y


def _perdidas(l: _Lienzo, k: ContenidoDiario, y: float, n: int) -> float:
    y = l.seccion(y - 12, k.perdidas_titulo)
    if not k.perdidas:
        l.texto(M, y, k.perdidas_vacio, 10, color=MUTED)
        y -= 18
    ancho = W - 2 * M - 80
    for r in k.perdidas[:n]:
        color = MUTED if r.tono == "gris" else INK
        lineas = _lineas(r.texto, ancho, 10)
        for i, linea in enumerate(lineas):
            l.texto(M, y, linea, 10, color=color)
            if i == 0:
                l.texto(W - M, y, r.valor, 10, "Helvetica-Bold", TONOS[r.tono], "right")
            y -= 18 if i == len(lineas) - 1 else 13
    resto = k.resto_perdidas(n)
    if resto:
        l.texto(M, y, resto, 9.5, "Helvetica-Oblique", MUTED)
        y -= 16
    l.texto(M, y, k.perdidas_nota, 8.5, color=MUTED)
    return y - 8


def _revisar(l: _Lienzo, k: ContenidoDiario, y: float, n: int) -> float:
    top = y - 18
    inner_w = W - 2 * M - 34
    frases = k.revisar[:n]
    resto = k.resto_revisar(n)
    vacio = "No hay nada pendiente." if not k.revisar else ""
    alturas = [len(_lineas(a, inner_w)) * 12.8 + 10 for a in frases]
    extra = [len(_lineas(t, inner_w + 20, 9)) * 12 + 6 for t in (resto, vacio) if t]
    alto = 34 + sum(alturas) + sum(extra) + 6
    l.caja(M, top - alto, W - 2 * M, alto, 8, AMBER_BG)
    l.texto(M + 12, top - 20, f"Para revisar ({len(k.revisar)})", 12, "Helvetica-Bold", AMBER)
    yy = top - 40
    for i, a in enumerate(frases, 1):
        l.circulo(M + 19, yy + 3.5, 7, AMBER)
        l.texto(M + 19, yy + 0.5, str(i), 8, "Helvetica-Bold", white, "center")
        yy = l.envolver(M + 34, yy, a, inner_w, 9.5, leading=12.8) - 10
    for t in (resto, vacio):
        if t:
            yy = l.envolver(M + 14, yy, t, inner_w + 20, 9, "Helvetica-Oblique", AMBER, leading=12) - 6
    return top - alto


def _pie(l: _Lienzo, k: ContenidoDiario, y: float) -> float:
    y -= 26
    l.raya(M, y + 12, W - M, y + 12)
    y = l.envolver(M, y, k.pie, W - 2 * M, 8.5, color=MUTED)
    if k.pie_muestra:
        y = l.envolver(M, y - 4, k.pie_muestra, W - 2 * M, 8.5, "Helvetica-Oblique", MUTED)
    return y


def _pagina(l: _Lienzo, k: ContenidoDiario, d: Disposicion) -> None:
    y = _encabezado(l, k)
    y = _tarjetas(l, k, y)
    y = _vendio(l, k, y)
    y = _calculo(l, k, y)
    y = _mas_vendido(l, k, y, d.mas_vendido)
    y = _perdidas(l, k, y, d.perdidas)
    y = _revisar(l, k, y, d.revisar)
    _pie(l, k, y)


# ------------------------------------------------------------------ medir y recortar


def cabe(k: ContenidoDiario, d: Disposicion) -> bool:
    medida = _Lienzo(None)
    _pagina(medida, k, d)
    return medida.minimo >= M


def disponer(k: ContenidoDiario) -> Disposicion:
    """Cuántas filas de cada lista caben, recortando por prioridad (plan §3)."""
    d = Disposicion(
        mas_vendido=min(len(k.mas_vendido), MAX_MAS_VENDIDO),
        perdidas=len(k.perdidas),
        revisar=min(len(k.revisar), MAX_REVISAR),
    )
    while not cabe(k, d):
        if d.mas_vendido > 0:
            d = replace(d, mas_vendido=d.mas_vendido - 1)
        elif d.perdidas > 0:
            d = replace(d, perdidas=d.perdidas - 1)
        elif d.revisar > 1:
            d = replace(d, revisar=d.revisar - 1)
        else:
            raise ErrorPagina("El reporte no cabe en una página ni recortando todas las listas.")
    return d


def dibujar(k: ContenidoDiario) -> bytes:
    """El PDF de una página, en bytes. Mismo contenido → mismos bytes."""
    d = disponer(k)
    salida = io.BytesIO()
    c = canvas.Canvas(salida, pagesize=(W, H), invariant=1, pageCompression=1)
    c.setTitle(f"{k.titulo} · {k.dia.isoformat()}")
    c.setAuthor("audit-bot")
    c.setCreator("audit-bot")
    _pagina(_Lienzo(c), k, d)
    c.showPage()
    c.save()
    return salida.getvalue()
