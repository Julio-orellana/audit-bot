"""PDF de muestra del reporte diario para la duena del bar (datos inventados)."""
from reportlab.lib.colors import HexColor, white
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen import canvas

W, H = 400, 832
M = 22  # margen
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

c = canvas.Canvas("reporte-diario-ejemplo.pdf", pagesize=(W, H))
c.setTitle("Reporte del día · ejemplo")


def text(x, y, s, size=10, font="Helvetica", color=INK, align="left"):
    c.setFont(font, size)
    c.setFillColor(color)
    if align == "right":
        c.drawRightString(x, y, s)
    elif align == "center":
        c.drawCentredString(x, y, s)
    else:
        c.drawString(x, y, s)


def wrap(x, y, s, width, size=9.5, font="Helvetica", color=INK, leading=None):
    leading = leading or size * 1.35
    for line in simpleSplit(s, font, size, width):
        text(x, y, line, size, font, color)
        y -= leading
    return y


def section(y, title):
    text(M, y, title, 12, "Helvetica-Bold", NAVY)
    c.setStrokeColor(LINE)
    c.setLineWidth(0.8)
    c.line(M, y - 6, W - M, y - 6)
    return y - 22


# Encabezado
c.setFillColor(NAVY)
c.rect(0, H - 92, W, 92, stroke=0, fill=1)
text(M, H - 36, "Reporte del día", 20, "Helvetica-Bold", white)
text(M, H - 56, "Miércoles 18 de noviembre de 2026", 11, "Helvetica", white)
c.setFillColor(AMBER)
c.roundRect(M, H - 82, 168, 16, 4, stroke=0, fill=1)
text(M + 84, H - 77, "EJEMPLO · datos inventados", 8, "Helvetica-Bold", white, "center")

# Tarjetas principales
y = H - 112
cw = (W - 2 * M - 12) / 2
for i, (label, value, note, fg, bg) in enumerate([
    ("Ganancia del día", "Q2,860", "ya restado lo perdido", GREEN, GREEN_BG),
    ("Pérdida del día", "Q260", "producto quebrado o faltante", RED, RED_BG),
]):
    x = M + i * (cw + 12)
    c.setFillColor(bg)
    c.roundRect(x, y - 84, cw, 84, 8, stroke=0, fill=1)
    text(x + 12, y - 20, label, 10, "Helvetica-Bold", fg)
    text(x + 12, y - 52, value, 26, "Helvetica-Bold", fg)
    text(x + 12, y - 72, note, 8.5, "Helvetica", MUTED)

y -= 108
text(M, y, "Vendió en total:", 11, "Helvetica", INK)
text(W - M, y, "Q8,450", 11, "Helvetica-Bold", INK, "right")
y -= 17
text(M, y, "312 productos · Q900 más que el miércoles pasado (+12%)", 9.5, "Helvetica", GREEN)

# Cuenta simple
y -= 30
y = section(y, "Así se calculó la ganancia")
rows = [
    ("Lo que vendió", "Q8,450", INK, "Helvetica"),
    ("Menos lo que le costó ese producto", "− Q5,330", INK, "Helvetica"),
    ("Menos lo que se perdió", "− Q260", RED, "Helvetica"),
]
for label, value, color, font in rows:
    text(M, y, label, 10, font, INK)
    text(W - M, y, value, 10, font, color, "right")
    y -= 18
c.setStrokeColor(INK)
c.setLineWidth(0.8)
c.line(W - M - 110, y + 10, W - M, y + 10)
text(M, y - 4, "Ganancia del día", 11, "Helvetica-Bold", GREEN)
text(W - M, y - 4, "Q2,860", 11, "Helvetica-Bold", GREEN, "right")
y -= 22
y = wrap(M, y, "No incluye sueldos, alquiler, luz ni otros gastos del negocio.", W - 2 * M, 8.5, color=MUTED)

# Lo mas vendido
y -= 16
y = section(y, "Lo que más se vendió")
for name, qty, amount in [
    ("Cerveza Gallo", "96", "Q1,920"),
    ("Michelada", "41", "Q1,435"),
    ("Ron con Coca", "30", "Q1,200"),
    ("Cubetazo de cerveza", "6", "Q900"),
    ("Agua pura", "38", "Q190"),
]:
    text(M, y, name, 10)
    text(W - M - 70, y, f"{qty} vendidos", 9.5, color=MUTED, align="right")
    text(W - M, y, amount, 10, "Helvetica-Bold", align="right")
    y -= 18

# Lo que se perdio
y -= 12
y = section(y, "Lo que se perdió (Q260)")
for what, amount in [
    ("4 cervezas quebradas", "Q60"),
    ("1 botella de ron vencida", "Q110"),
    ("6 cervezas que faltaron en el conteo (ya revisado)", "Q90"),
]:
    text(M, y, what, 10)
    text(W - M, y, amount, 10, "Helvetica-Bold", RED, "right")
    y -= 18
text(M, y, "Se cuenta a lo que le costó el producto, no al precio de venta.", 8.5, color=MUTED)
y -= 8

# Para revisar
y -= 18
alerts = [
    "Se borró una venta de 3 micheladas (Q105). Lo hizo el cajero del turno de noche a las 11:48 p. m. y escribió: «se registró dos veces».",
    "En el conteo faltan 3 botellas de mezcla para michelada (Q45). Todavía no se ha revisado, por eso no está sumado en la pérdida.",
    "Una venta se registró con la hora de la computadora mal puesta.",
]
box_top = y
inner_w = W - 2 * M - 34
heights = [len(simpleSplit(a, "Helvetica", 9.5, inner_w)) * 12.8 + 10 for a in alerts]
box_h = 34 + sum(heights) + 6
c.setFillColor(AMBER_BG)
c.roundRect(M, box_top - box_h, W - 2 * M, box_h, 8, stroke=0, fill=1)
text(M + 12, box_top - 20, f"Para revisar ({len(alerts)})", 12, "Helvetica-Bold", AMBER)
y = box_top - 40
for n, a in enumerate(alerts, 1):
    c.setFillColor(AMBER)
    c.circle(M + 19, y + 3.5, 7, stroke=0, fill=1)
    text(M + 19, y + 0.5, str(n), 8, "Helvetica-Bold", white, "center")
    y = wrap(M + 34, y, a, inner_w, 9.5, leading=12.8) - 10

# Pie
y = box_top - box_h - 26
c.setStrokeColor(LINE)
c.line(M, y + 12, W - M, y + 12)
y = wrap(M, y, "Datos registrados en el sistema hasta las 2:15 a. m. del jueves 19 de noviembre. Lo que se anote después aparecerá en el reporte de mañana.", W - 2 * M, 8.5, color=MUTED)
y = wrap(M, y - 4, "Ejemplo con datos inventados, para mostrar cómo se vería el reporte.", W - 2 * M, 8.5, "Helvetica-Oblique", MUTED)

c.showPage()
c.save()
print("listo; espacio libre al final:", round(y, 1))
