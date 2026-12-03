"""Auditoría A1 (spec/features/001-vistas-reportes/auditoria-a1.md) · hallazgos cerrados en 1.3.0.

A10, A11, A14, A15 y A18: la prueba que propuso el informe para cada uno,
adaptada a lo que se acordó el 3/12/2026, y sus casos vecinos.

* A10: la columna del porcentaje sigue siendo `integer`. Si no cabe, sale
  nula («no comparable») y los importes salen completos. El informe proponía
  devolver el porcentaje exacto.
* A14: una cadena de derivados que no llega a su producto base se valora en
  nulo. El informe admitía nulo o el costo de la raíz; aquí, hasta 32 niveles
  se resuelve y, más allá o en un ciclo, queda nulo.
* A18: los límites del calendario que no cumplen dan un error con SQLSTATE
  22023. El informe solo caracterizaba lo que pasaba.

Todas fallan con la 1.2.0 (`test_con_la_1_2_0_…`, al final, lo deja escrito
volviendo a ella dentro de la transacción). Lo que agrega cada prueba se
deshace al terminar.
"""

from __future__ import annotations

import re
from datetime import date
from decimal import Decimal

import pytest

import reportes_ayudas as ay
from reporte import consultas
from reporte.datos import ejecutar
from reportes_base import REPORTES

D = date(2026, 10, 1)
E = date(2026, 10, 2)
GT = "2026-10-01 12:00-06"

# Lo más grande que cabía en numeric(14,2).
TOPE_ANTERIOR = Decimal("999999999999.99")


def revision(con, referencia):
    return con.execute(
        "SELECT * FROM reportes.para_revisar(%s,%s,false) WHERE referencia=%s",
        (D, E, referencia),
    ).fetchone()


def _dos_decimales(valor) -> bool:
    return isinstance(valor, Decimal) and valor.as_tuple().exponent == -2


# ---------------------------------------------------------------- A11 · importes sin tope intermedio


@pytest.mark.parametrize("origen", ["venta", "merma", "correccion"])
def test_importe_admitido_por_la_fuente(dueno, origen):
    """La prueba del informe: 2 000 000 × Q500 000.00 = Q1 000 000 000 000.00 ya no desborda."""
    unidades, precio = 2_000_000, "500000.00"
    importe = unidades * Decimal(precio)
    assert importe > TOPE_ANTERIOR
    if origen == "correccion":
        cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                            {"tipo": "venta", "cantidad": unidades, "precio_venta_unitario": precio},
                            None, "Prueba", GT)
        monto = revision(dueno, f"correccion:{cid}")["monto"]
        assert monto == importe and _dos_decimales(monto)
    else:
        ay.salida(dueno, 1, D, origen, unidades, precio=precio, costo=precio)
        f = ejecutar(dueno, "resumen", desde=D, hasta=D)[0]
        valor = f["vendio" if origen == "venta" else "perdida_mermas"]
        assert valor == importe and _dos_decimales(valor)


def test_lo_mas_grande_que_admiten_las_columnas_de_audit_app(dueno):
    """`cantidad` es integer y los precios numeric(8,2): el producto más grande posible, en una sola fila."""
    unidades, precio = 2_147_483_647, Decimal("999999.99")
    importe = unidades * precio
    ay.salida(dueno, 1, D, "venta", unidades, precio=precio, costo=precio)
    ay.salida(dueno, 1, D, "merma", unidades, costo=precio)
    venta = dueno.execute("SELECT importe, costo FROM reportes.ventas(%s, %s)", (D, D)).fetchone()
    assert venta == {"importe": importe, "costo": importe}
    perdida = dueno.execute("SELECT costo FROM reportes.perdidas(%s, %s)", (D, D)).fetchone()
    assert perdida["costo"] == importe
    dia = dueno.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (D, D)).fetchone()
    assert (dia["vendio"], dia["costo"], dia["perdida"], dia["ganancia"]) == (importe, importe, importe, -importe)
    assert all(_dos_decimales(dia[c]) for c in ("vendio", "costo", "perdida_mermas", "perdida_faltantes",
                                                 "perdida", "ganancia"))


