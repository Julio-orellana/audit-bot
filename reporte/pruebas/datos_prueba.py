"""Filas inventadas con la misma forma que las consultas de `db/consultas/` (sin base).

`referencia()` copia lo que dan las consultas sobre los casos de referencia
de 001 §6 (día D = miércoles 18 de noviembre de 2026). Las demás funciones
arman días extremos y los resúmenes semanal y mensual para medir el PDF.
Todo es de prueba.
"""

from __future__ import annotations

import copy
import functools
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

Q = Decimal
GT = timezone(timedelta(hours=-6))
D = date(2026, 11, 18)


def hora(dia: date, h: int, m: int = 0) -> datetime:
    return datetime(dia.year, dia.month, dia.day, h, m, tzinfo=GT)


# ------------------------------------------------------------------ lo que las consultas ya traen contado
#
# Estas funciones hacen aquí lo que en la base hacen las consultas (auditoría A4b-16): marcar el
# mejor y el peor día, contar los días sin ventas y contar los asuntos para revisar. Están en las
# pruebas, no en `reporte/`: el reporte solo lee esas columnas.


def destacar(por_dia: list[dict]) -> list[dict]:
    """Las columnas `mejor_dia`, `peor_dia`, `sin_ventas` y `dias_sin_ventas` de `resumen_por_dia.sql`."""
    con_ventas = [f for f in por_dia if f["lineas_venta"] > 0]
    mejor = max(con_ventas, key=lambda f: f["vendio"]) if con_ventas else None
    peor = min(con_ventas, key=lambda f: f["vendio"]) if len(con_ventas) > 1 else None
    for fila in por_dia:
        fila.update(mejor_dia=fila is mejor, peor_dia=fila is peor, sin_ventas=fila["lineas_venta"] == 0,
                    dias_sin_ventas=len(por_dia) - len(con_ventas))
    return por_dia


def destacar_semanas(por_semana: list[dict]) -> list[dict]:
    """La columna `mejor_semana` de `resumen_por_semana.sql`."""
    con_ventas = [f for f in por_semana if f["lineas_venta"] > 0]
    mejor = max(con_ventas, key=lambda f: f["vendio"]) if con_ventas else None
    for fila in por_semana:
        fila["mejor_semana"] = fila is mejor
    return por_semana


def contar_asuntos(leido: dict) -> int:
    """La columna `asuntos` de `asuntos_para_revisar.sql`: los de reloj mal puesto cuentan como uno."""
    reloj = [f for f in leido["revisar"] if f["tipo"] == "reloj_mal_puesto"]
    return len(leido["revisar"]) - len(reloj) + (1 if reloj else 0) + len(leido["tardios"])


def completar(leido: dict) -> dict:
    """Deja `leido` como lo entrega `generar.leer`. Se vuelve a llamar si la prueba cambia sus filas."""
    destacar(leido["por_dia"])
    destacar_semanas(leido.get("por_semana", []))
    leido["asuntos"] = contar_asuntos(leido)
    return leido


def _completo(funcion):
    """Cada juego de datos sale ya completo."""
    @functools.wraps(funcion)
    def envuelta(*args, **kwargs):
        return completar(funcion(*args, **kwargs))
    return envuelta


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


def dia_resumen(fecha, vendio="0.00", ganancia="0.00", lineas=0, *, costo="0.00", perdida="0.00") -> dict:
    """Una fila de `resumen_por_dia.sql`."""
    return {"fecha": fecha, "con_datos": lineas > 0 or Q(perdida) != 0, "vendio": Q(vendio), "costo": Q(costo),
            "perdida_mermas": Q(perdida), "perdida_faltantes": Q("0.00"), "perdida": Q(perdida),
            "ganancia": Q(ganancia), "productos_vendidos": lineas, "lineas_venta": lineas}


def semana_hasta(dia: date, ventas: dict | None = None) -> list[dict]:
    """Los 7 días que terminan en `dia`; `ventas` = {fecha: (vendio, ganancia, lineas)}."""
    ventas = ventas or {}
    return [dia_resumen(dia - timedelta(6 - i), *ventas.get(dia - timedelta(6 - i), ("0.00", "0.00", 0)))
            for i in range(7)]


def categoria_vendida(categoria_id, categoria, importe_categoria, total, producto="Producto", importe=None) -> dict:
    """Una fila de `ventas_por_categoria.sql` (las cifras de la categoría y el total vienen hechas)."""
    return {"categoria_id": categoria_id, "categoria": categoria, "producto": producto,
            "importe": Q(importe or importe_categoria), "categoria_importe": Q(importe_categoria),
            "total_importe": Q(total)}


