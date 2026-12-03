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

import os
import re
from datetime import date, timedelta
from decimal import Decimal

import psycopg
import pytest

import reportes_ayudas as ay
from reporte import consultas
from reporte.datos import ejecutar
from reportes_base import REPORTES
from reportes_migraciones import a_la_1_2_0, migrar_a_1_3_0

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


# ---------------------------------------------------------------- A15 · ventanas cortas sin leer toda la historia

# Las dos consultas tal como estaban en la 1.2.0 (commit c97ef93): leían la función entera y
# filtraban afuera. Sirven de referencia: las de ahora deben devolver exactamente lo mismo.
TARDIOS_ANTES = """
WITH atrasados AS (
  SELECT 'venta'::text AS tipo, v.fecha, v.registrado_por, v.cantidad, v.importe AS monto, v.creado_en
    FROM reportes.ventas('-infinity'::date, %(antes_de)s::date - 1) AS v
   WHERE v.creado_en >= %(desde_registro)s::timestamptz
     AND v.creado_en <  %(hasta_registro)s::timestamptz
  UNION ALL
  SELECT 'merma'::text, p.fecha, p.registrado_por, p.cantidad, p.costo, p.confirmado_en
    FROM reportes.perdidas('-infinity'::date, %(antes_de)s::date - 1) AS p
   WHERE p.origen = 'merma'
     AND p.confirmado_en >= %(desde_registro)s::timestamptz
     AND p.confirmado_en <  %(hasta_registro)s::timestamptz
)
SELECT a.tipo, a.fecha, a.registrado_por, count(*)::bigint AS registros, sum(a.cantidad)::bigint AS cantidad,
       sum(a.monto)::numeric(14,2) AS monto, min(a.creado_en) AS primero, max(a.creado_en) AS ultimo
  FROM atrasados AS a
 GROUP BY a.tipo, a.fecha, a.registrado_por
 ORDER BY monto DESC, a.fecha, a.tipo, a.registrado_por
"""

CONFIRMADAS_ANTES = """
WITH x AS (
  SELECT p.movimiento_id, p.producto_id, p.discrepancia_id, p.fecha, p.fecha_conteo,
         (p.confirmado_en AT TIME ZONE i.zona)::date AS dia_confirmado, p.confirmado_en, p.producto,
         p.registrado_por, p.cantidad, p.costo
    FROM reportes.perdidas('-infinity'::date, %(desde_evento)s::date - 1) AS p
   CROSS JOIN reportes.info() AS i
   WHERE p.origen = 'faltante_confirmado'
)
SELECT x.movimiento_id, x.producto_id, x.discrepancia_id, x.fecha, x.fecha_conteo, x.dia_confirmado,
       x.confirmado_en, x.producto, x.registrado_por, x.cantidad, x.costo,
       (sum(x.costo) OVER ())::numeric(14,2) AS total_costo
  FROM x
 WHERE x.dia_confirmado >= %(desde_evento)s::date
   AND x.dia_confirmado <= %(hasta_evento)s::date
 ORDER BY x.confirmado_en, x.movimiento_id
"""


def _nodos(plan):
    yield plan
    for hijo in plan.get("Plans", []):
        yield from _nodos(hijo)


def _lecturas_de(con, consulta: str, argumentos: dict, funcion: str) -> list[dict]:
    """Los nodos del plan que leen `funcion`, con las filas que entregó y las que se descartaron después."""
    plan = con.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + consulta, argumentos).fetchone()["QUERY PLAN"][0]["Plan"]
    return [n for n in _nodos(plan) if n.get("Function Name") == funcion]


def _entrego(lectura: dict) -> int:
    """Las filas que armó la función: las que pasaron el filtro de la consulta y las que no."""
    return lectura["Actual Rows"] + lectura.get("Rows Removed by Filter", 0)


def _historia_al_azar(con, semilla: int = 15) -> None:
    """Ventas, mermas y faltantes confirmados de dos semanas, que llegan al servidor entre el mismo
    día y varios días después, también justo en los bordes de una ventana y de la medianoche."""
    import datetime as dt
    import random

    azar = random.Random(semilla)
    gt = dt.timezone(dt.timedelta(hours=-6))
    ana = ay.usuario(con, "a15_ana", "Ana", "A15")
    luis = ay.usuario(con, "a15_luis")
    for _ in range(400):
        fecha = D + dt.timedelta(days=azar.randrange(14))
        llegada = dt.datetime(fecha.year, fecha.month, fecha.day, tzinfo=gt) + dt.timedelta(
            days=azar.choice([0, 0, 1, 1, 2, 5]),
            hours=azar.choice([0, 6, 6, 12, 18, 23]), minutes=azar.choice([0, 0, 45, 59]),
            seconds=azar.choice([0, 0, 59]), microseconds=azar.choice([0, 0, 1, 999_999]))
        tipo = azar.choice(["venta", "venta", "merma", "ajuste"])
        cantidad = azar.randint(1, 9)
        mid = ay.salida(con, azar.choice([1, 2, 3]), fecha, tipo, cantidad, precio=f"{azar.randint(5, 60)}.50",
                        costo=f"{azar.randint(1, 30)}.25", por=azar.choice([ana, luis, None]), creado_en=llegada,
                        motivo="A15" if tipo == "merma" else None)
        if tipo == "ajuste":
            conteo = ay.conteo(con, 1, fecha, 0, ajuste_id=mid)
            ay.discrepancia(con, conteo, 1, 0, cantidad, estado="resuelta", confirmada=cantidad, ajuste_id=mid,
                            resuelta_en=llegada)


