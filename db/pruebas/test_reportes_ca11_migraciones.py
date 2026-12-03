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

from reporte.datos import ejecutar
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


# ------------------------------------------------------------------ A16: una lectura abierta sí hace esperar


def test_lectura_abierta_conserva_lock_de_migracion(lector):
    """La prueba del informe (A16): caracteriza el bloqueo mientras la transacción sigue abierta."""
    lector.execute("SELECT count(*) FROM reportes.productos()").fetchone()
    f = lector.execute("""
        SELECT EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid()
            AND relation='public.inventario_producto'::regclass
            AND mode='AccessShareLock' AND granted) AS retenido
    """).fetchone()
    assert f["retenido"]


def test_el_alter_espera_a_que_termine_la_lectura(lector, dueno):
    """Lo que dice plan.md §2.1: con `lock_timeout`, 55P03 (un OperationalError); al terminar la lectura, pasa."""
    alter = "ALTER TABLE public.inventario_producto ADD COLUMN zz_a16 integer"
    lector.execute("SELECT count(*) FROM reportes.productos()").fetchone()
    dueno.execute("SET LOCAL lock_timeout = '200ms'")
    with pytest.raises(psycopg.errors.LockNotAvailable) as error:
        with dueno.transaction():
            dueno.execute(alter)
    assert error.value.sqlstate == "55P03" and isinstance(error.value, psycopg.OperationalError)
    lector.rollback()  # la lectura termina y suelta el bloqueo
    dueno.execute(alter)


def test_el_lector_tiene_los_limites_que_acotan_la_espera(lector):
    """De estos valores sale el tiempo de espera recomendado al migrador (plan.md §2.1)."""
    valores = {n: lector.execute("SELECT current_setting(%s) AS v", (n,)).fetchone()["v"]
               for n in ("statement_timeout", "idle_in_transaction_session_timeout", "lock_timeout",
                         "transaction_timeout")}
    assert valores == {"statement_timeout": "15s", "idle_in_transaction_session_timeout": "30s",
                       "lock_timeout": "3s", "transaction_timeout": "0"}


# ------------------------------------------------------------------ A17: la versión no mira el esquema de Audit App


def test_info_antes_y_despues_de_un_cambio_incompatible(dueno):
    """La prueba del informe (A17): `info()` dice lo mismo aunque una función ya no pueda correr."""
    antes = ejecutar(dueno, "info")[0]["version"]
    dueno.execute("ALTER TABLE public.inventario_movimientosalida RENAME motivo TO a1_motivo")
    assert ejecutar(dueno, "info")[0]["version"] == antes == "1.3.0"
    with pytest.raises(psycopg.errors.UndefinedColumn):
        dueno.execute("SELECT * FROM reportes.perdidas(%s,%s)", (D, D))


def test_la_deriva_se_ve_al_llamar_la_funcion_aunque_no_haya_filas(dueno):
    """Por eso basta llamar a cada función después de un `migrate`: no hacen falta datos del día."""
    dueno.execute("ALTER TABLE public.inventario_movimientosalida RENAME motivo TO a1_motivo")
    sin_datos = dt.date(1990, 1, 1)
    with pytest.raises(psycopg.errors.UndefinedColumn):
        dueno.execute("SELECT count(*) FROM reportes.perdidas(%s,%s)", (sin_datos, sin_datos))
