"""CA-6 · En todos los días, ganancia = vendió − costo − pérdida, al centavo.
CA-7 · Ningún nombre de columna o parámetro contiene `password`, `email`, `token`, `secret` ni `is_`.
"""

from __future__ import annotations

import datetime as dt
import random
from decimal import Decimal

import reportes_ayudas as ay
from reportes_base import DIA_D, FUNCIONES

D = dt.date.fromisoformat(DIA_D)
PROHIBIDAS = ("password", "email", "token", "secret", "is_")


def _sembrar_dias_variados(dueno, semilla: int = 7) -> tuple[dt.date, dt.date]:
    """40 días con ventas, mermas, faltantes y sobrantes, con centavos y casos raros."""
    azar = random.Random(semilla)
    cat = ay.categoria(dueno, "zz cuadre")
    base = ay.producto(dueno, "zz cuadre base", cat, precio="17.35")
    derivado = ay.producto(dueno, "zz cuadre paquete", cat, precio="99.99", base=base, factor=6)
    inicio = dt.date(2026, 9, 1)
    ay.compra(dueno, base, inicio, 5000, "7.77")
    for dia in range(40):
        fecha = inicio + dt.timedelta(days=dia)
        if dia % 9 == 4:
            continue  # días sin ningún movimiento
        for _ in range(azar.randint(0, 6)):
            producto = azar.choice([base, base, derivado])
            precio = Decimal(azar.randint(500, 20000)) / 100
            costo = Decimal(azar.randint(100, 9000)) / 100
            ay.salida(dueno, producto, fecha, "venta", azar.randint(1, 12),
                      precio=None if azar.random() < 0.05 else precio, costo=costo)
        if azar.random() < 0.5:
            ay.salida(dueno, base, fecha, "merma", azar.randint(1, 5),
                      costo=Decimal(azar.randint(100, 9000)) / 100, motivo="prueba")
        if azar.random() < 0.4:
            ay.salida(dueno, base, fecha, "ajuste", azar.choice([-4, -1, 2, 7]),
                      costo=Decimal(azar.randint(100, 9000)) / 100, motivo="prueba")
    return inicio, inicio + dt.timedelta(days=39)


def test_ganancia_cuadra_todos_los_dias(dueno):
    desde, hasta = _sembrar_dias_variados(dueno)
    filas = dueno.execute(
        """SELECT fecha, vendio, costo, perdida, perdida_mermas, perdida_faltantes, ganancia
             FROM reportes.resumen_diario(%s, %s)""",
        (desde, D),
    ).fetchall()
    assert len(filas) > 25
    assert any(f["fecha"] == D for f in filas)  # incluye el día de los casos de referencia
    for f in filas:
        assert f["ganancia"] == f["vendio"] - f["costo"] - f["perdida"], f["fecha"]
        assert f["perdida"] == f["perdida_mermas"] + f["perdida_faltantes"], f["fecha"]
        for clave in ("vendio", "costo", "perdida", "ganancia"):
            assert f[clave].as_tuple().exponent == -2, (f["fecha"], clave)  # siempre 2 decimales

    # El criterio, tal como lo pide la spec: 0 filas que no cuadren.
    descuadres = dueno.execute(
        """SELECT count(*) AS n FROM reportes.resumen_diario(%s, %s)
            WHERE ganancia <> vendio - costo - perdida""",
        (desde, D),
    ).fetchone()
    assert descuadres["n"] == 0


def test_resumen_diario_es_la_suma_de_ventas_y_perdidas(dueno):
    desde, hasta = _sembrar_dias_variados(dueno, semilla=11)
    resumen = {
        f["fecha"]: f
        for f in dueno.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (desde, hasta)).fetchall()
    }
    ventas = dueno.execute(
        """SELECT fecha, sum(importe) AS vendio, sum(cantidad) AS productos, sum(costo) AS costo, count(*) AS lineas
             FROM reportes.ventas(%s, %s) GROUP BY fecha""",
        (desde, hasta),
    ).fetchall()
    perdidas = dueno.execute(
        """SELECT fecha, origen, sum(costo) AS costo FROM reportes.perdidas(%s, %s) GROUP BY fecha, origen""",
        (desde, hasta),
    ).fetchall()

    dias = {v["fecha"] for v in ventas} | {p["fecha"] for p in perdidas}
    assert set(resumen) == dias  # un día aparece si tiene al menos una venta o una pérdida

    for v in ventas:
        dia = resumen[v["fecha"]]
        assert (dia["vendio"], dia["productos_vendidos"], dia["costo"], dia["lineas_venta"]) == (
            v["vendio"], v["productos"], v["costo"], v["lineas"])
    por_dia = {}
    for p in perdidas:
        por_dia.setdefault(p["fecha"], {})[p["origen"]] = p["costo"]
    for fecha, dia in resumen.items():
        assert dia["perdida_mermas"] == por_dia.get(fecha, {}).get("merma", Decimal("0.00"))
        assert dia["perdida_faltantes"] == por_dia.get(fecha, {}).get("faltante_confirmado", Decimal("0.00"))