def test_tardios_no_procesa_ventas_ajenas_a_la_ventana(dueno):
    """La prueba del informe: una venta vieja, fuera de la ventana, ya no llega a la lectura de
    `ventas` para descartarse después. Ni siquiera sale de la función."""
    ay.salida(dueno, 1, D, "venta", 1, precio="1.00")
    dentro = ay.salida(dueno, 1, D, "venta", 2, precio="1.00", creado_en="2026-10-02 18:00-06")
    consulta = consultas.cargar("registros_tardios")
    argumentos = dict(antes_de=E, desde_registro="2026-10-02 12:00-06", hasta_registro="2026-10-03 12:00-06")
    (lectura,) = _lecturas_de(dueno, consulta.sql, argumentos, "ventas")
    assert lectura.get("Rows Removed by Filter", 0) == 0
    assert lectura["Actual Rows"] == 1
    assert [f["cantidad"] for f in ejecutar(dueno, "registros_tardios", **argumentos)] == [2]
    assert dentro


def test_antes_la_misma_lectura_traia_toda_la_historia(dueno):
    """Lo que medía el informe, para que se vea la diferencia: con la consulta de la 1.2.0, la
    lectura de `ventas` entregaba todas las ventas anteriores y el filtro las descartaba."""
    _historia_al_azar(dueno)
    argumentos = dict(antes_de=date(2026, 10, 15), desde_registro="2026-10-09 06:45-06",
                      hasta_registro="2026-10-10 06:45-06")
    (antes,) = _lecturas_de(dueno, TARDIOS_ANTES, argumentos, "ventas")
    (ahora,) = _lecturas_de(dueno, consultas.cargar("registros_tardios").sql, argumentos, "ventas")
    ventas = dueno.execute("SELECT count(*) AS n FROM reportes.ventas('2026-10-01', '2026-10-14')").fetchone()["n"]
    assert _entrego(antes) == ventas > 150 and antes["Rows Removed by Filter"] > 150
    assert 0 < _entrego(ahora) < 40 and ahora.get("Rows Removed by Filter", 0) == 0
    assert ahora["Actual Rows"] == antes["Actual Rows"]  # al final quedan las mismas


