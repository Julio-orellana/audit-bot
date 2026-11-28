"""002 CA-14 · `registros_tardios.sql` con la ventana de `reporte.consultas`.

Una venta con fecha D−1 registrada el día D a las 11:00 a. m. aparece en el
reporte del día D (con persona, monto y hora) y en el de ningún otro día, y
no cambia las cifras del día D.

`casos_referencia.sql` no tiene registros atrasados (todo lo del día D se
registró ese mismo día), así que cada prueba agrega los suyos dentro de su
transacción, que se deshace al terminar: los 9 casos quedan intactos.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

import reportes_ayudas as ayuda
from reporte.consultas import ventana_registros_tardios
from reporte.datos import ejecutar
from reportes_base import DIA_D

D = dt.date.fromisoformat(DIA_D)  # miércoles 18 de noviembre de 2026
UN_DIA = dt.timedelta(days=1)
ANTES = D - UN_DIA  # martes 17
GT = dt.timezone(dt.timedelta(hours=-6))
Q = Decimal

ANA, MESERO1, CARLOS = 1, 2, 3  # usuarios de casos_referencia.sql
GALLO, GALLO_LATA, CUBETAZO = 1, 2, 3


def _hora(dia: dt.date, h: int, m: int = 0, s: int = 0) -> dt.datetime:
    return dt.datetime(dia.year, dia.month, dia.day, h, m, s, tzinfo=GT)


def _tardios(con, dia: dt.date):
    return ejecutar(con, "registros_tardios", **ventana_registros_tardios(dia))


def _venta_atrasada(con, creado_en, *, fecha=ANTES, producto=GALLO, cantidad=3, precio="20.00", costo="12.00",
                    por=ANA):
    return ayuda.salida(con, producto, fecha, "venta", cantidad, precio=precio, costo=costo, por=por,
                        ocurrido_en=_hora(fecha, 23, 30), creado_en=creado_en)


def _cifras_del_dia(con, dia):
    return {
        "resumen": ejecutar(con, "resumen", desde=dia, hasta=dia),
        "por_dia": ejecutar(con, "resumen_por_dia", desde=dia, hasta=dia),
        "mas_vendido": ejecutar(con, "ventas_por_producto", desde=dia, hasta=dia, orden="mas", limite=5),
        "perdidas": ejecutar(con, "perdidas", desde=dia, hasta=dia),
        "comparado": ejecutar(con, "resumen_comparado", desde=dia, hasta=dia,
                              desde_ant=dia - 7 * UN_DIA, hasta_ant=dia - 7 * UN_DIA),
    }


# ------------------------------------------------------------------ CA-14


def test_ca14_venta_de_ayer_registrada_hoy_a_las_11_sale_solo_en_el_reporte_de_hoy(dueno):
    antes = _cifras_del_dia(dueno, D)
    _venta_atrasada(dueno, _hora(D, 11, 0))

    assert _tardios(dueno, D) == [{
        "tipo": "venta",
        "fecha": ANTES,
        "registrado_por": "Ana López",
        "registros": 1,
        "cantidad": 3,
        "monto": Q("60.00"),
        "primero": _hora(D, 11, 0),
        "ultimo": _hora(D, 11, 0),
    }]
    assert _tardios(dueno, ANTES) == []
    assert _tardios(dueno, D + UN_DIA) == []

    # No se suma a las cifras del día D: pertenece a su propio día (D−1).
    assert _cifras_del_dia(dueno, D) == antes
    assert ejecutar(dueno, "resumen", desde=D, hasta=D)[0]["ganancia"] == Q("146.00")
    assert ejecutar(dueno, "resumen", desde=ANTES, hasta=ANTES)[0]["vendio"] == Q("60.00")


def test_una_merma_atrasada_tambien_aparece(dueno):
    ayuda.salida(dueno, GALLO_LATA, ANTES, "merma", 1, costo="9.00", motivo="vencida", por=MESERO1,
                 ocurrido_en=_hora(ANTES, 22, 0), creado_en=_hora(D, 9, 10))
    assert _tardios(dueno, D) == [{
        "tipo": "merma",
        "fecha": ANTES,
        "registrado_por": "mesero1",
        "registros": 1,
        "cantidad": 1,
        "monto": Q("9.00"),  # al costo
        "primero": _hora(D, 9, 10),
        "ultimo": _hora(D, 9, 10),
    }]
    assert ejecutar(dueno, "resumen", desde=D, hasta=D)[0]["perdida"] == Q("120.00")


def test_un_faltante_confirmado_despues_no_aparece_porque_lo_cubre_confirmadas_despues(dueno):
    conteo = ayuda.conteo(dueno, GALLO, ANTES, 98, por=CARLOS, ocurrido_en=_hora(ANTES, 22, 0))
    ajuste = ayuda.salida(dueno, GALLO, ANTES, "ajuste", 2, costo="12.00", por=CARLOS,
                          motivo="Ajuste confirmado por revisión de la discrepancia",
                          ocurrido_en=_hora(ANTES, 22, 0), creado_en=_hora(D, 11, 0))
    discrepancia = ayuda.discrepancia(dueno, conteo, GALLO, 98, 100, estado="resuelta", confirmada=2,
                                      ajuste_id=ajuste, resuelta_en=_hora(D, 11, 0), resuelta_por=CARLOS)

    assert _tardios(dueno, D) == []
    assert ejecutar(dueno, "confirmadas_despues", desde_evento=D, hasta_evento=D) == [{
        "movimiento_id": ajuste,
        "producto_id": GALLO,
        "discrepancia_id": discrepancia,
        "fecha": ANTES,
        "fecha_conteo": ANTES,
        "dia_confirmado": D,
        "confirmado_en": _hora(D, 11, 0),
        "producto": "Gallo",
        "registrado_por": "Carlos Pérez",
        "cantidad": 2,
        "costo": Q("24.00"),
        "total_costo": Q("24.00"),
    }]
    assert ejecutar(dueno, "confirmadas_despues", desde_evento=ANTES, hasta_evento=ANTES) == []
    assert ejecutar(dueno, "confirmadas_despues", desde_evento=D + UN_DIA, hasta_evento=D + UN_DIA) == []
    # Ya está sumado en su día (D3 = A), no en el del reporte.
    assert ejecutar(dueno, "resumen", desde=D, hasta=D)[0]["perdida"] == Q("120.00")
    assert ejecutar(dueno, "resumen", desde=ANTES, hasta=ANTES)[0]["perdida_faltantes"] == Q("24.00")


# ------------------------------------------------------------------ límites de la ventana


@pytest.mark.parametrize(
    ("creado_en", "reportes"),
    [
        # Antes de las 6:45 del día D todavía entra en el reporte de su propio día.
        (_hora(D, 0, 30), []),
        (_hora(D, 6, 44, 59), []),
        (_hora(D, 6, 45), [D]),  # el inicio de la ventana entra
        (_hora(D, 23, 59), [D]),
        (_hora(D + UN_DIA, 6, 44, 59), [D]),
        (_hora(D + UN_DIA, 6, 45), [D + UN_DIA]),  # el final no: es el inicio de la siguiente
        (_hora(D + 3 * UN_DIA, 15, 0), [D + 3 * UN_DIA]),
    ],
)
def test_cada_registro_atrasado_sale_en_un_solo_reporte(dueno, creado_en, reportes):
    _venta_atrasada(dueno, creado_en)
    dias = [D - UN_DIA + n * UN_DIA for n in range(6)]
    assert [dia for dia in dias if _tardios(dueno, dia)] == reportes


def test_la_ventana_usa_la_hora_de_guatemala_aunque_se_guarde_en_utc(dueno):
    # 12:44:59 UTC son las 6:44:59 en Guatemala.
    _venta_atrasada(dueno, dt.datetime(2026, 11, 18, 12, 44, 59, tzinfo=dt.timezone.utc))
    _venta_atrasada(dueno, dt.datetime(2026, 11, 18, 12, 45, 0, tzinfo=dt.timezone.utc), por=CARLOS)
    assert [f["registrado_por"] for f in _tardios(dueno, D)] == ["Carlos Pérez"]


def test_lo_registrado_el_mismo_dia_de_su_fecha_no_es_atrasado(dueno):
    _venta_atrasada(dueno, _hora(D, 11, 0), fecha=D)
    assert _tardios(dueno, D) == []


def test_un_registro_de_hace_varios_dias_tambien_sale(dueno):
    _venta_atrasada(dueno, _hora(D, 11, 0), fecha=D - 10 * UN_DIA)
    assert [(f["fecha"], f["monto"]) for f in _tardios(dueno, D)] == [(D - 10 * UN_DIA, Q("60.00"))]


# ------------------------------------------------------------------ agrupación y orden


def test_se_agrupan_por_tipo_dia_y_persona_y_se_ordenan_por_monto(dueno):
    # 2 ventas de Ana del martes 17 (Q60 + Q150): un solo grupo.
    _venta_atrasada(dueno, _hora(D, 11, 2))
    _venta_atrasada(dueno, _hora(D, 11, 52), producto=CUBETAZO, cantidad=1, precio="150.00", costo="72.00")
    # 1 venta de Ana del lunes 16: otro grupo, por el día.
    _venta_atrasada(dueno, _hora(D, 11, 30), fecha=D - 2 * UN_DIA, cantidad=1)
    # 1 venta de Carlos del martes 17: otro grupo, por la persona.
    _venta_atrasada(dueno, _hora(D, 13, 0), por=CARLOS, cantidad=2)
    # 1 merma de Ana del martes 17: otro grupo, por el tipo.
    ayuda.salida(dueno, GALLO, ANTES, "merma", 1, costo="12.00", motivo="quebrada", por=ANA,
                 ocurrido_en=_hora(ANTES, 23, 0), creado_en=_hora(D, 9, 10))

    filas = _tardios(dueno, D)
    assert [(f["tipo"], f["fecha"], f["registrado_por"], f["registros"], f["cantidad"], f["monto"]) for f in filas] == [
        ("venta", ANTES, "Ana López", 2, 4, Q("210.00")),
        ("venta", ANTES, "Carlos Pérez", 1, 2, Q("40.00")),
        ("venta", D - 2 * UN_DIA, "Ana López", 1, 1, Q("20.00")),
        ("merma", ANTES, "Ana López", 1, 1, Q("12.00")),
    ]
    assert (filas[0]["primero"], filas[0]["ultimo"]) == (_hora(D, 11, 2), _hora(D, 11, 52))


def test_con_monto_igual_se_ordena_por_fecha_tipo_y_persona(dueno):
    _venta_atrasada(dueno, _hora(D, 11, 0), por=CARLOS, cantidad=1)
    _venta_atrasada(dueno, _hora(D, 11, 0), por=ANA, cantidad=1)
    _venta_atrasada(dueno, _hora(D, 11, 0), fecha=D - 2 * UN_DIA, por=CARLOS, cantidad=1)
    ayuda.salida(dueno, GALLO, ANTES, "merma", 1, costo="20.00", por=ANA, creado_en=_hora(D, 9, 0))
    filas = _tardios(dueno, D)
    assert [(f["fecha"], f["tipo"], f["registrado_por"]) for f in filas] == [
        (D - 2 * UN_DIA, "venta", "Carlos Pérez"),
        (ANTES, "merma", "Ana López"),
        (ANTES, "venta", "Ana López"),
        (ANTES, "venta", "Carlos Pérez"),
    ]


def test_todo_junto_no_cambia_las_cifras_del_dia_d(dueno):
    """El escenario completo del 25/11 (5 ventas atrasadas, una merma y un faltante)."""
    antes = _cifras_del_dia(dueno, D)
    for minuto in (2, 10, 25, 40, 52):
        _venta_atrasada(dueno, _hora(D, 11, minuto))
    ayuda.salida(dueno, GALLO_LATA, ANTES, "merma", 1, costo="9.00", por=MESERO1, creado_en=_hora(D, 9, 10))
    ayuda.salida(dueno, GALLO, ANTES, "ajuste", 2, costo="12.00", por=CARLOS, creado_en=_hora(D, 12, 0))

    assert _cifras_del_dia(dueno, D) == antes
    assert antes["resumen"][0]["vendio"] == Q("575.00")
    assert antes["resumen"][0]["costo"] == Q("309.00")
    assert antes["resumen"][0]["perdida"] == Q("120.00")
    assert antes["resumen"][0]["ganancia"] == Q("146.00")
    assert [(f["tipo"], f["registros"], f["monto"]) for f in _tardios(dueno, D)] == [
        ("venta", 5, Q("300.00")), ("merma", 1, Q("9.00"))]
