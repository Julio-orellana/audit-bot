"""`reportes.compras(desde)` y `db/consultas/compras_desde.sql` (contrato 1.2.0, feature 006).

Una fila por lote de compra que llegó al servidor después de `desde`, con lo
que había de su producto base justo después del lote (`existencias_despues`).
CONTRATO §2.9 y §3.17.

La cuenta se comprueba por tres caminos distintos:

1. a mano, en un caso con lotes de base y de derivado, empates y salidas
   antes y después;
2. contra `reportes.existencias()`, la función que ya está en producción:
   se borra todo lo posterior al lote y lo que diga `existencias()` tiene
   que ser `existencias_despues`;
3. contra la regla escrita en Python, con movimientos al azar.

Cada prueba arma su caso dentro de una transacción que se deshace.
"""

from __future__ import annotations

import datetime as dt
import random
import re

import psycopg
import pytest

import reportes_ayudas as ay
from reporte import consultas, datos
from reportes_base import COMPRAS_CONTRA_EXISTENCIAS, LECTOR, lineas

GT = dt.timezone(dt.timedelta(hours=-6))
DIA = dt.date(2026, 12, 1)  # después de los casos de referencia (17 y 18 de noviembre)
ANTES_DEL_DIA = dt.datetime(2026, 11, 30, tzinfo=GT)

# OID de cada tipo en Postgres.
TEXT, BIGINT, TSTZ = 25, 20, 1184


def hora(texto: str) -> dt.datetime:
    """«10:00» o «10:00:05» del día de la prueba, en Guatemala."""
    return dt.datetime.combine(DIA, dt.time.fromisoformat(texto), tzinfo=GT)


def compras(con, desde=ANTES_DEL_DIA) -> list[dict]:
    return con.execute("SELECT * FROM reportes.compras(%s)", (desde,)).fetchall()


def por_lote(con, desde=ANTES_DEL_DIA) -> dict[int, dict]:
    return {f["lote_id"]: f for f in compras(con, desde)}


def existencias(con, producto_id: int):
    return con.execute(
        "SELECT existencias FROM reportes.existencias() WHERE producto_id = %s", (producto_id,)
    ).fetchone()["existencias"]


@pytest.fixture
def caso(dueno):
    """Un día de `zz base`, con su presentación `zz cubeta` (6 unidades) y otro producto aparte.

        09:00  venta de 3 base (antes de cualquier compra)               →  −3
        10:00  L1: compra de 100 base                                    →  97
        11:00  venta de 2 cubetas (12 unidades)                          →  85
        12:00  venta de 5 base                                           →  80
        12:00  L2: compra de 50 base, a la misma hora que esa venta      → 130
        12:00  L3: compra de 20 base, a la misma hora que L2             → 150
        13:00  merma de 4 base                                           → 146
        13:30  sobrante de 2 base (ajuste de −2)                         → 148
        14:00  L4: «compra» de 3 cubetas: no suma (Audit App no la deja)  → 148
        15:00  venta de 1 cubeta (6 unidades)                            → 142
        16:00  L5: compra de 10 base                                     → 152
        17:00  venta de 2 base                                           → 150
        12:00  L6: compra de 7 del otro producto                         →   7
    """
    con = dueno
    cat = ay.categoria(con, "zz compras")
    base = ay.producto(con, "zz base", cat)
    cubeta = ay.producto(con, "zz cubeta", cat, base=base, factor=6)
    otro = ay.producto(con, "zz otro", cat)

    def compra(producto, cantidad, a_las, llego=None):
        return ay.compra(con, producto, DIA, cantidad, "5.00", ocurrido_en=hora(a_las), creado_en=hora(llego or a_las))

    def salida(producto, tipo, cantidad, a_las, llego=None):
        return ay.salida(con, producto, DIA, tipo, cantidad, precio="9.00" if tipo == "venta" else None,
                         ocurrido_en=hora(a_las), creado_en=hora(llego or a_las))

    salida(base, "venta", 3, "09:00")
    l1 = compra(base, 100, "10:00", llego="10:00:05")
    salida(cubeta, "venta", 2, "11:00")
    # L2 y L3 ocurren a la misma hora. L3 llegó ANTES al servidor: el desempate es por id, no por llegada.
    l2 = compra(base, 50, "12:00", llego="12:00:09")
    l3 = compra(base, 20, "12:00", llego="12:00:02")
    salida(base, "venta", 5, "12:00")  # misma hora que L2 y L3, y registrada después: ya está descontada
    salida(base, "merma", 4, "13:00")
    salida(base, "ajuste", -2, "13:30")
    l4 = compra(cubeta, 3, "14:00")
    salida(cubeta, "venta", 1, "15:00")
    l5 = compra(base, 10, "16:00")
    salida(base, "venta", 2, "17:00")
    l6 = compra(otro, 7, "12:00", llego="12:00:05")
    assert l2 < l3
    return {"con": con, "base": base, "cubeta": cubeta, "otro": otro,
            "l1": l1, "l2": l2, "l3": l3, "l4": l4, "l5": l5, "l6": l6}


