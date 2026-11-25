"""Paridad con las fórmulas de Audit App sobre datos al azar (ensayo local de CA-3 y CA-4).

Se siembran productos, compras y salidas con una semilla fija y se compara lo
que dan las funciones de `reportes` con las fórmulas de Audit App transcritas
en `reportes_referencia.py`:

* existencias de TODOS los productos = `stock_teorico()`;
* totales de un día, una semana y un mes = `resumen_general()` con todos los
  productos, al centavo;
* costo con que se valora un faltante sin revisar = `costo_promedio()`.

La comparación oficial contra el código real de Audit App y los datos reales
es `db/verificacion/comparar_con_audit_app.py` (CA-3 y CA-4).
"""

from __future__ import annotations

import datetime as dt
import random
from decimal import Decimal

import pytest

import reportes_ayudas as ay
import reportes_referencia as ref

INICIO = dt.date(2026, 3, 1)
DIAS = 75


def _sembrar(dueno, semilla: int):
    azar = random.Random(semilla)
    categorias = [ay.categoria(dueno, f"zz cat {i}") for i in range(3)]
    bases, derivados = [], []
    for i in range(10):
        bases.append(ay.producto(dueno, f"zz base {i}", azar.choice(categorias),
                                 precio=Decimal(azar.randint(500, 9000)) / 100,
                                 activo=azar.random() > 0.15))
    for i in range(12):
        derivados.append(ay.producto(dueno, f"zz derivado {i}", azar.choice(categorias),
                                     base=azar.choice(bases[:7]),
                                     factor=azar.choice([1, 2, 3, 6, 8, 12, 24]),
                                     activo=azar.random() > 0.15))
    for producto in bases:
        if azar.random() < 0.15:
            continue  # productos sin ninguna compra (como los platos de cocina): existencias negativas
        for _ in range(azar.randint(1, 6)):
            ay.compra(dueno, producto, INICIO + dt.timedelta(days=azar.randint(0, DIAS - 1)),
                      azar.choice([0, 1, 2, 3, 12, 24, 48, 100]),
                      Decimal(azar.randint(1, 3000)) / 100)
    for _ in range(900):
        producto = azar.choice(bases + derivados)
        fecha = INICIO + dt.timedelta(days=azar.randint(0, DIAS - 1))
        tipo = azar.choices(["venta", "merma", "ajuste"], weights=[80, 10, 10])[0]
        costo = Decimal(azar.randint(0, 9000)) / 100
        if tipo == "venta":
            precio = None if azar.random() < 0.03 else Decimal(azar.randint(0, 25000)) / 100
            ay.salida(dueno, producto, fecha, "venta", azar.randint(1, 15), precio=precio, costo=costo)
        elif tipo == "merma":
            ay.salida(dueno, producto, fecha, "merma", azar.randint(1, 6), costo=costo, motivo="prueba")
        else:
            ay.salida(dueno, producto, fecha, "ajuste", azar.choice([-9, -3, -1, 1, 2, 5, 11]),
                      costo=costo, motivo="prueba")
    return azar, bases, derivados


def _leer_todo(dueno):
    """Las filas crudas, como las lee `MotorStockCosto` y `resumen_general`."""
    productos = [(f["id"], f["producto_base_id"], f["factor_equivalencia"]) for f in dueno.execute(
        "SELECT id, producto_base_id, factor_equivalencia FROM public.inventario_producto").fetchall()]
    compras = [(f["producto_id"], f["fecha"], f["cantidad"], f["costo_unitario"]) for f in dueno.execute(
        "SELECT producto_id, fecha, cantidad, costo_unitario FROM public.inventario_lotecompra").fetchall()]
    movimientos = [
        (f["producto_id"], f["fecha"], f["tipo"], f["cantidad"], f["precio_venta_unitario"], f["costo_unitario_snapshot"])
        for f in dueno.execute(
            """SELECT producto_id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot
                 FROM public.inventario_movimientosalida""").fetchall()]
    return productos, compras, movimientos


