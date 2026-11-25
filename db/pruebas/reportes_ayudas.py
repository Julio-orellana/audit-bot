"""Ayudas para armar casos de prueba dentro de una transacción.

Cada función inserta una fila en una tabla de Audit App con valores por
defecto razonables y devuelve su id. La conexión de la prueba deshace todo
al terminar, así que los 9 casos de referencia quedan intactos.
"""

from __future__ import annotations

import itertools
import json
import uuid

_ids = itertools.count(1000)


def nuevo_id() -> int:
    return next(_ids)


def _hora(fecha, hora: str = "12:00:00") -> str:
    return f"{fecha} {hora}-06"


def usuario(con, username: str, nombre: str = "", apellido: str = "") -> int:
    uid = nuevo_id()
    con.execute(
        """INSERT INTO public.auth_user
             (id, password, is_superuser, username, first_name, last_name, email, is_staff, is_active, date_joined)
           VALUES (%s, '!sin-acceso', false, %s, %s, %s, 'no-debe-salir@ejemplo.test', false, true, now())""",
        (uid, username, nombre, apellido),
    )
    return uid


def categoria(con, nombre: str) -> int:
    cid = nuevo_id()
    con.execute(
        "INSERT INTO public.inventario_categoria (id, nombre, activo) VALUES (%s, %s, true)", (cid, nombre)
    )
    return cid


def producto(con, nombre: str, categoria_id: int, *, precio="10.00", base=None, factor=1, activo=True) -> int:
    pid = nuevo_id()
    con.execute(
        """INSERT INTO public.inventario_producto
             (id, nombre, precio_venta_actual, activo, creado_en, categoria_id, producto_base_id, factor_equivalencia)
           VALUES (%s, %s, %s, %s, now(), %s, %s, %s)""",
        (pid, nombre, precio, activo, categoria_id, base, factor),
    )
    return pid


def compra(con, producto_id: int, fecha, cantidad: int, costo, *, por=None,
           ocurrido_en=None, creado_en=None, reloj=False) -> int:
    lid = nuevo_id()
    ocurrido_en = ocurrido_en or _hora(fecha)
    con.execute(
        """INSERT INTO public.inventario_lotecompra
             (id, fecha, cantidad, costo_unitario, creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (lid, fecha, cantidad, costo, creado_en or ocurrido_en, por, producto_id, uuid.uuid4(), ocurrido_en, reloj),
    )
    return lid


def salida(con, producto_id: int, fecha, tipo: str, cantidad: int, *, precio=None, costo="0.00",
           motivo=None, por=None, ocurrido_en=None, creado_en=None, reloj=False) -> int:
    mid = nuevo_id()
    ocurrido_en = ocurrido_en or _hora(fecha)
    con.execute(
        """INSERT INTO public.inventario_movimientosalida
             (id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot, motivo,
              creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (mid, fecha, tipo, cantidad, precio, costo, motivo, creado_en or ocurrido_en, por, producto_id,
         uuid.uuid4(), ocurrido_en, reloj),
    )
    return mid


def conteo(con, producto_id: int, fecha, contado: int, *, por=None, ocurrido_en=None,
           creado_en=None, reloj=False, ajuste_id=None) -> int:
    cid = nuevo_id()
    ocurrido_en = ocurrido_en or _hora(fecha)
    con.execute(
        """INSERT INTO public.inventario_conteofisico
             (id, fecha, cantidad_contada, creado_en, registrado_por_id, ajuste_generado_id, producto_id,
              uuid, ocurrido_en, reloj_sospechoso)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        (cid, fecha, contado, creado_en or ocurrido_en, por, ajuste_id, producto_id, uuid.uuid4(), ocurrido_en, reloj),
    )
    return cid


def discrepancia(con, conteo_id: int, producto_id: int, contado: int, teorico: int, *,
                 estado="pendiente", requiere_revision=False, recalculada=None, confirmada=None,
                 ajuste_id=None, nota="", resuelta_en=None, resuelta_por=None) -> int:
    did = nuevo_id()
    con.execute(
        """INSERT INTO public.inventario_discrepanciainventario
             (id, contado, teorico_al_conteo, diferencia, estado, requiere_revision, teorico_recalculado,
              diferencia_recalculada, motivo_revision, cantidad_confirmada, nota_resolucion, resuelta_en,
              creado_en, ajuste_id, conteo_id, producto_id, resuelta_por_id)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, '', %s, %s, %s, now(), %s, %s, %s, %s)""",
        (did, contado, teorico, contado - teorico, estado, requiere_revision,
         None if recalculada is None else contado - recalculada, recalculada, confirmada, nota,
         resuelta_en, ajuste_id, conteo_id, producto_id, resuelta_por),
    )
    return did


def correccion(con, tipo_registro: str, registro_id: int, accion: str, antes, despues, motivo: str,
               fecha: str, por=None) -> int:
    cid = nuevo_id()
    con.execute(
        """INSERT INTO public.inventario_correccionhistorial
             (id, tipo_registro, registro_id, accion, datos_anteriores, datos_nuevos, motivo, fecha, realizado_por_id)
           VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s)""",
        (cid, tipo_registro, registro_id, accion, json.dumps(antes),
         None if despues is None else json.dumps(despues), motivo, fecha, por),
    )
    return cid