def test_un_dia_solo_con_perdidas_aparece_con_ganancia_negativa(dueno):
    cat = ay.categoria(dueno, "zz solo perdida")
    prod = ay.producto(dueno, "zz solo perdida", cat)
    dia = dt.date(2026, 8, 3)
    ay.salida(dueno, prod, dia, "merma", 3, costo="4.25", motivo="vencidas")
    fila = dueno.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (dia, dia)).fetchone()
    assert fila["vendio"] == Decimal("0.00")
    assert fila["productos_vendidos"] == 0 and fila["lineas_venta"] == 0
    assert fila["perdida"] == Decimal("12.75")
    assert fila["ganancia"] == Decimal("-12.75")


def test_un_sobrante_solo_no_crea_dia(dueno):
    cat = ay.categoria(dueno, "zz sobrante")
    prod = ay.producto(dueno, "zz sobrante", cat)
    dia = dt.date(2026, 8, 4)
    ay.salida(dueno, prod, dia, "ajuste", -5, costo="4.25", motivo="sobrante")
    assert dueno.execute("SELECT * FROM reportes.resumen_diario(%s, %s)", (dia, dia)).fetchall() == []
    assert dueno.execute("SELECT * FROM reportes.perdidas(%s, %s)", (dia, dia)).fetchall() == []


def test_los_rangos_incluyen_los_dos_extremos(dueno):
    cat = ay.categoria(dueno, "zz rango")
    prod = ay.producto(dueno, "zz rango", cat)
    for dia in (1, 2, 3, 4):
        ay.salida(dueno, prod, dt.date(2026, 7, dia), "venta", 1, precio="10.00", costo="4.00")
    fechas = [f["fecha"].day for f in dueno.execute(
        "SELECT fecha FROM reportes.resumen_diario(%s, %s)", (dt.date(2026, 7, 2), dt.date(2026, 7, 3))
    ).fetchall()]
    assert fechas == [2, 3]


# ---------------------------------------------------------------- CA-7


def test_ningun_nombre_de_columna_o_parametro_esta_prohibido(lector):
    filas = lector.execute(
        """SELECT p.proname, a.nombre
             FROM pg_proc p
            CROSS JOIN LATERAL unnest(COALESCE(p.proargnames, ARRAY[]::text[])) AS a(nombre)
            WHERE p.pronamespace = 'reportes'::regnamespace"""
    ).fetchall()
    assert {f["proname"] for f in filas} == set(FUNCIONES)
    assert len(filas) > 80  # las columnas de salida de las 9 funciones
    malos = [(f["proname"], f["nombre"]) for f in filas if any(p in f["nombre"].lower() for p in PROHIBIDAS)]
    assert malos == []


def test_information_schema_tampoco_muestra_nada_prohibido(lector):
    """La medida de la spec. Con funciones (D2 = B) las columnas están en `parameters`."""
    en_columnas = lector.execute(
        "SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'reportes'"
    ).fetchone()
    assert en_columnas["n"] == 0  # no hay vistas ni tablas en `reportes`
    en_parametros = lector.execute(
        """SELECT parameter_name FROM information_schema.parameters
            WHERE specific_schema = 'reportes'
              AND (parameter_name ILIKE '%%password%%' OR parameter_name ILIKE '%%email%%'
                   OR parameter_name ILIKE '%%token%%' OR parameter_name ILIKE '%%secret%%'
                   OR parameter_name ILIKE '%%is\\_%%')""",
        (),
    ).fetchall()
    assert en_parametros == []


def test_las_claves_de_detalle_tampoco(dueno):
    por = ay.usuario(dueno, "zz_admin", "Zoila", "Admin")
    ay.correccion(
        dueno, "MovimientoSalida", 999, "edicion",
        {"tipo": "venta", "cantidad": 10, "password": "x", "email": "a@b", "is_staff": True,
         "token": "t", "secret": "s", "producto_nombre": "Gallo", "uuid": "u", "motivo": "m"},
        {"tipo": "venta", "cantidad": 6, "password": "y", "producto_nombre": "Gallo"},
        "me equivoqué", f"{DIA_D} 21:02:00-06", por,
    )
    filas = dueno.execute("SELECT detalle FROM reportes.para_revisar(%s, %s)", (D, D)).fetchall()

    def claves(nodo):
        if isinstance(nodo, dict):
            for clave, valor in nodo.items():
                yield clave
                yield from claves(valor)
        elif isinstance(nodo, list):
            for valor in nodo:
                yield from claves(valor)

    todas = {c for f in filas for c in claves(f["detalle"])}
    assert not [c for c in todas if any(p in c.lower() for p in PROHIBIDAS)]
    # Solo lo que está en la lista blanca del contrato.
    assert todas <= {
        "registro", "antes", "despues", "cambios", "tipo", "fecha", "cantidad", "precio_venta_unitario",
        "costo_unitario_snapshot", "producto_nombre", "registrado_por_username", "fecha_conteo", "contado",
        "diferencia", "diferencia_original", "cantidad_confirmada", "costo_unitario", "ocurrido_en", "creado_en",
    }