@pytest.mark.parametrize("semilla", [1, 2, 3, 20261125])
def test_existencias_igual_a_stock_teorico_en_todos_los_productos(dueno, semilla):
    _sembrar(dueno, semilla)
    productos, compras, movimientos = _leer_todo(dueno)
    motor = ref.Motor(productos, compras, [(m[0], m[1], m[3]) for m in movimientos])

    filas = dueno.execute(
        "SELECT producto_id, es_derivado, existencias, alcanza_para FROM reportes.existencias()"
    ).fetchall()
    assert len(filas) == len(productos) >= 26  # los 22 sembrados más los 4 de referencia

    negativos = 0
    for f in filas:
        esperado = motor.stock_teorico(f["producto_id"])
        obtenido = f["alcanza_para"] if f["es_derivado"] else f["existencias"]
        assert obtenido == esperado, f["producto_id"]
        # Un base nunca trae `alcanza_para`; un derivado nunca trae `existencias`.
        assert (f["existencias"] is None) == f["es_derivado"]
        assert f["alcanza_para"] is None or f["es_derivado"]
        negativos += esperado < 0
    assert negativos >= 3  # el caso que distingue floor() de la división entera de Postgres


@pytest.mark.parametrize("semilla", [1, 2, 3, 20261125])
def test_totales_iguales_a_resumen_general_en_un_dia_una_semana_y_un_mes(dueno, semilla):
    azar, _, _ = _sembrar(dueno, semilla)
    _, _, movimientos = _leer_todo(dueno)

    dia = INICIO + dt.timedelta(days=azar.randint(0, DIAS - 1))
    lunes = INICIO + dt.timedelta(days=(7 - INICIO.weekday()) % 7 + 7 * azar.randint(0, 8))
    rangos = {
        "un día": (dia, dia),
        "una semana": (lunes, lunes + dt.timedelta(days=6)),
        "un mes": (dt.date(2026, 4, 1), dt.date(2026, 4, 30)),
        "todo": (INICIO, INICIO + dt.timedelta(days=DIAS)),
    }
    for nombre, (desde, hasta) in rangos.items():
        esperado = ref.totales(movimientos, desde, hasta)
        obtenido = dueno.execute(
            """SELECT COALESCE(sum(productos_vendidos), 0)::bigint AS unidades_vendidas,
                      COALESCE(sum(vendio), 0)::numeric(14,2)            AS ingreso,
                      COALESCE(sum(costo), 0)::numeric(14,2)             AS costo_de_lo_vendido,
                      COALESCE(sum(perdida_mermas), 0)::numeric(14,2)    AS perdida_por_merma,
                      COALESCE(sum(perdida_faltantes), 0)::numeric(14,2) AS perdida_por_ajuste,
                      COALESCE(sum(ganancia), 0)::numeric(14,2)          AS ganancia_neta
                 FROM reportes.resumen_diario(%s, %s)""",
            (desde, hasta),
        ).fetchone()
        assert obtenido == esperado, nombre
    assert ref.totales(movimientos, *rangos["todo"])["ingreso"] > 1000  # la prueba no está vacía


@pytest.mark.parametrize("semilla", [1, 2, 3, 20261125])
def test_el_costo_de_lo_pendiente_es_costo_promedio_a_la_fecha_del_conteo(dueno, semilla):
    azar, bases, derivados = _sembrar(dueno, semilla)
    casos = {}
    for producto in bases + derivados[:4]:  # contar un derivado no se puede en Audit App; aquí igual cuadra
        fecha = INICIO + dt.timedelta(days=azar.randint(0, DIAS - 1))
        faltan = azar.randint(1, 9)
        conteo = ay.conteo(dueno, producto, fecha, 0)
        did = ay.discrepancia(dueno, conteo, producto, contado=0, teorico=faltan)
        casos[f"discrepancia:{did}"] = (producto, fecha, faltan)

    productos, compras, _ = _leer_todo(dueno)
    motor = ref.Motor(productos, compras, [])
    filas = dueno.execute(
        """SELECT referencia, cantidad, monto, detalle FROM reportes.para_revisar(%s, %s)
            WHERE tipo = 'faltante_sin_revisar' AND producto LIKE 'zz%%'""",
        (INICIO, INICIO + dt.timedelta(days=DIAS)),
    ).fetchall()
    assert {f["referencia"] for f in filas} == set(casos)
    for f in filas:
        producto, fecha, faltan = casos[f["referencia"]]
        costo = motor.costo_promedio(producto, fecha)
        assert Decimal(f["detalle"]["costo_unitario"]) == costo, f["referencia"]
        assert f["cantidad"] == faltan
        assert f["monto"] == faltan * costo, f["referencia"]
