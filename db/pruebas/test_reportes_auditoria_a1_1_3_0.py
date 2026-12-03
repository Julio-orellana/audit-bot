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


# ---------------------------------------------------------------- A10 · porcentajes que no caben en integer

INT4_MAX = 2_147_483_647
INT4_MIN = -2_147_483_648


def _comparado(con):
    """El día E contra el día D."""
    return ejecutar(con, "resumen_comparado", desde=E, hasta=E, desde_ant=D, hasta_ant=D)[0]


def _vender(con, dia, total: str) -> None:
    """Ventas de un día que suman `total`, en filas que caben en numeric(8,2)."""
    resto = Decimal(total)
    while resto > 0:
        precio = min(resto, Decimal("999999.99"))
        ay.salida(con, 1, dia, "venta", 1, precio=precio)
        resto -= precio


def _perder(con, dia, total: str) -> None:
    resto = Decimal(total)
    while resto > 0:
        costo = min(resto, Decimal("999999.99"))
        ay.salida(con, 1, dia, "merma", 1, costo=costo)
        resto -= costo


def test_porcentaje_grande_con_importes_representables(dueno):
    """La prueba del informe, con lo acordado: de Q0.01 a Q250 000.00 son 2 499 999 900 %. No cabe
    en integer: sale nulo, y los importes de los dos períodos y la diferencia salen completos."""
    ay.salida(dueno, 1, D, "venta", 1, precio="0.01")
    ay.salida(dueno, 1, E, "venta", 1, precio="250000.00")
    f = _comparado(dueno)
    assert f["vendio_pct"] is None
    assert (f["vendio"], f["vendio_ant"], f["vendio_dif"]) == (
        Decimal("250000.00"), Decimal("0.01"), Decimal("249999.99"))
    # El resto de la fila también llega: la ganancia tiene el mismo porcentaje imposible y las
    # unidades, uno que sí cabe.
    assert (f["ganancia"], f["ganancia_ant"], f["ganancia_dif"], f["ganancia_pct"]) == (
        Decimal("250000.00"), Decimal("0.01"), Decimal("249999.99"), None)
    assert (f["productos_vendidos"], f["productos_vendidos_ant"], f["productos_vendidos_dif"],
            f["productos_vendidos_pct"]) == (1, 1, 0, 0)
    assert (f["costo_pct"], f["perdida_pct"]) == (None, None)  # anterior en cero: tampoco comparable
    assert (f["lineas_venta"], f["dias_con_datos"], f["dias_con_datos_ant"]) == (1, 1, 1)


@pytest.mark.parametrize("vendio, esperado", [
    ("21474837.47", INT4_MAX),  # exactamente el mayor integer
    ("21474837.48", None),      # uno más: no cabe
])
def test_el_mayor_porcentaje_que_cabe_sale_y_el_siguiente_no(dueno, vendio, esperado):
    _vender(dueno, D, "1.00")
    _vender(dueno, E, vendio)
    f = _comparado(dueno)
    assert f["vendio_pct"] == esperado
    assert (f["vendio"], f["vendio_ant"], f["vendio_dif"]) == (
        Decimal(vendio), Decimal("1.00"), Decimal(vendio) - 1)


def test_el_porcentaje_se_redondea_antes_de_mirar_si_cabe(dueno):
    """53 687 091.17 ÷ 2.50 × 100 = 2 147 483 646.8 → 2 147 483 647 (cabe); con un centavo más,
    2 147 483 647.2 → 2 147 483 647 (cabe); con dos, 2 147 483 647.6 → 2 147 483 648 (no cabe)."""
    _vender(dueno, D, "2.50")
    _vender(dueno, E, "53687093.67")
    assert _comparado(dueno)["vendio_pct"] == INT4_MAX
    ay.salida(dueno, 1, E, "venta", 1, precio="0.01")
    assert _comparado(dueno)["vendio_pct"] == INT4_MAX
    ay.salida(dueno, 1, E, "venta", 1, precio="0.01")
    f = _comparado(dueno)
    assert f["vendio_pct"] is None and f["vendio"] == Decimal("53687093.69")


@pytest.mark.parametrize("perdida, esperado", [
    ("21474835.48", INT4_MIN),  # exactamente el menor integer
    ("21474835.49", None),      # uno menos: no cabe
])
def test_el_extremo_negativo(dueno, perdida, esperado):
    """La ganancia pasa de Q1.00 a una pérdida enorme: el porcentaje es negativo."""
    _vender(dueno, D, "1.00")
    _perder(dueno, E, perdida)
    f = _comparado(dueno)
    assert f["ganancia_pct"] == esperado
    assert (f["ganancia"], f["ganancia_ant"], f["ganancia_dif"]) == (
        -Decimal(perdida), Decimal("1.00"), -Decimal(perdida) - 1)
    assert f["vendio_pct"] == -100


