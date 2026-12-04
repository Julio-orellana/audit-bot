"""002-T7 · `reporte/pdf.py` con datos de prueba, sin base (CA-2 a CA-5, CA-11).

Diseño del 29/11/2026: A4, 4 páginas, Montserrat. Las mismas comprobaciones
se repiten con la base en `db/pruebas/test_reporte_pdf.py`.

Ninguna prueba imprime el texto del PDF, cifras ni nombres (spec R7): las
ayudas de `ayudas_texto.py` solo dicen qué falló.
"""

from __future__ import annotations

import io
import re
from dataclasses import replace
from datetime import date

import pytest
from pypdf import PdfReader
from reportlab.pdfbase import pdfmetrics

from reporte import pdf, textos
from reporte.periodos import periodo
from reporte.pruebas import datos_prueba as dp
from reporte.pruebas.ayudas_texto import (
    afirmar, afirmar_contiene, afirmar_cuatro_paginas_dentro_de_margenes, afirmar_igual, afirmar_no_contiene,
    afirmar_sin_comillas_angulares, afirmar_sin_prohibidas, contenido_crudo, cuenta_del_pdf, lineas_pdf, operador_color, texto_pagina, texto_pdf,
)

D = dp.D
MENOS = textos.MENOS
LIMITE_BYTES = 400 * 1024  # CA-11
SEMANA = periodo("semanal", date(2026, 11, 22))
MES = periodo("mensual", date(2026, 11, 30))
OCTUBRE = periodo("mensual", date(2026, 10, 31))  # 31 días


def _contenido(leido, p=None, **kw) -> textos.Contenido:
    return textos.armar(leido, p or periodo("diario", D), **kw)


def _pdf(leido, p=None, **kw) -> bytes:
    return pdf.dibujar(_contenido(leido, p, **kw))


ESCENARIOS = {
    "referencia": lambda: (dp.referencia(), None),
    "extremo: nombres de 40, 30 para revisar, 15 pérdidas, ganancia negativa":
        lambda: (dp.extremo(revisar_n=30, perdidas_n=15), None),
    "sin ventas": lambda: (dp.sin_ventas(), None),
    "sin pérdidas ni categorías": lambda: (dp.sin_perdidas_ni_categorias(), None),
    "semanal": lambda: (dp.resumen("semanal", SEMANA.desde, SEMANA.hasta), SEMANA),
    "mensual": lambda: (dp.resumen("mensual", MES.desde, MES.hasta), MES),
    "mensual extremo": lambda: ({**dp.extremo(revisar_n=30, perdidas_n=15),
                                 "por_dia": dp.resumen("mensual", MES.desde, MES.hasta)["por_dia"]}, MES),
    "7 días con uno en Q0": lambda: (dp.con_un_dia_en_cero(), None),
    "mes de 31 días": lambda: (dp.resumen("mensual", OCTUBRE.desde, OCTUBRE.hasta), OCTUBRE),
    "una sola categoría": lambda: (dp.una_categoria(), None),
    "muchas categorías, extremo": lambda: ({**dp.extremo(revisar_n=30, perdidas_n=15),
                                           "categorias": dp.muchas_categorias()["categorias"]}, None),
}


@pytest.fixture(params=list(ESCENARIOS), ids=list(ESCENARIOS), scope="module")
def escenario(request):
    leido, p = ESCENARIOS[request.param]()
    return request.param, _pdf(leido, p, muestra=True)


# ------------------------------------------------------------------ CA-2, CA-11


def test_ca2_cuatro_paginas_a4_dentro_de_los_margenes(escenario):
    nombre, documento = escenario
    afirmar_cuatro_paginas_dentro_de_margenes(documento, nombre)


def test_ca2_lo_que_mide_pdf_py_tambien_queda_dentro(escenario):
    """Además del texto (que mide pypdf), las figuras: tablas, tarjetas, gráfico y dona."""
    nombre, _ = escenario
    leido, p = ESCENARIOS[nombre]()
    for caja in pdf.medir(_contenido(leido, p, muestra=True)):
        afirmar(caja.x0 >= pdf.M - 0.01 and caja.x1 <= pdf.W - pdf.M + 0.01, f"{nombre}: dentro a los lados")
        afirmar(caja.y0 >= pdf.M - 0.01 and caja.y1 <= pdf.H - pdf.M + 0.01, f"{nombre}: dentro arriba y abajo")
        afirmar(caja.tamano_minimo >= pdf.TAMANO_MINIMO, f"{nombre}: nada de menos de 9 pt")