# ---------------------------------------------------------------- lo que devuelve


def test_una_fila_por_lote_con_las_existencias_justo_despues(caso):
    con, base, cubeta, otro = caso["con"], caso["base"], caso["cubeta"], caso["otro"]
    filas = por_lote(con)
    assert set(filas) == {caso[n] for n in ("l1", "l2", "l3", "l4", "l5", "l6")}

    def resumen(lote):
        f = filas[caso[lote]]
        return (f["producto_id"], f["producto_base_id"], f["producto_base"], f["cantidad_base"],
                f["existencias_despues"])

    assert resumen("l1") == (base, base, "zz base", 100, 97)  # 100 − la venta de 3 de las 09:00
    assert resumen("l2") == (base, base, "zz base", 50, 130)  # la venta de las 12:00 ya está descontada; L3 no
    assert resumen("l3") == (base, base, "zz base", 20, 150)  # mismo instante que L2: va después, por id
    assert resumen("l5") == (base, base, "zz base", 10, 152)
    assert resumen("l6") == (otro, otro, "zz otro", 7, 7)
    # El lote de la presentación: sale, en unidades de su base (3 × 6), y no suma a las existencias.
    assert resumen("l4") == (cubeta, base, "zz base", 18, 148)
    # Las horas son las del lote: la del equipo y la del servidor.
    assert filas[caso["l1"]]["ocurrido_en"] == hora("10:00")
    assert filas[caso["l1"]]["creado_en"] == hora("10:00:05")


def test_el_ultimo_lote_sin_salidas_posteriores_coincide_con_existencias(caso):
    con, base = caso["con"], caso["base"]
    assert existencias(con, base) == 150  # 180 compradas − 12 propias − 18 de las cubetas
    assert por_lote(con)[caso["l5"]]["existencias_despues"] == 152  # todavía falta la venta de las 17:00
    con.execute("DELETE FROM public.inventario_movimientosalida WHERE producto_id = %s AND ocurrido_en > %s",
                (base, hora("16:00")))
    assert existencias(con, base) == 152 == por_lote(con)[caso["l5"]]["existencias_despues"]


def test_columnas_y_tipos(caso):
    cur = caso["con"].execute("SELECT * FROM reportes.compras(%s)", (ANTES_DEL_DIA,))
    assert [(c.name, c.type_code) for c in cur.description] == [
        ("lote_id", BIGINT), ("producto_id", BIGINT), ("producto_base_id", BIGINT), ("producto_base", TEXT),
        ("cantidad_base", BIGINT), ("ocurrido_en", TSTZ), ("creado_en", TSTZ), ("existencias_despues", BIGINT),
    ]


# ---------------------------------------------------------------- `desde`


def test_desde_filtra_por_la_llegada_al_servidor_sin_incluirla(caso):
    con = caso["con"]
    llegada = {n: por_lote(con)[caso[n]]["creado_en"] for n in ("l1", "l2", "l3", "l4", "l5", "l6")}
    # En orden de llegada: l1 10:00:05 · l3 12:00:02 · l6 12:00:05 · l2 12:00:09 · l4 14:00 · l5 16:00.
    assert [f["lote_id"] for f in compras(con)] == [caso[n] for n in ("l1", "l3", "l6", "l2", "l4", "l5")]
    # El cursor es el `creado_en` del último lote visto: ese ya no vuelve a salir.
    assert [f["lote_id"] for f in compras(con, llegada["l6"])] == [caso[n] for n in ("l2", "l4", "l5")]
    assert [f["lote_id"] for f in compras(con, llegada["l6"] - dt.timedelta(microseconds=1))] == [
        caso[n] for n in ("l6", "l2", "l4", "l5")]
    assert compras(con, llegada["l5"]) == []
    # Lo que devuelve de un lote no depende de cuántos más se pidan.
    todas = por_lote(con)
    for desde in (llegada["l1"], llegada["l3"], llegada["l2"], llegada["l4"]):
        for lote, fila in por_lote(con, desde).items():
            assert fila == todas[lote]


