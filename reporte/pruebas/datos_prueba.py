"""Filas inventadas con la misma forma que las consultas de `db/consultas/` (sin base).

`referencia()` copia lo que dan las consultas sobre los casos de referencia
de 001 §6 (día D = miércoles 18 de noviembre de 2026). Las demás funciones
arman días extremos para medir el PDF. Todo es de prueba.
"""

from __future__ import annotations

import copy
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

Q = Decimal
GT = timezone(timedelta(hours=-6))
D = date(2026, 11, 18)


def hora(dia: date, h: int, m: int = 0) -> datetime:
    return datetime(dia.year, dia.month, dia.day, h, m, tzinfo=GT)


def comparado(vendio="575.00", costo="309.00", perdida="120.00", ganancia="146.00", *,
              vendio_ant="0.00", vendio_dif=None, vendio_pct=None, productos=17, lineas=3, dia=D) -> dict:
    vendio_dif = Q(vendio) - Q(vendio_ant) if vendio_dif is None else Q(vendio_dif)
    return {
        "desde": dia, "hasta": dia, "desde_ant": dia - timedelta(7), "hasta_ant": dia - timedelta(7),
        "vendio": Q(vendio), "vendio_ant": Q(vendio_ant), "vendio_dif": vendio_dif, "vendio_pct": vendio_pct,
        "productos_vendidos": productos, "costo": Q(costo), "perdida": Q(perdida), "ganancia": Q(ganancia),
        "perdida_mermas": Q("0.00"), "perdida_faltantes": Q("0.00"), "lineas_venta": lineas,
        "dias_con_datos": 1 if lineas else 0, "dias_con_datos_ant": 0,
    }


def vendido(puesto, producto, cantidad, importe) -> dict:
    return {"puesto": puesto, "producto": producto, "cantidad": cantidad, "importe": Q(importe)}


def perdida(origen, producto, cantidad, costo, motivo=None, total="120.00") -> dict:
    return {"origen": origen, "producto": producto, "cantidad": cantidad, "costo": Q(costo), "motivo": motivo,
            "fecha": D, "fecha_conteo": D if origen == "faltante_confirmado" else None,
            "total_perdida": Q(total)}


def revisar(tipo, prioridad, orden, *, dia=D, momento=None, producto=None, cantidad=None, monto=None,
            quien=None, motivo=None, detalle=None, abierto=False) -> dict:
    return {"tipo": tipo, "dia": dia, "momento": momento or hora(dia, 23), "producto": producto,
            "cantidad": cantidad, "monto": None if monto is None else Q(monto), "quien": quien,
            "motivo": motivo, "detalle": detalle or {}, "abierto": abierto, "prioridad": prioridad,
            "orden": orden}


def tardio(tipo, fecha, quien, registros, cantidad, monto, primero, ultimo) -> dict:
    return {"tipo": tipo, "fecha": fecha, "registrado_por": quien, "registros": registros,
            "cantidad": cantidad, "monto": Q(monto), "primero": primero, "ultimo": ultimo}


_REFERENCIA = {
    "comparado": comparado(),
    "mas_vendido": [
        vendido(1, "Cubetazo gallo", 2, "300.00"),
        vendido(2, "Gallo", 10, "200.00"),
        vendido(3, "Gallo lata", 5, "75.00"),
    ],
    "perdidas": [
        perdida("faltante_confirmado", "Gallo", 6, "72.00",
                "Ajuste confirmado por revisión de la discrepancia #2 (conteo físico #2)"),
        perdida("merma", "Gallo", 4, "48.00", "quebradas"),
    ],
    "confirmadas": [],
    "revisar": [
        revisar("venta_eliminada", 1, 1, momento=hora(D, 23, 48), producto="Michelada", cantidad=3,
                monto="105.00", quien="Ana López", motivo="Se registró dos veces.",
                detalle={"registro": "venta"}),
        revisar("faltante_descartado", 2, 2, momento=hora(D, 23, 50), producto="Gallo lata", cantidad=1,
                monto="9.00", quien="Ana López", motivo="Se contó mal: sí estaban las 19.",
                detalle={"fecha_conteo": "2026-11-18", "diferencia": -1}),
        revisar("faltante_sin_revisar", 3, 3, producto="Gallo", cantidad=3, monto="36.00", quien="Carlos Pérez",
                detalle={"fecha_conteo": "2026-11-18", "diferencia": -3}, abierto=True),
        revisar("reloj_mal_puesto", 5, 4, producto="Gallo lata", cantidad=5, quien="mesero1",
                detalle={"registro": "venta"}),
    ],
    "tardios": [],
    "corte": {"ultimo_en_servidor": hora(D, 23, 48), "ultimo_ocurrido_en": hora(D, 23, 35),
              "zona": "America/Guatemala"},
}