def test_filas_que_cabian_una_por_una_ya_no_desbordan_al_sumarse(dueno):
    """Cada línea cabía en numeric(14,2); el total del período, no. Todas las consultas con totales."""
    linea = Decimal("600000000000.00")
    assert linea < TOPE_ANTERIOR < 2 * linea
    categoria = ay.categoria(dueno, "A11 categoría")
    base = ay.producto(dueno, "A11 base", categoria)
    for dia in (D, E):
        ay.salida(dueno, base, dia, "venta", 1_200_000, precio="500000.00", costo="500000.00",
                  creado_en="2026-10-05 12:00-06")
        ay.salida(dueno, base, dia, "merma", 1_200_000, costo="500000.00", creado_en="2026-10-05 12:00-06")
        ajuste = ay.salida(dueno, base, dia, "ajuste", 1_200_000, costo="500000.00",
                           creado_en="2026-10-05 12:00-06")
        conteo = ay.conteo(dueno, base, dia, 0, ajuste_id=ajuste)
        ay.discrepancia(dueno, conteo, base, 0, 1_200_000, estado="resuelta", confirmada=1_200_000,
                        ajuste_id=ajuste, resuelta_en="2026-10-05 12:00-06")
    rango = dict(desde=D, hasta=E)
    total = 2 * linea

    resumen = ejecutar(dueno, "resumen", **rango)[0]
    assert (resumen["vendio"], resumen["costo"], resumen["perdida_mermas"], resumen["perdida_faltantes"],
            resumen["perdida"], resumen["ganancia"]) == (total, total, total, total, 2 * total, -2 * total)

    comparado = ejecutar(dueno, "resumen_comparado", **rango, desde_ant=date(2026, 9, 29), hasta_ant=date(2026, 9, 30))[0]
    assert (comparado["vendio"], comparado["vendio_ant"], comparado["vendio_dif"]) == (total, 0, total)
    assert (comparado["ganancia"], comparado["ganancia_dif"]) == (-2 * total, -2 * total)

    assert [f["vendio"] for f in ejecutar(dueno, "resumen_por_dia", **rango)] == [linea, linea]

    perdidas = ejecutar(dueno, "perdidas", **rango)
    assert {(f["total_mermas"], f["total_faltantes"], f["total_perdida"]) for f in perdidas} == {
        (total, total, 2 * total)}

    por_producto = ejecutar(dueno, "ventas_por_producto", **rango, orden="mas", limite=5)
    assert (por_producto[0]["importe"], por_producto[0]["costo"], por_producto[0]["total_importe"]) == (
        total, total, total)
    por_categoria = ejecutar(dueno, "ventas_por_categoria", **rango, categoria_ids=[categoria], limite=None)
    assert (por_categoria[0]["importe"], por_categoria[0]["categoria_importe"],
            por_categoria[0]["total_importe"]) == (total, total, total)
    en_base = ejecutar(dueno, "ventas_unidades_base", **rango, producto_base_ids=[base])
    assert (en_base[0]["importe"], en_base[0]["base_importe"]) == (total, total)
    por_dia = ejecutar(dueno, "ventas_por_dia", **rango, producto_base_ids=[base], categoria_ids=None)
    assert [(f["importe"], f["total_importe"]) for f in por_dia] == [(linea, total), (linea, total)]

    confirmadas = ejecutar(dueno, "confirmadas_despues", desde_evento=date(2026, 10, 5),
                           hasta_evento=date(2026, 10, 5))
    assert [f["total_costo"] for f in confirmadas] == [total, total]
    tardios = ejecutar(dueno, "registros_tardios", antes_de=date(2026, 10, 2),
                       desde_registro="2026-10-05 00:00-06", hasta_registro="2026-10-06 00:00-06")
    assert sorted(f["monto"] for f in tardios) == [linea, linea]


def test_un_faltante_grande_sin_revisar_se_valora_completo(dueno):
    producto = ay.producto(dueno, "A11 faltante", 1)
    ay.compra(dueno, producto, D, 1, "900000.00")
    conteo = ay.conteo(dueno, producto, D, 0)
    did = ay.discrepancia(dueno, conteo, producto, 0, 2_000_000_000)
    f = revision(dueno, f"discrepancia:{did}")
    assert f["monto"] == Decimal("1800000000000000.00") and _dos_decimales(f["monto"])
    assert f["detalle"]["costo_unitario"] == "900000.00"


@pytest.mark.parametrize("precio, esperado", [("0.335", "1.01"), ("0.3349", "1.00"), ("-0.335", "-1.01")])
def test_el_redondeo_a_centavos_es_el_mismo_que_antes(dueno, precio, esperado):
    """round(x, 2) y la conversión a numeric(14,2) redondean igual: la mitad, hacia afuera."""
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                        {"tipo": "venta", "cantidad": 3, "precio_venta_unitario": precio}, None, "Prueba", GT)
    monto = revision(dueno, f"correccion:{cid}")["monto"]
    assert str(monto) == esperado


def test_sin_movimientos_el_dinero_sigue_saliendo_con_dos_decimales(dueno):
    resumen = ejecutar(dueno, "resumen", desde=D, hasta=D)[0]
    for columna in ("vendio", "costo", "perdida_mermas", "perdida_faltantes", "perdida", "ganancia"):
        assert str(resumen[columna]) == "0.00", columna
    comparado = ejecutar(dueno, "resumen_comparado", desde=D, hasta=D, desde_ant=E, hasta_ant=E)[0]
    for columna in ("vendio", "vendio_ant", "vendio_dif", "ganancia", "ganancia_ant", "ganancia_dif"):
        assert str(comparado[columna]) == "0.00", columna
    assert [str(f["vendio"]) for f in ejecutar(dueno, "resumen_por_dia", desde=D, hasta=D)] == ["0.00"]


def test_ni_las_funciones_ni_las_consultas_fijan_la_precision_del_dinero():
    """`numeric` exacto y round(…, 2); ningún `numeric(p, s)` que ponga un tope."""
    con_precision = re.compile(r"numeric\s*\(", re.I)
    sin_comentarios = lambda texto: re.sub(r"--[^\n]*", "", texto)  # noqa: E731
    assert not con_precision.search(sin_comentarios(REPORTES.read_text(encoding="utf-8")))
    for nombre in consultas.nombres():
        assert not con_precision.search(sin_comentarios(consultas.cargar(nombre).texto)), nombre