def test_desde_el_principio_trae_todos_y_con_nulo_o_en_el_futuro_ninguno(caso):
    con = caso["con"]
    assert len(compras(con, "-infinity")) == 2 + 6  # los dos de los casos de referencia y los seis del caso
    assert compras(con, None) == []
    assert compras(con, "infinity") == []
    assert compras(con, dt.datetime(2030, 1, 1, tzinfo=GT)) == []


def test_una_venta_anterior_que_llega_tarde_al_servidor_ya_esta_descontada(dueno):
    """Lo registrado sin conexión: cuenta la hora del equipo (`ocurrido_en`), como en existencias()."""
    cat = ay.categoria(dueno, "zz tarde")
    base = ay.producto(dueno, "zz tarde base", cat)
    lote = ay.compra(dueno, base, DIA, 40, "5.00", ocurrido_en=hora("10:00"), creado_en=hora("10:00"))
    assert por_lote(dueno)[lote]["existencias_despues"] == 40
    ay.salida(dueno, base, DIA, "venta", 6, precio="9.00", ocurrido_en=hora("09:30"), creado_en=hora("18:00"))
    assert por_lote(dueno)[lote]["existencias_despues"] == 34
    # Y al revés: una venta con el reloj adelantado (dice 11:00, llegó a las 09:00) no se descuenta.
    ay.salida(dueno, base, DIA, "venta", 1, precio="9.00", ocurrido_en=hora("11:00"), creado_en=hora("09:00"),
              reloj=True)
    assert por_lote(dueno)[lote]["existencias_despues"] == 34
    assert existencias(dueno, base) == 33


# ---------------------------------------------------------------- la regla de existencias()


def test_cuadra_con_existencias_reconstruida_a_la_hora_de_cada_lote(caso):
    """Se borra todo lo que pasó después del lote (compras por hora e id; salidas por hora) y se le
    pregunta a `reportes.existencias()`, la función que ya está en producción."""
    con, base, familia = caso["con"], caso["base"], [caso["base"], caso["cubeta"]]
    antes = por_lote(con)
    for nombre, esperado in (("l1", 97), ("l2", 130), ("l3", 150), ("l4", 148), ("l5", 152)):
        fila = antes[caso[nombre]]
        with con.transaction(force_rollback=True):
            con.execute(
                """DELETE FROM public.inventario_lotecompra
                    WHERE producto_id = ANY(%s) AND (ocurrido_en, id) > (%s, %s)""",
                (familia, fila["ocurrido_en"], fila["lote_id"]))
            con.execute(
                "DELETE FROM public.inventario_movimientosalida WHERE producto_id = ANY(%s) AND ocurrido_en > %s",
                (familia, fila["ocurrido_en"]))
            assert existencias(con, base) == esperado == fila["existencias_despues"], nombre
            # Con la historia recortada ahí, la función dice lo mismo de ese lote.
            assert por_lote(con)[fila["lote_id"]]["existencias_despues"] == esperado, nombre
    assert por_lote(con) == antes


def test_usa_el_factor_actual_para_toda_la_historia(caso):
    con, cubeta = caso["con"], caso["cubeta"]
    con.execute("UPDATE public.inventario_producto SET factor_equivalencia = 12 WHERE id = %s", (cubeta,))
    filas = por_lote(con)
    # Las 2 cubetas de las 11:00 ahora pesan 24, y la de las 15:00, 12.
    assert [filas[caso[n]]["existencias_despues"] for n in ("l1", "l2", "l3", "l4", "l5")] == [97, 118, 138, 136, 134]
    assert filas[caso["l4"]]["cantidad_base"] == 36
    assert existencias(con, caso["base"]) == 132


