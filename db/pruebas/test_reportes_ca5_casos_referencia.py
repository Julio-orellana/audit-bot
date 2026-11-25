"""CA-5 · Los 9 casos de `spec.md` §6 dan exactamente los resultados esperados.

Todo se lee como `reportes_lector`, igual que lo harán el PDF y el bot.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

from reportes_base import DIA_D

D = dt.date.fromisoformat(DIA_D)
GT = dt.timezone(dt.timedelta(hours=-6))


def _ventas(lector):
    return lector.execute("SELECT * FROM reportes.ventas(%s, %s) ORDER BY movimiento_id", (D, D)).fetchall()


def _perdidas(lector):
    return lector.execute("SELECT * FROM reportes.perdidas(%s, %s) ORDER BY movimiento_id", (D, D)).fetchall()


def _para_revisar(lector):
    filas = lector.execute("SELECT * FROM reportes.para_revisar(%s, %s)", (D, D)).fetchall()
    return {f["tipo"]: f for f in filas}, filas


# ---------------------------------------------------------------- totales


def test_totales_del_dia_d(lector):
    """vendió Q575 · productos vendidos 17 · costo Q309 · pérdida Q120 · ganancia Q146."""
    filas = lector.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (D, D)).fetchall()
    assert len(filas) == 1
    dia = filas[0]
    assert dia["fecha"] == D
    assert dia["vendio"] == Decimal("575.00")
    assert dia["productos_vendidos"] == 17
    assert dia["costo"] == Decimal("309.00")
    assert dia["perdida_mermas"] == Decimal("48.00")
    assert dia["perdida_faltantes"] == Decimal("72.00")
    assert dia["perdida"] == Decimal("120.00")
    assert dia["ganancia"] == Decimal("146.00")
    assert dia["lineas_venta"] == 3


def test_unidades_base_de_gallo_son_22(lector):
    filas = lector.execute(
        """SELECT producto_base, sum(unidades_base) AS unidades
             FROM reportes.ventas(%s, %s) GROUP BY producto_base""",
        (D, D),
    ).fetchall()
    assert {f["producto_base"]: f["unidades"] for f in filas} == {"Gallo": 22, "Gallo lata": 5}


def test_existencias_al_cierre(lector):
    """Gallo 70 (100 − 10 − 4 − 6 + 2 − 12) · Cubetazo gallo alcanza para 11 · Gallo lata 19."""
    filas = {f["producto"]: f for f in lector.execute("SELECT * FROM reportes.existencias()").fetchall()}
    assert set(filas) == {"Gallo", "Gallo lata", "Cubetazo gallo", "Michelada"}

    assert filas["Gallo"]["existencias"] == 70
    assert filas["Gallo"]["alcanza_para"] is None
    assert filas["Gallo"]["es_derivado"] is False

    assert filas["Cubetazo gallo"]["existencias"] is None
    assert filas["Cubetazo gallo"]["alcanza_para"] == 11
    assert filas["Cubetazo gallo"]["es_derivado"] is True
    assert filas["Cubetazo gallo"]["producto_base_id"] == filas["Gallo"]["producto_id"]

    assert filas["Gallo lata"]["existencias"] == 19
    assert filas["Michelada"]["existencias"] == 0

    # Último conteo físico: el de las 23:30 (67) y el de las 23:35 (18).
    assert filas["Gallo"]["ultimo_conteo_fecha"] == D
    assert filas["Gallo"]["ultimo_conteo_cantidad"] == 67
    assert filas["Gallo"]["ultimo_conteo_ocurrido_en"] == dt.datetime(2026, 11, 18, 23, 30, tzinfo=GT)
    assert filas["Gallo lata"]["ultimo_conteo_cantidad"] == 18
    assert filas["Cubetazo gallo"]["ultimo_conteo_fecha"] is None
    assert filas["Michelada"]["ultimo_conteo_fecha"] is None


def test_para_revisar_tiene_cuatro_elementos(lector):
    por_tipo, filas = _para_revisar(lector)
    assert len(filas) == 4
    assert set(por_tipo) == {
        "faltante_sin_revisar",  # caso 5
        "venta_eliminada",  # caso 6
        "reloj_mal_puesto",  # caso 7
        "faltante_descartado",  # caso 9
    }
    assert all(f["dia"] == D for f in filas)


# ---------------------------------------------------------------- caso por caso


def test_caso_1_venta_de_10_gallo(lector):
    venta = next(v for v in _ventas(lector) if v["producto"] == "Gallo")
    assert venta["cantidad"] == 10
    assert venta["precio_unitario"] == Decimal("20.00")
    assert venta["importe"] == Decimal("200.00")
    assert venta["costo_unitario"] == Decimal("12.00")
    assert venta["costo"] == Decimal("120.00")
    assert venta["unidades_base"] == 10
    assert venta["producto_base"] == "Gallo"
    assert venta["categoria"] == "Cervezas"
    assert venta["fecha"] == D and venta["jornada"] == D
    # `mesero1` no tiene nombre ni apellido: sale su usuario.
    assert venta["registrado_por"] == "mesero1"
    assert venta["reloj_sospechoso"] is False


def test_caso_2_venta_de_2_cubetazos(lector):
    venta = next(v for v in _ventas(lector) if v["producto"] == "Cubetazo gallo")
    assert venta["cantidad"] == 2
    assert venta["importe"] == Decimal("300.00")
    assert venta["costo"] == Decimal("144.00")
    assert venta["unidades_base"] == 12
    assert venta["producto_base"] == "Gallo"
    assert venta["categoria"] == "Cubetazos"


def test_caso_3_merma_de_4_gallo(lector):
    merma = next(p for p in _perdidas(lector) if p["origen"] == "merma")
    assert merma["producto"] == "Gallo"
    assert merma["cantidad"] == 4
    assert merma["costo"] == Decimal("48.00")
    assert merma["motivo"] == "quebradas"
    assert merma["registrado_por"] == "Ana López"
    assert merma["discrepancia_id"] is None
    assert merma["fecha_conteo"] is None


def test_caso_4_faltante_confirmado_cuenta_una_sola_vez(lector):
    """R4: la pérdida sale solo del ajuste (+72), nunca también de la discrepancia."""
    faltantes = [p for p in _perdidas(lector) if p["origen"] == "faltante_confirmado"]
    assert len(faltantes) == 1
    faltante = faltantes[0]
    assert faltante["producto"] == "Gallo"
    assert faltante["cantidad"] == 6
    assert faltante["costo"] == Decimal("72.00")
    assert faltante["discrepancia_id"] == 2
    # D3: cuenta en la fecha del conteo y se expone cuándo se confirmó.
    assert faltante["fecha"] == D
    assert faltante["fecha_conteo"] == D
    assert faltante["confirmado_en"] == dt.datetime(2026, 11, 18, 21, 10, tzinfo=GT)
    assert faltante["registrado_por"] == "Carlos Pérez"
    assert sum(p["costo"] for p in _perdidas(lector)) == Decimal("120.00")


def test_caso_5_faltante_pendiente_no_es_perdida_y_va_a_para_revisar(lector):
    por_tipo, _ = _para_revisar(lector)
    pendiente = por_tipo["faltante_sin_revisar"]
    assert pendiente["producto"] == "Gallo"
    assert pendiente["cantidad"] == 3
    assert pendiente["monto"] == Decimal("36.00")  # 3 × costo promedio Q12
    assert pendiente["abierto"] is True
    assert pendiente["referencia"] == "discrepancia:3"
    assert pendiente["quien"] == "Carlos Pérez"
    assert pendiente["momento"] == dt.datetime(2026, 11, 18, 23, 30, tzinfo=GT)
    assert pendiente["detalle"] == {
        "fecha_conteo": DIA_D, "contado": 67, "diferencia": -3, "costo_unitario": "12.00",
    }
    # No está en la pérdida: sigue en 120 y no hay ningún ajuste de 3.
    assert all(p["cantidad"] != 3 for p in _perdidas(lector))


def test_caso_6_venta_eliminada(lector):
    """No está en ventas; aparece en para_revisar con quién, a qué hora y el motivo."""
    assert all(v["producto"] != "Michelada" for v in _ventas(lector))
    por_tipo, _ = _para_revisar(lector)
    borrada = por_tipo["venta_eliminada"]
    assert borrada["producto"] == "Michelada"
    assert borrada["cantidad"] == 3
    assert borrada["monto"] == Decimal("105.00")
    assert borrada["quien"] == "Ana López"
    assert borrada["motivo"] == "Se registró dos veces."
    # 23:48 en Guatemala. En UTC ya es el día 19: el día sale de la zona, no del servidor.
    assert borrada["momento"] == dt.datetime(2026, 11, 18, 23, 48, tzinfo=GT)
    assert borrada["dia"] == D
    assert borrada["abierto"] is False
    assert borrada["referencia"] == "correccion:1"
    assert borrada["detalle"] == {
        "registro": "venta",
        "antes": {
            "tipo": "venta",
            "fecha": DIA_D,
            "cantidad": 3,
            "precio_venta_unitario": "35.00",
            "costo_unitario_snapshot": "0.00",
            "producto_nombre": "Michelada",
            "registrado_por_username": "mesero1",
        },
    }


def test_caso_7_gallo_lata_no_suma_a_gallo_y_tiene_el_reloj_mal(lector):
    venta = next(v for v in _ventas(lector) if v["producto"] == "Gallo lata")
    assert venta["importe"] == Decimal("75.00")
    assert venta["costo"] == Decimal("45.00")
    assert venta["producto_base"] == "Gallo lata"
    assert venta["producto_base_id"] == venta["producto_id"]
    assert venta["reloj_sospechoso"] is True

    por_tipo, _ = _para_revisar(lector)
    reloj = por_tipo["reloj_mal_puesto"]
    assert reloj["producto"] == "Gallo lata"
    assert reloj["cantidad"] == 5
    assert reloj["monto"] is None
    assert reloj["quien"] == "mesero1"
    assert reloj["referencia"] == "movimiento:6"
    assert reloj["detalle"]["registro"] == "venta"
    # `momento` es la hora del servidor (21:30), no la del equipo (23:45).
    assert reloj["momento"] == dt.datetime(2026, 11, 18, 21, 30, tzinfo=GT)


def test_caso_8_sobrante_confirmado_no_cambia_perdida_ni_ganancia(lector):
    """El ajuste de −2 no es pérdida ni ganancia; solo sube las existencias."""
    assert all(p["cantidad"] > 0 for p in _perdidas(lector))
    assert len(_perdidas(lector)) == 2
    # Sin el sobrante, Gallo tendría 68; con él, 70.
    gallo = lector.execute("SELECT existencias FROM reportes.existencias() WHERE producto = 'Gallo'").fetchone()
    assert gallo["existencias"] == 70
    por_tipo, _ = _para_revisar(lector)
    assert "sobrante_sin_revisar" not in por_tipo


def test_caso_9_faltante_descartado(lector):
    por_tipo, _ = _para_revisar(lector)
    descartado = por_tipo["faltante_descartado"]
    assert descartado["producto"] == "Gallo lata"
    assert descartado["cantidad"] == 1
    assert descartado["monto"] == Decimal("9.00")
    assert descartado["quien"] == "Ana López"
    assert descartado["motivo"] == "Se contó mal: sí estaban las 19."
    assert descartado["abierto"] is False
    assert descartado["momento"] == dt.datetime(2026, 11, 18, 23, 50, tzinfo=GT)
    # No suma a la pérdida y no mueve las existencias.
    assert all(p["producto"] != "Gallo lata" for p in _perdidas(lector))


# ---------------------------------------------------------------- alrededor del día D


def test_el_dia_anterior_y_el_siguiente_no_tienen_movimientos(lector):
    ayer, manana = D - dt.timedelta(days=1), D + dt.timedelta(days=1)
    assert lector.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (ayer, ayer)).fetchall() == []
    assert lector.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (manana, manana)).fetchall() == []
    assert lector.execute("SELECT * FROM reportes.ventas(%s, %s)", (manana, manana)).fetchall() == []


def test_lo_abierto_sigue_saliendo_otro_dia_y_lo_cerrado_no(lector):
    """El faltante sin revisar aparece en el reporte de cualquier día hasta que alguien lo revise."""
    otro = D + dt.timedelta(days=5)
    filas = lector.execute("SELECT * FROM reportes.para_revisar(%s, %s)", (otro, otro)).fetchall()
    assert [f["tipo"] for f in filas] == ["faltante_sin_revisar"]
    sin_abiertos = lector.execute("SELECT * FROM reportes.para_revisar(%s, %s, false)", (otro, otro)).fetchall()
    assert sin_abiertos == []


def test_corte_de_datos(lector):
    corte = lector.execute("SELECT * FROM reportes.corte_datos()").fetchone()
    # Lo último que llegó al servidor fue la corrección de las 23:48.
    assert corte["ultimo_en_servidor"] == dt.datetime(2026, 11, 18, 23, 48, tzinfo=GT)
    # La venta con el reloj adelantado (23:45) no cuenta: lo último fiable es el conteo de las 23:35.
    assert corte["ultimo_ocurrido_en"] == dt.datetime(2026, 11, 18, 23, 35, tzinfo=GT)


def test_info_y_catalogo(lector):
    info = lector.execute("SELECT * FROM reportes.info()").fetchall()
    assert info == [{"version": "1.0.0", "zona": "America/Guatemala", "hora_corte_jornada": 0}]

    productos = {p["nombre"]: p for p in lector.execute("SELECT * FROM reportes.productos()").fetchall()}
    assert len(productos) == 4
    cubetazo = productos["Cubetazo gallo"]
    assert cubetazo["es_derivado"] is True
    assert cubetazo["producto_base"] == "Gallo"
    assert cubetazo["factor"] == 6
    assert cubetazo["precio_venta_actual"] == Decimal("150.00")
    assert cubetazo["nombre_busqueda"] == "cubetazo gallo"
    gallo = productos["Gallo"]
    assert gallo["es_derivado"] is False
    assert gallo["producto_base_id"] == gallo["producto_id"]
    assert gallo["producto_base"] == "Gallo"
    assert gallo["factor"] == 1
    assert gallo["categoria"] == "Cervezas"
