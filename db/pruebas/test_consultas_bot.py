"""A2-10 · Los recortes de `db/consultas/bot/` (CONTRATO.md §3.19).

Un mes con 10 000 movimientos inventados, dentro de una transacción que se
deshace. Cada prueba compara lo que recibe el bot con la consulta compartida
completa, que es la del PDF: las mismas filas, recortadas, y los mismos totales.

Las filas transferidas antes y después salen con `pytest -s`.
"""

from __future__ import annotations

import datetime as dt

import pytest
from psycopg.rows import dict_row

import reportes_ayudas as ayuda
from reporte.consultas import CARPETA, cargar, traducir
from reporte.datos import ejecutar

DESDE, HASTA = dt.date(2026, 10, 1), dt.date(2026, 10, 31)
# El límite de cada herramienta del bot (CONTRATO §4.4).
PERDIDAS, FILAS = 10, 20
RECORTES = ["para_revisar", "perdidas", "ventas_por_categoria", "ventas_unidades_base"]


def del_bot(con, nombre: str, **valores) -> list[dict]:
    """Lo mismo que arma `recortar()` en `bot/src/consultas.ts`."""
    recorte = (CARPETA / "bot" / f"{nombre}.sql").read_text(encoding="utf-8")
    sql, parametros = traducir(f"WITH consulta AS (\n{cargar(nombre).texto}\n)\n{recorte}")
    assert parametros == valores.keys()
    with con.cursor(row_factory=dict_row) as cursor:
        return cursor.execute(sql, valores).fetchall()