def test_el_porcentaje_de_unidades_tampoco_tumba_la_fila(dueno):
    ay.salida(dueno, 1, D, "venta", 1, precio="0.00")
    ay.salida(dueno, 1, E, "venta", INT4_MAX, precio="0.00")
    f = _comparado(dueno)
    assert (f["productos_vendidos"], f["productos_vendidos_ant"], f["productos_vendidos_dif"],
            f["productos_vendidos_pct"]) == (INT4_MAX, 1, INT4_MAX - 1, None)


def test_los_porcentajes_normales_no_cambian(lector):
    """Los casos de referencia: mismos valores y la columna sigue siendo integer."""
    con = lector
    with con.cursor() as cur:
        consulta = consultas.cargar("resumen_comparado")
        cur.execute(consulta.sql, consulta.argumentos(dict(
            desde="2026-11-18", hasta="2026-11-18", desde_ant="2026-11-17", hasta_ant="2026-11-17")))
        tipos = {c.name: c.type_code for c in cur.description}
        fila = cur.fetchone()
    assert {n: t for n, t in tipos.items() if n.endswith("_pct")} == {
        f"{m}_pct": 23 for m in ("vendio", "productos_vendidos", "costo", "perdida", "ganancia")}
    assert fila["vendio"] == Decimal("575.00")


# ---------------------------------------------------------------- A14 · derivados encadenados y ciclos

TOPE_NIVELES = 32


def _cadena(con, niveles: int, *, costo="4.00", factores=None, nombre="A14") -> int:
    """Una raíz con una compra y `niveles` derivados encadenados. Devuelve el último producto."""
    p = ay.producto(con, f"{nombre} raíz", 1)
    if costo is not None:
        ay.compra(con, p, D, 1, costo)
    for i in range(niveles):
        p = ay.producto(con, f"{nombre} nivel {i + 1}", 1, base=p, factor=(factores or {}).get(i + 1, 1))
    return p


def _faltante(con, producto: int, unidades: int = 1, **campos) -> str:
    conteo = ay.conteo(con, producto, D, 0)
    return f"discrepancia:{ay.discrepancia(con, conteo, producto, 0, unidades, **campos)}"


def test_costo_a_seis_niveles_es_el_de_su_raiz(dueno):
    """La prueba del informe: seis niveles, factores 1, costo de la raíz Q4. Antes salía Q0.00."""
    f = revision(dueno, _faltante(dueno, _cadena(dueno, 6)))
    assert f["monto"] == Decimal("4.00")
    assert f["detalle"]["costo_unitario"] == "4.00"


def test_hasta_el_tope_se_resuelve_con_el_factor_acumulado(dueno):
    p = _cadena(dueno, TOPE_NIVELES, factores={1: 6, 17: 2, TOPE_NIVELES: 5})
    f = revision(dueno, _faltante(dueno, p, unidades=3))
    assert f["detalle"]["costo_unitario"] == "240.00"  # Q4 × 6 × 2 × 5
    assert (f["cantidad"], f["monto"]) == (3, Decimal("720.00"))


def test_pasado_el_tope_la_valoracion_es_desconocida(dueno):
    """A 33 niveles la cadena no llega a su raíz: nulo, no Q0.00. La fila sale igual."""
    f = revision(dueno, _faltante(dueno, _cadena(dueno, TOPE_NIVELES + 1), unidades=3))
    assert (f["tipo"], f["cantidad"], f["monto"]) == ("faltante_sin_revisar", 3, None)
    assert f["detalle"]["costo_unitario"] is None
    assert f["detalle"]["diferencia"] == -3 and f["abierto"] is True


def test_una_raiz_sin_compras_sigue_valiendo_cero(dueno):
    """Lo que se distingue: sin compras se sabe que el costo es 0; sin raíz, no se sabe."""
    raiz = ay.producto(dueno, "A14 sin compras", 1)
    derivado = ay.producto(dueno, "A14 derivado sin compras", 1, base=raiz, factor=6)
    lejano = _cadena(dueno, 6, costo=None)
    for producto in (raiz, derivado, lejano):
        f = revision(dueno, _faltante(dueno, producto, unidades=2))
        assert f["monto"] == Decimal("0.00") and str(f["monto"]) == "0.00", producto
        assert f["detalle"]["costo_unitario"] == "0.00"


def _ciclo(con) -> tuple[int, int]:
    """A → B → A, insertado directo en la tabla (Audit App no lo deja crear). Los dos tienen compras."""
    a = ay.producto(con, "A14 ciclo A", 1)
    b = ay.producto(con, "A14 ciclo B", 1, base=a, factor=2)
    con.execute("UPDATE public.inventario_producto SET producto_base_id = %s, factor_equivalencia = 3 WHERE id = %s",
                (b, a))
    ay.compra(con, a, D, 10, "4.00")
    ay.compra(con, b, D, 10, "7.00")
    return a, b