def test_el_lote_de_un_derivado_no_suma_ni_al_que_viene_despues(caso):
    """Igual que `stock_teorico()` y `existencias()`: las compras se cuentan en el producto base."""
    con = caso["con"]
    sin_l4 = {n: por_lote(con)[caso[n]]["existencias_despues"] for n in ("l1", "l2", "l3", "l5")}
    con.execute("UPDATE public.inventario_lotecompra SET cantidad = 500 WHERE id = %s", (caso["l4"],))
    filas = por_lote(con)
    assert filas[caso["l4"]]["cantidad_base"] == 3000
    assert filas[caso["l4"]]["existencias_despues"] == 148
    assert {n: filas[caso[n]]["existencias_despues"] for n in sin_l4} == sin_l4
    assert existencias(con, caso["base"]) == 150


def test_si_la_base_es_a_su_vez_un_derivado_no_hay_existencias(dueno):
    """Audit App no deja encadenar derivados. Si pasara, existencias() no le da existencias a esa
    «base», y aquí la fila sale con `existencias_despues` nula en vez de un número inventado."""
    cat = ay.categoria(dueno, "zz cadena")
    raiz = ay.producto(dueno, "zz raiz", cat)
    medio = ay.producto(dueno, "zz medio", cat, base=raiz, factor=6)
    punta = ay.producto(dueno, "zz punta", cat, base=medio, factor=4)
    l_raiz = ay.compra(dueno, raiz, DIA, 60, "5.00", ocurrido_en=hora("10:00"))
    l_medio = ay.compra(dueno, medio, DIA, 2, "5.00", ocurrido_en=hora("11:00"))
    l_punta = ay.compra(dueno, punta, DIA, 5, "5.00", ocurrido_en=hora("12:00"))
    ay.salida(dueno, punta, DIA, "venta", 1, precio="9.00", ocurrido_en=hora("10:30"))
    filas = por_lote(dueno)
    assert (filas[l_raiz]["producto_base_id"], filas[l_raiz]["existencias_despues"]) == (raiz, 60)
    assert (filas[l_medio]["producto_base_id"], filas[l_medio]["cantidad_base"],
            filas[l_medio]["existencias_despues"]) == (raiz, 12, 60)
    assert (filas[l_punta]["producto_base_id"], filas[l_punta]["producto_base"], filas[l_punta]["cantidad_base"],
            filas[l_punta]["existencias_despues"]) == (medio, "zz medio", 20, None)
    # Lo mismo que dice existencias() de cada uno.
    en_existencias = {f["producto_id"]: f["existencias"] for f in dueno.execute(
        "SELECT producto_id, existencias FROM reportes.existencias() WHERE producto_id = ANY(%s)",
        ([raiz, medio, punta],)).fetchall()}
    assert en_existencias == {raiz: 60, medio: None, punta: None}
    # Un producto que se apunta a sí mismo como base tampoco cuelga ni inventa.
    dueno.execute("UPDATE public.inventario_producto SET producto_base_id = id WHERE id = %s", (raiz,))
    assert por_lote(dueno)[l_raiz]["existencias_despues"] is None


def test_cantidades_grandes_no_desbordan(dueno):
    cat = ay.categoria(dueno, "zz grande")
    base = ay.producto(dueno, "zz grande base", cat)
    caja = ay.producto(dueno, "zz grande caja", cat, base=base, factor=1000)
    l1 = ay.compra(dueno, base, DIA, 2_147_483_647, "5.00", ocurrido_en=hora("10:00"))
    l2 = ay.compra(dueno, base, DIA, 2_147_483_647, "5.00", ocurrido_en=hora("11:00"))
    ay.salida(dueno, caja, DIA, "venta", 2_000_000_000, precio="9.00", ocurrido_en=hora("10:30"))
    l3 = ay.compra(dueno, caja, DIA, 2_147_483_647, "5.00", ocurrido_en=hora("12:00"))
    filas = por_lote(dueno)
    assert filas[l1]["existencias_despues"] == 2_147_483_647
    assert filas[l2]["existencias_despues"] == 2 * 2_147_483_647 - 2_000_000_000_000
    assert filas[l3]["cantidad_base"] == 2_147_483_647_000
    assert existencias(dueno, base) == filas[l2]["existencias_despues"]