@pytest.fixture
def mes(dueno):
    """200 productos en 4 categorías (5 bases con 12 presentaciones cada uno), 9000 ventas y 1000 mermas."""
    categorias = [ayuda.categoria(dueno, f"Categoría {n}") for n in range(4)]
    bases = [ayuda.producto(dueno, f"Base {n:03d}", categorias[n % 3]) for n in range(140)]
    presentaciones = [
        ayuda.producto(dueno, f"Paquete {n:03d}", categorias[0], base=bases[n % 5], factor=2 + n // 5) for n in range(60)
    ]
    # La cuarta categoría vende poco: ninguno de sus productos entra en los primeros 20.
    barato = ayuda.producto(dueno, "Barato", categorias[3])
    ayuda.salida(dueno, barato, HASTA, "venta", 1, precio="0.25")
    productos = bases + presentaciones
    dueno.execute(
        """INSERT INTO public.inventario_movimientosalida
             (id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot, motivo,
              creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
           SELECT 1000000 + n, %(desde)s::date + n %% 31, CASE WHEN n %% 10 = 0 THEN 'merma' ELSE 'venta' END,
                  1 + n %% 3, CASE WHEN n %% 10 = 0 THEN NULL ELSE 5 + n %% 37 END, 1 + n %% 23, 'inventado',
                  (%(desde)s::date + n %% 31) + time '12:00', NULL,
                  (%(productos)s::bigint[])[1 + (n * 7 + n / 10) %% %(cuantos)s], gen_random_uuid(),
                  (%(desde)s::date + n %% 31) + time '12:00', false
             FROM generate_series(1, 9999) AS n""",
        {"desde": DESDE, "productos": productos, "cuantos": len(productos)},
    )
    venta = {"tipo": "venta", "cantidad": 1, "precio_venta_unitario": "20.00", "producto_nombre": "Base 000"}
    for n in range(300):
        dia = HASTA - dt.timedelta(days=n % 7)
        ayuda.correccion(dueno, "MovimientoSalida", 5000 + n, "eliminacion", venta | {"cantidad": 1 + n}, None, "inventado",
                         f"{dia} 10:00:00-06")
    assert dueno.execute(
        "SELECT count(*) AS n FROM public.inventario_movimientosalida WHERE fecha BETWEEN %s AND %s", (DESDE, HASTA)
    ).fetchone()["n"] == 10_000
    return {"con": dueno, "categorias": categorias, "bases": bases, "presentaciones": presentaciones}


def medir(nombre: str, antes: list, despues: list) -> None:
    print(f"\nA2-10 · {nombre}: {len(antes)} → {len(despues)} filas")


def test_hay_un_recorte_por_cada_consulta_del_contrato():
    assert sorted(ruta.stem for ruta in (CARPETA / "bot").glob("*.sql")) == RECORTES


def test_perdidas(mes):
    todo = ejecutar(mes["con"], "perdidas", desde=DESDE, hasta=HASTA)
    filas = del_bot(mes["con"], "perdidas", desde=DESDE, hasta=HASTA, filas=PERDIDAS)
    medir("perdidas", todo, filas)
    assert len(todo) > 900 and filas == todo[:PERDIDAS]
    assert filas[0]["total_filas"] == len(todo)
    assert filas[0]["total_perdida"] == sum(f["costo"] for f in todo)


def test_para_revisar(mes):
    semana = HASTA - dt.timedelta(days=6)
    todo = ejecutar(mes["con"], "para_revisar", desde=semana, hasta=HASTA)
    filas = del_bot(mes["con"], "para_revisar", desde=semana, hasta=HASTA, filas=FILAS)
    medir("para_revisar", todo, filas)
    assert len(todo) >= 300 and filas == todo[:FILAS]
    assert filas[0]["total_filas"] == len(todo)


@pytest.mark.parametrize("cuantos", [1, 5, FILAS])
def test_ventas_por_categoria(mes, cuantos):
    valores = {"desde": DESDE, "hasta": HASTA, "categoria_ids": mes["categorias"], "limite": None}
    todo = ejecutar(mes["con"], "ventas_por_categoria", **valores)
    filas = del_bot(mes["con"], "ventas_por_categoria", **valores, filas=cuantos)
    medir(f"ventas_por_categoria (límite {cuantos})", todo, filas)
    assert {f.pop("con_perdidas") for f in filas} == {True}
    assert filas[:cuantos] == todo[:cuantos]
    # Después del límite, solo la primera de cada categoría que faltaba: los categoria_* no se pierden.
    primeras = list({f["categoria_id"]: f for f in reversed(todo)}.values())
    assert len(todo) == 201 and len(primeras) == 4
    assert filas[cuantos:] == [f for f in todo[cuantos:] if f in primeras]


def test_ventas_unidades_base(mes):
    con, bases = mes["con"], mes["bases"][:5]
    # La última presentación del último base queda fuera de las primeras 20; se pidió, así que llega.
    pedida = mes["presentaciones"][-1]
    valores = {"desde": DESDE, "hasta": HASTA, "producto_base_ids": bases}
    todo = ejecutar(con, "ventas_unidades_base", **valores)
    filas = del_bot(con, "ventas_unidades_base", **valores, producto_ids=[*bases, pedida], filas=FILAS)
    medir("ventas_unidades_base", todo, filas)
    assert len(todo) == 65
    assert {f.pop("total_filas") for f in filas} == {65}
    con_perdidas = {f["producto_id"] for f in ejecutar(con, "perdidas", desde=DESDE, hasta=HASTA)}
    assert all(f.pop("con_perdidas") == (f["producto_id"] in con_perdidas) for f in filas)
    assert {f.pop("base_con_perdidas") for f in filas} == {True}
    assert filas == [f for n, f in enumerate(todo) if n < FILAS or not f["es_derivado"] or f["producto_id"] == pedida]
    assert todo.index(next(f for f in todo if f["producto_id"] == pedida)) >= FILAS


def test_el_lector_puede_correr_los_recortes_y_sin_datos_no_hay_filas(lector):
    dia = {"desde": dt.date(2020, 1, 1), "hasta": dt.date(2020, 1, 1)}
    assert del_bot(lector, "perdidas", **dia, filas=10) == []
    assert del_bot(lector, "ventas_por_categoria", **dia, categoria_ids=[1], limite=None, filas=20) == []
    assert del_bot(lector, "ventas_unidades_base", **dia, producto_base_ids=[-1], producto_ids=[-1], filas=20) == []
    del_bot(lector, "para_revisar", **dia, filas=20)