SECCIONES = {
    1: ["ASÍ SE CALCULÓ LA GANANCIA", "LO MÁS IMPORTANTE"],
    2: ["VENTAS", "LO QUE MÁS SE VENDIÓ", "LO QUE MENOS SE VENDIÓ", "VENTAS POR CATEGORÍA"],
    3: ["INVENTARIO Y PÉRDIDAS", "SE ESTÁ ACABANDO", "LO QUE SE PERDIÓ"],
    4: ["PARA REVISAR"],
}


def test_ca2_cada_seccion_en_su_pagina_y_ninguna_tabla_partida(escenario):
    nombre, documento = escenario
    for numero, titulos in SECCIONES.items():
        afirmar_contiene(texto_pagina(documento, numero), {f"página {numero}: {t}": t for t in titulos})
        afirmar_contiene(texto_pagina(documento, numero), {"Página N de 4": f"Página {numero} de 4",
                                                          "marca": "AY LUPITA"})


def test_ca2_las_tablas_del_extremo_quedan_enteras_en_su_pagina():
    leido = dp.extremo(revisar_n=30, perdidas_n=15)
    documento = _pdf(leido)
    pagina2, pagina3 = texto_pagina(documento, 2), texto_pagina(documento, 3)
    # La última fila de cada tabla está en la misma página que su título.
    afirmar("Q50.50" in pagina2, "la fila 10 de lo más vendido está en la página 2")
    afirmar(f"{MENOS}3" in pagina3 and "49 (lunes 9)" in pagina3, "las 10 filas de «Se está acabando», en la página 3")
    afirmar(all("LO QUE SE PERDIÓ (Q" not in texto_pagina(documento, n) for n in (1, 2, 4)),
            "la tabla de pérdidas no sigue en otra página")


@pytest.mark.parametrize("nombre", list(ESCENARIOS))
def test_ca11_pesa_menos_de_400_kb_con_fuentes_como_subconjunto(nombre):
    leido, p = ESCENARIOS[nombre]()
    documento = _pdf(leido, p)
    afirmar(len(documento) < LIMITE_BYTES, f"{nombre}: pesa menos de 400 KB")
    lector = PdfReader(io.BytesIO(documento))
    fuentes = {}
    for pagina in lector.pages:
        for fuente in pagina["/Resources"]["/Font"].values():
            fuente = fuente.get_object()
            fuentes[str(fuente["/BaseFont"])] = fuente
    montserrat = {n: f for n, f in fuentes.items() if "Montserrat" in n}
    afirmar_igual(sorted(n.split("+")[-1] for n in montserrat),
                  ["Montserrat-Light", "Montserrat-Regular", "Montserrat-SemiBold"], "las tres Montserrat")
    afirmar(all(re.fullmatch(r"/[A-Z]{6}\+Montserrat-\w+", n) for n in montserrat),
            "cada Montserrat lleva el prefijo de subconjunto")
    for f in montserrat.values():
        descriptor = (f.get("/FontDescriptor") or f["/DescendantFonts"][0].get_object()["/FontDescriptor"]).get_object()
        afirmar("/FontFile2" in descriptor, "la fuente va incrustada")