def test_un_producto_inactivo_y_uno_sin_salidas_tambien_salen(dueno):
    cat = ay.categoria(dueno, "zz inactivo")
    apagado = ay.producto(dueno, "zz apagado", cat, activo=False)
    lote = ay.compra(dueno, apagado, DIA, 9, "5.00", ocurrido_en=hora("10:00"))
    vacio = ay.compra(dueno, apagado, DIA, 0, "5.00", ocurrido_en=hora("11:00"))
    filas = por_lote(dueno)
    assert (filas[lote]["cantidad_base"], filas[lote]["existencias_despues"]) == (9, 9)
    assert (filas[vacio]["cantidad_base"], filas[vacio]["existencias_despues"]) == (0, 9)


# ---------------------------------------------------------------- contra la regla escrita aparte


def _regla(lote: dict, lotes: list[dict], salidas: list[dict], productos: dict[int, tuple]) -> int:
    """La regla de CONTRATO §2.9, escrita sin ventanas ni orden: para un lote, lo que suma y lo que resta."""
    base = productos[lote["producto_id"]][0] or lote["producto_id"]
    total = 0
    for otro in lotes:
        if otro["producto_id"] == base and (otro["ocurrido_en"], otro["id"]) <= (lote["ocurrido_en"], lote["id"]):
            total += otro["cantidad"]
    for salida in salidas:
        base_de_la_salida, factor = productos[salida["producto_id"]]
        if salida["ocurrido_en"] > lote["ocurrido_en"]:
            continue
        if salida["producto_id"] == base:
            total -= salida["cantidad"]
        elif base_de_la_salida == base:
            total -= salida["cantidad"] * factor
    return total


@pytest.mark.parametrize("semilla", [1, 2, 3, 4, 5])
def test_con_movimientos_al_azar_cuadra_con_la_regla_y_con_existencias(dueno, semilla):
    """Dos familias con presentaciones, muchas horas repetidas, sobrantes y lotes de derivado."""
    azar = random.Random(semilla)
    cat = ay.categoria(dueno, f"zz azar {semilla}")
    bases = [ay.producto(dueno, f"zz azar {semilla} base {i}", cat) for i in range(2)]
    derivados = [ay.producto(dueno, f"zz azar {semilla} derivado {i}", cat, base=bases[i % 2],
                             factor=azar.choice([2, 6, 12, 24])) for i in range(3)]
    todos = bases + derivados
    minuto = lambda: hora("10:00") + dt.timedelta(minutes=azar.randrange(12))  # pocas horas: muchos empates
    for _ in range(40):
        producto = azar.choice(bases + bases + todos)  # la mayoría, de producto base
        ay.compra(dueno, producto, DIA, azar.randrange(0, 200), "5.00", ocurrido_en=minuto(),
                  creado_en=hora("18:00") + dt.timedelta(seconds=azar.randrange(600)))
    for _ in range(150):
        tipo = azar.choice(["venta", "venta", "venta", "merma", "ajuste"])
        cantidad = azar.randrange(-5, 6) if tipo == "ajuste" else azar.randrange(1, 9)
        ay.salida(dueno, azar.choice(todos), DIA, tipo, cantidad, precio="9.00" if tipo == "venta" else None,
                  ocurrido_en=minuto())

    productos = {p["id"]: (p["producto_base_id"], p["factor_equivalencia"]) for p in dueno.execute(
        "SELECT id, producto_base_id, factor_equivalencia FROM public.inventario_producto").fetchall()}
    lotes = dueno.execute(
        "SELECT id, producto_id, cantidad, ocurrido_en FROM public.inventario_lotecompra").fetchall()
    salidas = dueno.execute(
        "SELECT producto_id, cantidad, ocurrido_en FROM public.inventario_movimientosalida").fetchall()
    filas = por_lote(dueno, "-infinity")
    assert set(filas) == {lote["id"] for lote in lotes} and len(lotes) == 42

    for lote in lotes:
        fila = filas[lote["id"]]
        base, factor = productos[lote["producto_id"]]
        assert fila["producto_base_id"] == (base or lote["producto_id"])
        assert fila["cantidad_base"] == lote["cantidad"] * (factor if base else 1)
        assert fila["existencias_despues"] == _regla(lote, lotes, salidas, productos), lote

    # El último lote de cada base, con todo lo posterior borrado, es lo que dice existencias().
    for base in bases:
        familia = [base] + [d for d in derivados if productos[d][0] == base]
        ultimo = max((lote for lote in lotes if lote["producto_id"] in familia),
                     key=lambda lote: (lote["ocurrido_en"], lote["id"]))
        with dueno.transaction(force_rollback=True):
            dueno.execute("DELETE FROM public.inventario_movimientosalida WHERE producto_id = ANY(%s) AND ocurrido_en > %s",
                          (familia, ultimo["ocurrido_en"]))
            assert existencias(dueno, base) == filas[ultimo["id"]]["existencias_despues"]


