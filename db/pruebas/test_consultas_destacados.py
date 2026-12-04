"""Auditoría A4b-16 · Los conteos y los destacados que imprime el PDF salen de las consultas.

* `resumen_por_dia.sql`: `mejor_dia`, `peor_dia`, `sin_ventas` y `dias_sin_ventas` (CONTRATO §3.5).
* `resumen_por_semana.sql`: `mejor_semana` (§3.18).
* `ventas_por_dia.sql`: `mejor_dia` (§3.16).
* `asuntos_para_revisar.sql`: cuántos asuntos tiene PARA REVISAR (§3.21).

Y de punta a punta: lo que el PDF escribe es eso. Cada prueba arma su caso
dentro de una transacción que se deshace.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

import reportes_ayudas as ay
from reporte import consultas, generar, textos
from reporte.datos import Datos, ejecutar
from reporte.periodos import periodo, periodo_general
from reporte.pruebas.ayudas_texto import afirmar, afirmar_contiene, afirmar_igual, texto_pagina, texto_pdf
from test_reporte_pdf import CARLOS, D, MES, SEMANA, UN_DIA, X, armar_dia_extremo, armar_mes

Q = Decimal
LUNES = dt.date(2027, 3, 1)  # una semana sin nada más en la base de pruebas


@pytest.fixture
def producto(dueno):
    return ay.producto(dueno, "Producto de los destacados", ay.categoria(dueno, "Destacados de prueba"))


def vender(con, producto_id: int, dia: dt.date, importe: str) -> None:
    ay.salida(con, producto_id, dia, "venta", 1, precio=importe, costo="1.00", por=CARLOS)


def semana(con, producto_id: int, importes: dict[int, str]) -> list[dict]:
    """La semana de LUNES con esas ventas ({día de la semana: importe}), por `resumen_por_dia.sql`."""
    for dia, importe in importes.items():
        vender(con, producto_id, LUNES + dt.timedelta(dia), importe)
    return ejecutar(con, "resumen_por_dia", desde=LUNES, hasta=LUNES + dt.timedelta(6))


def marcados(filas: list[dict], columna: str) -> list[int]:
    return [i for i, f in enumerate(filas) if f[columna]]


# ------------------------------------------------------------------ resumen_por_dia.sql


def test_el_mejor_y_el_peor_dia_entre_los_que_tuvieron_ventas(dueno, producto):
    filas = semana(dueno, producto, {0: "300.00", 2: "900.50", 3: "120.00", 5: "450.00"})
    afirmar_igual((marcados(filas, "mejor_dia"), marcados(filas, "peor_dia")), ([2], [3]), "mejor y peor")
    afirmar_igual(marcados(filas, "sin_ventas"), [1, 4, 6], "los días sin ventas")
    afirmar_igual({f["dias_sin_ventas"] for f in filas}, {3}, "cuántos son, igual en cada fila")
    afirmar(all(type(f[c]) is bool for f in filas for c in ("mejor_dia", "peor_dia", "sin_ventas")), "sin nulos")


def test_con_empate_gana_el_dia_mas_antiguo(dueno, producto):
    filas = semana(dueno, producto, {1: "500.00", 4: "500.00", 5: "200.00", 6: "200.00"})
    afirmar_igual((marcados(filas, "mejor_dia"), marcados(filas, "peor_dia")), ([1], [5]), "el primero de cada empate")


def test_si_todos_vendieron_lo_mismo_el_mismo_dia_es_el_mejor_y_el_peor(dueno, producto):
    filas = semana(dueno, producto, {i: "100.00" for i in range(7)})
    afirmar_igual((marcados(filas, "mejor_dia"), marcados(filas, "peor_dia")), ([0], [0]), "el lunes, las dos veces")
    afirmar_igual(filas[0]["dias_sin_ventas"], 0, "ninguno sin ventas")


def test_con_un_solo_dia_con_ventas_hay_mejor_y_no_hay_peor(dueno, producto):
    filas = semana(dueno, producto, {3: "75.00"})
    afirmar_igual((marcados(filas, "mejor_dia"), marcados(filas, "peor_dia")), ([3], []), "solo el mejor")
    afirmar_igual(filas[0]["dias_sin_ventas"], 6, "los otros seis")


def test_sin_ventas_en_todo_el_rango_no_se_marca_ninguno(dueno, producto):
    filas = semana(dueno, producto, {})
    afirmar_igual((marcados(filas, "mejor_dia"), marcados(filas, "peor_dia")), ([], []), "ni mejor ni peor")
    afirmar_igual((marcados(filas, "sin_ventas"), filas[0]["dias_sin_ventas"]), (list(range(7)), 7), "los siete")


def test_un_dia_que_solo_tuvo_perdidas_cuenta_como_sin_ventas(dueno, producto):
    ay.salida(dueno, producto, LUNES + UN_DIA, "merma", 2, costo="5.00", motivo="se quebró", por=CARLOS)
    filas = semana(dueno, producto, {0: "80.00"})
    afirmar(filas[1]["con_datos"] and filas[1]["sin_ventas"], "con datos, pero sin ventas")
    afirmar_igual(filas[0]["dias_sin_ventas"], 6, "ese día también")


# ------------------------------------------------------------------ resumen_por_semana.sql y ventas_por_dia.sql


def test_la_mejor_semana_entre_las_que_tuvieron_ventas(dueno, producto):
    for dia, importe in ((0, "100.00"), (8, "700.00"), (9, "50.00"), (22, "750.00")):
        vender(dueno, producto, LUNES + dt.timedelta(dia), importe)
    filas = ejecutar(dueno, "resumen_por_semana", desde=LUNES, hasta=LUNES + dt.timedelta(34))
    afirmar_igual([f["vendio"] for f in filas], [Q("100.00"), Q("750.00"), Q("0.00"), Q("750.00"), Q("0.00")], "cada semana")
    afirmar_igual(marcados(filas, "mejor_semana"), [1], "con empate, la más antigua")
    vacias = ejecutar(dueno, "resumen_por_semana", desde=LUNES + dt.timedelta(70), hasta=LUNES + dt.timedelta(90))
    afirmar_igual(marcados(vacias, "mejor_semana"), [], "sin ventas no hay mejor semana")


def test_el_mejor_dia_de_un_producto(dueno, producto):
    for dia, importe in ((1, "40.00"), (3, "90.00"), (4, "90.00")):
        vender(dueno, producto, LUNES + dt.timedelta(dia), importe)
    rango = dict(desde=LUNES, hasta=LUNES + dt.timedelta(6), categoria_ids=None)
    filas = ejecutar(dueno, "ventas_por_dia", **rango, producto_base_ids=[producto])
    afirmar_igual(marcados(filas, "mejor_dia"), [3], "el que más vendió; con empate, el más antiguo")
    nada = ejecutar(dueno, "ventas_por_dia", **rango, producto_base_ids=[987654321])
    afirmar_igual(marcados(nada, "mejor_dia"), [], "si no vendió nada no hay mejor día")


# ------------------------------------------------------------------ asuntos_para_revisar.sql


def _frases(leido: dict, p) -> int:
    return len(textos.ordenar_revisar(leido["revisar"], leido["tardios"], p.hasta))


def test_los_asuntos_son_las_frases_de_para_revisar(dueno):
    """El número de la base es el de las frases que el PDF escribe, en cada tipo de reporte."""
    datos = Datos(dueno, {})
    afirmar_igual(generar.leer(datos, periodo("diario", D))["asuntos"], 4, "el día de referencia")
    armar_mes(dueno)
    armar_dia_extremo(dueno)  # deja pendientes abiertos, que salen también en los demás días
    casos = [periodo("diario", D), periodo("diario", D + UN_DIA), periodo("diario", X), SEMANA, MES,
             periodo_general(dt.date(2026, 11, 10), dt.date(2026, 11, 25))]
    contados = {}
    for p in casos:
        leido = generar.leer(datos, p)
        contados[p.clave] = leido["asuntos"]
        afirmar_igual(leido["asuntos"], _frases(leido, p), f"{p.tipo} {p.clave}: tantos asuntos como frases")
    afirmar_igual(contados[X.isoformat()], 30, "el día extremo")
    afirmar(len(set(contados.values())) > 2, "y no es siempre el mismo número")


def test_los_registros_con_la_hora_mal_puesta_cuentan_como_un_solo_asunto(dueno, producto):
    rango = dict(desde=LUNES, hasta=LUNES, **consultas.ventana_registros_tardios(LUNES))
    antes = ejecutar(dueno, "asuntos_para_revisar", **rango)[0]["asuntos"]
    for _n in range(3):
        ay.salida(dueno, producto, LUNES, "venta", 1, precio="10.00", costo="1.00", por=CARLOS, reloj=True)
    ay.compra(dueno, producto, LUNES, 5, "1.00", por=CARLOS, reloj=True)
    afirmar_igual(len([f for f in ejecutar(dueno, "para_revisar", desde=LUNES, hasta=LUNES)
                       if f["tipo"] == "reloj_mal_puesto"]), 4, "cuatro elementos")
    afirmar_igual(ejecutar(dueno, "asuntos_para_revisar", **rango)[0]["asuntos"], antes + 1, "un asunto")


def test_cada_grupo_de_registros_atrasados_es_un_asunto(dueno, producto):
    rango = dict(desde=LUNES, hasta=LUNES, **consultas.ventana_registros_tardios(LUNES))
    antes = ejecutar(dueno, "asuntos_para_revisar", **rango)[0]["asuntos"]
    llego = dt.datetime.combine(LUNES, dt.time(11), tzinfo=dt.timezone(dt.timedelta(hours=-6)))
    for dia_atras, por in ((1, CARLOS), (1, CARLOS), (2, CARLOS), (1, None)):  # tres grupos de ventas
        ay.salida(dueno, producto, LUNES - dt.timedelta(dia_atras), "venta", 1, precio="10.00", costo="1.00",
                  por=por, creado_en=llego)
    ay.salida(dueno, producto, LUNES - UN_DIA, "merma", 1, costo="1.00", motivo="vencida", por=CARLOS,
              creado_en=llego)  # y uno de pérdidas
    afirmar_igual(len(ejecutar(dueno, "registros_tardios", **consultas.ventana_registros_tardios(LUNES))), 4,
                  "cuatro grupos")
    afirmar_igual(ejecutar(dueno, "asuntos_para_revisar", **rango)[0]["asuntos"], antes + 4, "cuatro asuntos")


def test_valida_el_calendario_como_para_revisar(dueno):
    import psycopg

    with pytest.raises(psycopg.Error) as error:
        with dueno.transaction():
            ejecutar(dueno, "asuntos_para_revisar", desde=D, hasta=D - UN_DIA, **consultas.ventana_registros_tardios(D))
    afirmar_igual(error.value.sqlstate, "22023", "rango al revés")


# ------------------------------------------------------------------ de punta a punta: lo que escribe el PDF


def test_el_pdf_escribe_los_conteos_de_las_consultas(dueno):
    armar_mes(dueno)
    leido = generar.leer(Datos(dueno, {}), MES)
    contenido, documento = generar.armar_pdf(leido, MES)
    sin_ventas = leido["por_dia"][0]["dias_sin_ventas"]
    afirmar_igual(sin_ventas, 3, "los días 1, 8 y 9")
    mejor = next(f for f in leido["por_dia"] if f["mejor_dia"])
    peor = next(f for f in leido["por_dia"] if f["peor_dia"])
    afirmar_igual(contenido.destacados, (
        f"Mejor día: {textos.dia_corto(mejor['fecha'], MES.hasta)}, vendió {textos.dinero(mejor['vendio'])}.",
        f"Peor día: {textos.dia_corto(peor['fecha'], MES.hasta)}, vendió {textos.dinero(peor['vendio'])}.",
        "3 días sin ventas registradas: domingo 1, domingo 8 y lunes 9.",
    ), "los destacados")
    afirmar(mejor["vendio"] == max(f["vendio"] for f in leido["por_dia"]), "y el mejor es de verdad el que más vendió")
    afirmar_contiene(texto_pagina(documento, 1), {"mejor día": contenido.destacados[0],
                                                  "días sin ventas": "3 días sin ventas registradas"})
    afirmar_contiene(texto_pagina(documento, 4), {"título": f"PARA REVISAR ({leido['asuntos']})"})
    afirmar(contenido.leyenda.endswith(f"· {leido['asuntos']} {'cosa' if leido['asuntos'] == 1 else 'cosas'} para revisar"),
            "la leyenda")


def test_el_dia_extremo_dice_30_en_el_titulo_en_la_pagina_1_y_en_el_mensaje(dueno):
    p = periodo("diario", armar_dia_extremo(dueno))
    leido = generar.leer(Datos(dueno, {}), p)
    contenido, documento = generar.armar_pdf(leido, p)
    afirmar_igual(leido["asuntos"], 30, "lo que cuenta la base")
    afirmar_contiene(texto_pdf(documento), {"página 1": "Vea los 30 en la página 4.", "página 4": "PARA REVISAR (30)"})
    afirmar(contenido.leyenda.endswith("· 30 cosas para revisar"), "el mensaje de Telegram")