def test_las_ondas_no_cruzan_el_titulo_grande_ni_su_linea():
    """Lo que se ve del adorno queda en la esquina de arriba a la derecha (spec §3)."""
    visibles = [(x, y) for curva in pdf._curvas_ondas()
                for (xa, ya), (xb, yb) in zip(curva, curva[1:])
                # Cada tramo, partido en 20, para medir también donde corta el borde de la hoja.
                for x, y in ((xa + (xb - xa) * i / 20, ya + (yb - ya) * i / 20) for i in range(21))
                if x <= pdf.W and y <= pdf.H]
    afirmar(bool(visibles), "las ondas se ven en la hoja")
    afirmar(min(x for x, _ in visibles) >= pdf.ONDAS_X0, "no pasan a la izquierda de su esquina")
    afirmar(min(y for _, y in visibles) >= pdf.ONDAS_Y0 > pdf.Y_LINEA_TITULO, "quedan encima de la línea fina")
    for titulo in textos.TITULOS.values():
        size = pdf._tamano_que_cabe(titulo, pdf.LIGERA, 31, pdf.ANCHO - 150)
        derecha = pdf.M + pdfmetrics.stringWidth(titulo, pdf.LIGERA, size) + 0.8 * (len(titulo) - 1)
        afirmar(derecha < pdf.ONDAS_X0, "el título grande termina antes de la esquina")


def test_las_fuentes_tienen_signo_menos_tildes_enie_y_flechas():
    for nombre in (pdf.LIGERA, pdf.NORMAL, pdf.SEMI):
        cara = pdfmetrics.getFont(nombre).face
        for letra in "−áéíóúÁÉÍÓÚñÑüÜ·…¿¡" + textos.ESPACIO_FIJO + textos.SUBE + textos.BAJA:
            afirmar(ord(letra) in cara.charToGlyph, f"{nombre} tiene U+{ord(letra):04X}")


def test_el_signo_menos_y_las_tildes_salen_en_el_texto():
    texto = texto_pdf(_pdf(dp.extremo()))
    afirmar(f"{MENOS}Q1,245.75" in texto, "la ganancia negativa lleva «−» (U+2212)")
    afirmar("REPORTE DEL DÍA" in texto and "PÉRDIDAS" in texto and "Miércoles" in texto, "tildes en mayúsculas y minúsculas")


# ------------------------------------------------------------------ CA-3, CA-4, CA-5


def test_ca3_sin_palabras_prohibidas(escenario):
    nombre, documento = escenario
    afirmar_sin_prohibidas(texto_pdf(documento), nombre)


def test_ningun_texto_lleva_comillas_angulares(escenario):
    """Decisión de Julio del 2/12/2026 (005 spec, «Estilo de los PDF»)."""
    nombre, documento = escenario
    afirmar_sin_comillas_angulares(texto_pdf(documento), nombre)


def test_las_comillas_angulares_escritas_en_la_base_tampoco_salen():
    leido = dp.referencia()
    for fila in leido["revisar"]:
        fila.update(producto="«Gallo»", motivo="dijo «se quebró»", quien="«Ana»")
    for nombre in ("mas_vendido", "menos_vendido", "categorias", "existencias", "perdidas"):
        for fila in leido[nombre]:
            fila.update({c: f"«{v}»" for c, v in fila.items() if isinstance(v, str) and c != "origen"})
    afirmar_sin_comillas_angulares(texto_pdf(_pdf(leido)), "con comillas en los nombres y los motivos")


def test_ca4_frases_fijas_y_pie_en_cada_pagina(escenario):
    nombre, documento = escenario
    afirmar_contiene(texto_pagina(documento, 1), {"gastos no incluidos": textos.GASTOS_NO_INCLUIDOS})
    afirmar_contiene(texto_pagina(documento, 3), {"al costo": textos.AL_COSTO})
    for numero in range(1, 5):
        afirmar_contiene(texto_pagina(documento, numero),
                         {f"pie de la página {numero}": "Datos registrados en el sistema hasta las",
                          f"sello de muestra en la página {numero}": "MUESTRA · datos de prueba"})


def test_ca5_la_cuenta_cuadra_tal_como_se_ve(escenario):
    nombre, documento = escenario
    c = cuenta_del_pdf(documento)
    afirmar(c["vendio"] - c["costo"] - c["perdida"] == c["ganancia"], f"{nombre}: vendió − costó − perdido = ganancia")


def test_ca1_las_cifras_de_referencia_en_tarjetas_y_cuenta():
    documento = _pdf(dp.referencia())
    afirmar_igual(cuenta_del_pdf(documento), {"vendio": 575, "costo": 309, "perdida": 120, "ganancia": 146},
                  "cuenta de los casos de referencia")
    lineas = lineas_pdf(documento, 1)
    afirmar("Q575" in lineas and "Q146" in lineas and "Q120" in lineas, "las tres tarjetas")