# ---------------------------------------------------------------- la comprobación para Neon


def test_la_comprobacion_para_neon_da_cero_diferencias(caso):
    """`db/verificacion/compras_contra_existencias.sql`: lo que se ejecuta en la rama de prueba y en
    producción después de migrar. Una línea de números, sin nombres ni cifras del negocio."""
    con = caso["con"]
    # Los 2 productos de los casos de referencia y los 2 del caso; 2 + 6 lotes.
    assert lineas(con, COMPRAS_CONTRA_EXISTENCIAS) == ["productos=4|diferencias=0|lotes=8|sin_existencias=0"]
    # Y sí avisa cuando no cuadra: la misma comprobación sobre una función que cuenta uno de más.
    con.execute("""
        CREATE FUNCTION reportes.zz_compras(desde timestamptz)
        RETURNS TABLE (lote_id bigint, producto_id bigint, producto_base_id bigint, producto_base text,
                       cantidad_base bigint, ocurrido_en timestamptz, creado_en timestamptz,
                       existencias_despues bigint)
        LANGUAGE sql STABLE
        AS $$ SELECT c.lote_id, c.producto_id, c.producto_base_id, c.producto_base, c.cantidad_base, c.ocurrido_en,
                     c.creado_en, c.existencias_despues + CASE WHEN c.producto_base = 'zz base' THEN 1 ELSE 0 END
                FROM reportes.compras(zz_compras.desde) c $$""")
    comprobacion = COMPRAS_CONTRA_EXISTENCIAS.read_text(encoding="utf-8")
    assert comprobacion.count("reportes.compras('-infinity')") == 1
    (fila,) = con.execute(
        comprobacion.replace("reportes.compras('-infinity')", "reportes.zz_compras('-infinity')")).fetchall()
    assert list(fila.values()) == ["productos=4|diferencias=1|lotes=8|sin_existencias=0"]


def test_la_comprobacion_para_neon_cuenta_los_lotes_sin_existencias_y_no_la_ejecuta_el_lector(dueno, lector):
    cat = ay.categoria(dueno, "zz neon")
    raiz = ay.producto(dueno, "zz neon raiz", cat)
    medio = ay.producto(dueno, "zz neon medio", cat, base=raiz, factor=6)
    punta = ay.producto(dueno, "zz neon punta", cat, base=medio, factor=4)
    ay.compra(dueno, raiz, DIA, 60, "5.00", ocurrido_en=hora("10:00"))
    ay.compra(dueno, punta, DIA, 5, "5.00", ocurrido_en=hora("12:00"))
    ay.salida(dueno, medio, DIA, "venta", 2, precio="9.00", ocurrido_en=hora("13:00"))
    assert lineas(dueno, COMPRAS_CONTRA_EXISTENCIAS) == ["productos=3|diferencias=0|lotes=4|sin_existencias=1"]
    # Lee una tabla de Audit App a propósito: es una comprobación del dueño, no del lector.
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        lineas(lector, COMPRAS_CONTRA_EXISTENCIAS)


# ---------------------------------------------------------------- el lector