@pytest.mark.parametrize("semilla", [15, 16, 17])
def test_registros_tardios_devuelve_las_mismas_filas_que_antes(dueno, semilla):
    import datetime as dt

    _historia_al_azar(dueno, semilla)
    con_filas = 0
    for dia in range(1, 20):
        inicio = dt.datetime(2026, 10, dia, 6, 45, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
        for horas in (24, 1, 24 * 7):
            argumentos = dict(antes_de=inicio.date(), desde_registro=inicio,
                              hasta_registro=inicio + dt.timedelta(hours=horas))
            ahora = ejecutar(dueno, "registros_tardios", **argumentos)
            assert ahora == dueno.execute(TARDIOS_ANTES, argumentos).fetchall(), argumentos
            con_filas += bool(ahora)
    assert con_filas > 20  # la comparación no está vacía


@pytest.mark.parametrize("semilla", [15, 16, 17])
def test_confirmadas_despues_devuelve_las_mismas_filas_que_antes(dueno, semilla):
    _historia_al_azar(dueno, semilla)
    con_filas = 0
    for dia in range(1, 22):
        for dias in (0, 6):
            argumentos = dict(desde_evento=date(2026, 10, dia), hasta_evento=date(2026, 10, min(dia + dias, 31)))
            ahora = ejecutar(dueno, "confirmadas_despues", **argumentos)
            assert ahora == dueno.execute(CONFIRMADAS_ANTES, argumentos).fetchall(), argumentos
            con_filas += bool(ahora)
    assert con_filas > 10


def test_confirmadas_despues_en_los_bordes_de_la_medianoche_de_guatemala(dueno):
    """Confirmado a las 23:59:59.999999 del día anterior no entra; a las 00:00:00 en punto, sí."""
    def confirmar(cuando: str) -> int:
        ajuste = ay.salida(dueno, 1, D, "ajuste", 1, costo="4.00", creado_en=cuando)
        conteo = ay.conteo(dueno, 1, D, 0, ajuste_id=ajuste)
        ay.discrepancia(dueno, conteo, 1, 0, 1, estado="resuelta", confirmada=1, ajuste_id=ajuste)
        return ajuste

    antes = confirmar("2026-10-05 05:59:59.999999+00")
    primero = confirmar("2026-10-05 06:00:00+00")
    ultimo = confirmar("2026-10-06 05:59:59.999999+00")
    despues = confirmar("2026-10-06 06:00:00+00")
    filas = ejecutar(dueno, "confirmadas_despues", desde_evento=date(2026, 10, 5), hasta_evento=date(2026, 10, 5))
    assert [f["movimiento_id"] for f in filas] == [primero, ultimo]
    assert {f["dia_confirmado"] for f in filas} == {date(2026, 10, 5)}
    assert antes and despues


def test_confirmadas_despues_solo_arma_lo_que_llego_cerca_de_la_ventana(dueno):
    """El margen de un día a cada lado: la lectura de `perdidas` no trae la historia."""
    _historia_al_azar(dueno)
    consulta = consultas.cargar("confirmadas_despues")
    argumentos = dict(desde_evento=date(2026, 10, 12), hasta_evento=date(2026, 10, 12))
    (ahora,) = _lecturas_de(dueno, consulta.sql, argumentos, "perdidas")
    (antes,) = _lecturas_de(dueno, CONFIRMADAS_ANTES, argumentos, "perdidas")
    assert _entrego(antes) > 150
    assert 0 < _entrego(ahora) < _entrego(antes) / 3


def test_con_un_limite_nulo_las_consultas_siguen_sin_devolver_nada(dueno):
    """Los parámetros son obligatorios. Si alguien pasa un nulo, pasa lo mismo que antes: ninguna fila
    (en la función, un límite nulo es «sin límite»; el filtro de la consulta sigue ahí)."""
    ay.salida(dueno, 1, D, "venta", 1, precio="1.00", creado_en="2026-10-02 18:00-06")
    for argumentos in (dict(antes_de=E, desde_registro=None, hasta_registro="2026-10-03 12:00-06"),
                       dict(antes_de=E, desde_registro="2026-10-02 12:00-06", hasta_registro=None),
                       dict(antes_de=None, desde_registro="2026-10-02 12:00-06", hasta_registro="2026-10-03 12:00-06")):
        assert ejecutar(dueno, "registros_tardios", **argumentos) == []
    assert ejecutar(dueno, "confirmadas_despues", desde_evento=None, hasta_evento=E) == []
    assert ejecutar(dueno, "confirmadas_despues", desde_evento=D, hasta_evento=None) == []


@pytest.mark.parametrize("funcion, columna", [("ventas", "creado_en"), ("perdidas", "confirmado_en")])
def test_los_limites_de_llegada_de_las_funciones(dueno, funcion, columna):
    """llegada_desde <= llegada < llegada_hasta, cada uno opcional, sin cambiar el criterio de `fecha`."""
    tipo = "venta" if funcion == "ventas" else "merma"
    llegadas = ["2026-10-01 12:00-06", "2026-10-02 12:00:00-06", "2026-10-02 12:00:00.000001-06",
                "2026-10-03 11:59:59.999999-06", "2026-10-03 12:00-06"]
    ids = [ay.salida(dueno, 1, D, tipo, 1, precio="1.00", creado_en=c) for c in llegadas]
    otro_dia = ay.salida(dueno, 1, E, tipo, 1, precio="1.00", creado_en="2026-10-02 18:00-06")

    def leer(*limites, desde=D, hasta=D):
        marcas = ", ".join(["%s"] * (2 + len(limites)))
        return [f["movimiento_id"] for f in dueno.execute(
            f"SELECT movimiento_id FROM reportes.{funcion}({marcas}) ORDER BY {columna}, movimiento_id",
            (desde, hasta, *limites)).fetchall()]

    a, b = "2026-10-02 12:00-06", "2026-10-03 12:00-06"
    assert leer() == leer(None, None) == ids                      # dos argumentos, como siempre
    assert leer(a, b) == ids[1:4]                                 # incluye el inicio, excluye el fin
    assert leer(a) == leer(a, None) == ids[1:]
    assert leer(None, b) == ids[:4]
    assert leer(b, a) == []                                       # ventana al revés: nada
    assert set(leer(a, b, desde=D, hasta=E)) == set(ids[1:4]) | {otro_dia}
    assert leer(a, b, desde=E, hasta=E) == [otro_dia]             # el día sigue siendo `fecha`
    assert leer("-infinity", "infinity") == ids
    # Por nombre, que es como se lee mejor.
    assert [f["movimiento_id"] for f in dueno.execute(
        f"SELECT movimiento_id FROM reportes.{funcion}(desde => %s, hasta => %s, llegada_hasta => %s) ORDER BY 1",
        (D, D, a)).fetchall()] == ids[:1]


def test_las_cifras_del_dia_no_cambian_con_los_parametros_nuevos(lector):
    """`resumen_diario` llama a `ventas` y `perdidas` con dos argumentos: lee lo mismo que siempre."""
    dia = lector.execute("SELECT * FROM reportes.resumen_diario('2026-11-18', '2026-11-18')").fetchone()
    assert (dia["vendio"], dia["costo"], dia["perdida"], dia["ganancia"]) == (575, 309, 120, 146)
    assert lector.execute("SELECT count(*) AS n FROM reportes.ventas('2026-11-18', '2026-11-18')").fetchone()["n"] == \
        lector.execute("""SELECT count(*) AS n FROM reportes.ventas('2026-11-18', '2026-11-18',
                                                                  '-infinity', 'infinity')""").fetchone()["n"] > 0


def test_solo_quedan_las_firmas_nuevas_y_el_lector_las_ejecuta(lector):
    firmas = {f["proname"]: f["argumentos"] for f in lector.execute("""
        SELECT p.proname, pg_get_function_arguments(p.oid) AS argumentos
          FROM pg_proc p
         WHERE p.pronamespace = 'reportes'::regnamespace AND p.proname IN ('ventas', 'perdidas')
    """).fetchall()}
    esperado = ("desde date, hasta date, llegada_desde timestamp with time zone DEFAULT NULL::timestamp with time zone, "
                "llegada_hasta timestamp with time zone DEFAULT NULL::timestamp with time zone")
    assert firmas == {"ventas": esperado, "perdidas": esperado}
    f = lector.execute("""
        SELECT to_regprocedure('reportes.ventas(date, date)') IS NULL AS sin_ventas_vieja,
               to_regprocedure('reportes.perdidas(date, date)') IS NULL AS sin_perdidas_vieja,
               has_function_privilege(current_user, 'reportes.ventas(date, date, timestamptz, timestamptz)', 'EXECUTE') AS ventas,
               has_function_privilege(current_user, 'reportes.perdidas(date, date, timestamptz, timestamptz)', 'EXECUTE') AS perdidas,
               has_table_privilege(current_user, 'public.inventario_movimientosalida', 'SELECT') AS lee_la_tabla
    """).fetchone()
    assert f == {"sin_ventas_vieja": True, "sin_perdidas_vieja": True, "ventas": True, "perdidas": True,
                 "lee_la_tabla": False}


# ---------------------------------------------------------------- A18 · límites del calendario

MENSAJE_RANGO = "reportes, rango de fechas no válido"
HOY = date(2026, 11, 18)  # el día D de los casos de referencia

# (desde, hasta): lo que no es un rango de calendario.
RANGOS_INVALIDOS = {
    "desde nulo": (None, HOY),
    "hasta nulo": (HOY, None),
    "los dos nulos": (None, None),
    "desde menos infinito": ("-infinity", HOY),
    "hasta infinito": (HOY, "infinity"),
    "todo el historial": ("-infinity", "infinity"),
    "desde infinito": ("infinity", "infinity"),
    "al revés": (HOY, date(2026, 11, 17)),
    "367 días": (date(2025, 11, 17), HOY),
    "diez años": (date(2016, 11, 18), HOY),
}

MODOS_DE_PLAN = ["auto", "force_custom_plan", "force_generic_plan"]


def _error_de_rango(con, ejecutar_algo) -> psycopg.Error:
    """Ejecuta algo que debe fallar por el rango y devuelve el error. La conexión sigue sirviendo."""
    with pytest.raises(psycopg.Error) as error:
        with con.transaction():
            ejecutar_algo()
    return error.value


def _es_el_error_propio(error, *valores) -> None:
    assert error.sqlstate == "22023", (error.sqlstate, str(error))
    assert isinstance(error, psycopg.errors.InvalidParameterValue)
    assert MENSAJE_RANGO in error.diag.message_primary
    # Un mensaje sin datos: ni los valores recibidos ni nada de la base.
    texto = str(error)
    for valor in valores:
        if valor is not None:
            assert str(valor) not in texto, valor
    assert not re.search(r"\d{4}-\d{2}-\d{2}|infinity", texto)
    assert error.diag.message_detail is None and error.diag.message_hint is None


def _lecturas_de_tablas(con) -> int:
    """Cuántas veces se ha empezado a leer una tabla de Audit App en esta transacción."""
    return con.execute("""
        SELECT COALESCE(sum(COALESCE(seq_scan, 0) + COALESCE(idx_scan, 0)), 0)::bigint AS n
          FROM pg_stat_xact_user_tables WHERE schemaname = 'public'
    """).fetchone()["n"]


@pytest.mark.parametrize("caso", sorted(RANGOS_INVALIDOS))
@pytest.mark.parametrize("consulta", ["resumen_por_dia", "resumen_por_semana", "para_revisar"])
def test_calendario_con_parametros_fuera_del_contrato(lector, consulta, caso):
    """La prueba del informe, con lo acordado: antes daba cero filas, 367 filas o un error ajeno
    (22008, al restar fechas infinitas). Ahora, siempre el mismo error propio."""
    desde, hasta = RANGOS_INVALIDOS[caso]
    error = _error_de_rango(lector, lambda: ejecutar(lector, consulta, desde=desde, hasta=hasta))
    _es_el_error_propio(error, desde, hasta)


@pytest.mark.parametrize("caso", sorted(RANGOS_INVALIDOS))
@pytest.mark.parametrize("abiertos", [True, False, None])
def test_la_funcion_para_revisar_rechaza_los_mismos_limites(lector, caso, abiertos):
    desde, hasta = RANGOS_INVALIDOS[caso]
    error = _error_de_rango(lector, lambda: lector.execute(
        "SELECT * FROM reportes.para_revisar(%s, %s, %s)", (desde, hasta, abiertos)).fetchall())
    _es_el_error_propio(error, desde, hasta)


@pytest.mark.parametrize("modo", MODOS_DE_PLAN)
def test_los_limites_se_validan_antes_de_leer_ninguna_tabla(dueno, modo):
    """Con el plan hecho para esos valores, Postgres rechaza el rango al planificar; con el plan
    genérico, al empezar a ejecutar. En los dos casos, antes de abrir una sola tabla."""
    dueno.execute(psycopg.sql.SQL("SET LOCAL plan_cache_mode = {}").format(psycopg.sql.Identifier(modo)))
    ay.salida(dueno, 1, HOY, "venta", 1, precio="1.00")
    assert len(ejecutar(dueno, "resumen_por_dia", desde=HOY, hasta=HOY)) == 1  # deja el plan en la sesión
    assert ejecutar(dueno, "para_revisar", desde=HOY, hasta=HOY)
    leidas = _lecturas_de_tablas(dueno)
    assert leidas > 0  # el contador cuenta
    por_dia = consultas.cargar("resumen_por_dia")
    por_semana = consultas.cargar("resumen_por_semana")
    revisar = consultas.cargar("para_revisar")
    for desde, hasta in RANGOS_INVALIDOS.values():
        valores = dict(desde=desde, hasta=hasta)
        for _ in range(7):  # psycopg prepara la sentencia a la quinta; con plan genérico, ya no se replanifica
            for consulta in (por_dia, por_semana, revisar):
                error = _error_de_rango(dueno, lambda: dueno.execute(consulta.sql, valores, prepare=True))
                _es_el_error_propio(error, desde, hasta)
        error = _error_de_rango(dueno, lambda: dueno.execute(
            "SELECT * FROM reportes.para_revisar(%s, %s)", (desde, hasta)))
        _es_el_error_propio(error, desde, hasta)
    assert _lecturas_de_tablas(dueno) == leidas
    # Y un rango válido sigue leyendo, con el mismo plan.
    assert len(dueno.execute(por_dia.sql, dict(desde=HOY, hasta=HOY), prepare=True).fetchall()) == 1
    assert _lecturas_de_tablas(dueno) > leidas


@pytest.mark.parametrize("modo", MODOS_DE_PLAN)
def test_un_rango_valido_no_tropieza_con_la_validacion(dueno, modo):
    """El texto del error no se evalúa al planificar: con cualquier modo de plan y repitiendo la
    misma sentencia preparada, los rangos válidos responden."""
    dueno.execute(psycopg.sql.SQL("SET LOCAL plan_cache_mode = {}").format(psycopg.sql.Identifier(modo)))
    por_dia = consultas.cargar("resumen_por_dia")
    revisar = consultas.cargar("para_revisar")
    for dias in (1, 2, 7, 31, 365, 366, 1, 366, 1, 30):
        valores = dict(desde=HOY - timedelta(days=dias - 1), hasta=HOY)
        filas = dueno.execute(por_dia.sql, valores, prepare=True).fetchall()
        assert [f["fecha"] for f in filas] == [
            valores["desde"] + timedelta(days=n) for n in range(dias)]
        assert sum(f["con_datos"] for f in filas) == 1 and filas[-1]["vendio"] == Decimal("575.00")
        assert len(dueno.execute(revisar.sql, valores, prepare=True).fetchall()) == 4
        assert len(dueno.execute("SELECT 1 FROM reportes.para_revisar(%s, %s, false)",
                                 (valores["desde"], valores["hasta"]), prepare=True).fetchall()) >= 4


def test_el_limite_son_366_dias_contando_los_dos_extremos(lector):
    un_anio_bisiesto = dict(desde=date(2028, 1, 1), hasta=date(2028, 12, 31))
    assert len(ejecutar(lector, "resumen_por_dia", **un_anio_bisiesto)) == 366
    assert ejecutar(lector, "para_revisar", **un_anio_bisiesto) is not None
    uno_mas = dict(desde=date(2027, 12, 31), hasta=date(2028, 12, 31))
    for consulta in ("resumen_por_dia", "para_revisar"):
        _es_el_error_propio(_error_de_rango(lector, lambda: ejecutar(lector, consulta, **uno_mas)))


def test_para_revisar_falla_aunque_no_haya_nada_que_devolver(dueno):
    """El error no depende de los datos: sin una sola fila que mirar, el rango se rechaza igual."""
    for tabla in ("inventario_discrepanciainventario", "inventario_conteofisico", "inventario_correccionhistorial",
                  "inventario_movimientosalida", "inventario_lotecompra"):
        dueno.execute(psycopg.sql.SQL("DELETE FROM public.{}").format(psycopg.sql.Identifier(tabla)))
    assert dueno.execute("SELECT count(*) AS n FROM reportes.para_revisar(%s, %s)", (HOY, HOY)).fetchone()["n"] == 0
    for desde, hasta in RANGOS_INVALIDOS.values():
        error = _error_de_rango(dueno, lambda: dueno.execute(
            "SELECT * FROM reportes.para_revisar(%s, %s, false)", (desde, hasta)))
        _es_el_error_propio(error, desde, hasta)
        _es_el_error_propio(_error_de_rango(dueno, lambda: ejecutar(dueno, "resumen_por_dia", desde=desde, hasta=hasta)))


def test_la_via_del_historial_sigue_abierta_donde_hace_falta(lector):
    """`ventas`, `perdidas`, `resumen_diario` y `compras` no generan un calendario: aceptan infinitos,
    y es lo que usan el primer día con datos del PDF a pedido, los registros atrasados, las
    pérdidas confirmadas después y la comprobación de la migración."""
    from reporte.datos import CONSULTA_PRIMER_DIA

    assert lector.execute(CONSULTA_PRIMER_DIA).fetchone()["primer_dia"] == HOY
    todo = lector.execute("SELECT count(*) AS n FROM reportes.resumen_diario('-infinity', 'infinity')").fetchone()["n"]
    assert todo == 1
    assert lector.execute("SELECT count(*) AS n FROM reportes.ventas('-infinity', 'infinity')").fetchone()["n"] > 0
    assert lector.execute("SELECT count(*) AS n FROM reportes.perdidas('-infinity', %s::date - 1)",
                          (HOY,)).fetchone()["n"] == 0
    assert lector.execute("SELECT count(*) AS n FROM reportes.compras('-infinity')").fetchone()["n"] == 2
    assert ejecutar(lector, "registros_tardios", antes_de=HOY, desde_registro="2026-11-18 06:45-06",
                    hasta_registro="2026-11-19 06:45-06") == []
    assert ejecutar(lector, "confirmadas_despues", desde_evento=HOY, hasta_evento=HOY) == []
    # Más de 366 días con nombre y apellido también: son rangos, no calendarios.
    assert len(ejecutar(lector, "resumen", desde=date(2020, 1, 1), hasta=date(2030, 12, 31))) == 1


def test_el_texto_del_error_es_el_mismo_en_la_funcion_y_en_la_consulta():
    """Un solo texto fijo, que no empieza por un número (pg_size_bytes lo tomaría por un tamaño)."""
    patron = re.compile(r"'(reportes, rango de fechas no válido[^']*)'")
    en_funcion = patron.findall(REPORTES.read_text(encoding="utf-8"))
    en_consulta = patron.findall(consultas.cargar("resumen_por_dia").texto)
    assert len(en_funcion) == 1 and en_funcion == en_consulta
    assert patron.findall(consultas.cargar("ventas_por_dia").texto) == en_funcion  # 001 T43
    assert patron.findall(consultas.cargar("resumen_por_semana").texto) == en_funcion  # 005
    assert en_funcion[0].startswith(MENSAJE_RANGO) and ":" not in en_funcion[0] and "%" not in en_funcion[0]


# ---------------------------------------------------------------- 001 T43 · ventas_por_dia.sql, los mismos límites

# Las dos formas de pedirla: por productos base y por categorías.
LISTAS = {
    "productos": dict(producto_base_ids=[1], categoria_ids=None),
    "categorías": dict(producto_base_ids=None, categoria_ids=[1]),
}


@pytest.mark.parametrize("lista", sorted(LISTAS))
@pytest.mark.parametrize("caso", sorted(RANGOS_INVALIDOS))
def test_ventas_por_dia_rechaza_los_mismos_limites(lector, caso, lista):
    desde, hasta = RANGOS_INVALIDOS[caso]
    error = _error_de_rango(lector, lambda: ejecutar(lector, "ventas_por_dia", desde=desde, hasta=hasta,
                                                     **LISTAS[lista]))
    _es_el_error_propio(error, desde, hasta)


@pytest.mark.parametrize("modo", MODOS_DE_PLAN)
def test_ventas_por_dia_valida_antes_de_leer_ninguna_tabla(dueno, modo):
    dueno.execute(psycopg.sql.SQL("SET LOCAL plan_cache_mode = {}").format(psycopg.sql.Identifier(modo)))
    ay.salida(dueno, 1, HOY, "venta", 1, precio="1.00")
    por_dia = consultas.cargar("ventas_por_dia")
    for lista in LISTAS.values():
        valido = dict(desde=HOY, hasta=HOY, **lista)
        assert len(dueno.execute(por_dia.sql, valido, prepare=True).fetchall()) == 1  # deja el plan en la sesión
        leidas = _lecturas_de_tablas(dueno)
        assert leidas > 0
        for desde, hasta in RANGOS_INVALIDOS.values():
            valores = dict(desde=desde, hasta=hasta, **lista)
            for _ in range(7):  # psycopg prepara la sentencia a la quinta
                error = _error_de_rango(dueno, lambda: dueno.execute(por_dia.sql, valores, prepare=True))
                _es_el_error_propio(error, desde, hasta)
        assert _lecturas_de_tablas(dueno) == leidas
        assert len(dueno.execute(por_dia.sql, valido, prepare=True).fetchall()) == 1
        assert _lecturas_de_tablas(dueno) > leidas


@pytest.mark.parametrize("lista", sorted(LISTAS))
def test_ventas_por_dia_admite_366_dias_y_no_367(lector, lista):
    bisiesto = dict(desde=date(2028, 1, 1), hasta=date(2028, 12, 31), **LISTAS[lista])
    assert len(ejecutar(lector, "ventas_por_dia", **bisiesto)) == 366
    uno_mas = bisiesto | dict(desde=date(2027, 12, 31))
    _es_el_error_propio(_error_de_rango(lector, lambda: ejecutar(lector, "ventas_por_dia", **uno_mas)))


# ---------------------------------------------------------------- con la 1.2.0, cada hallazgo seguía ahí
#
# Las pruebas de arriba fallan con la 1.2.0. Aquí queda escrito cómo: se vuelve a ella con la
# reversión, dentro de la transacción de la prueba, y se ve lo que encontró el informe. A10 y la
# parte de A18 de `resumen_por_dia.sql` son solo de las consultas (no dependen de la versión de
# las funciones): se comprobaron corriendo este archivo contra el código de la 1.2.0.


@pytest.mark.parametrize("origen", ["venta", "merma", "correccion"])
def test_con_la_1_2_0_un_importe_grande_tumbaba_el_rango(dueno, origen):
    """A11."""
    a_la_1_2_0(dueno)
    unidades, precio = 2_000_000, "500000.00"
    if origen == "correccion":
        cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                            {"tipo": "venta", "cantidad": unidades, "precio_venta_unitario": precio}, None, "Prueba", GT)
        leer = lambda: revision(dueno, f"correccion:{cid}")  # noqa: E731
    else:
        ay.salida(dueno, 1, D, origen, unidades, precio=precio, costo=precio)
        leer = lambda: dueno.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (D, D)).fetchall()  # noqa: E731
    with pytest.raises(psycopg.errors.NumericValueOutOfRange):
        with dueno.transaction():
            leer()
    migrar_a_1_3_0(dueno)
    assert leer()


