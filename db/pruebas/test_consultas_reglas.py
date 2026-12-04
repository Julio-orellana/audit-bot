"""001-T9 · Reglas de `db/consultas/` que los casos de referencia no alcanzan a probar.

Cada prueba agrega sus datos dentro de su transacción, que se deshace al
terminar. Se ejecuta como el dueño de las tablas (el lector no ve lo que
no está confirmado), con el mismo `reporte.datos.ejecutar` que usa el reporte.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

import reportes_ayudas as ayuda
from reporte.datos import ejecutar
from reportes_base import DIA_D

D = dt.date.fromisoformat(DIA_D)
UN_DIA = dt.timedelta(days=1)
Q = Decimal
GALLO, GALLO_LATA, CUBETAZO, MICHELADA = 1, 2, 3, 4
CERVEZAS, CUBETAZOS, PREPARADAS = 1, 2, 3


def _existencias(con, **valores):
    valores = {"producto_ids": None, "categoria_ids": None, "orden": None, "limite": None} | valores
    return ejecutar(con, "existencias", **valores)


# ------------------------------------------------------------------ porcentajes


def test_porcentaje_redondea_la_mitad_hacia_afuera_tambien_en_negativo(dueno):
    otro = D + 7 * UN_DIA
    # Ganancia Q127.75 contra Q146: −18.25 / 146 = −12.5 % → −13 (mitad al par daría −12).
    ayuda.salida(dueno, MICHELADA, otro, "venta", 1, precio="127.75", costo="0.00")
    fila = ejecutar(dueno, "resumen_comparado", desde=otro, hasta=otro, desde_ant=D, hasta_ant=D)[0]
    assert (fila["ganancia"], fila["ganancia_ant"], fila["ganancia_dif"], fila["ganancia_pct"]) == (
        Q("127.75"), Q("146.00"), Q("-18.25"), -13)
    assert fila["vendio_pct"] == -78  # −447.25 / 575 = −77.78 %
    assert (fila["productos_vendidos_dif"], fila["productos_vendidos_pct"]) == (-16, -94)  # −16 / 17
    assert (fila["perdida_dif"], fila["perdida_pct"]) == (Q("-120.00"), -100)


def test_porcentaje_redondea_la_mitad_hacia_afuera_en_positivo(dueno):
    antes = D - 7 * UN_DIA
    # Vendió Q575 contra Q200: +375 / 200 = +187.5 % → +188.
    ayuda.salida(dueno, GALLO, antes, "venta", 10, precio="20.00", costo="12.00")
    fila = ejecutar(dueno, "resumen_comparado", desde=D, hasta=D, desde_ant=antes, hasta_ant=antes)[0]
    assert (fila["vendio_ant"], fila["vendio_dif"], fila["vendio_pct"]) == (Q("200.00"), Q("375.00"), 188)
    assert (fila["productos_vendidos_ant"], fila["productos_vendidos_pct"]) == (10, 70)
    assert fila["perdida_pct"] is None  # el anterior no perdió nada


def test_porcentaje_con_ganancia_anterior_negativa_usa_su_valor_absoluto(dueno):
    antes = D - 7 * UN_DIA
    # Ganancia anterior −Q50 (solo una merma); la de D es Q146: +196 / 50 = +392 %.
    ayuda.salida(dueno, GALLO, antes, "merma", 1, costo="50.00")
    fila = ejecutar(dueno, "resumen_comparado", desde=D, hasta=D, desde_ant=antes, hasta_ant=antes)[0]
    assert (fila["ganancia_ant"], fila["ganancia_dif"], fila["ganancia_pct"]) == (Q("-50.00"), Q("196.00"), 392)


# ------------------------------------------------------------------ productos inactivos y derivados


def test_lo_mas_vendido_incluye_inactivos_con_ventas_y_lo_menos_vendido_no(dueno):
    viejo = ayuda.producto(dueno, "Cerveza vieja", CERVEZAS, activo=False)
    ayuda.salida(dueno, viejo, D, "venta", 1, precio="1.00", costo="0.50")
    mas = ejecutar(dueno, "ventas_por_producto", desde=D, hasta=D, orden="mas", limite=None)
    menos = ejecutar(dueno, "ventas_por_producto", desde=D, hasta=D, orden="menos", limite=None)
    assert "Cerveza vieja" in [f["producto"] for f in mas]
    assert mas[-1]["activo"] is False and mas[-1]["total_importe"] == Q("576.00")
    assert "Cerveza vieja" not in [f["producto"] for f in menos]


def test_empates_en_lo_mas_vendido_se_ordenan_por_cantidad_y_nombre(dueno):
    a = ayuda.producto(dueno, "B empate", CERVEZAS)
    b = ayuda.producto(dueno, "A empate", CERVEZAS)
    c = ayuda.producto(dueno, "C mas unidades", CERVEZAS)
    ayuda.salida(dueno, a, D, "venta", 1, precio="75.00")
    ayuda.salida(dueno, b, D, "venta", 1, precio="75.00")
    ayuda.salida(dueno, c, D, "venta", 3, precio="25.00")
    filas = ejecutar(dueno, "ventas_por_producto", desde=D, hasta=D, orden="mas", limite=None)
    empatados = [f["producto"] for f in filas if f["importe"] == Q("75.00")]
    # Gallo lata (caso 7) también vendió Q75, con 5 unidades.
    assert empatados == ["Gallo lata", "C mas unidades", "A empate", "B empate"]


def test_presentaciones_inactivas_salen_solo_si_vendieron(dueno):
    sin_ventas = ayuda.producto(dueno, "Six gallo viejo", CUBETAZOS, base=GALLO, factor=6, activo=False)
    con_ventas = ayuda.producto(dueno, "Doce gallo viejo", CUBETAZOS, base=GALLO, factor=12, activo=False)
    activa = ayuda.producto(dueno, "Media gallo", CUBETAZOS, base=GALLO, factor=3)
    ayuda.salida(dueno, con_ventas, D, "venta", 1, precio="200.00", costo="144.00")
    filas = ejecutar(dueno, "ventas_unidades_base", desde=D, hasta=D, producto_base_ids=[GALLO])
    nombres = [f["producto"] for f in filas]
    assert nombres == ["Gallo", "Cubetazo gallo", "Doce gallo viejo", "Media gallo"]
    assert sin_ventas not in [f["producto_id"] for f in filas] and activa in [f["producto_id"] for f in filas]
    assert {(f["base_unidades"], f["base_importe"]) for f in filas} == {(10 + 12 + 12, Q("700.00"))}


# ------------------------------------------------------------------ existencias


def test_lo_que_se_esta_acabando_deja_fuera_derivados_inactivos_y_lo_que_no_lleva_inventario(dueno):
    plato = ayuda.producto(dueno, "Taco de puyazo", PREPARADAS)  # cocina: se vende, nunca se compra
    ayuda.salida(dueno, plato, D, "venta", 8, precio="25.00")
    viejo = ayuda.producto(dueno, "Cerveza vieja", CERVEZAS, activo=False)
    ayuda.compra(dueno, viejo, D, 5, "10.00")
    agotado = ayuda.producto(dueno, "Rubia", CERVEZAS)
    ayuda.compra(dueno, agotado, D, 4, "10.00")
    ayuda.salida(dueno, agotado, D, "venta", 3, precio="20.00", costo="10.00")
    ayuda.salida(dueno, agotado, D, "merma", 1, costo="10.00")

    todo = {f["producto"]: f for f in _existencias(dueno)}
    assert (todo["Taco de puyazo"]["existencias"], todo["Taco de puyazo"]["con_inventario"]) == (-8, False)
    assert (todo["Rubia"]["existencias"], todo["Rubia"]["con_inventario"]) == (0, True)
    assert todo["Cerveza vieja"]["con_inventario"] is True

    filas = _existencias(dueno, orden="menos")
    assert [(f["producto"], f["existencias"]) for f in filas] == [("Rubia", 0), ("Gallo lata", 19), ("Gallo", 70)]
    assert {(f["total_existencias"], f["total_filas"]) for f in filas} == {(89, 3)}


def test_con_inventario_de_un_derivado_es_el_de_su_base(dueno):
    sin_compras = ayuda.producto(dueno, "Base sin compras", CERVEZAS)
    derivado = ayuda.producto(dueno, "Paquete sin compras", CUBETAZOS, base=sin_compras, factor=6)
    filas = {f["producto_id"]: f for f in _existencias(dueno, producto_ids=[CUBETAZO, derivado])}
    assert filas[CUBETAZO]["con_inventario"] is True
    assert filas[derivado]["con_inventario"] is False


def test_con_inventario_cuenta_las_ventas_y_perdidas_de_los_derivados(dueno):
    base = ayuda.producto(dueno, "Base comprada", CERVEZAS)
    derivado = ayuda.producto(dueno, "Paquete comprado", CUBETAZOS, base=base, factor=6)
    ayuda.compra(dueno, base, D, 12, "10.00")
    ayuda.salida(dueno, derivado, D, "venta", 1, precio="100.00", costo="60.00")
    ayuda.salida(dueno, derivado, D, "merma", 1, costo="60.00")
    fila = _existencias(dueno, producto_ids=[base])[0]
    assert (fila["existencias"], fila["con_inventario"]) == (0, True)


def test_un_producto_sin_compras_con_un_sobrante_confirmado_no_lleva_inventario(dueno):
    """Auditoría A1, A05: antes era un fallo esperado, porque `con_inventario` se deducía de las existencias."""
    plato = ayuda.producto(dueno, "Plato contado", PREPARADAS)
    ayuda.salida(dueno, plato, D, "ajuste", -2, costo="0.00")  # el conteo encontró 2 de más
    assert _existencias(dueno, producto_ids=[plato])[0]["con_inventario"] is False


# ------------------------------------------------------------------ para_revisar


def test_para_revisar_ordena_por_prioridad_monto_y_momento(dueno):
    venta = {"tipo": "venta", "cantidad": 10, "precio_venta_unitario": "20.00", "producto_nombre": "Gallo"}
    grande = ayuda.correccion(dueno, "MovimientoSalida", 900, "eliminacion", venta, None, "error",
                              f"{DIA_D} 08:00:00-06", 1)
    editada = ayuda.correccion(dueno, "MovimientoSalida", 901, "edicion", venta, {**venta, "cantidad": 6},
                               "me equivoqué", f"{DIA_D} 09:00:00-06", 1)
    filas = ejecutar(dueno, "para_revisar", desde=D, hasta=D)
    assert [(f["orden"], f["prioridad"], f["referencia"]) for f in filas][:3] == [
        (1, 1, f"correccion:{grande}"),  # Q200
        (2, 1, "correccion:1"),  # Q105 (caso 6)
        (3, 1, f"correccion:{editada}"),  # sin monto: al final de su prioridad
    ]
    assert [f["prioridad"] for f in filas] == [1, 1, 1, 2, 3, 5]
    assert {f["total_filas"] for f in filas} == {6}


def test_con_monto_igual_va_primero_lo_mas_reciente(dueno):
    venta = {"tipo": "venta", "cantidad": 3, "precio_venta_unitario": "35.00", "producto_nombre": "Michelada"}
    temprano = ayuda.correccion(dueno, "MovimientoSalida", 902, "eliminacion", venta, None, "x", f"{DIA_D} 08:00:00-06", 1)
    filas = ejecutar(dueno, "para_revisar", desde=D, hasta=D)
    assert [f["referencia"] for f in filas[:2]] == ["correccion:1", f"correccion:{temprano}"]


# ------------------------------------------------------------------ buscar_productos y categorias


def test_buscar_productos_devuelve_hasta_10_y_los_activos_primero(dueno):
    for n in range(12):
        ayuda.producto(dueno, f"Ron {n:02d}", PREPARADAS, activo=n != 0)
    filas = ejecutar(dueno, "buscar_productos", texto="ron")
    assert len(filas) == 10
    assert [f["nombre"] for f in filas[:2]] == ["Ron 01", "Ron 02"]
    assert all(f["activo"] for f in filas) and all(f["coincidencia"] == "prefijo" for f in filas)


def test_buscar_productos_una_exacta_inactiva_va_antes_que_un_prefijo_activo(dueno):
    ayuda.producto(dueno, "Ron", PREPARADAS, activo=False)
    ayuda.producto(dueno, "Ron añejo", PREPARADAS)
    filas = ejecutar(dueno, "buscar_productos", texto="RÓN")
    assert [(f["nombre"], f["coincidencia"], f["activo"]) for f in filas] == [
        ("Ron", "exacta", False), ("Ron añejo", "prefijo", True)]


def test_buscar_productos_no_trata_los_comodines_como_comodines(dueno):
    ayuda.producto(dueno, "Cien_por_ciento", PREPARADAS)
    # Con LIKE, «_» y «%» coincidirían con todo; con strpos solo con sí mismos.
    assert [f["nombre"] for f in ejecutar(dueno, "buscar_productos", texto="_")] == ["Cien_por_ciento"]
    assert ejecutar(dueno, "buscar_productos", texto="%") == []


def test_categorias_cuenta_activos_y_omite_las_vacias(dueno):
    vacia = ayuda.categoria(dueno, "Sin productos")
    dormida = ayuda.categoria(dueno, "Licores Añejos")
    ayuda.producto(dueno, "Ron viejo", dormida, activo=False)
    filas = {f["categoria_id"]: f for f in ejecutar(dueno, "categorias")}
    assert vacia not in filas
    assert (filas[dormida]["categoria_busqueda"], filas[dormida]["productos"], filas[dormida]["productos_activos"]) == (
        "licores anejos", 1, 0)


# ------------------------------------------------------------------ ganancia


def test_una_venta_sin_costo_no_entra_en_la_ganancia(dueno):
    """Hoy Audit App siempre guarda el costo; si la columna llega a admitir nulos, la ganancia no se infla."""
    def por_producto(filas):
        return {f["producto"]: f for f in filas}

    dueno.execute("ALTER TABLE public.inventario_movimientosalida ALTER COLUMN costo_unitario_snapshot DROP NOT NULL")
    ayuda.salida(dueno, GALLO, D, "venta", 2, precio="20.00", costo=None)
    ayuda.salida(dueno, MICHELADA, D, "venta", 1, precio="30.00", costo=None)

    bases = por_producto(ejecutar(dueno, "ventas_unidades_base", desde=D, hasta=D, producto_base_ids=[GALLO, MICHELADA]))
    gallo, michelada = bases["Gallo"], bases["Michelada"]
    assert (gallo["importe"], gallo["costo"], gallo["ganancia"], gallo["lineas_sin_costo"]) == (
        Q("240.00"), Q("120.00"), Q("80.00"), 1)
    assert (gallo["base_ganancia"], gallo["base_lineas_sin_costo"]) == (Q("236.00"), 1)
    # Ninguna de sus ventas tiene costo: no se sabe la ganancia, y no es Q0.
    assert (michelada["ganancia"], michelada["base_ganancia"], michelada["lineas_sin_costo"]) == (None, None, 1)

    for orden in ("mas", "menos"):
        productos = por_producto(ejecutar(dueno, "ventas_por_producto", desde=D, hasta=D, orden=orden, limite=None))
        assert (productos["Michelada"]["ganancia"], productos["Gallo"]["ganancia"]) == (None, Q("80.00"))
        assert (productos["Gallo"]["total_ganancia"], productos["Gallo"]["total_lineas_sin_costo"]) == (Q("266.00"), 2)

    filas = por_producto(ejecutar(dueno, "ventas_por_categoria", desde=D, hasta=D, categoria_ids=[CERVEZAS, PREPARADAS],
                                limite=None))
    assert (filas["Michelada"]["categoria_ganancia"], filas["Michelada"]["categoria_lineas_sin_costo"]) == (None, 1)
    assert (filas["Gallo"]["categoria_ganancia"], filas["Gallo"]["total_ganancia"], filas["Gallo"]["total_lineas_sin_costo"]) == (
        Q("110.00"), Q("110.00"), 2)