def test_mismo_contenido_mismos_bytes():
    afirmar(_pdf(dp.referencia()) == _pdf(dp.referencia()), "el PDF es reproducible")


# ------------------------------------------------------------------ lo que se ajusta a la página


def test_dia_normal_muestra_todo():
    afirmar_igual(pdf.disponer(_contenido(dp.referencia())), pdf.Disposicion(importante=3, perdidas=2, revisar=4),
                  "disposición")


def test_lo_mas_importante_muestra_3_y_remite_a_la_pagina_4():
    documento = _pdf(dp.extremo(revisar_n=30))
    pagina1 = texto_pagina(documento, 1)
    afirmar("Vea los 30 en la página 4." in pagina1, "remite a la página 4 con el total")
    afirmar(all(f" {n} Se" not in pagina1 for n in (4, 5)), "solo las 3 primeras")
    afirmar_contiene(texto_pagina(_pdf(dp.sin_ventas()), 1), {"nada pendiente": textos.NADA_PENDIENTE})
    afirmar("Vea los 4 en la página 4." in texto_pagina(_pdf(dp.referencia()), 1), "con 4, también remite")
    tres = dp.referencia()
    tres["revisar"] = tres["revisar"][:3]
    afirmar("Vea los" not in texto_pagina(_pdf(dp.completar(tres)), 1), "con 3 o menos se ven todas: no remite")


def test_para_revisar_hasta_25_y_dice_cuantos_faltan():
    k = _contenido(dp.extremo(revisar_n=30))
    d = pdf.disponer(k)
    afirmar(10 <= d.revisar <= pdf.MAX_REVISAR, "la página 4 muestra varias, como máximo 25")
    pagina4 = texto_pagina(pdf.dibujar(k), 4)
    afirmar_contiene(pagina4, {"título con el total": "PARA REVISAR (30)",
                               "y N más": f"Y {30 - d.revisar} más: véalos en Audit App."})
    cortas = replace(k, revisar=tuple(f"Frase corta {i}." for i in range(30)))
    afirmar_igual(pdf.disponer(cortas).revisar, 25, "con frases cortas caben las 25")
    afirmar("Y 5 más: véalos en Audit App." in texto_pagina(pdf.dibujar(cortas), 4), "y dice que faltan 5")


def test_perdidas_que_no_caben_dicen_cuantas_faltan():
    k = _contenido(dp.extremo(perdidas_n=15))
    d = pdf.disponer(k)
    afirmar(0 < d.perdidas < len(k.perdidas), "se ven algunas")
    afirmar(f"Y {len(k.perdidas) - d.perdidas} más: véalos en Audit App." in texto_pagina(pdf.dibujar(k), 3),
            "y dice cuántas faltan")


def test_si_no_cabe_ni_ajustando_avisa():
    k = replace(_contenido(dp.extremo()), sin_ventas="palabra " * 900)
    with pytest.raises(pdf.ErrorPagina):
        pdf.disponer(k)


def test_las_lineas_no_parten_la_hora():
    lineas = pdf._lineas("x " * 30 + textos.hora(dp.hora(D, 23, 48)), 120)
    afirmar(all(not l.startswith("p.") for l in lineas), "«p. m.» no queda solo al principio de una línea")
    afirmar(all(pdf.stringWidth(l, pdf.NORMAL, 9.5) <= 120 for l in pdf._lineas("a" * 200, 120)),
            "una palabra larguísima se corta por letras")
    cortadas = pdf._lineas("palabra " * 40, 100, max_lineas=2)
    afirmar(len(cortadas) == 2 and cortadas[-1].endswith(pdf.ELIPSIS), "con tope de líneas, termina en «…»")


# ------------------------------------------------------------------ contenido de cada página