def existencia(producto, existencias, conteo_fecha=None, conteo_cantidad=None) -> dict:
    """Una fila de `existencias.sql` con `:orden` = menos."""
    return {"producto": producto, "existencias": existencias, "ultimo_conteo_fecha": conteo_fecha,
            "ultimo_conteo_cantidad": conteo_cantidad}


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
    "menos_vendido": [
        vendido(1, "Agua pura", 0, "0.00"),
        vendido(2, "Gallo lata", 5, "75.00"),
        vendido(3, "Gallo", 10, "200.00"),
    ],
    "por_dia": semana_hasta(D, {D: ("575.00", "146.00", 3)}),
    "categorias": [
        categoria_vendida(2, "Cubetazos", "300.00", "575.00", "Cubetazo gallo"),
        categoria_vendida(1, "Cervezas", "275.00", "575.00", "Gallo", "200.00"),
        categoria_vendida(1, "Cervezas", "275.00", "575.00", "Gallo lata", "75.00"),
    ],
    "existencias": [
        existencia("Gallo", 4, D, 21),
        existencia("Agua pura", 12),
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


@_completo
def referencia() -> dict:
    return copy.deepcopy(_REFERENCIA)


NOMBRE_40 = "Cerveza artesanal de temporada edición 1"  # 40 caracteres
assert len(NOMBRE_40) == 40


@_completo
def con_un_dia_en_cero() -> dict:
    """El día de referencia con sus 7 días de gráfico; el domingo 15 no vendió nada."""
    leido = referencia()
    leido["por_dia"] = semana_hasta(D, {
        D - timedelta(6): ("410.00", "150.00", 9), D - timedelta(5): ("620.00", "240.00", 14),
        D - timedelta(4): ("880.00", "330.00", 19), D - timedelta(2): ("300.00", "95.00", 6),
        D - timedelta(1): ("455.00", "170.00", 10), D: ("575.00", "146.00", 17),
    })
    return leido


@_completo
def una_categoria() -> dict:
    leido = referencia()
    leido["categorias"] = [categoria_vendida(1, "Cervezas", "575.00", "575.00")]
    return leido


@_completo
def muchas_categorias(n: int = 14) -> dict:
    """Más categorías de las que caben como barras: las demás salen en «Y N más»."""
    leido = referencia()
    leido["categorias"] = [categoria_vendida(i, f"Categoría de prueba {i:02d}", f"{1000 - 60 * i}.00", "9999.00")
                           for i in range(1, n + 1)]
    return leido


def nombre_40(i: int) -> str:
    return f"{NOMBRE_40[:-2]} {i % 10}"


@_completo
def extremo(revisar_n: int = 12, perdidas_n: int = 6) -> dict:
    """Nombres de 40 caracteres, muchas cosas para revisar y ganancia negativa."""
    leido = referencia()
    leido["comparado"] = comparado("1234.50", "1500.00", "980.25", "-1245.75", vendio_ant="1300.00",
                                   vendio_pct=-5, productos=48, lineas=20)
    leido["mas_vendido"] = [vendido(i, nombre_40(i), 10 - i, f"{300 - 25 * i}.50") for i in range(1, 11)]
    leido["menos_vendido"] = [vendido(i, nombre_40(i + 3), i - 1, f"{10 * i}.00") for i in range(1, 6)]
    leido["por_dia"] = semana_hasta(D, {D - timedelta(i): (f"{1300 - 90 * i}.50", f"{-200 + 60 * i}.25", 20 - i)
                                        for i in range(7)})
    leido["categorias"] = [categoria_vendida(i, f"Categoría de prueba número {i}", f"{400 - 40 * i}.50", "1234.50")
                           for i in range(1, 11)]
    leido["existencias"] = [existencia(nombre_40(i), i - 3, D - timedelta(i), 40 + i) for i in range(10)]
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


@_completo
def sin_ventas() -> dict:
    leido = referencia()
    leido["comparado"] = comparado("0.00", "0.00", "0.00", "0.00", vendio_ant="0.00", productos=0, lineas=0)
    leido["mas_vendido"] = []
    leido["menos_vendido"] = [vendido(i, f"Producto {i}", 0, "0.00") for i in range(1, 6)]
    leido["por_dia"] = semana_hasta(D, {D - timedelta(1): ("320.00", "95.00", 4)})
    leido["categorias"] = []
    leido["perdidas"] = []
    leido["revisar"] = []
    return leido


@_completo
def sin_perdidas_ni_categorias() -> dict:
    """Un día con ventas, sin pérdidas y sin ninguna categoría con ventas."""
    leido = referencia()
    leido["comparado"] = comparado("575.00", "309.00", "0.00", "266.00", vendio_ant="500.00", vendio_pct=15)
    leido["perdidas"] = []
    leido["categorias"] = []
    leido["existencias"] = []
    return leido


@_completo
def resumen(tipo: str, desde: date, hasta: date) -> dict:
    """Un semanal o mensual de prueba: un día con ventas cada tanto y uno sin ventas."""
    leido = referencia()
    dias = (hasta - desde).days + 1
    leido["comparado"] = comparado("9876.50", "5400.00", "310.25", "4166.25", vendio_ant="8800.00",
                                   vendio_pct=12, productos=640, lineas=210, dia=hasta)
    leido["por_dia"] = [
        dia_resumen(desde + timedelta(i), *(("0.00", "0.00", 0) if i % 6 == 2 else
                                           (f"{300 + (i * 37) % 260}.50", f"{90 + (i * 23) % 120}.25", 5 + i % 9)))
        for i in range(dias)
    ]
    leido["mas_vendido"] = [vendido(i, f"Producto de prueba {i}", 60 - 4 * i, f"{1500 - 120 * i}.00")
                            for i in range(1, 11)]
    leido["menos_vendido"] = [vendido(i, f"Producto lento {i}", i - 1, f"{8 * (i - 1)}.00") for i in range(1, 6)]
    return leido