def test_el_lector_la_ejecuta_y_no_lee_las_tablas(lector):
    filas = lector.execute("SELECT * FROM reportes.compras('-infinity')").fetchall()
    assert [(f["lote_id"], f["producto_base"], f["cantidad_base"], f["existencias_despues"]) for f in filas] == [
        (1, "Gallo", 100, 100), (2, "Gallo lata", 24, 24)]
    assert lector.execute("SELECT current_user AS u").fetchone()["u"] == LECTOR
    for tabla in ("inventario_lotecompra", "inventario_movimientosalida", "inventario_producto"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with lector.transaction():
                lector.execute(f"SELECT count(*) FROM public.{tabla}")
    permisos = lector.execute("""
        SELECT has_function_privilege(current_user, 'reportes.compras(timestamptz)', 'EXECUTE') AS ejecuta,
               has_function_privilege('public', 'reportes.compras(timestamptz)', 'EXECUTE') AS publico,
               has_table_privilege(current_user, 'public.inventario_lotecompra',
                                   'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS tabla
    """).fetchone()
    assert permisos == {"ejecuta": True, "publico": False, "tabla": False}


def test_el_lector_ve_lo_mismo_que_el_dueno_con_un_caso_completo(admin):
    """El caso de arriba lo arma el superusuario y lo lee `reportes_lector`, en solo lectura."""
    cat = ay.categoria(admin, "zz lector")
    base = ay.producto(admin, "zz lector base", cat)
    cubeta = ay.producto(admin, "zz lector cubeta", cat, base=base, factor=6)
    l1 = ay.compra(admin, base, DIA, 100, "5.00", ocurrido_en=hora("10:00"))
    ay.salida(admin, cubeta, DIA, "venta", 2, precio="60.00", ocurrido_en=hora("11:00"))
    l2 = ay.compra(admin, base, DIA, 50, "5.00", ocurrido_en=hora("12:00"))
    como_dueno = por_lote(admin)
    admin.execute("SET LOCAL ROLE reportes_lector")
    admin.execute("SET LOCAL transaction_read_only = on")
    como_lector = por_lote(admin)
    assert como_lector == como_dueno
    assert [como_lector[lote]["existencias_despues"] for lote in (l1, l2)] == [100, 138]
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        with admin.transaction():
            admin.execute("SELECT count(*) FROM public.inventario_lotecompra")


def test_no_escribe_ni_tiene_sql_dinamico(lector):
    """STABLE (Postgres rechaza cualquier escritura dentro), sin EXECUTE y con cada tabla nombrada con su esquema."""
    f = lector.execute(
        """SELECT provolatile, prosecdef, proconfig, prosrc
             FROM pg_proc WHERE oid = 'reportes.compras(timestamptz)'::regprocedure"""
    ).fetchone()
    assert (f["provolatile"], f["prosecdef"], f["proconfig"]) == ("s", True, ["search_path=pg_catalog, pg_temp"])
    cuerpo = re.sub(r"--[^\n]*", "", f["prosrc"])
    assert not re.search(r"\b(INSERT|UPDATE|DELETE|TRUNCATE|EXECUTE|COPY|format\s*\()", cuerpo, re.I)
    # Lee tres tablas, todas con `public.`; de `auth_user`, nada.
    assert set(re.findall(r"\bpublic\.(\w+)", cuerpo)) == {
        "inventario_lotecompra", "inventario_movimientosalida", "inventario_producto"}
    assert not re.search(r"(?<!public\.)\binventario_\w+|\bauth_user\b", cuerpo)
    # Dentro de una transacción de solo lectura responde igual.
    assert lector.execute("SHOW transaction_read_only").fetchone()["transaction_read_only"] == "on"
    assert len(lector.execute("SELECT * FROM reportes.compras('-infinity')").fetchall()) == 2


# ---------------------------------------------------------------- la consulta compartida


@pytest.fixture(scope="module")
def como_lector(entorno):
    with datos.abrir(entorno.lector, LECTOR) as abiertos:
        yield abiertos


def test_compras_desde_sobre_los_casos_de_referencia(como_lector):
    """Como la usará la revisión de inventario: con `reporte.datos`, como `reportes_lector`."""
    filas = como_lector.consulta("compras_desde", desde=dt.datetime(2026, 11, 1, tzinfo=GT))
    assert [(f["lote_id"], f["producto_id"], f["producto_base_id"], f["producto_base"], f["cantidad_base"],
             f["existencias_despues"]) for f in filas] == [(1, 1, 1, "Gallo", 100, 100), (2, 2, 2, "Gallo lata", 24, 24)]
    assert filas[0]["ocurrido_en"] == dt.datetime(2026, 11, 17, 15, 0, 0, tzinfo=GT)
    assert filas[0]["creado_en"] == dt.datetime(2026, 11, 17, 15, 0, 5, tzinfo=GT)
    # El cursor: el texto de la última fila, tal cual, y ya no sale nada.
    assert [dt.datetime.fromisoformat(f["siguiente_desde"]) for f in filas] == [f["creado_en"] for f in filas]
    assert como_lector.consulta("compras_desde", desde=filas[-1]["siguiente_desde"]) == []
    assert [f["lote_id"] for f in como_lector.consulta("compras_desde", desde=filas[0]["siguiente_desde"])] == [2]
    # Primera revisión (006 R2): el cursor arranca en la hora actual y no hay avisos de inventario viejo.
    assert como_lector.consulta("compras_desde", desde=dt.datetime.now(dt.timezone.utc)) == []


def test_compras_desde_ordena_por_llegada_y_la_ultima_fila_de_cada_base_es_su_ultimo_lote(caso):
    con = caso["con"]
    filas = datos.ejecutar(con, "compras_desde", desde=ANTES_DEL_DIA)
    assert [f["lote_id"] for f in filas] == [caso[n] for n in ("l1", "l3", "l6", "l2", "l4", "l5")]
    assert filas == sorted(filas, key=lambda f: (f["creado_en"], f["lote_id"]))
    ultima = {f["producto_base_id"]: f for f in filas}
    assert ultima[caso["base"]]["lote_id"] == caso["l5"] and ultima[caso["base"]]["existencias_despues"] == 152
    assert ultima[caso["otro"]]["existencias_despues"] == 7
    # Las ocho columnas de la función llegan sin cambios.
    de_la_funcion = por_lote(con)
    for fila in filas:
        assert {c: v for c, v in fila.items() if c != "siguiente_desde"} == de_la_funcion[fila["lote_id"]]


def test_el_cursor_de_texto_no_pierde_los_microsegundos(dueno):
    """Postgres guarda microsegundos; un `Date` de JavaScript, milisegundos. Con el cursor recortado
    el mismo lote volvería a salir en la revisión siguiente y rearmaría sus avisos."""
    cat = ay.categoria(dueno, "zz cursor")
    base = ay.producto(dueno, "zz cursor base", cat)
    llego = dt.datetime(2026, 12, 1, 16, 5, 0, 123456, tzinfo=GT)
    lote = ay.compra(dueno, base, DIA, 30, "5.00", ocurrido_en=hora("16:04"), creado_en=llego)
    (fila,) = datos.ejecutar(dueno, "compras_desde", desde=ANTES_DEL_DIA)
    assert fila["lote_id"] == lote and fila["creado_en"] == llego
    assert ".123456" in fila["siguiente_desde"]
    assert dt.datetime.fromisoformat(fila["siguiente_desde"]) == llego
    # Con el texto, el lote no vuelve.
    assert datos.ejecutar(dueno, "compras_desde", desde=fila["siguiente_desde"]) == []
    # Con la hora recortada a milisegundos, como la guardaría JavaScript, sí.
    recortada = llego.replace(microsecond=123000)
    assert [f["lote_id"] for f in datos.ejecutar(dueno, "compras_desde", desde=recortada)] == [lote]
    # El texto no depende de cómo muestre las fechas la sesión.
    # (Solo se lee esa columna: psycopg no entiende las fechas con otro DateStyle.)
    consulta = consultas.cargar("compras_desde")
    dueno.execute("SET LOCAL DateStyle = 'SQL, DMY'")
    dueno.execute("SET LOCAL TimeZone = 'Asia/Tokyo'")
    (otra,) = dueno.execute(f"SELECT x.siguiente_desde FROM ({consulta.sql}) AS x",
                            consulta.argumentos({"desde": ANTES_DEL_DIA})).fetchall()
    assert otra["siguiente_desde"] == "2026-12-02T07:05:00.123456+09:00"
    assert dt.datetime.fromisoformat(otra["siguiente_desde"]) == llego
    assert dueno.execute(f"SELECT count(*) AS n FROM ({consulta.sql}) AS x",
                         consulta.argumentos({"desde": otra["siguiente_desde"]})).fetchone()["n"] == 0
