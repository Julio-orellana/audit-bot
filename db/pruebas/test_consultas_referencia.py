"""001-T9 · Cada consulta de `db/consultas/` sobre los 9 casos de referencia.

Valores de 001 `spec.md` §6: vendió Q575 · productos vendidos 17 · costo Q309 ·
pérdida Q120 · ganancia Q146 · unidades base de Gallo 22 · existencias Gallo 70,
Cubetazo gallo alcanza para 11, Gallo lata 19 · 4 elementos para revisar.

Todo se lee como `reportes_lector` con `reporte.datos`, igual que el reporte.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import psycopg
import pytest

import reportes_ayudas as ay
from reporte import consultas, datos
from reportes_base import DIA_D, LECTOR

D = dt.date.fromisoformat(DIA_D)
UN_DIA = dt.timedelta(days=1)
GT = dt.timezone(dt.timedelta(hours=-6))
Q = Decimal

# Ids de casos_referencia.sql
GALLO, GALLO_LATA, CUBETAZO, MICHELADA = 1, 2, 3, 4
CERVEZAS, CUBETAZOS, PREPARADAS = 1, 2, 3


@pytest.fixture(scope="module")
def lector(entorno):
    with datos.abrir(entorno.lector, LECTOR) as abiertos:
        yield abiertos


def _por(filas, clave):
    return {f[clave]: f for f in filas}


# ------------------------------------------------------------------ §3.1 y §3.2


def test_info(lector):
    assert lector.una("info") == {"version": "1.3.0", "zona": "America/Guatemala", "hora_corte_jornada": 0}
    assert lector.info["version"] == "1.3.0"


def test_corte(lector):
    corte = lector.una("corte")
    # La corrección de las 23:48 es lo último que llegó al servidor.
    assert corte["ultimo_en_servidor"] == dt.datetime(2026, 11, 18, 23, 48, tzinfo=GT)
    # El conteo de las 23:35; la venta de las «23:45» tenía el reloj adelantado.
    assert corte["ultimo_ocurrido_en"] == dt.datetime(2026, 11, 18, 23, 35, tzinfo=GT)
    assert corte["zona"] == "America/Guatemala"


# ------------------------------------------------------------------ §3.3 a §3.5


def test_resumen_del_dia_d(lector):
    assert lector.una("resumen", desde=D, hasta=D) == {
        "desde": D, "hasta": D,
        "vendio": Q("575.00"), "productos_vendidos": 17, "costo": Q("309.00"),
        "perdida_mermas": Q("48.00"), "perdida_faltantes": Q("72.00"), "perdida": Q("120.00"),
        "ganancia": Q("146.00"), "lineas_venta": 3, "dias_con_datos": 1,
    }


def test_resumen_de_un_rango_cuenta_solo_los_dias_con_datos(lector):
    fila = lector.una("resumen", desde=D - 7 * UN_DIA, hasta=D + UN_DIA)
    assert (fila["vendio"], fila["ganancia"], fila["dias_con_datos"]) == (Q("575.00"), Q("146.00"), 1)


def test_resumen_sin_movimientos_da_una_fila_en_cero(lector):
    fila = lector.una("resumen", desde=D + UN_DIA, hasta=D + 3 * UN_DIA)
    assert fila == {
        "desde": D + UN_DIA, "hasta": D + 3 * UN_DIA,
        "vendio": Q("0.00"), "productos_vendidos": 0, "costo": Q("0.00"),
        "perdida_mermas": Q("0.00"), "perdida_faltantes": Q("0.00"), "perdida": Q("0.00"),
        "ganancia": Q("0.00"), "lineas_venta": 0, "dias_con_datos": 0,
    }


def test_resumen_comparado_contra_un_periodo_sin_ventas(lector):
    """El PDF diario compara contra el mismo día de la semana anterior."""
    antes = D - 7 * UN_DIA
    fila = lector.una("resumen_comparado", desde=D, hasta=D, desde_ant=antes, hasta_ant=antes)
    assert (fila["desde"], fila["hasta"], fila["desde_ant"], fila["hasta_ant"]) == (D, D, antes, antes)
    assert (fila["vendio"], fila["vendio_ant"], fila["vendio_dif"], fila["vendio_pct"]) == (
        Q("575.00"), Q("0.00"), Q("575.00"), None)
    assert (fila["productos_vendidos"], fila["productos_vendidos_ant"],
            fila["productos_vendidos_dif"], fila["productos_vendidos_pct"]) == (17, 0, 17, None)
    assert (fila["costo"], fila["costo_dif"], fila["costo_pct"]) == (Q("309.00"), Q("309.00"), None)
    assert (fila["perdida"], fila["perdida_dif"], fila["perdida_pct"]) == (Q("120.00"), Q("120.00"), None)
    assert (fila["ganancia"], fila["ganancia_dif"], fila["ganancia_pct"]) == (Q("146.00"), Q("146.00"), None)
    assert (fila["perdida_mermas"], fila["perdida_faltantes"]) == (Q("48.00"), Q("72.00"))
    assert (fila["lineas_venta"], fila["dias_con_datos"], fila["dias_con_datos_ant"]) == (3, 1, 0)


def test_resumen_comparado_consigo_mismo_da_cero(lector):
    fila = lector.una("resumen_comparado", desde=D, hasta=D, desde_ant=D, hasta_ant=D)
    for m in ("vendio", "costo", "perdida", "ganancia"):
        assert (fila[f"{m}_dif"], fila[f"{m}_pct"]) == (Q("0.00"), 0)
    assert (fila["productos_vendidos_dif"], fila["productos_vendidos_pct"]) == (0, 0)


def test_resumen_comparado_al_reves_baja_cien_por_ciento(lector):
    antes = D - 7 * UN_DIA
    fila = lector.una("resumen_comparado", desde=antes, hasta=antes, desde_ant=D, hasta_ant=D)
    assert (fila["vendio"], fila["vendio_ant"], fila["vendio_dif"], fila["vendio_pct"]) == (
        Q("0.00"), Q("575.00"), Q("-575.00"), -100)
    assert (fila["ganancia_dif"], fila["ganancia_pct"]) == (Q("-146.00"), -100)
    assert (fila["productos_vendidos_dif"], fila["productos_vendidos_pct"]) == (-17, -100)
    # Las pérdidas y las líneas de venta son del período pedido.
    assert (fila["perdida_mermas"], fila["perdida_faltantes"], fila["lineas_venta"]) == (Q("0.00"), Q("0.00"), 0)


def test_resumen_por_dia_tiene_todos_los_dias_del_rango(lector):
    filas = lector.consulta("resumen_por_dia", desde=D - UN_DIA, hasta=D + UN_DIA)
    assert [f["fecha"] for f in filas] == [D - UN_DIA, D, D + UN_DIA]
    assert [f["con_datos"] for f in filas] == [False, True, False]
    dia = filas[1]
    assert (dia["vendio"], dia["costo"], dia["perdida_mermas"], dia["perdida_faltantes"], dia["perdida"],
            dia["ganancia"], dia["productos_vendidos"], dia["lineas_venta"]) == (
        Q("575.00"), Q("309.00"), Q("48.00"), Q("72.00"), Q("120.00"), Q("146.00"), 17, 3)
    for vacio in (filas[0], filas[2]):
        assert (vacio["vendio"], vacio["ganancia"], vacio["productos_vendidos"]) == (Q("0.00"), Q("0.00"), 0)


def test_resumen_por_dia_de_un_mes_completo(lector):
    filas = lector.consulta("resumen_por_dia", desde=dt.date(2026, 11, 1), hasta=dt.date(2026, 11, 30))
    assert len(filas) == 30
    assert sum(f["con_datos"] for f in filas) == 1


def test_resumen_por_semana_va_de_lunes_a_domingo_y_se_recorta_al_rango(lector):
    """Del jueves 12 al martes 24: tres semanas, y solo la de en medio está entera."""
    filas = lector.consulta("resumen_por_semana", desde=dt.date(2026, 11, 12), hasta=dt.date(2026, 11, 24))
    assert [(f["desde"].day, f["hasta"].day, f["vendio"], f["lineas_venta"]) for f in filas] == [
        (12, 15, Q("0.00"), 0), (16, 22, Q("575.00"), 3), (23, 24, Q("0.00"), 0)]


# Con el rango al revés ya no devuelve cero filas: desde la 1.3.0 es un error con SQLSTATE 22023
# (A18). Está en `test_reportes_auditoria_a1_1_3_0.py`, con su propia conexión: aquí el error
# dejaría sin transacción a las pruebas que siguen.


# ------------------------------------------------------------------ §3.6 a §3.8


def test_lo_mas_vendido(lector):
    filas = lector.consulta("ventas_por_producto", desde=D, hasta=D, orden="mas", limite=None)
    assert [(f["puesto"], f["producto"], f["cantidad"], f["importe"]) for f in filas] == [
        (1, "Cubetazo gallo", 2, Q("300.00")),
        (2, "Gallo", 10, Q("200.00")),
        (3, "Gallo lata", 5, Q("75.00")),
    ]
    cubetazo = filas[0]
    assert (cubetazo["es_derivado"], cubetazo["producto_base"], cubetazo["factor"], cubetazo["unidades_base"],
            cubetazo["costo"], cubetazo["categoria"]) == (True, "Gallo", 6, 12, Q("144.00"), "Cubetazos")
    assert {(f["total_productos"], f["total_cantidad"], f["total_importe"]) for f in filas} == {(3, 17, Q("575.00"))}


def test_lo_mas_vendido_con_limite_conserva_los_totales(lector):
    filas = lector.consulta("ventas_por_producto", desde=D, hasta=D, orden="mas", limite=2)
    assert [f["producto"] for f in filas] == ["Cubetazo gallo", "Gallo"]
    assert {(f["total_productos"], f["total_cantidad"], f["total_importe"]) for f in filas} == {(3, 17, Q("575.00"))}


def test_lo_menos_vendido_incluye_los_activos_que_no_vendieron(lector):
    filas = lector.consulta("ventas_por_producto", desde=D, hasta=D, orden="menos", limite=None)
    assert [(f["puesto"], f["producto"], f["importe"]) for f in filas] == [
        (1, "Michelada", Q("0.00")),  # su única venta se borró (caso 6)
        (2, "Gallo lata", Q("75.00")),
        (3, "Gallo", Q("200.00")),
        (4, "Cubetazo gallo", Q("300.00")),
    ]
    assert filas[0]["cantidad"] == 0 and filas[0]["costo"] == Q("0.00")
    assert {(f["total_productos"], f["total_cantidad"], f["total_importe"]) for f in filas} == {(4, 17, Q("575.00"))}


def test_ventas_en_unidades_base_de_gallo(lector):
    filas = lector.consulta("ventas_unidades_base", desde=D, hasta=D, producto_base_ids=[GALLO])
    assert [(f["producto"], f["es_derivado"], f["factor"], f["cantidad"], f["unidades_base"], f["importe"])
            for f in filas] == [
        ("Gallo", False, 1, 10, 10, Q("200.00")),
        ("Cubetazo gallo", True, 6, 2, 12, Q("300.00")),
    ]
    assert {(f["producto_base_id"], f["producto_base"], f["base_unidades"], f["base_importe"]) for f in filas} == {
        (GALLO, "Gallo", 22, Q("500.00"))}


def test_gallo_lata_nunca_suma_a_gallo(lector):
    filas = lector.consulta("ventas_unidades_base", desde=D, hasta=D, producto_base_ids=[GALLO_LATA, GALLO])
    assert [(f["producto_base"], f["producto"]) for f in filas] == [
        ("Gallo", "Gallo"), ("Gallo", "Cubetazo gallo"), ("Gallo lata", "Gallo lata")]
    totales = {f["producto_base"]: (f["base_unidades"], f["base_importe"]) for f in filas}
    assert totales == {"Gallo": (22, Q("500.00")), "Gallo lata": (5, Q("75.00"))}


def test_unidades_base_de_un_producto_sin_ventas_sale_en_cero(lector):
    filas = lector.consulta("ventas_unidades_base", desde=D, hasta=D, producto_base_ids=[MICHELADA])
    assert [(f["producto"], f["cantidad"], f["unidades_base"], f["importe"], f["base_unidades"], f["base_importe"])
            for f in filas] == [("Michelada", 0, 0, Q("0.00"), 0, Q("0.00"))]


@pytest.mark.parametrize("ids", [[CUBETAZO], [999], []])
def test_unidades_base_con_un_derivado_o_un_id_que_no_existe_no_da_nada(lector, ids):
    assert lector.consulta("ventas_unidades_base", desde=D, hasta=D, producto_base_ids=ids) == []


def test_ventas_de_cervezas_y_cubetazos(lector):
    filas = lector.consulta("ventas_por_categoria", desde=D, hasta=D, categoria_ids=[CERVEZAS, CUBETAZOS], limite=None)
    assert [(f["categoria"], f["producto"], f["cantidad"], f["unidades_base"], f["importe"]) for f in filas] == [
        ("Cubetazos", "Cubetazo gallo", 2, 12, Q("300.00")),
        ("Cervezas", "Gallo", 10, 10, Q("200.00")),
        ("Cervezas", "Gallo lata", 5, 5, Q("75.00")),
    ]
    por_categoria = {f["categoria_id"]: (f["categoria_cantidad"], f["categoria_unidades_base"], f["categoria_importe"])
                     for f in filas}
    assert por_categoria == {CERVEZAS: (15, 15, Q("275.00")), CUBETAZOS: (2, 12, Q("300.00"))}
    assert {(f["total_cantidad"], f["total_unidades_base"], f["total_productos"], f["total_importe"])
            for f in filas} == {(17, 27, 3, Q("575.00"))}
    assert filas[0]["producto_base_id"] == GALLO and filas[0]["factor"] == 6 and filas[0]["es_derivado"]


def test_ventas_por_categoria_con_limite_conserva_los_totales(lector):
    filas = lector.consulta("ventas_por_categoria", desde=D, hasta=D, categoria_ids=[CERVEZAS, CUBETAZOS], limite=1)
    assert [f["producto"] for f in filas] == ["Cubetazo gallo"]
    assert (filas[0]["total_productos"], filas[0]["total_importe"]) == (3, Q("575.00"))


def test_una_categoria_sin_ventas_no_da_filas(lector):
    assert lector.consulta("ventas_por_categoria", desde=D, hasta=D, categoria_ids=[PREPARADAS], limite=None) == []


# ------------------------------------------------------------------ §3.9 y §3.10


def test_perdidas_del_dia_d(lector):
    filas = lector.consulta("perdidas", desde=D, hasta=D)
    assert [(f["origen"], f["producto"], f["cantidad"], f["costo_unitario"], f["costo"]) for f in filas] == [
        ("faltante_confirmado", "Gallo", 6, Q("12.00"), Q("72.00")),
        ("merma", "Gallo", 4, Q("12.00"), Q("48.00")),
    ]
    faltante, merma = filas
    assert (faltante["movimiento_id"], faltante["discrepancia_id"], faltante["fecha"], faltante["fecha_conteo"],
            faltante["confirmado_en"], faltante["registrado_por"]) == (
        5, 2, D, D, dt.datetime(2026, 11, 18, 21, 10, tzinfo=GT), "Carlos Pérez")
    assert (merma["motivo"], merma["discrepancia_id"], merma["fecha_conteo"], merma["registrado_por"]) == (
        "quebradas", None, None, "Ana López")
    assert {(f["total_mermas"], f["total_faltantes"], f["total_perdida"], f["total_filas"]) for f in filas} == {
        (Q("48.00"), Q("72.00"), Q("120.00"), 2)}


def test_un_dia_sin_perdidas_no_da_filas(lector):
    assert lector.consulta("perdidas", desde=D + UN_DIA, hasta=D + UN_DIA) == []


@pytest.mark.parametrize("dia", [D, D + UN_DIA])
def test_en_los_casos_no_hay_faltantes_confirmados_de_dias_anteriores(lector, dia):
    # El faltante del caso 4 se confirmó el mismo día del conteo.
    assert lector.consulta("confirmadas_despues", desde_evento=dia, hasta_evento=dia) == []


# ------------------------------------------------------------------ §3.11


def test_existencias_de_todo(lector):
    filas = lector.consulta("existencias", producto_ids=None, categoria_ids=None, orden=None, limite=None)
    assert [(f["categoria"], f["producto"]) for f in filas] == [
        ("Cervezas", "Gallo"), ("Cervezas", "Gallo lata"), ("Cubetazos", "Cubetazo gallo"), ("Preparadas", "Michelada")]
    p = _por(filas, "producto")

    assert (p["Gallo"]["existencias"], p["Gallo"]["existencias_base"], p["Gallo"]["alcanza_para"]) == (70, 70, None)
    assert (p["Gallo"]["con_inventario"], p["Gallo"]["factor"], p["Gallo"]["producto_base"]) == (True, 1, "Gallo")
    assert (p["Gallo"]["ultimo_conteo_fecha"], p["Gallo"]["ultimo_conteo_cantidad"],
            p["Gallo"]["ultimo_conteo_ocurrido_en"]) == (D, 67, dt.datetime(2026, 11, 18, 23, 30, tzinfo=GT))

    cub = p["Cubetazo gallo"]
    assert (cub["existencias"], cub["existencias_base"], cub["alcanza_para"], cub["factor"]) == (None, 70, 11, 6)
    assert (cub["es_derivado"], cub["producto_base_id"], cub["producto_base"], cub["con_inventario"]) == (
        True, GALLO, "Gallo", True)
    # El último conteo de un derivado es el de su producto base.
    assert (cub["ultimo_conteo_fecha"], cub["ultimo_conteo_cantidad"]) == (D, 67)

    assert (p["Gallo lata"]["existencias"], p["Gallo lata"]["ultimo_conteo_cantidad"]) == (19, 18)
    # Michelada nunca se compró: no lleva inventario.
    assert (p["Michelada"]["existencias"], p["Michelada"]["con_inventario"], p["Michelada"]["ultimo_conteo_fecha"]) == (
        0, False, None)

    assert {(f["total_existencias"], f["total_filas"]) for f in filas} == {(70 + 19 + 0, 4)}


def test_lo_que_se_esta_acabando(lector):
    filas = lector.consulta("existencias", producto_ids=None, categoria_ids=None, orden="menos", limite=None)
    assert [(f["producto"], f["existencias"]) for f in filas] == [("Gallo lata", 19), ("Gallo", 70)]
    assert {(f["total_existencias"], f["total_filas"]) for f in filas} == {(89, 2)}


def test_lo_que_mas_hay_con_limite(lector):
    filas = lector.consulta("existencias", producto_ids=None, categoria_ids=None, orden="mas", limite=1)
    assert [(f["producto"], f["existencias"]) for f in filas] == [("Gallo", 70)]
    assert (filas[0]["total_existencias"], filas[0]["total_filas"]) == (89, 2)


@pytest.mark.parametrize(
    ("producto_ids", "categoria_ids", "esperados"),
    [
        ([CUBETAZO], None, ["Cubetazo gallo"]),
        (None, [PREPARADAS], ["Michelada"]),
        ([CUBETAZO], [PREPARADAS], ["Cubetazo gallo", "Michelada"]),  # cualquiera de las dos listas
        ([GALLO, CUBETAZO], [CERVEZAS], ["Gallo", "Gallo lata", "Cubetazo gallo"]),
        ([], None, []),  # una lista vacía no es «sin lista»
        ([999], None, []),
    ],
)
def test_existencias_filtradas(lector, producto_ids, categoria_ids, esperados):
    filas = lector.consulta("existencias", producto_ids=producto_ids, categoria_ids=categoria_ids, orden=None, limite=None)
    assert [f["producto"] for f in filas] == esperados


def test_total_de_existencias_cuenta_solo_los_productos_base(lector):
    filas = lector.consulta("existencias", producto_ids=[GALLO, CUBETAZO], categoria_ids=None, orden=None, limite=None)
    assert {(f["total_existencias"], f["total_filas"]) for f in filas} == {(70, 2)}


# ------------------------------------------------------------------ §3.12


def test_para_revisar_del_dia_d(lector):
    filas = lector.consulta("para_revisar", desde=D, hasta=D)
    assert [(f["orden"], f["prioridad"], f["tipo"]) for f in filas] == [
        (1, 1, "venta_eliminada"),  # caso 6
        (2, 2, "faltante_descartado"),  # caso 9
        (3, 3, "faltante_sin_revisar"),  # caso 5
        (4, 5, "reloj_mal_puesto"),  # caso 7
    ]
    assert {f["total_filas"] for f in filas} == {4}
    t = _por(filas, "tipo")
    assert (t["venta_eliminada"]["monto"], t["venta_eliminada"]["quien"], t["venta_eliminada"]["motivo"]) == (
        Q("105.00"), "Ana López", "Se registró dos veces.")
    assert (t["faltante_sin_revisar"]["monto"], t["faltante_sin_revisar"]["abierto"],
            t["faltante_sin_revisar"]["referencia"]) == (Q("36.00"), True, "discrepancia:3")
    assert t["faltante_descartado"]["detalle"]["fecha_conteo"] == DIA_D


def test_para_revisar_de_otro_dia_trae_solo_lo_abierto(lector):
    filas = lector.consulta("para_revisar", desde=D + 5 * UN_DIA, hasta=D + 5 * UN_DIA)
    assert [(f["orden"], f["tipo"], f["dia"], f["abierto"], f["total_filas"]) for f in filas] == [
        (1, "faltante_sin_revisar", D, True, 1)]


def test_para_revisar_de_los_ultimos_7_dias(lector):
    """Lo que pide el bot: de hoy − 6 a hoy."""
    filas = lector.consulta("para_revisar", desde=D - 6 * UN_DIA, hasta=D)
    assert len(filas) == 4


# ------------------------------------------------------------------ §3.13 y §3.14


@pytest.mark.parametrize(
    ("texto", "esperados"),
    [
        ("gallo", [("Gallo", "exacta"), ("Gallo lata", "prefijo"), ("Cubetazo gallo", "palabra")]),
        ("  GALLO ", [("Gallo", "exacta"), ("Gallo lata", "prefijo"), ("Cubetazo gallo", "palabra")]),
        ("gal", [("Gallo", "prefijo"), ("Gallo lata", "prefijo"), ("Cubetazo gallo", "contiene")]),
        ("lata", [("Gallo lata", "palabra")]),
        ("lata gallo", [("Gallo lata", "palabra")]),  # en cualquier orden
        ("gallo lata", [("Gallo lata", "exacta")]),
        ("cubeta gal", [("Cubetazo gallo", "contiene")]),  # «cubeta gal» no es el principio de «cubetazo gallo»
        ("Michelàda", [("Michelada", "exacta")]),
        ("xyz", []),
        ("gallo xyz", []),  # todas las palabras deben estar
        ("", []),
        ("   ", []),
    ],
)
def test_buscar_productos(lector, texto, esperados):
    filas = lector.consulta("buscar_productos", texto=texto)
    assert [(f["nombre"], f["coincidencia"]) for f in filas] == esperados


def test_buscar_productos_trae_base_categoria_y_precio(lector):
    filas = _por(lector.consulta("buscar_productos", texto="gallo"), "nombre")
    cub = filas["Cubetazo gallo"]
    assert (cub["producto_id"], cub["categoria_id"], cub["categoria"], cub["producto_base_id"], cub["producto_base"],
            cub["es_derivado"], cub["factor"], cub["activo"], cub["precio_venta_actual"]) == (
        CUBETAZO, CUBETAZOS, "Cubetazos", GALLO, "Gallo", True, 6, True, Q("150.00"))


def test_buscar_productos_con_texto_nulo_no_falla(lector):
    assert lector.consulta("buscar_productos", texto=None) == []


def test_categorias(lector):
    assert lector.consulta("categorias") == [
        {"categoria_id": CERVEZAS, "categoria": "Cervezas", "categoria_busqueda": "cervezas",
         "productos": 2, "productos_activos": 2},
        {"categoria_id": CUBETAZOS, "categoria": "Cubetazos", "categoria_busqueda": "cubetazos",
         "productos": 1, "productos_activos": 1},
        {"categoria_id": PREPARADAS, "categoria": "Preparadas", "categoria_busqueda": "preparadas",
         "productos": 1, "productos_activos": 1},
    ]


# ------------------------------------------------------------------ §3.15


@pytest.mark.parametrize("dia", [D - UN_DIA, D, D + UN_DIA])
def test_en_los_casos_no_hay_registros_tardios(lector, dia):
    # Todo lo del día D se registró el mismo día D.
    assert lector.consulta("registros_tardios", **consultas.ventana_registros_tardios(dia)) == []


# ------------------------------------------------------------------ §3.16


def test_ventas_por_dia_de_gallo_con_los_dias_sin_ventas_en_cero(lector):
    filas = lector.consulta("ventas_por_dia", desde=D - UN_DIA, hasta=D + UN_DIA, producto_base_ids=[GALLO],
                            categoria_ids=None)
    assert [(f["fecha"], f["cantidad"], f["unidades_base"], f["importe"]) for f in filas] == [
        (D - UN_DIA, 0, 0, Q("0.00")),
        (D, 12, 22, Q("500.00")),  # 10 Gallo + 2 cubetazos de 6
        (D + UN_DIA, 0, 0, Q("0.00")),
    ]
    assert {(f["total_cantidad"], f["total_unidades_base"], f["total_importe"]) for f in filas} == {
        (12, 22, Q("500.00"))}


def test_ventas_por_dia_por_categoria_es_la_del_producto_tal_como_se_vendio(lector):
    def dia(*categorias):
        fila = lector.una("ventas_por_dia", desde=D, hasta=D, producto_base_ids=None, categoria_ids=list(categorias))
        return fila["cantidad"], fila["unidades_base"], fila["importe"]

    assert dia(CERVEZAS) == (15, 15, Q("275.00"))  # el cubetazo es de otra categoría
    assert dia(CUBETAZOS) == (2, 12, Q("300.00"))
    assert dia(CERVEZAS, CUBETAZOS) == (17, 27, Q("575.00"))
    assert dia(PREPARADAS) == (0, 0, Q("0.00"))  # su única venta se borró (caso 6)


@pytest.mark.parametrize(("bases", "categorias"), [([CUBETAZO], None), ([999], None), ([], None), (None, []), (None, None)])
def test_ventas_por_dia_sin_coincidencias_da_todos_los_dias_en_cero(lector, bases, categorias):
    filas = lector.consulta("ventas_por_dia", desde=D - UN_DIA, hasta=D, producto_base_ids=bases,
                            categoria_ids=categorias)
    assert [f["fecha"] for f in filas] == [D - UN_DIA, D]
    assert {(f["cantidad"], f["importe"], f["total_cantidad"], f["total_importe"]) for f in filas} == {
        (0, Q("0.00"), 0, Q("0.00"))}


def test_ventas_por_dia_con_el_rango_al_reves_falla(lector):
    # 001 T43: antes no daba filas. Los demás límites, en test_reportes_auditoria_a1_1_3_0.py.
    # En un SAVEPOINT: la conexión es de todo el módulo y no puede quedar con la transacción rota.
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        with lector._con.transaction():
            lector.consulta("ventas_por_dia", desde=D, hasta=D - UN_DIA, producto_base_ids=[GALLO],
                            categoria_ids=None)


def test_ca2_de_005_las_ventas_por_dia_suman_el_total_al_centavo(dueno):
    """005 CA-2: con ventas en varios días y centavos, por día = por producto base = por categoría."""
    for i, (producto, cantidad, precio) in enumerate(
            [(GALLO, 3, "20.35"), (CUBETAZO, 1, "149.99"), (GALLO_LATA, 7, "14.33"), (GALLO, 1, "19.01")]):
        ay.salida(dueno, producto, D + (i + 1) * UN_DIA, "venta", cantidad, precio=precio, costo="9.00", por=1,
                  ocurrido_en=dt.datetime(2026, 11, 19 + i, 20, tzinfo=GT))
    rango = {"desde": D - UN_DIA, "hasta": D + 5 * UN_DIA}
    por_dia = datos.ejecutar(dueno, "ventas_por_dia", **rango, producto_base_ids=[GALLO], categoria_ids=None)
    por_base = datos.ejecutar(dueno, "ventas_unidades_base", **rango, producto_base_ids=[GALLO])
    assert len(por_dia) == 7
    assert sum(f["importe"] for f in por_dia) == por_dia[0]["total_importe"] == por_base[0]["base_importe"]
    assert sum(f["unidades_base"] for f in por_dia) == por_dia[0]["total_unidades_base"] == por_base[0]["base_unidades"]
    assert por_dia[0]["total_importe"] == Q("500.00") + Q("61.05") + Q("149.99") + Q("19.01")

    ids = [CERVEZAS, CUBETAZOS]
    por_dia = datos.ejecutar(dueno, "ventas_por_dia", **rango, producto_base_ids=None, categoria_ids=ids)
    por_categoria = datos.ejecutar(dueno, "ventas_por_categoria", **rango, categoria_ids=ids, limite=None)
    for columna in ("cantidad", "unidades_base", "importe"):
        assert (sum(f[columna] for f in por_dia) == por_dia[0][f"total_{columna}"]
                == por_categoria[0][f"total_{columna}"])


# ------------------------------------------------------------------ cuadre entre consultas


def test_las_consultas_cuadran_entre_si(lector):
    """Las mismas cifras por caminos distintos: el PDF y el bot no pueden discrepar."""
    resumen = lector.una("resumen", desde=D, hasta=D)
    por_producto = lector.consulta("ventas_por_producto", desde=D, hasta=D, orden="mas", limite=None)
    perdidas = lector.consulta("perdidas", desde=D, hasta=D)
    categorias = [c["categoria_id"] for c in lector.consulta("categorias")]
    por_categoria = lector.consulta("ventas_por_categoria", desde=D, hasta=D, categoria_ids=categorias, limite=None)

    assert resumen["vendio"] == por_producto[0]["total_importe"] == por_categoria[0]["total_importe"]
    assert resumen["productos_vendidos"] == por_producto[0]["total_cantidad"] == por_categoria[0]["total_cantidad"]
    assert resumen["costo"] == sum(f["costo"] for f in por_producto)
    assert resumen["perdida"] == perdidas[0]["total_perdida"]
    assert resumen["perdida_mermas"] == perdidas[0]["total_mermas"]
    assert resumen["perdida_faltantes"] == perdidas[0]["total_faltantes"]
    assert resumen["ganancia"] == resumen["vendio"] - resumen["costo"] - resumen["perdida"]


# ------------------------------------------------------------------ ganancia por producto y por categoría (003 T28)


def test_ganancia_de_cada_producto_base(lector):
    filas = _por(lector.consulta("ventas_unidades_base", desde=D, hasta=D, producto_base_ids=[GALLO, MICHELADA]), "producto")
    assert {n: (f["costo"], f["ganancia"], f["lineas_sin_costo"]) for n, f in filas.items()} == {
        "Gallo": (Q("120.00"), Q("80.00"), 0),
        "Cubetazo gallo": (Q("144.00"), Q("156.00"), 0),
        "Michelada": (Q("0.00"), Q("0.00"), 0),  # sin ventas: cero, no nula
    }
    gallo, michelada = filas["Gallo"], filas["Michelada"]
    assert (gallo["base_costo"], gallo["base_ganancia"], gallo["base_lineas_sin_costo"]) == (Q("264.00"), Q("236.00"), 0)
    assert michelada["base_ganancia"] == Q("0.00")


def test_ganancia_por_categoria_y_en_total(lector):
    filas = lector.consulta("ventas_por_categoria", desde=D, hasta=D, categoria_ids=[CERVEZAS, CUBETAZOS], limite=1)
    assert (filas[0]["ganancia"], filas[0]["categoria_ganancia"], filas[0]["total_ganancia"]) == (
        Q("156.00"), Q("156.00"), Q("266.00"))
    assert (filas[0]["total_costo"], filas[0]["total_lineas_sin_costo"]) == (Q("309.00"), 0)


def test_la_ganancia_cuadra_con_el_resumen(lector):
    """Todo lo vendido menos su costo, menos las pérdidas, es la ganancia del negocio."""
    resumen = lector.una("resumen", desde=D, hasta=D)
    for orden in ("mas", "menos"):
        fila = lector.consulta("ventas_por_producto", desde=D, hasta=D, orden=orden, limite=1)[0]
        assert (fila["total_costo"], fila["total_ganancia"]) == (resumen["costo"], resumen["ganancia"] + resumen["perdida"])
