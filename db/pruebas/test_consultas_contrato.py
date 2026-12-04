"""001-T9 · Columnas y tipos de cada consulta de `db/consultas/` (CONTRATO.md §3).

Se ejecutan como `reportes_lector`, a través de `reporte.datos`, igual que
en el reporte. Los tipos importan: el bot (TypeScript, `pg`) convierte cada
columna según su tipo de Postgres (CONTRATO §1.2).
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
from psycopg.rows import dict_row

from reporte import consultas, datos
from reportes_base import DIA_D, LECTOR

D = dt.date.fromisoformat(DIA_D)

# OID de cada tipo en Postgres.
TEXT, BOOL, INT, BIGINT, NUMERIC, DATE, TSTZ, JSONB = 25, 16, 23, 20, 1700, 1082, 1184, 3802
BIGINT_LISTA = 1016  # bigint[]
DINERO = NUMERIC


def _medidas():
    columnas = {}
    for m, tipo in (("vendio", DINERO), ("productos_vendidos", BIGINT), ("costo", DINERO),
                    ("perdida", DINERO), ("ganancia", DINERO)):
        columnas |= {m: tipo, f"{m}_ant": tipo, f"{m}_dif": tipo, f"{m}_pct": INT}
    return columnas


# Columna → tipo, tal como lo fija CONTRATO §3.
COLUMNAS = {
    "info": {"version": TEXT, "zona": TEXT, "hora_corte_jornada": INT},
    "corte": {"ultimo_en_servidor": TSTZ, "ultimo_ocurrido_en": TSTZ, "zona": TEXT},
    "resumen": {
        "desde": DATE, "hasta": DATE, "vendio": DINERO, "productos_vendidos": BIGINT, "costo": DINERO,
        "perdida_mermas": DINERO, "perdida_faltantes": DINERO, "perdida": DINERO, "ganancia": DINERO,
        "lineas_venta": BIGINT, "dias_con_datos": INT,
    },
    "resumen_comparado": {
        "desde": DATE, "hasta": DATE, "desde_ant": DATE, "hasta_ant": DATE, **_medidas(),
        "perdida_mermas": DINERO, "perdida_faltantes": DINERO, "lineas_venta": BIGINT,
        "dias_con_datos": INT, "dias_con_datos_ant": INT,
    },
    "resumen_por_dia": {
        "fecha": DATE, "con_datos": BOOL, "vendio": DINERO, "costo": DINERO, "perdida_mermas": DINERO,
        "perdida_faltantes": DINERO, "perdida": DINERO, "ganancia": DINERO,
        "productos_vendidos": BIGINT, "lineas_venta": BIGINT,
        "mejor_dia": BOOL, "peor_dia": BOOL, "sin_ventas": BOOL, "dias_sin_ventas": BIGINT,
    },
    "resumen_por_semana": {"desde": DATE, "hasta": DATE, "vendio": DINERO, "lineas_venta": BIGINT,
                           "mejor_semana": BOOL},
    "ventas_por_producto": {
        "puesto": BIGINT, "producto_id": BIGINT, "producto": TEXT, "categoria": TEXT, "activo": BOOL,
        "es_derivado": BOOL, "producto_base_id": BIGINT, "producto_base": TEXT, "factor": INT,
        "cantidad": BIGINT, "unidades_base": BIGINT, "importe": DINERO, "costo": DINERO,
        "total_productos": BIGINT, "total_cantidad": BIGINT, "total_importe": DINERO,
        "ganancia": DINERO, "lineas_sin_costo": BIGINT, "total_costo": DINERO, "total_ganancia": DINERO,
        "total_lineas_sin_costo": BIGINT,
    },
    "ventas_unidades_base": {
        "producto_base_id": BIGINT, "producto_base": TEXT, "producto_id": BIGINT, "producto": TEXT,
        "es_derivado": BOOL, "factor": INT, "cantidad": BIGINT, "unidades_base": BIGINT,
        "importe": DINERO, "base_unidades": BIGINT, "base_importe": DINERO,
        "costo": DINERO, "ganancia": DINERO, "lineas_sin_costo": BIGINT,
        "base_costo": DINERO, "base_ganancia": DINERO, "base_lineas_sin_costo": BIGINT,
    },
    "ventas_por_categoria": {
        "categoria_id": BIGINT, "categoria": TEXT, "producto_id": BIGINT, "producto_base_id": BIGINT,
        "producto": TEXT, "producto_base": TEXT, "es_derivado": BOOL, "factor": INT,
        "cantidad": BIGINT, "unidades_base": BIGINT, "importe": DINERO,
        "categoria_cantidad": BIGINT, "categoria_unidades_base": BIGINT, "categoria_importe": DINERO,
        "total_cantidad": BIGINT, "total_unidades_base": BIGINT, "total_productos": BIGINT,
        "total_importe": DINERO,
        "costo": DINERO, "ganancia": DINERO, "lineas_sin_costo": BIGINT,
        "categoria_costo": DINERO, "categoria_ganancia": DINERO, "categoria_lineas_sin_costo": BIGINT,
        "total_costo": DINERO, "total_ganancia": DINERO, "total_lineas_sin_costo": BIGINT,
    },
    "ventas_por_dia": {
        "fecha": DATE, "cantidad": BIGINT, "unidades_base": BIGINT, "importe": DINERO,
        "total_cantidad": BIGINT, "total_unidades_base": BIGINT, "total_importe": DINERO,
        "mejor_dia": BOOL,
    },
    "perdidas": {
        "movimiento_id": BIGINT, "producto_id": BIGINT, "discrepancia_id": BIGINT, "fecha": DATE,
        "fecha_conteo": DATE, "origen": TEXT, "producto": TEXT, "motivo": TEXT, "registrado_por": TEXT,
        "cantidad": INT, "costo_unitario": DINERO, "costo": DINERO, "confirmado_en": TSTZ,
        "total_mermas": DINERO, "total_faltantes": DINERO, "total_perdida": DINERO, "total_filas": BIGINT,
    },
    "confirmadas_despues": {
        "movimiento_id": BIGINT, "producto_id": BIGINT, "discrepancia_id": BIGINT, "fecha": DATE,
        "fecha_conteo": DATE, "dia_confirmado": DATE, "confirmado_en": TSTZ, "producto": TEXT,
        "registrado_por": TEXT, "cantidad": INT, "costo": DINERO, "total_costo": DINERO,
    },
    "existencias": {
        "producto_id": BIGINT, "producto_base_id": BIGINT, "producto": TEXT, "categoria": TEXT,
        "producto_base": TEXT, "activo": BOOL, "es_derivado": BOOL, "factor": INT,
        "con_inventario": BOOL, "existencias": BIGINT, "existencias_base": BIGINT,
        "alcanza_para": BIGINT, "ultimo_conteo_fecha": DATE, "ultimo_conteo_cantidad": INT,
        "ultimo_conteo_ocurrido_en": TSTZ, "total_existencias": BIGINT, "total_filas": BIGINT,
    },
    "para_revisar": {
        "tipo": TEXT, "dia": DATE, "momento": TSTZ, "producto": TEXT, "cantidad": INT, "monto": DINERO,
        "quien": TEXT, "motivo": TEXT, "detalle": JSONB, "referencia": TEXT, "abierto": BOOL,
        "prioridad": INT, "orden": BIGINT, "total_filas": BIGINT,
    },
    "buscar_productos": {
        "producto_id": BIGINT, "categoria_id": BIGINT, "producto_base_id": BIGINT, "nombre": TEXT,
        "categoria": TEXT, "producto_base": TEXT, "activo": BOOL, "es_derivado": BOOL, "factor": INT,
        "precio_venta_actual": DINERO, "coincidencia": TEXT,
    },
    "categorias": {
        "categoria_id": BIGINT, "categoria": TEXT, "categoria_busqueda": TEXT,
        "productos": BIGINT, "productos_activos": BIGINT,
    },
    "registros_tardios": {
        "tipo": TEXT, "fecha": DATE, "registrado_por": TEXT, "registros": BIGINT, "cantidad": BIGINT,
        "monto": DINERO, "primero": TSTZ, "ultimo": TSTZ,
    },
    "compras_desde": {
        "lote_id": BIGINT, "producto_id": BIGINT, "producto_base_id": BIGINT, "producto_base": TEXT,
        "cantidad_base": BIGINT, "ocurrido_en": TSTZ, "creado_en": TSTZ, "existencias_despues": BIGINT,
        "siguiente_desde": TEXT,
    },
    "asuntos_para_revisar": {"asuntos": BIGINT},
    "inventario_bajo": {
        "producto_id": BIGINT, "producto": TEXT, "activo": BOOL, "lote_id": BIGINT, "lote_ocurrido": TEXT,
        "cargado": BIGINT, "cargado_dia": DATE, "referencia": BIGINT, "existencias": BIGINT, "porcentaje": INT,
        "nivel": TEXT, "rearmar": BOOL, "cursor": TEXT, "vistos": BIGINT_LISTA,
    },
}

# Valores de ejemplo para ejecutar cada consulta sobre el día D.
EJEMPLO = {
    "info": {},
    "corte": {},
    "resumen": {"desde": D, "hasta": D},
    "resumen_comparado": {"desde": D, "hasta": D, "desde_ant": D - dt.timedelta(7), "hasta_ant": D - dt.timedelta(7)},
    "resumen_por_dia": {"desde": D, "hasta": D},
    "resumen_por_semana": {"desde": D, "hasta": D},
    "ventas_por_producto": {"desde": D, "hasta": D, "orden": "mas", "limite": None},
    "ventas_unidades_base": {"desde": D, "hasta": D, "producto_base_ids": [1, 2]},
    "ventas_por_categoria": {"desde": D, "hasta": D, "categoria_ids": [1, 2], "limite": None},
    "ventas_por_dia": {"desde": D, "hasta": D, "producto_base_ids": [1], "categoria_ids": None},
    "perdidas": {"desde": D, "hasta": D},
    "confirmadas_despues": {"desde_evento": D, "hasta_evento": D},
    "existencias": {"producto_ids": None, "categoria_ids": None, "orden": None, "limite": None},
    "para_revisar": {"desde": D, "hasta": D},
    "buscar_productos": {"texto": "gallo"},
    "categorias": {},
    "registros_tardios": consultas.ventana_registros_tardios(D),
    # Los dos lotes de los casos de referencia llegaron el día D−1.
    "compras_desde": {"desde": dt.datetime(2026, 11, 1, tzinfo=dt.timezone.utc)},
    "asuntos_para_revisar": {"desde": D, "hasta": D, **consultas.ventana_registros_tardios(D)},
    # La revisión completa desde antes de esos dos lotes, sin nada guardado.
    "inventario_bajo": {"inicio": dt.datetime(2026, 11, 1, tzinfo=dt.timezone.utc),
                        "cursor": dt.datetime(2026, 11, 1, tzinfo=dt.timezone.utc),
                        "completa": True, "estado": "[]", "vistos": []},
}


@pytest.fixture(scope="module")
def conexion(entorno):
    with datos.abrir(entorno.lector, LECTOR) as abiertos:
        yield abiertos._con


def test_hay_columnas_y_ejemplo_para_cada_consulta():
    assert set(COLUMNAS) == set(EJEMPLO) == set(consultas.nombres())


@pytest.mark.parametrize("nombre", sorted(COLUMNAS))
def test_columnas_y_tipos_del_contrato(conexion, nombre):
    consulta = consultas.cargar(nombre)
    with conexion.cursor(row_factory=dict_row) as cur:
        cur.execute(consulta.sql, consulta.argumentos(EJEMPLO[nombre]))
        nombres = [c.name for c in cur.description]
        recibidas = {c.name: c.type_code for c in cur.description}
        filas = cur.fetchall()
    assert recibidas == COLUMNAS[nombre]
    assert nombres == list(COLUMNAS[nombre]), "en el orden del contrato"
    assert len(nombres) == len(set(nombres)), "columnas repetidas"
    # El dinero siempre con 2 decimales exactos (CONTRATO §1.2).
    for fila in filas:
        for columna, tipo in COLUMNAS[nombre].items():
            if tipo == NUMERIC and fila[columna] is not None:
                assert isinstance(fila[columna], Decimal)
                assert fila[columna].as_tuple().exponent == -2, (columna, fila[columna])


def test_las_consultas_con_detalle_tienen_filas_con_el_ejemplo(conexion):
    """Para que la prueba de tipos de dinero no pase con resultados vacíos."""
    vacias = {"confirmadas_despues", "registros_tardios"}  # los casos de referencia no los tienen
    for nombre in sorted(set(EJEMPLO) - vacias):
        assert datos.ejecutar(conexion, nombre, **EJEMPLO[nombre]), nombre