def referencia() -> dict:
    return copy.deepcopy(_REFERENCIA)


NOMBRE_40 = "Cerveza artesanal de temporada edición 1"  # 40 caracteres
assert len(NOMBRE_40) == 40


def nombre_40(i: int) -> str:
    return f"{NOMBRE_40[:-2]} {i % 10}"


def extremo(revisar_n: int = 12, perdidas_n: int = 6) -> dict:
    """Nombres de 40 caracteres, muchas cosas para revisar y ganancia negativa."""
    leido = referencia()
    leido["comparado"] = comparado("1234.50", "1500.00", "980.25", "-1245.75", vendio_ant="1300.00",
                                   vendio_pct=-5, productos=48, lineas=20)
    leido["mas_vendido"] = [vendido(i, nombre_40(i), 10 - i, f"{300 - 40 * i}.50") for i in range(1, 6)]
    leido["perdidas"] = [
        perdida("merma", nombre_40(i), i, f"{100 + i}.25", "se cayó la caja completa en la bodega de atrás")
        for i in range(perdidas_n)
    ]
    leido["confirmadas"] = [{"producto": nombre_40(9), "cantidad": 2, "costo": Q("24.00"),
                             "fecha": D - timedelta(2)}]
    tipos = [
        ("venta_eliminada", 1), ("registro_editado", 1), ("faltante_descartado", 2), ("faltante_reducido", 2),
        ("faltante_sin_revisar", 3), ("sobrante_sin_revisar", 3), ("revisar_de_nuevo", 4),
    ]
    filas = []
    for i in range(revisar_n - 3):
        tipo, prioridad = tipos[i % len(tipos)]
        filas.append(revisar(
            tipo, prioridad, i + 1, momento=hora(D, 21, i), producto=nombre_40(i), cantidad=3 + i,
            monto=f"{50 + i}.00", quien="Persona de prueba con nombre largo", motivo="una nota de prueba",
            detalle={"registro": "venta", "fecha_conteo": "2026-11-16", "diferencia": -4,
                     "cantidad_confirmada": 1, "cambios": ["cantidad"],
                     "antes": {"cantidad": 10}, "despues": {"cantidad": 6}},
        ))
    filas.append(revisar("reloj_mal_puesto", 5, 99, detalle={"registro": "venta"}))
    filas.append(revisar("reloj_mal_puesto", 5, 100, detalle={"registro": "compra"}))
    leido["revisar"] = sorted(filas, key=lambda f: (f["prioridad"], f["orden"]))
    leido["tardios"] = [
        tardio("venta", D - timedelta(1), "Persona de prueba", 5, 12, "363.00", hora(D, 11, 2), hora(D, 11, 52)),
        tardio("merma", D - timedelta(2), "Otra persona", 1, 1, "40.00", hora(D, 9, 10), hora(D, 9, 10)),
    ]
    return leido


def sin_ventas() -> dict:
    leido = referencia()
    leido["comparado"] = comparado("0.00", "0.00", "0.00", "0.00", vendio_ant="0.00", productos=0, lineas=0)
    leido["mas_vendido"] = []
    leido["perdidas"] = []
    leido["revisar"] = []
    return leido