def test_pagina_1_del_semanal_y_del_mensual():
    semanal = texto_pagina(_pdf(dp.resumen("semanal", SEMANA.desde, SEMANA.hasta), SEMANA), 1)
    afirmar_contiene(semanal, {
        "título": "REPORTE DE LA SEMANA", "período": "Del lunes 16 al domingo 22 de noviembre de 2026",
        "cuenta": "VENDIÓ COSTÓ PÉRDIDAS GANANCIA", "comparación": "que la semana anterior (+12%)",
        "mejor día": "Mejor día:", "peor día": "Peor día:", "días sin ventas": "sin ventas registradas",
        "barras": "Lun 16 Q300.50 Mar 17 Q337.50 Mié 18 Q0.00 Jue 19 Q411.50",
    })
    mensual = texto_pagina(_pdf(dp.resumen("mensual", MES.desde, MES.hasta), MES), 1)
    afirmar_contiene(mensual, {
        "título": "REPORTE DEL MES", "período": "Noviembre de 2026", "cuenta": "VENDIÓ COSTÓ PÉRDIDAS GANANCIA",
        "comparación": "que en octubre (+12%)", "mejor día": "Mejor día:",
        "solo algunos días abajo": "1 8 15 22 29",
    })
    afirmar_no_contiene(mensual, {"todos los días": "1 2 3 4 5"})


def test_pagina_1_del_diario_tiene_los_ultimos_7_dias_sin_mejor_ni_peor():
    pagina1 = texto_pagina(_pdf(dp.referencia()), 1)
    afirmar_contiene(pagina1, {"7 barras, con lo que vendió cada día": "Mié 18 Q575",
                               "título": "REPORTE DEL DÍA", "fecha": "Miércoles 18 de noviembre de 2026"})
    afirmar_no_contiene(pagina1, {"mejor día": "Mejor día", "peor día": "Peor día"})


def test_pagina_2_categorias_con_los_montos_de_la_consulta_y_sin_porcentajes():
    pagina2 = texto_pagina(_pdf(dp.referencia()), 2)
    afirmar_contiene(pagina2, {"categoría 1": "Cubetazos Q300", "categoría 2": "Cervezas Q275",
                               "encabezados": "PRODUCTO CANTIDAD VENDIÓ"})
    afirmar("%" not in pagina2, "R1: ningún porcentaje calculado en Python")


def test_paginas_sin_contenido_dicen_que_no_hubo():
    sin = _pdf(dp.sin_ventas())
    afirmar_contiene(texto_pagina(sin, 1), {"aviso": "No hay ventas registradas para el miércoles 18."})
    afirmar_contiene(texto_pagina(sin, 2), {"no hubo ventas": "Este día no hubo ventas."})
    afirmar_contiene(texto_pagina(sin, 3), {"nada perdido": "Este día no se registró nada perdido."})
    afirmar_contiene(texto_pagina(sin, 4), {"nada pendiente": textos.NADA_PENDIENTE})
    vacio = _pdf(dp.sin_perdidas_ni_categorias())
    afirmar_contiene(texto_pagina(vacio, 2), {"sin categorías": "No hay ventas con categoría registrada."})
    afirmar_contiene(texto_pagina(vacio, 3), {"sin existencias": "No hay productos con compras registradas.",
                                              "sin pérdidas": "Este día no se registró nada perdido."})


# ------------------------------------------------------------------ colores


def _en_rojo(leido) -> list[str]:
    """Los textos escritos en rojo en las 4 páginas."""
    k = _contenido(leido)
    lienzo = pdf._Lienzo(None)
    rojos = []
    original = lienzo.texto

    def anotar(x, y, s, size=9.5, font=pdf.NORMAL, color=pdf.NAVY, *a, **kw):
        if color == pdf.ROJO:
            rojos.append(s)
        return original(x, y, s, size, font, color, *a, **kw)

    lienzo.texto = anotar
    for pagina in pdf._PAGINAS:
        pagina(lienzo, k, pdf.disponer(k))
    return rojos


def _sin_nada_rojo() -> dict:
    """Un día sin pérdidas, sin nada para revisar y sin bajas."""
    return dp.completar({**dp.referencia(), "comparado": dp.comparado("575.00", "309.00", "0.00", "266.00"),
                         "perdidas": [], "confirmadas": [], "revisar": [], "tardios": []})


def test_el_rojo_es_el_de_la_decision_de_julio():
    afirmar_igual(pdf.ROJO.hexval(), "0xd92d20", "rojo de los PDF (005 spec)")