def test_un_ciclo_se_detecta_y_no_se_valora(dueno):
    """Antes cada producto del ciclo se valoraba con sus propias compras, como si fuera una raíz."""
    a, b = _ciclo(dueno)
    colgado = ay.producto(dueno, "A14 cuelga del ciclo", 1, base=a, factor=4)
    dueno.execute("SET LOCAL statement_timeout = '5s'")
    for producto in (a, b, colgado):
        f = revision(dueno, _faltante(dueno, producto, unidades=2))
        assert (f["cantidad"], f["monto"], f["detalle"]["costo_unitario"]) == (2, None, None), producto


def test_un_producto_que_es_su_propia_base_tampoco_se_valora(dueno):
    p = ay.producto(dueno, "A14 base de sí mismo", 1)
    dueno.execute("UPDATE public.inventario_producto SET producto_base_id = id, factor_equivalencia = 2 WHERE id = %s",
                  (p,))
    ay.compra(dueno, p, D, 10, "4.00")
    assert revision(dueno, _faltante(dueno, p))["monto"] is None


def test_un_ciclo_no_cambia_la_valoracion_de_los_demas(dueno):
    _ciclo(dueno)
    assert revision(dueno, _faltante(dueno, _cadena(dueno, 1, factores={1: 6}), unidades=2))["monto"] == Decimal("48.00")


def test_la_valoracion_desconocida_sale_nula_en_los_cinco_tipos_de_discrepancia(dueno):
    """Y ninguno deja de salir: se pierde el monto, no el aviso."""
    p = _cadena(dueno, TOPE_NIVELES + 1)
    resuelta = "2026-10-01 18:00-06"
    referencias = {
        "faltante_sin_revisar": _faltante(dueno, p, 2),
        "revisar_de_nuevo": _faltante(dueno, p, 5, recalculada=0, requiere_revision=True),
        "faltante_descartado": _faltante(dueno, p, 3, estado="descartada", resuelta_en=resuelta),
        "faltante_reducido": _faltante(dueno, p, 4, estado="resuelta", confirmada=1, resuelta_en=resuelta),
    }
    conteo = ay.conteo(dueno, p, D, 9)
    referencias["sobrante_sin_revisar"] = f"discrepancia:{ay.discrepancia(dueno, conteo, p, 9, 2)}"
    for tipo, referencia in referencias.items():
        f = revision(dueno, referencia)
        assert (f["tipo"], f["monto"], f["detalle"]["costo_unitario"]) == (tipo, None, None)
        assert f["cantidad"] is not None


def test_para_revisar_sql_ordena_la_valoracion_desconocida_al_final_de_su_prioridad(dueno):
    desconocida = _faltante(dueno, _cadena(dueno, TOPE_NIVELES + 1), 9)
    conocida = _faltante(dueno, _cadena(dueno, 1, nombre="A14 corta"), 1)
    filas = [f for f in ejecutar(dueno, "para_revisar", desde=D, hasta=D)
             if f["referencia"] in (desconocida, conocida)]
    assert [(f["referencia"], f["monto"]) for f in filas] == [(conocida, Decimal("4.00")), (desconocida, None)]
    assert all(f["prioridad"] == 3 for f in filas)


def test_el_pdf_escribe_la_frase_sin_el_monto(dueno):
    """Lo que se comprobó leyendo `reporte/textos.py` antes de elegir nulo: la frase del PDF omite el
    paréntesis del monto y no falla. (En el bot, `dinero(null)` da nulo y la línea sale sin él.)"""
    from reporte import textos

    referencia = _faltante(dueno, _cadena(dueno, TOPE_NIVELES + 1), 3)
    fila = next(f for f in ejecutar(dueno, "para_revisar", desde=D, hasta=D) if f["referencia"] == referencia)
    frase = textos.frase_revisar(fila, D)
    assert "faltan 3 A14 nivel 33" in frase and "Q" not in frase and "None" not in frase
    assert textos.ordenar_revisar([fila], [], D) == [frase]


def test_la_cadena_no_recorre_mas_de_lo_que_el_tope_permite(dueno):
    """Una cadena de 200 niveles: la función termina y no se cuelga subiendo por ella."""
    import time

    p = _cadena(dueno, 200)
    referencia = _faltante(dueno, p)
    dueno.execute("SET LOCAL statement_timeout = '5s'")
    inicio = time.perf_counter()
    f = revision(dueno, referencia)
    assert time.perf_counter() - inicio < 2
    assert f["monto"] is None
