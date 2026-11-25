"""CA-11 · Una migración de Audit App que cambia una columna usada no se bloquea.

Audit App ejecuta `migrate` cada vez que arranca. Con vistas, Postgres
rechazaría cambiar el tipo de una columna usada y la app no abriría. Con
funciones de cuerpo en texto (D2 = B) no hay dependencias registradas: la
migración pasa siempre. Cada prueba deshace sus cambios al terminar.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import psycopg
import pytest

from reportes_base import DIA_D

D = dt.date.fromisoformat(DIA_D)

# Cambios de tipo sobre columnas que las funciones SÍ usan.
CAMBIOS_DE_TIPO = [
    # El ensayo de plan.md §7.3.
    "ALTER TABLE public.inventario_movimientosalida ALTER COLUMN motivo TYPE varchar(300)",
    # El caso real que motivó D2: la migración 0016 cambió esta columna de varchar(10) a varchar(15).
    "ALTER TABLE public.inventario_correccionhistorial ALTER COLUMN accion TYPE varchar(20)",
    "ALTER TABLE public.inventario_movimientosalida ALTER COLUMN tipo TYPE varchar(20)",
    "ALTER TABLE public.inventario_movimientosalida ALTER COLUMN cantidad TYPE bigint",
    "ALTER TABLE public.inventario_movimientosalida ALTER COLUMN precio_venta_unitario TYPE numeric(12,2)",
    "ALTER TABLE public.inventario_movimientosalida ALTER COLUMN costo_unitario_snapshot TYPE numeric(12,4)",
    "ALTER TABLE public.inventario_producto ALTER COLUMN nombre TYPE varchar(200)",
    "ALTER TABLE public.inventario_producto ALTER COLUMN factor_equivalencia TYPE bigint",
    "ALTER TABLE public.inventario_lotecompra ALTER COLUMN costo_unitario TYPE numeric(12,4)",
    "ALTER TABLE public.inventario_discrepanciainventario ALTER COLUMN estado TYPE varchar(20)",
    "ALTER TABLE public.inventario_categoria ALTER COLUMN nombre TYPE text",
    # Una versión nueva de Django que cambie `auth_user` (columnas con permiso por columna).
    "ALTER TABLE public.auth_user ALTER COLUMN first_name TYPE varchar(200)",
    "ALTER TABLE public.auth_user ALTER COLUMN username TYPE varchar(300)",
]


def _totales(con):
    dia = con.execute(
        "SELECT vendio, costo, perdida, ganancia FROM reportes.resumen_diario(%s, %s)", (D, D)
    ).fetchone()
    gallo = con.execute(
        "SELECT existencias FROM reportes.existencias() WHERE producto = 'Gallo'"
    ).fetchone()
    revisar = con.execute("SELECT count(*) AS n FROM reportes.para_revisar(%s, %s)", (D, D)).fetchone()
    return (dia["vendio"], dia["costo"], dia["perdida"], dia["ganancia"], gallo["existencias"], revisar["n"])


ESPERADO = (Decimal("575.00"), Decimal("309.00"), Decimal("120.00"), Decimal("146.00"), 70, 4)


@pytest.mark.parametrize("migracion", CAMBIOS_DE_TIPO)
def test_cambiar_el_tipo_de_una_columna_usada_pasa_sin_error(dueno, migracion):
    assert _totales(dueno) == ESPERADO
    dueno.execute(migracion)  # no lanza nada: eso es el criterio
    # Y las funciones siguen respondiendo con las mismas cifras.
    assert _totales(dueno) == ESPERADO


def test_con_una_vista_esa_misma_migracion_se_bloquearia(dueno):
    """El contraste: demuestra que la prueba de arriba mide lo que debe (opción D2 = A)."""
    dueno.execute(
        "CREATE VIEW pg_temp.zz_vista AS SELECT m.motivo, m.cantidad FROM public.inventario_movimientosalida m"
    )
    with pytest.raises(psycopg.errors.FeatureNotSupported, match="used by a view"):
        with dueno.transaction():
            dueno.execute(CAMBIOS_DE_TIPO[0])


def test_agregar_y_borrar_columnas_tampoco_se_bloquea(dueno):
    dueno.execute("ALTER TABLE public.inventario_movimientosalida ADD COLUMN zz_nueva integer")
    dueno.execute("ALTER TABLE public.inventario_lotecompra DROP COLUMN notas")
    dueno.execute("ALTER TABLE public.inventario_producto DROP COLUMN stock_teorico_cache")
    dueno.execute("ALTER TABLE public.auth_user DROP COLUMN last_login")
    assert _totales(dueno) == ESPERADO


def test_si_desaparece_una_columna_usada_falla_el_reporte_no_la_migracion(dueno):
    """Lo peor que puede pasar: la migración pasa y el reporte da un error claro."""
    # La migración: pasa.
    dueno.execute("ALTER TABLE public.inventario_movimientosalida RENAME COLUMN motivo TO motivo_nuevo")
    # El reporte: falla al consultarlo, con un error que nombra la columna.
    with pytest.raises(psycopg.errors.UndefinedColumn, match="motivo"):
        with dueno.transaction():
            dueno.execute("SELECT * FROM reportes.perdidas(%s, %s)", (D, D))
    # Lo que no usa esa columna sigue funcionando.
    assert dueno.execute("SELECT count(*) AS n FROM reportes.ventas(%s, %s)", (D, D)).fetchone()["n"] == 3


def test_borrar_una_tabla_que_no_usamos_o_renombrar_una_usada_no_se_bloquea(dueno):
    dueno.execute("DROP TABLE public.inventario_referenciaventaimportada")
    dueno.execute("ALTER TABLE public.inventario_categoria RENAME TO inventario_categoria_vieja")
    with pytest.raises(psycopg.errors.UndefinedTable):
        with dueno.transaction():
            dueno.execute("SELECT * FROM reportes.productos()")