def test_sin_perdidas_ni_avisos_no_hay_nada_en_rojo():
    documento = _pdf(_sin_nada_rojo())
    for numero in range(1, 5):
        crudo = contenido_crudo(documento, numero)
        for color in (pdf.ROJO, pdf.ROJO_SUAVE):
            afirmar(operador_color(color) not in crudo, f"página {numero}: nada en rojo")


def test_en_rojo_solo_perdidas_y_cosas_para_revisar():
    """El monto y el rótulo de las pérdidas, su tabla y el título de PARA REVISAR; nada más."""
    afirmar_igual(_en_rojo(dp.referencia()),
                  ["PÉRDIDAS", "Q120", "PÉRDIDAS", "Q120", "LO QUE SE PERDIÓ (Q120)", "Q72", "Q48",
                   "PARA REVISAR (4)"], "textos en rojo de un día con pérdidas")
    for numero, cuantos in ((1, 3), (4, 4)):
        crudo = contenido_crudo(_pdf(dp.referencia()), numero)
        afirmar(crudo.count(operador_color(pdf.ROJO)) >= cuantos, f"página {numero}: un círculo rojo por frase")


def test_la_ganancia_negativa_y_el_dia_sin_ventas_son_avisos():
    negativa = _en_rojo(dp.extremo())
    afirmar("GANANCIA" in negativa and f"{MENOS}Q1,245.75" in negativa, "ganancia negativa, en rojo")
    afirmar("GANANCIA" not in _en_rojo(dp.referencia()), "la ganancia positiva, no")
    afirmar(textos.SIN_VENTAS in _en_rojo(dp.sin_ventas()), "el título del aviso de día sin ventas, en rojo")


def test_los_titulos_y_rotulos_van_en_mayusculas_y_los_parrafos_no():
    k = _contenido(dp.extremo())
    for rotulo in [t.titulo for t in k.tarjetas] + [e for e, _ in k.calculo] + [
            k.titulo, k.grafico_titulo, k.perdidas_titulo, textos.NADA_PENDIENTE, textos.SIN_VENTAS,
            *(c.titulo for c in (*pdf.COLUMNAS_VENTAS, *pdf.COLUMNAS_SE_ACABA, *pdf.COLUMNAS_PERDIDAS))]:
        afirmar(rotulo == rotulo.upper(), "títulos y rótulos en mayúsculas")
    for parrafo in (*k.revisar, k.gastos, k.pie, k.perdidas_nota, _contenido(dp.sin_ventas()).sin_ventas):
        afirmar(parrafo != parrafo.upper(), "los párrafos van en minúsculas")


def test_dia_del_reporte_resaltado_en_menta_y_colores_de_la_plantilla():
    crudo = contenido_crudo(_pdf(dp.referencia()), 1)
    for color, que in ((pdf.NAVY, "azul marino"), (pdf.MENTA, "menta"), (pdf.NAVY_SUAVE, "azul marino suave"),
                       (pdf.GRIS, "gris"), (pdf.GRIS_CLARO, "gris claro")):
        afirmar(operador_color(color) in crudo, f"usa el {que}")
    afirmar(operador_color(pdf.AZUL) in contenido_crudo(_pdf(dp.referencia()), 2), "las categorías en azul")


def test_sello_de_muestra_solo_en_las_muestras():
    afirmar("MUESTRA · datos de prueba" in texto_pdf(_pdf(dp.referencia(), muestra=True)), "con sello")
    afirmar("MUESTRA" not in texto_pdf(_pdf(dp.referencia())), "el reporte real no lleva sello")


# ------------------------------------------------------------------ gráficas de barras


def _rectangulos(documento: bytes, pagina: int, color) -> list[tuple[float, float, float, float]]:
    """Los rectángulos rellenos de un color en una página: (x, y, ancho, alto)."""
    crudo = contenido_crudo(documento, pagina)
    operador = re.escape(operador_color(color))
    numero = r"(-?[\d.]+)"
    return [tuple(map(float, m.groups())) for m in re.finditer(
        operador + r"\s+n?\s*" + r"\s+".join([numero] * 4) + r"\s+re", crudo)]