def test_con_la_1_2_0_seis_niveles_y_un_ciclo_se_valoraban_mal(dueno):
    """A14: a seis niveles, Q0.00 aunque la raíz tuviera lotes; en un ciclo, con las compras del
    propio producto, como si fuera una raíz."""
    lejano = _faltante(dueno, _cadena(dueno, 6))
    a, _ = _ciclo(dueno)
    en_ciclo = _faltante(dueno, a)
    a_la_1_2_0(dueno)
    assert revision(dueno, lejano)["monto"] == Decimal("0.00")
    assert revision(dueno, en_ciclo)["monto"] == Decimal("4.00")
    migrar_a_1_3_0(dueno)
    assert revision(dueno, lejano)["monto"] == Decimal("4.00")
    assert revision(dueno, en_ciclo)["monto"] is None


def test_con_la_1_2_0_los_limites_de_llegada_no_existian(dueno):
    """A15: sin esos parámetros, la única forma de acotar por llegada era filtrar afuera."""
    a_la_1_2_0(dueno)
    for funcion in ("ventas", "perdidas"):
        with pytest.raises(psycopg.errors.UndefinedFunction):
            with dueno.transaction():
                dueno.execute(f"SELECT * FROM reportes.{funcion}('-infinity', 'infinity', now(), now())")


