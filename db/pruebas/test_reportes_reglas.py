"""Reglas del contrato que los 9 casos de referencia no alcanzan a cubrir.

Existencias con negativos y derivados, costo promedio con redondeo «mitad al
par», cada tipo de `para_revisar`, la decisión D3 y la normalización de texto.
Cada prueba arma su caso dentro de una transacción que se deshace.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

import reportes_ayudas as ay
import reportes_referencia as ref
from reportes_base import DIA_D

D = dt.date.fromisoformat(DIA_D)
GT = dt.timezone(dt.timedelta(hours=-6))


def _existencias(con, *ids):
    filas = con.execute(
        "SELECT * FROM reportes.existencias() WHERE producto_id = ANY(%s)", (list(ids),)
    ).fetchall()
    return {f["producto_id"]: f for f in filas}


def _revisar(con, desde, hasta, abiertos=True):
    return con.execute(
        "SELECT * FROM reportes.para_revisar(%s, %s, %s) WHERE producto LIKE 'zz%%' OR referencia LIKE 'correccion:%%'",
        (desde, hasta, abiertos),
    ).fetchall()


# ---------------------------------------------------------------- existencias


@pytest.mark.parametrize(
    ("existencias_base", "factor", "esperado"),
    [
        (-7, 6, -2),  # la división entera de Postgres daría −1
        (-12, 6, -2),
        (-1, 6, -1),  # la de Postgres daría 0
        (-1, 1, -1),
        (0, 6, 0),
        (5, 6, 0),
        (6, 6, 1),
        (71, 6, 11),
        (-13, 24, -1),
        (1000001, 7, 142857),
    ],
)
def test_alcanza_para_redondea_hacia_abajo_como_python(dueno, existencias_base, factor, esperado):
    assert existencias_base // factor == esperado  # así lo calcula stock_teorico()
    cat = ay.categoria(dueno, "zz piso")
    base = ay.producto(dueno, "zz piso base", cat)
    derivado = ay.producto(dueno, "zz piso paquete", cat, base=base, factor=factor)
    if existencias_base >= 0:
        ay.compra(dueno, base, D, existencias_base, "1.00")
    else:
        ay.salida(dueno, base, D, "venta", -existencias_base, precio="1.00")
    filas = _existencias(dueno, base, derivado)
    assert filas[base]["existencias"] == existencias_base
    assert filas[base]["alcanza_para"] is None
    assert filas[derivado]["existencias"] is None
    assert filas[derivado]["alcanza_para"] == esperado


def test_todas_las_salidas_de_un_derivado_descuentan_de_su_base_con_su_factor(dueno):
    cat = ay.categoria(dueno, "zz derivados")
    base = ay.producto(dueno, "zz base", cat)
    cubeta = ay.producto(dueno, "zz cubeta", cat, base=base, factor=8)
    oferta = ay.producto(dueno, "zz oferta", cat, base=base, factor=2, activo=False)
    ay.compra(dueno, base, D, 100, "5.00")
    ay.compra(dueno, base, D, 20, "6.00")
    ay.salida(dueno, base, D, "venta", 10, precio="9.00")
    ay.salida(dueno, base, D, "ajuste", -3)  # sobrante: suma existencias
    ay.salida(dueno, cubeta, D, "venta", 3, precio="60.00")
    ay.salida(dueno, cubeta, D, "merma", 1)
    ay.salida(dueno, cubeta, D, "ajuste", -1)
    ay.salida(dueno, oferta, D, "venta", 5, precio="15.00")  # producto inactivo: cuenta igual
    # 120 − (10 − 3) − (3 + 1 − 1) × 8 − 5 × 2 = 79
    filas = _existencias(dueno, base, cubeta, oferta)
    assert filas[base]["existencias"] == 79
    assert filas[cubeta]["alcanza_para"] == 9
    assert filas[oferta]["alcanza_para"] == 39
    assert filas[oferta]["activo"] is False


def test_las_existencias_usan_el_factor_actual_para_toda_la_historia(dueno):
    cat = ay.categoria(dueno, "zz factor")
    base = ay.producto(dueno, "zz factor base", cat)
    cubeta = ay.producto(dueno, "zz factor cubeta", cat, base=base, factor=6)
    ay.compra(dueno, base, D, 100, "5.00")
    ay.salida(dueno, cubeta, D, "venta", 2, precio="60.00")
    assert _existencias(dueno, base)[base]["existencias"] == 88
    dueno.execute("UPDATE public.inventario_producto SET factor_equivalencia = 8 WHERE id = %s", (cubeta,))
    assert _existencias(dueno, base)[base]["existencias"] == 84
    unidades = dueno.execute(
        "SELECT unidades_base FROM reportes.ventas(%s, %s) WHERE producto_id = %s", (D, D, cubeta)
    ).fetchone()
    assert unidades["unidades_base"] == 16


def test_datos_que_audit_app_no_deja_crear_no_tumban_la_funcion(dueno):
    """Factor 0 y derivado de un derivado: `clean()` los impide, pero la base no."""
    cat = ay.categoria(dueno, "zz raros")
    base = ay.producto(dueno, "zz raro base", cat)
    cero = ay.producto(dueno, "zz raro factor cero", cat, base=base, factor=0)
    medio = ay.producto(dueno, "zz raro medio", cat, base=base, factor=6)
    nieto = ay.producto(dueno, "zz raro nieto", cat, base=medio, factor=2)
    ay.compra(dueno, base, D, 50, "5.00")
    ay.compra(dueno, medio, D, 999, "5.00")  # compra sobre un derivado: stock_teorico() la ignora
    ay.salida(dueno, medio, D, "venta", 2, precio="1.00")
    ay.salida(dueno, nieto, D, "venta", 4, precio="1.00")  # no es derivado directo del base: no lo descuenta
    filas = _existencias(dueno, base, cero, medio, nieto)
    assert filas[base]["existencias"] == 50 - 2 * 6
    assert filas[cero]["alcanza_para"] is None  # en Audit App sería una división por cero
    assert filas[medio]["alcanza_para"] == 38 // 6
    assert filas[nieto]["alcanza_para"] == (38 // 6) // 2
    assert filas[medio]["existencias"] is None

    # Un producto que es su propio base (ciclo) no cuelga la consulta.
    ciclo = ay.producto(dueno, "zz raro ciclo", cat)
    dueno.execute("UPDATE public.inventario_producto SET producto_base_id = id WHERE id = %s", (ciclo,))
    fila = _existencias(dueno, ciclo)[ciclo]
    assert fila["existencias"] is None and fila["alcanza_para"] is None


def test_ultimo_conteo_es_el_mas_reciente_por_fecha_y_hora(dueno):
    cat = ay.categoria(dueno, "zz conteos")
    prod = ay.producto(dueno, "zz conteos", cat)
    ay.conteo(dueno, prod, "2026-10-01", 10, ocurrido_en="2026-10-01 09:00:00-06")
    ay.conteo(dueno, prod, "2026-10-05", 30, ocurrido_en="2026-10-05 08:00:00-06")
    ay.conteo(dueno, prod, "2026-10-05", 31, ocurrido_en="2026-10-05 22:00:00-06")
    ay.conteo(dueno, prod, "2026-10-03", 20, ocurrido_en="2026-10-03 23:00:00-06")
    fila = _existencias(dueno, prod)[prod]
    assert fila["ultimo_conteo_fecha"] == dt.date(2026, 10, 5)
    assert fila["ultimo_conteo_cantidad"] == 31
    assert fila["ultimo_conteo_ocurrido_en"] == dt.datetime(2026, 10, 5, 22, 0, tzinfo=GT)


# ---------------------------------------------------------------- costo promedio


@pytest.mark.parametrize(
    ("lotes", "esperado"),
    [
        ([(1, "12.34"), (1, "12.35")], "12.34"),  # 12.345 exacto: mitad al par → baja (round() daría 12.35)
        ([(1, "12.35"), (1, "12.36")], "12.36"),  # 12.355 exacto: mitad al par → sube
        ([(1, "0.01"), (1, "0.02")], "0.02"),  # 0.015 → 0.02
        ([(1, "0.02"), (1, "0.03")], "0.02"),  # 0.025 → 0.02
        ([(3, "10.00"), (1, "0.00"), (2, "0.00")], "5.00"),
        ([(1, "10.00"), (1, "10.00"), (1, "10.01")], "10.00"),  # 10.00333…
        ([(2, "10.00"), (1, "10.02")], "10.01"),  # 10.00666…
        ([(100, "12.00")], "12.00"),
        ([(7, "3.33"), (5, "9.99"), (11, "0.07")], "3.22"),  # 74.03 ÷ 23 = 3.2187…
        ([(0, "50.00")], "0.00"),  # sin unidades: 0.00
        ([], "0.00"),  # sin compras: 0.00
    ],
)
def test_costo_promedio_redondea_igual_que_audit_app(dueno, lotes, esperado):
    cat = ay.categoria(dueno, "zz costo")
    prod = ay.producto(dueno, "zz costo", cat)
    for cantidad, costo in lotes:
        ay.compra(dueno, prod, "2026-10-01", cantidad, costo)
    ay.compra(dueno, prod, "2026-10-09", 500, "99.99")  # posterior al conteo: no cuenta
    conteo = ay.conteo(dueno, prod, "2026-10-08", 0)
    ay.discrepancia(dueno, conteo, prod, contado=0, teorico=7)

    # La cuenta de Audit App, con Decimal y su redondeo por defecto.
    motor = ref.Motor(
        [(prod, None, 1)],
        [(prod, dt.date(2026, 10, 1), c, Decimal(k)) for c, k in lotes],
        [],
    )
    assert motor.costo_promedio(prod, dt.date(2026, 10, 8)) == Decimal(esperado)

    fila = _revisar(dueno, "2026-10-08", "2026-10-08")[0]
    assert fila["tipo"] == "faltante_sin_revisar"
    assert fila["cantidad"] == 7
    assert fila["detalle"]["costo_unitario"] == esperado
    assert fila["monto"] == 7 * Decimal(esperado)


def test_el_costo_de_un_derivado_es_el_de_su_base_por_el_factor(dueno):
    cat = ay.categoria(dueno, "zz costo derivado")
    base = ay.producto(dueno, "zz costo base", cat)
    cubeta = ay.producto(dueno, "zz costo cubeta", cat, base=base, factor=6)
    ay.compra(dueno, base, "2026-10-01", 1, "12.34")
    ay.compra(dueno, base, "2026-10-01", 1, "12.35")
    conteo = ay.conteo(dueno, cubeta, "2026-10-08", 1)
    ay.discrepancia(dueno, conteo, cubeta, contado=1, teorico=3)
    fila = _revisar(dueno, "2026-10-08", "2026-10-08")[0]
    assert fila["detalle"]["costo_unitario"] == "74.04"  # 12.34 × 6
    assert fila["monto"] == Decimal("148.08")


# ---------------------------------------------------------------- para_revisar


def _caso_conteo(dueno, nombre, **discrepancia):
    cat = ay.categoria(dueno, nombre)
    prod = ay.producto(dueno, nombre, cat)
    ay.compra(dueno, prod, "2026-10-01", 100, "4.50")
    por = ay.usuario(dueno, nombre.replace(" ", "_"), "Quien", "Cuenta")
    conteo = ay.conteo(dueno, prod, "2026-10-08", discrepancia["contado"], por=por,
                       ocurrido_en="2026-10-08 22:15:00-06")
    did = ay.discrepancia(dueno, conteo, prod, **discrepancia)
    return prod, did


def test_sobrante_sin_revisar(dueno):
    _, did = _caso_conteo(dueno, "zz sobrante pendiente", contado=12, teorico=10)
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert [(f["tipo"], f["cantidad"], f["monto"], f["abierto"]) for f in filas] == [
        ("sobrante_sin_revisar", 2, Decimal("9.00"), True)
    ]
    assert filas[0]["quien"] == "Quien Cuenta"
    assert filas[0]["dia"] == dt.date(2026, 10, 8)
    assert filas[0]["momento"] == dt.datetime(2026, 10, 8, 22, 15, tzinfo=GT)
    assert filas[0]["referencia"] == f"discrepancia:{did}"


def test_revisar_de_nuevo_usa_la_diferencia_recalculada_y_sale_junto_al_faltante(dueno):
    """Llegó un registro atrasado: el faltante de 9 pasó a 3 y hay que volver a mirarlo."""
    _, did = _caso_conteo(dueno, "zz recalculada", contado=61, teorico=70,
                          requiere_revision=True, recalculada=-3)
    filas = sorted(_revisar(dueno, "2026-10-08", "2026-10-08"), key=lambda f: f["tipo"])
    assert [f["tipo"] for f in filas] == ["faltante_sin_revisar", "revisar_de_nuevo"]
    assert {f["referencia"] for f in filas} == {f"discrepancia:{did}"}
    for f in filas:
        assert f["cantidad"] == 3  # la vigente, no la original de 9
        assert f["monto"] == Decimal("13.50")
        assert f["abierto"] is True
    assert filas[1]["detalle"]["diferencia"] == -3
    assert filas[1]["detalle"]["diferencia_original"] == -9


def test_una_diferencia_que_al_recalcular_quedo_en_cero_solo_pide_revisar_de_nuevo(dueno):
    _caso_conteo(dueno, "zz recalculada cero", contado=61, teorico=70, requiere_revision=True, recalculada=0)
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert [(f["tipo"], f["cantidad"], f["monto"]) for f in filas] == [("revisar_de_nuevo", 0, Decimal("0.00"))]


def test_faltante_reducido(dueno):
    """Faltaban 6 y solo se confirmaron 2: los otros 4 quedaron sin contar como pérdida."""
    por = ay.usuario(dueno, "zz_resuelve", "Rita", "Resuelve")
    _, did = _caso_conteo(dueno, "zz reducido", contado=64, teorico=70, estado="resuelta", confirmada=2,
                          nota="solo dos", resuelta_en="2026-10-10 23:30:00-06", resuelta_por=por)
    filas = _revisar(dueno, "2026-10-10", "2026-10-10")
    assert len(filas) == 1
    f = filas[0]
    assert f["tipo"] == "faltante_reducido"
    assert f["cantidad"] == 6
    assert f["monto"] == Decimal("18.00")  # (6 − 2) × 4.50
    assert f["detalle"]["cantidad_confirmada"] == 2
    assert f["quien"] == "Rita Resuelve"
    assert f["motivo"] == "solo dos"
    assert f["abierto"] is False
    # Su día es el de la resolución (el 10), no el del conteo (el 8).
    assert f["dia"] == dt.date(2026, 10, 10)
    assert _revisar(dueno, "2026-10-08", "2026-10-08") == []


@pytest.mark.parametrize(
    ("discrepancia", "motivo"),
    [
        (dict(contado=64, teorico=70, estado="resuelta", confirmada=6), "se confirmó completo"),
        (dict(contado=64, teorico=70, estado="resuelta", confirmada=9), "se confirmó de más"),
        (dict(contado=72, teorico=70, estado="resuelta", confirmada=-2), "sobrante confirmado"),
        (dict(contado=72, teorico=70, estado="resuelta", confirmada=0), "sobrante que no se ajustó"),
        (dict(contado=72, teorico=70, estado="descartada", confirmada=0), "sobrante descartado"),
    ],
)
def test_lo_que_no_va_a_para_revisar(dueno, discrepancia, motivo):
    _caso_conteo(dueno, "zz no va", resuelta_en="2026-10-08 23:00:00-06", **discrepancia)
    assert _revisar(dueno, "2026-10-01", "2026-10-31") == [], motivo


def test_faltante_resuelto_con_cero_cuenta_como_reducido(dueno):
    """«Revisado, no hay nada que ajustar» sobre un faltante: 0 de 6."""
    _caso_conteo(dueno, "zz reducido a cero", contado=64, teorico=70, estado="resuelta", confirmada=0,
                 resuelta_en="2026-10-08 23:00:00-06")
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert [(f["tipo"], f["cantidad"], f["monto"]) for f in filas] == [("faltante_reducido", 6, Decimal("27.00"))]


def test_registro_editado_dice_que_cambio(dueno):
    por = ay.usuario(dueno, "zz_edita", "Elsa", "Edita")
    antes = {"id": 55, "tipo": "venta", "fecha": "2026-10-08", "cantidad": 10, "precio_venta_unitario": "20.00",
             "costo_unitario_snapshot": "12.00", "producto": 1, "producto_nombre": "zz Gallo",
             "registrado_por": 2, "registrado_por_username": "mesero1", "motivo": None,
             "uuid": "no-debe-salir", "creado_en": "2026-10-08T20:00:00+00:00"}
    despues = dict(antes, cantidad=6, precio_venta_unitario="18.00", motivo="me equivoqué")
    cid = ay.correccion(dueno, "MovimientoSalida", 55, "edicion", antes, despues, "me equivoqué",
                        "2026-10-08 21:02:00-06", por)
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert len(filas) == 1
    f = filas[0]
    assert f["tipo"] == "registro_editado"
    assert f["producto"] == "zz Gallo"
    assert f["cantidad"] == 10  # la de antes del cambio
    assert f["monto"] is None
    assert f["quien"] == "Elsa Edita"
    assert f["motivo"] == "me equivoqué"
    assert f["referencia"] == f"correccion:{cid}"
    assert f["detalle"]["registro"] == "venta"
    assert f["detalle"]["cambios"] == ["cantidad", "precio_venta_unitario"]
    assert f["detalle"]["antes"]["cantidad"] == 10 and f["detalle"]["despues"]["cantidad"] == 6
    # Solo las claves de la lista blanca: ni uuid, ni ids, ni horas internas.
    assert set(f["detalle"]["antes"]) == {
        "tipo", "fecha", "cantidad", "precio_venta_unitario", "costo_unitario_snapshot",
        "producto_nombre", "registrado_por_username",
    }


@pytest.mark.parametrize(
    ("tipo_registro", "antes", "tipo", "registro", "cantidad", "monto"),
    [
        ("MovimientoSalida", {"tipo": "venta", "cantidad": 3, "precio_venta_unitario": "35.00",
                              "costo_unitario_snapshot": "10.00"}, "venta_eliminada", "venta", 3, "105.00"),
        ("MovimientoSalida", {"tipo": "merma", "cantidad": 4, "precio_venta_unitario": None,
                              "costo_unitario_snapshot": "12.00"}, "registro_eliminado", "merma", 4, "48.00"),
        ("MovimientoSalida", {"tipo": "ajuste", "cantidad": 6, "costo_unitario_snapshot": "12.00"},
         "registro_eliminado", "ajuste", 6, "72.00"),
        ("MovimientoSalida", {"tipo": "ajuste", "cantidad": -2, "costo_unitario_snapshot": "12.00"},
         "registro_eliminado", "ajuste", -2, None),
        ("LoteCompra", {"cantidad": 100, "costo_unitario": "12.00"}, "registro_eliminado", "compra", 100, None),
        ("ConteoFisico", {"cantidad_contada": 67}, "registro_eliminado", "conteo", None, None),
        ("MovimientoSalida", {"tipo": "venta", "cantidad": 3}, "venta_eliminada", "venta", 3, None),
        # Datos dañados: no deben tumbar el reporte.
        ("MovimientoSalida", {"tipo": "venta", "cantidad": "tres", "precio_venta_unitario": "caro"},
         "venta_eliminada", "venta", None, None),
        ("MovimientoSalida", {"tipo": "venta", "cantidad": 99999999999999, "precio_venta_unitario": "1e5"},
         "venta_eliminada", "venta", None, None),
        ("MovimientoSalida", ["no", "es", "un", "objeto"], "registro_eliminado", "salida", None, None),
        ("Otro", {}, "registro_eliminado", "otro", None, None),
    ],
)
def test_registros_eliminados(dueno, tipo_registro, antes, tipo, registro, cantidad, monto):
    ay.correccion(dueno, tipo_registro, 77, "eliminacion", antes, None, "prueba", "2026-10-08 23:00:00-06")
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert len(filas) == 1
    f = filas[0]
    assert (f["tipo"], f["detalle"]["registro"], f["cantidad"]) == (tipo, registro, cantidad)
    assert f["monto"] == (None if monto is None else Decimal(monto))
    assert f["quien"] is None  # la corrección quedó sin usuario
    assert "despues" not in f["detalle"] and "cambios" not in f["detalle"]


def test_las_notas_automaticas_no_van_a_para_revisar(dueno):
    ay.correccion(dueno, "MovimientoSalida", 88, "nota", {}, {"desfase_segundos": 600},
                  "Conflicto de orden menor", "2026-10-08 23:00:00-06")
    assert _revisar(dueno, "2026-10-08", "2026-10-08") == []


@pytest.mark.parametrize(
    ("instante", "dia"),
    [
        ("2026-10-08 23:59:59-06", dt.date(2026, 10, 8)),
        ("2026-10-09 00:00:00-06", dt.date(2026, 10, 9)),
        ("2026-10-09 05:59:59+00", dt.date(2026, 10, 8)),  # 23:59 en Guatemala
        ("2026-10-09 06:00:00+00", dt.date(2026, 10, 9)),  # medianoche en Guatemala
    ],
)
def test_el_dia_de_una_correccion_es_el_de_guatemala(dueno, instante, dia):
    ay.correccion(dueno, "MovimientoSalida", 99, "eliminacion", {"tipo": "venta", "cantidad": 1}, None,
                  "prueba", instante)
    for sesion in ("UTC", "Asia/Tokyo", "America/Guatemala"):
        dueno.execute(f"SET LOCAL TimeZone = '{sesion}'")  # la zona de la sesión no cambia el resultado
        filas = _revisar(dueno, dia, dia)
        assert [f["dia"] for f in filas] == [dia], sesion
        assert _revisar(dueno, dia - dt.timedelta(days=1), dia - dt.timedelta(days=1)) == []


def test_reloj_mal_puesto_en_compras_y_conteos(dueno):
    cat = ay.categoria(dueno, "zz reloj")
    prod = ay.producto(dueno, "zz reloj", cat)
    por = ay.usuario(dueno, "zz_reloj")
    compra = ay.compra(dueno, prod, "2026-10-08", 24, "9.00", por=por, reloj=True,
                       ocurrido_en="2026-10-08 23:00:00-06", creado_en="2026-10-08 15:00:00-06")
    conteo = ay.conteo(dueno, prod, "2026-10-08", 20, reloj=True)
    merma = ay.salida(dueno, prod, "2026-10-08", "merma", 2, reloj=True)
    ay.salida(dueno, prod, "2026-10-08", "venta", 1, precio="5.00")  # reloj bien: no sale
    filas = {f["referencia"]: f for f in _revisar(dueno, "2026-10-08", "2026-10-08")}
    assert set(filas) == {f"compra:{compra}", f"conteo:{conteo}", f"movimiento:{merma}"}
    assert all(f["tipo"] == "reloj_mal_puesto" and f["abierto"] is False for f in filas.values())
    assert filas[f"compra:{compra}"]["detalle"]["registro"] == "compra"
    assert filas[f"compra:{compra}"]["cantidad"] == 24
    assert filas[f"compra:{compra}"]["quien"] == "zz_reloj"
    assert filas[f"compra:{compra}"]["momento"] == dt.datetime(2026, 10, 8, 15, 0, tzinfo=GT)
    assert filas[f"conteo:{conteo}"]["cantidad"] == 20
    assert filas[f"movimiento:{merma}"]["detalle"]["registro"] == "merma"
    assert _revisar(dueno, "2026-10-09", "2026-10-09") == []


# ---------------------------------------------------------------- D3 y D1


def test_d3_el_faltante_confirmado_dias_despues_cuenta_en_la_fecha_del_conteo(dueno):
    """El conteo fue el lunes 16 y se confirmó el miércoles 18 por la noche."""
    cat = ay.categoria(dueno, "zz d3")
    prod = ay.producto(dueno, "zz d3", cat)
    lunes, miercoles = dt.date(2026, 11, 16), dt.date(2026, 11, 18)
    ajuste = ay.salida(dueno, prod, lunes, "ajuste", 5, costo="18.00", motivo="Ajuste confirmado",
                       ocurrido_en="2026-11-16 22:00:00-06", creado_en="2026-11-18 23:10:00-06")
    conteo = ay.conteo(dueno, prod, lunes, 5, ocurrido_en="2026-11-16 22:00:00-06", ajuste_id=ajuste)
    did = ay.discrepancia(dueno, conteo, prod, contado=5, teorico=10, estado="resuelta", confirmada=5,
                          ajuste_id=ajuste, resuelta_en="2026-11-18 23:10:00-06")

    del_lunes = dueno.execute(
        "SELECT * FROM reportes.perdidas(%s, %s) WHERE producto = 'zz d3'", (lunes, lunes)
    ).fetchall()
    assert len(del_lunes) == 1
    p = del_lunes[0]
    assert p["origen"] == "faltante_confirmado"
    assert p["fecha"] == lunes and p["fecha_conteo"] == lunes
    assert p["costo"] == Decimal("90.00")
    assert p["discrepancia_id"] == did
    assert p["confirmado_en"] == dt.datetime(2026, 11, 18, 23, 10, tzinfo=GT)

    # No se suma al miércoles, que es cuando se confirmó: sus totales siguen siendo los de referencia.
    dia = dueno.execute("SELECT perdida, ganancia FROM reportes.resumen_diario(%s, %s)", (miercoles, miercoles)).fetchone()
    assert (dia["perdida"], dia["ganancia"]) == (Decimal("120.00"), Decimal("146.00"))
    # Y sí en el lunes.
    dia = dueno.execute("SELECT perdida_faltantes, ganancia FROM reportes.resumen_diario(%s, %s)", (lunes, lunes)).fetchone()
    assert (dia["perdida_faltantes"], dia["ganancia"]) == (Decimal("90.00"), Decimal("-90.00"))


def test_un_ajuste_del_flujo_viejo_toma_la_fecha_del_conteo_sin_discrepancia(dueno):
    cat = ay.categoria(dueno, "zz ajuste viejo")
    prod = ay.producto(dueno, "zz ajuste viejo", cat)
    ajuste = ay.salida(dueno, prod, "2026-06-10", "ajuste", 2, costo="5.00", motivo="ajuste")
    ay.conteo(dueno, prod, "2026-06-09", 8, ajuste_id=ajuste)
    manual = ay.salida(dueno, prod, "2026-06-10", "ajuste", 1, costo="5.00", motivo="a mano")
    filas = {f["movimiento_id"]: f for f in dueno.execute(
        "SELECT * FROM reportes.perdidas('2026-06-10', '2026-06-10') WHERE producto = 'zz ajuste viejo'"
    ).fetchall()}
    assert filas[ajuste]["discrepancia_id"] is None
    assert filas[ajuste]["fecha_conteo"] == dt.date(2026, 6, 9)
    assert filas[manual]["discrepancia_id"] is None and filas[manual]["fecha_conteo"] is None


def test_d1_la_venta_despues_de_medianoche_pertenece_al_dia_de_su_fecha(dueno):
    """D1 = A: manda la columna `fecha`, aunque la hora del equipo diga otra cosa."""
    cat = ay.categoria(dueno, "zz d1")
    prod = ay.producto(dueno, "zz d1", cat)
    ay.salida(dueno, prod, "2026-10-09", "venta", 1, precio="20.00", ocurrido_en="2026-10-09 00:30:00-06")
    ay.salida(dueno, prod, "2026-10-08", "venta", 1, precio="20.00", ocurrido_en="2026-10-09 01:15:00-06")
    filas = dueno.execute(
        "SELECT fecha, jornada FROM reportes.ventas('2026-10-08', '2026-10-09') WHERE producto = 'zz d1' ORDER BY fecha"
    ).fetchall()
    assert [(f["fecha"].day, f["jornada"].day) for f in filas] == [(8, 8), (9, 9)]


def test_una_venta_sin_precio_suma_cero_y_no_rompe_nada(dueno):
    cat = ay.categoria(dueno, "zz sin precio")
    prod = ay.producto(dueno, "zz sin precio", cat)
    ay.salida(dueno, prod, "2026-07-20", "venta", 4, precio=None, costo="3.00")
    venta = dueno.execute("SELECT * FROM reportes.ventas('2026-07-20', '2026-07-20')").fetchone()
    assert venta["precio_unitario"] is None
    assert venta["importe"] == Decimal("0.00")
    dia = dueno.execute("SELECT * FROM reportes.resumen_diario('2026-07-20', '2026-07-20')").fetchone()
    assert (dia["vendio"], dia["costo"], dia["ganancia"]) == (Decimal("0.00"), Decimal("12.00"), Decimal("-12.00"))


# ---------------------------------------------------------------- normalizar


NOMBRES = [
    "Gallo", "Ron zacapà edicion", "MARINERO PEQUEÑO", "TACO DE  PUYASO", "Jäger", "PICOSITAS",
    "  Gallo\tlitro\n", "michelada modelo", "QUETZALTECA", "Ñandú Çedilla ÜBER", "CHEVICHE",
    "gaseosa personaL", "trago unid.", "Cubetazo gallo (x8)", "50% OFF", "a_b%c", "", "   ",
    "ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ", "áàäâãéèëêíìïîóòöôõúùüûñç", "Café\r\nolé", "Æsir ß ø",
]


@pytest.mark.parametrize("nombre", NOMBRES)
def test_normalizar_es_igual_en_sql_y_en_python(lector, nombre):
    resultado = lector.execute("SELECT reportes.normalizar(%s) AS n", (nombre,)).fetchone()["n"]
    assert resultado == ref.normalizar(nombre)
    # Aplicarla dos veces no cambia nada.
    assert lector.execute("SELECT reportes.normalizar(%s) AS n", (resultado,)).fetchone()["n"] == resultado


def test_normalizar_ejemplos_del_contrato(lector):
    for entrada, salida in [
        ("Ron zacapà edicion", "ron zacapa edicion"),
        ("MARINERO PEQUEÑO", "marinero pequeno"),
        ("TACO DE  PUYASO", "taco de puyaso"),
    ]:
        assert lector.execute("SELECT reportes.normalizar(%s) AS n", (entrada,)).fetchone()["n"] == salida
    assert lector.execute("SELECT reportes.normalizar(NULL) AS n").fetchone()["n"] is None


def test_nombre_busqueda_usa_esa_normalizacion(dueno):
    cat = ay.categoria(dueno, "zz busqueda")
    ay.producto(dueno, "ZZ  Ron Zacapà   Edición", cat)
    fila = dueno.execute(
        "SELECT nombre, nombre_busqueda FROM reportes.productos() WHERE nombre LIKE 'ZZ%%'", ()
    ).fetchone()
    assert fila["nombre"] == "ZZ  Ron Zacapà   Edición"
    assert fila["nombre_busqueda"] == "zz ron zacapa edicion"


# ---------------------------------------------------------------- base vacía


def test_con_la_base_vacia_ninguna_funcion_falla(dueno):
    for tabla in ("inventario_discrepanciainventario", "inventario_conteofisico",
                  "inventario_movimientosalida", "inventario_lotecompra",
                  "inventario_correccionhistorial", "inventario_producto", "inventario_categoria", "auth_user"):
        dueno.execute(f"DELETE FROM public.{tabla}")
    assert dueno.execute("SELECT * FROM reportes.corte_datos()").fetchall() == [
        {"ultimo_en_servidor": None, "ultimo_ocurrido_en": None}
    ]
    for consulta in (
        "SELECT * FROM reportes.productos()",
        "SELECT * FROM reportes.existencias()",
        f"SELECT * FROM reportes.ventas('{DIA_D}', '{DIA_D}')",
        f"SELECT * FROM reportes.perdidas('{DIA_D}', '{DIA_D}')",
        f"SELECT * FROM reportes.resumen_diario('{DIA_D}', '{DIA_D}')",
        f"SELECT * FROM reportes.para_revisar('{DIA_D}', '{DIA_D}')",
    ):
        assert dueno.execute(consulta).fetchall() == [], consulta
    assert dueno.execute("SELECT version FROM reportes.info()").fetchone()["version"] == "1.0.0"


# ---------------------------------------------------------------- cambios pedidos en la revisión del PR #2


def test_descartado_usa_la_diferencia_vigente_y_no_sale_si_quedo_en_cero(dueno):
    """descartar_discrepancia() no borra diferencia_recalculada: −3 recalculada a 0 no es un faltante."""
    _caso_conteo(dueno, "zz descartado vigente cero", contado=67, teorico=70, estado="descartada",
                 confirmada=0, recalculada=0, resuelta_en="2026-10-08 23:50:00-06")
    assert dueno.execute(
        "SELECT diferencia, diferencia_recalculada FROM public.inventario_discrepanciainventario "
        "WHERE producto_id = (SELECT id FROM public.inventario_producto WHERE nombre = 'zz descartado vigente cero')"
    ).fetchone() == {"diferencia": -3, "diferencia_recalculada": 0}
    assert _revisar(dueno, "2026-10-01", "2026-10-31") == []


def test_descartado_calcula_cantidad_y_monto_con_la_vigente(dueno):
    _, did = _caso_conteo(dueno, "zz descartado vigente", contado=64, teorico=70, estado="descartada",
                          confirmada=0, recalculada=-2, resuelta_en="2026-10-08 23:50:00-06")
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert [(f["tipo"], f["cantidad"], f["monto"], f["referencia"]) for f in filas] == [
        ("faltante_descartado", 2, Decimal("9.00"), f"discrepancia:{did}")  # vigente −2, no la original −6
    ]


def test_descartado_con_sobrante_original_y_faltante_vigente_si_sale(dueno):
    _caso_conteo(dueno, "zz descartado cambia signo", contado=72, teorico=70, estado="descartada",
                 confirmada=0, recalculada=-3, resuelta_en="2026-10-08 23:50:00-06")
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert [(f["tipo"], f["cantidad"], f["monto"]) for f in filas] == [
        ("faltante_descartado", 3, Decimal("13.50"))
    ]


def test_un_ciclo_de_productos_no_cuelga_para_revisar(dueno):
    """A → B → A insertado directo en la tabla (Audit App no lo deja crear)."""
    import time

    cat = ay.categoria(dueno, "zz ciclo")
    a = ay.producto(dueno, "zz ciclo A", cat)
    b = ay.producto(dueno, "zz ciclo B", cat, base=a, factor=2)
    dueno.execute("UPDATE public.inventario_producto SET producto_base_id = %s, factor_equivalencia = 3 WHERE id = %s",
                  (b, a))
    ay.compra(dueno, a, "2026-10-01", 10, "4.00")
    conteo = ay.conteo(dueno, a, "2026-10-08", 5)
    ay.discrepancia(dueno, conteo, a, contado=5, teorico=8)

    dueno.execute("SET LOCAL statement_timeout = '5s'")
    inicio = time.perf_counter()
    filas = _revisar(dueno, "2026-10-01", "2026-10-31")
    duracion = time.perf_counter() - inicio
    assert duracion < 1, duracion
    assert [(f["tipo"], f["cantidad"]) for f in filas] == [("faltante_sin_revisar", 3)]


def test_una_cadena_mas_larga_que_el_tope_no_falla(dueno):
    """Derivados encadenados 8 niveles (tampoco los deja crear Audit App): la función termina."""
    cat = ay.categoria(dueno, "zz cadena larga")
    anterior = ay.producto(dueno, "zz cadena 0", cat)
    ay.compra(dueno, anterior, "2026-10-01", 10, "1.00")
    for nivel in range(1, 9):
        anterior = ay.producto(dueno, f"zz cadena {nivel}", cat, base=anterior, factor=1)
        conteo = ay.conteo(dueno, anterior, "2026-10-08", 0)
        ay.discrepancia(dueno, conteo, anterior, contado=0, teorico=1)
    filas = _revisar(dueno, "2026-10-08", "2026-10-08")
    assert len(filas) == 8 and {f["tipo"] for f in filas} == {"faltante_sin_revisar"}