def test_un_dia_en_q0_lleva_una_barra_minima_y_dice_q0():
    k = _contenido(dp.con_un_dia_en_cero())
    pagina1 = texto_pagina(pdf.dibujar(k), 1)
    afirmar_contiene(pagina1, {"el día en cero": "Dom 15 Q0 Lun 16 Q300", "el día del reporte": "Mié 18 Q575"})
    lienzo = pdf._Lienzo(None)
    anchos = []
    original = lienzo.rect

    def anotar(x, y, w, h, color, **kw):
        if color in (pdf.NAVY_SUAVE, pdf.MENTA) and h <= 14:
            anchos.append((round(w, 1), color))
        return original(x, y, w, h, color, **kw)

    lienzo.rect = anotar
    pdf._grafico(lienzo, k, 400, 200)
    afirmar_igual(len(anchos), 7, "una barra por día")
    afirmar_igual(anchos[3][0], pdf.BARRA_MINIMA, "la del día en Q0 es la mínima")
    afirmar(anchos[2][0] == max(a for a, _ in anchos), "la más larga es la del día que más vendió")
    afirmar_igual([c for _, c in anchos], [pdf.NAVY_SUAVE] * 6 + [pdf.MENTA], "solo el día del reporte en menta")


def test_el_mensual_solo_anota_el_mejor_y_el_peor_dia():
    for p in (MES, OCTUBRE):
        k = _contenido(dp.resumen("mensual", p.desde, p.hasta), p)
        lienzo = pdf._Lienzo(None)
        escritos = []
        original = lienzo.texto
        lienzo.texto = lambda x, y, s, *a, **kw: (escritos.append(s), original(x, y, s, *a, **kw))[1]
        pdf._grafico(lienzo, k, 400, 250)
        montos = [s for s in escritos if s.startswith("Q")]
        afirmar_igual(len(montos), 2, f"{p.clave}: dos montos encima")
        afirmar_igual([s for s in escritos if s.isdigit()], ["1", "8", "15", "22", "29"], f"{p.clave}: días de guía")
        afirmar(pdf.medir(k)[0].x1 <= pdf.W - pdf.M + 0.01, f"{p.clave}: dentro del margen")


def test_una_sola_categoria_ocupa_toda_la_barra():
    pagina2 = texto_pagina(_pdf(dp.una_categoria()), 2)
    afirmar_contiene(pagina2, {"la categoría y su monto": "Cervezas Q575"})
    afirmar("%" not in pagina2, "sin porcentajes")


def test_las_categorias_que_no_caben_se_cuentan():
    pagina2 = texto_pagina(_pdf(dp.muchas_categorias(14)), 2)
    afirmar_contiene(pagina2, {"la primera": "Categoría de prueba 01 Q940", "el resto": "Y 6 más: véalos en Audit App."})
    afirmar_no_contiene(pagina2, {"la novena": "Categoría de prueba 09"})


def test_flecha_verde_si_subio_y_roja_si_bajo():
    sube = _contenido({**dp.referencia(), "comparado": dp.comparado(vendio_ant="500.00", vendio_pct=15)})
    afirmar_contiene(texto_pagina(pdf.dibujar(sube), 1), {"▲ en el texto": "▲ Q75 más que el miércoles pasado"})
    afirmar("▲" not in texto_pagina(_pdf(dp.referencia()), 1), "sin flecha si el anterior no vendió")
    lienzo = pdf._Lienzo(None)
    colores = {}
    original = lienzo.texto
    lienzo.texto = lambda x, y, s, size=9.5, font=pdf.NORMAL, color=pdf.NAVY, *a, **kw: (
        colores.__setitem__(s, color), original(x, y, s, size, font, color, *a, **kw))[1]
    pdf._tarjetas(lienzo, sube, 600)
    afirmar(colores.get("▲") == pdf.VERDE, "en verde")
    baja = _contenido({**dp.referencia(), "comparado": dp.comparado("900.00", vendio_ant="1000.00", vendio_pct=-10)})
    colores.clear()
    pdf._tarjetas(lienzo, baja, 600)
    afirmar(colores.get("▼") == pdf.ROJO and "▲" not in colores, "▼ en rojo")