@pytest.mark.parametrize("caso", sorted(RANGOS_INVALIDOS))
def test_con_la_1_2_0_para_revisar_aceptaba_cualquier_rango(dueno, caso):
    """A18: ningún límite se rechazaba. Con un nulo devolvía lo abierto; con el historial, todo."""
    desde, hasta = RANGOS_INVALIDOS[caso]
    a_la_1_2_0(dueno)
    filas = dueno.execute("SELECT * FROM reportes.para_revisar(%s, %s, true)", (desde, hasta)).fetchall()
    assert len(filas) >= 1  # como poco, el faltante sin revisar de los casos de referencia
    migrar_a_1_3_0(dueno)
    error = _error_de_rango(dueno, lambda: dueno.execute(
        "SELECT * FROM reportes.para_revisar(%s, %s, true)", (desde, hasta)))
    _es_el_error_propio(error, desde, hasta)


# ---------------------------------------------------------------- A15 · la medición (a pedido)


@pytest.mark.skipif(os.environ.get("MEDIR_A15") != "1",
                    reason="Medición de A15 sobre 200 000 movimientos: se corre a mano con MEDIR_A15=1 y -s.")
def test_medicion_de_las_ventanas_cortas_sobre_un_historico_grande(dueno):
    """EXPLAIN (ANALYZE, BUFFERS) de las dos consultas, antes (1.2.0, leyendo la función entera) y
    después (1.3.0), sobre un histórico sintético de 200 000 movimientos en dos años. Imprime la
    tabla; lo único que exige es que las filas sean las mismas y que la función arme muchas menos."""
    import json

    dueno.execute("SET LOCAL statement_timeout = 0")
    # Tres usuarios para el nombre de quien registró. Dos años de movimientos: 80 % ventas, 12 % mermas
    # y 8 % ajustes (faltantes confirmados). Casi todo llega el mismo día; 3 de cada 50 (una venta, una
    # merma y un ajuste), de uno a seis días tarde.
    dueno.execute("""
        INSERT INTO public.inventario_movimientosalida
               (id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot, motivo,
                creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
        SELECT 1000000 + n,
               (DATE '2025-01-01' + (n / 274))::date,
               CASE WHEN n % 25 < 20 THEN 'venta' WHEN n % 25 < 23 THEN 'merma' ELSE 'ajuste' END,
               1 + n % 6,
               20.00 + (n % 40),
               8.00 + (n % 15),
               CASE WHEN n % 25 BETWEEN 20 AND 22 THEN 'A15' END,
               (DATE '2025-01-01' + (n / 274))::timestamp AT TIME ZONE 'America/Guatemala'
                 + make_interval(hours => 12 + n % 11, mins => n % 60)
                 + CASE WHEN n % 50 IN (7, 21, 23) THEN make_interval(days => 1 + n % 6) ELSE interval '0' END,
               1 + n % 3,
               1 + n % 3,
               gen_random_uuid(),
               (DATE '2025-01-01' + (n / 274))::timestamp AT TIME ZONE 'America/Guatemala'
                 + make_interval(hours => 12 + n % 11, mins => n % 60),
               false
          FROM generate_series(0, 199999) AS g(n)
    """)
    dueno.execute("ANALYZE public.inventario_movimientosalida")
    total = dueno.execute("SELECT count(*) AS n FROM public.inventario_movimientosalida").fetchone()["n"]
    assert total >= 200_000

    tardios = dict(antes_de=date(2026, 12, 1), desde_registro="2026-12-01 06:45-06",
                   hasta_registro="2026-12-02 06:45-06")
    confirmadas = dict(desde_evento=date(2026, 12, 1), hasta_evento=date(2026, 12, 1))
    casos = [("registros_tardios", TARDIOS_ANTES, tardios, ("ventas", "perdidas")),
             ("confirmadas_despues", CONFIRMADAS_ANTES, confirmadas, ("perdidas",))]

    def medir(consulta: str, valores: dict, funciones) -> dict:
        mejor = None
        for _ in range(5):  # la mejor de cinco, con los datos ya en memoria
            raiz = dueno.execute("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + consulta, valores).fetchone()["QUERY PLAN"][0]
            plan = raiz["Plan"]
            lecturas = [n for n in _nodos(plan) if n.get("Function Name") in funciones]
            m = {
                "ms": raiz["Execution Time"],
                "filas_que_arma_la_funcion": sum(_entrego(n) for n in lecturas),
                "filas_descartadas_despues": sum(n.get("Rows Removed by Filter", 0) for n in lecturas),
                "buffers": plan.get("Shared Hit Blocks", 0) + plan.get("Shared Read Blocks", 0),
                "temporales": plan.get("Temp Written Blocks", 0),
            }
            mejor = m if mejor is None or m["ms"] < mejor["ms"] else mejor
        return mejor

    from reporte import consultas as cs

    a_la_1_2_0(dueno)
    antes = {n: (medir(sql, v, f), dueno.execute(sql, v).fetchall()) for n, sql, v, f in casos}
    migrar_a_1_3_0(dueno)
    ahora = {n: (medir(cs.cargar(n).sql, v, f), ejecutar(dueno, n, **v)) for n, _, v, f in casos}

    print(f"\nA15 · {total} movimientos en public.inventario_movimientosalida")
    for nombre, _, _, _ in casos:
        (m_antes, filas_antes), (m_ahora, filas_ahora) = antes[nombre], ahora[nombre]
        assert filas_ahora == filas_antes and filas_ahora, nombre
        assert m_ahora["filas_que_arma_la_funcion"] * 20 < m_antes["filas_que_arma_la_funcion"], nombre
        print(f"  {nombre}: {len(filas_ahora)} filas de resultado, las mismas antes y después")
        print("    antes   (1.2.0): " + json.dumps(m_antes, ensure_ascii=False))
        print("    después (1.3.0): " + json.dumps(m_ahora, ensure_ascii=False))
