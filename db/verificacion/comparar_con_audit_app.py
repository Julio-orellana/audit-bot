"""Compara las funciones de `reportes` con el código real de Audit App.

Criterios de spec/features/001-vistas-reportes/spec.md:

* CA-3: existencias = `Producto.stock_teorico()` en el 100 % de los productos
  (base y derivados).
* CA-4: totales = `services.resumen_general()` al centavo, con TODOS los
  productos (activos e inactivos), en un día, una semana y un mes reales, y
  además en todo el historial.

CÓMO SE EJECUTA (plan.md §5). Siempre DENTRO de `manage.py shell`, sobre la
rama `prueba-reportes` de Neon y con la copia `audit-app 2`:

    export PYTHONDONTWRITEBYTECODE=1
    export DATABASE_URL="<rama prueba-reportes>" DIRECT_DATABASE_URL="<la misma>"
    export RAMA_ESPERADA="<id del endpoint de la rama, p. ej. ep-xxxx-yyyy-12345678>"
    cd ~/Desktop/"audit-app 2"
    venv/bin/python manage.py shell < ~/Desktop/audit-bot/db/verificacion/comparar_con_audit_app.py

Opcionales:

    COMPARAR_DIA=2026-11-18       día a comparar (por defecto, el último con ventas)
    COMPARAR_SEMANA=2026-11-11    cualquier día de la semana a comparar (lunes a domingo)
    COMPARAR_MES=2026-10          mes a comparar
    COMPARAR_SALIDA=<carpeta>     dónde dejar el CSV (por defecto,
                                  ~/Desktop/audit-bot/db/verificacion/salida, ignorada por git)

SEGURIDAD

* Solo corre dentro de `manage.py shell`: así Audit App no arranca su hilo de
  sincronización offline, que podría subir a la base lo pendiente del equipo.
* Se detiene si el servidor conectado no es la rama indicada en RAMA_ESPERADA.
* Pone cada conexión en solo lectura antes de consultar nada. No escribe en
  la base: solo lee, y deja un CSV en este equipo.

Termina con código 0 si no hay ninguna diferencia, 1 si hay alguna y 2 si no
pudo comparar.
"""

import csv
import datetime as dt
import os
import pathlib
import sys
from decimal import Decimal

VERSION_MAYOR_ESPERADA = "1"
CAMPOS_CA4 = (
    # (clave de resumen_general, descripción)
    ("unidades_vendidas", "productos vendidos"),
    ("ingreso", "vendió"),
    ("costo_de_lo_vendido", "costo"),
    ("perdida_por_merma", "pérdida por mermas"),
    ("perdida_por_ajuste", "pérdida por faltantes confirmados"),
    ("ganancia_neta", "ganancia"),
)


def _detener(mensaje):
    print(f"\nNO SE COMPARÓ: {mensaje}", file=sys.stderr)
    sys.exit(2)


def _comprobar_entorno():
    """Dentro de `manage.py shell`, contra la rama esperada y en solo lectura."""
    try:
        from django.apps import apps
        from django.conf import settings
    except ImportError:
        _detener("esto se ejecuta dentro de `manage.py shell` de Audit App (ver el encabezado).")
    if not apps.ready:
        _detener("Django no está iniciado. Ejecútalo con `manage.py shell < este_archivo`.")
    if len(sys.argv) < 2 or sys.argv[1] != "shell":
        _detener(
            "solo se ejecuta con `manage.py shell`. Con cualquier otro arranque, Audit App "
            "enciende el hilo de sincronización offline y podría escribir en la base."
        )

    rama = os.environ.get("RAMA_ESPERADA", "").strip()
    if len(rama) < 8:
        _detener("falta RAMA_ESPERADA (el id del endpoint de la rama `prueba-reportes`).")

    for nombre in ("DATABASE_URL", "DIRECT_DATABASE_URL"):
        if rama not in os.environ.get(nombre, ""):
            _detener(f"{nombre} no apunta a la rama esperada. Exporta las dos variables con la URL de la rama.")

    base = settings.DATABASES["default"]
    # Audit App usa su propio backend (`inventario.db_backend`), que hereda
    # del de PostgreSQL: el nombre del ENGINE no dice "postgresql", así que
    # se pregunta al backend qué motor es. Esto no abre ninguna conexión.
    from django.db import connections
    if connections["default"].vendor != "postgresql":
        _detener("la base por defecto no es PostgreSQL: Audit App cayó a su SQLite local.")
    if rama not in str(base.get("HOST", "")):
        _detener("el servidor al que Django se va a conectar NO es la rama esperada. No se consultó nada.")
    return rama


def _conexion_de_solo_lectura(rama):
    """Toda conexión que se abra a partir de aquí arranca en solo lectura."""
    from django.db import connection
    from django.db.backends.signals import connection_created

    def _solo_lectura(sender, connection, **_kwargs):
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:
                cursor.execute("SET default_transaction_read_only = on")

    # `weak=False`: la función es local y no debe desaparecer.
    connection_created.connect(_solo_lectura, weak=False, dispatch_uid="audit_bot_comparacion_solo_lectura")
    connection.close()  # la siguiente consulta abre una conexión nueva, ya en solo lectura

    with connection.cursor() as cursor:
        cursor.execute("SHOW transaction_read_only")
        if cursor.fetchone()[0] != "on":
            _detener("la conexión no quedó en solo lectura.")
        cursor.execute("SELECT current_database(), current_user")
        base, usuario = cursor.fetchone()
    if rama not in str(connection.settings_dict.get("HOST", "")):
        _detener("la conexión abierta no es la de la rama esperada.")
    print(f"Conectado en solo lectura a la base «{base}» de la rama esperada, como «{usuario}».")
    return connection


def _version(conexion):
    with conexion.cursor() as cursor:
        try:
            cursor.execute("SELECT version, zona, hora_corte_jornada FROM reportes.info()")
        except Exception as error:  # noqa: BLE001 - se informa y se detiene
            _detener(f"no se pudo leer reportes.info(). ¿Ya se aplicó db/reportes.sql en esta rama? ({error})")
        version, zona, corte = cursor.fetchone()
    if version.split(".")[0] != VERSION_MAYOR_ESPERADA:
        _detener(f"la versión de `reportes` es {version}; este script compara la {VERSION_MAYOR_ESPERADA}.x.")
    print(f"reportes {version} · zona {zona} · hora de corte {corte}")


def _filas(conexion, consulta, parametros=()):
    with conexion.cursor() as cursor:
        cursor.execute(consulta, parametros)
        columnas = [c[0] for c in cursor.description]
        return [dict(zip(columnas, fila)) for fila in cursor.fetchall()]


# --------------------------------------------------------------------- CA-3


def comparar_existencias(conexion, diferencias):
    from inventario.models import Producto

    reportes = {
        f["producto_id"]: f
        for f in _filas(conexion, "SELECT producto_id, es_derivado, existencias, alcanza_para FROM reportes.existencias()")
    }
    productos = list(Producto.objects.all().order_by("pk"))
    comparados = 0
    for producto in productos:
        try:
            esperado = producto.stock_teorico()
        except (ZeroDivisionError, RecursionError) as error:
            # Un derivado con factor 0, o un producto que es su propio base:
            # Audit App falla; `reportes` devuelve nulo.
            esperado = None
            nota = type(error).__name__
        else:
            nota = ""
        fila = reportes.pop(producto.pk, None)
        if fila is None:
            diferencias.append(("CA-3", "", producto.pk, producto.nombre, "existencias", esperado, "(no está en reportes)"))
            continue
        obtenido = fila["alcanza_para"] if fila["es_derivado"] else fila["existencias"]
        comparados += 1
        if obtenido != esperado:
            diferencias.append(("CA-3", nota, producto.pk, producto.nombre, "existencias", esperado, obtenido))
    for sobrante_id in reportes:
        diferencias.append(("CA-3", "", sobrante_id, "", "existencias", "(no está en Audit App)", "(está en reportes)"))
    print(f"CA-3 · existencias contra stock_teorico(): {comparados} productos comparados.")
    return comparados


# --------------------------------------------------------------------- CA-4


def _rangos(conexion):
    """Un día, una semana (lunes a domingo) y un mes reales, y todo el historial."""
    limites = _filas(
        conexion,
        """SELECT min(fecha) AS primero, max(fecha) AS ultimo,
                  max(fecha) FILTER (WHERE tipo = 'venta') AS ultima_venta
             FROM public.inventario_movimientosalida""",
    )[0]
    if limites["ultimo"] is None:
        _detener("la base no tiene ninguna salida registrada: no hay nada que comparar.")
    referencia = limites["ultima_venta"] or limites["ultimo"]

    dia = dt.date.fromisoformat(os.environ["COMPARAR_DIA"]) if os.environ.get("COMPARAR_DIA") else referencia

    if os.environ.get("COMPARAR_SEMANA"):
        en_semana = dt.date.fromisoformat(os.environ["COMPARAR_SEMANA"])
        lunes = en_semana - dt.timedelta(days=en_semana.weekday())
    else:
        # La última semana completa (lunes a domingo) que termina en el día de referencia o antes.
        domingo = referencia - dt.timedelta(days=(referencia.weekday() + 1) % 7)
        lunes = domingo - dt.timedelta(days=6)

    if os.environ.get("COMPARAR_MES"):
        anio, mes = (int(x) for x in os.environ["COMPARAR_MES"].split("-"))
        primero = dt.date(anio, mes, 1)
    else:
        # El último mes completo anterior al del día de referencia.
        primero = (referencia.replace(day=1) - dt.timedelta(days=1)).replace(day=1)
    fin_de_mes = (primero.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)

    return [
        ("un día", dia, dia),
        ("una semana", lunes, lunes + dt.timedelta(days=6)),
        ("un mes", primero, fin_de_mes),
        ("todo el historial", limites["primero"], limites["ultimo"]),
    ]


def comparar_totales(conexion, diferencias):
    from inventario.models import Producto
    from inventario.services import resumen_general

    todos = Producto.objects.all()
    cero = Decimal("0.00")
    for nombre, desde, hasta in _rangos(conexion):
        etiqueta = f"{nombre} ({desde} a {hasta})"
        resumen = resumen_general(desde, hasta, productos=todos)

        # --- Totales generales ---
        total = _filas(
            conexion,
            """SELECT COALESCE(sum(productos_vendidos), 0)::bigint       AS unidades_vendidas,
                      COALESCE(sum(vendio), 0)::numeric(14,2)            AS ingreso,
                      COALESCE(sum(costo), 0)::numeric(14,2)             AS costo_de_lo_vendido,
                      COALESCE(sum(perdida_mermas), 0)::numeric(14,2)    AS perdida_por_merma,
                      COALESCE(sum(perdida_faltantes), 0)::numeric(14,2) AS perdida_por_ajuste,
                      COALESCE(sum(ganancia), 0)::numeric(14,2)          AS ganancia_neta,
                      COALESCE(sum(lineas_venta), 0)::bigint             AS lineas
                 FROM reportes.resumen_diario(%s, %s)""",
            (desde, hasta),
        )[0]
        for clave, _descripcion in CAMPOS_CA4:
            if total[clave] != resumen["totales"][clave]:
                diferencias.append(("CA-4", etiqueta, "", "(total)", clave, resumen["totales"][clave], total[clave]))

        # --- Producto por producto, para saber dónde está una diferencia ---
        ventas = {
            f["producto_id"]: f
            for f in _filas(
                conexion,
                """SELECT producto_id, sum(cantidad)::bigint AS unidades, sum(importe) AS ingreso, sum(costo) AS costo
                     FROM reportes.ventas(%s, %s) GROUP BY producto_id""",
                (desde, hasta),
            )
        }
        perdidas = {}
        for f in _filas(
            conexion,
            "SELECT producto_id, origen, sum(costo) AS costo FROM reportes.perdidas(%s, %s) GROUP BY producto_id, origen",
            (desde, hasta),
        ):
            perdidas.setdefault(f["producto_id"], {})[f["origen"]] = f["costo"]

        vistos = set()
        for fila in resumen["productos"]:
            pid = fila["producto"].pk
            vistos.add(pid)
            venta = ventas.get(pid, {})
            perdida = perdidas.get(pid, {})
            ingreso = venta.get("ingreso") or cero
            costo = venta.get("costo") or cero
            merma = perdida.get("merma") or cero
            faltante = perdida.get("faltante_confirmado") or cero
            obtenido = {
                "unidades_vendidas": venta.get("unidades") or 0,
                "ingreso": ingreso,
                "costo_de_lo_vendido": costo,
                "perdida_por_merma": merma,
                "perdida_por_ajuste": faltante,
                "ganancia_neta": ingreso - costo - merma - faltante,
            }
            for clave, _descripcion in CAMPOS_CA4:
                if obtenido[clave] != fila[clave]:
                    diferencias.append(("CA-4", etiqueta, pid, fila["producto_nombre"], clave, fila[clave], obtenido[clave]))
        for pid in (set(ventas) | set(perdidas)) - vistos:
            diferencias.append(("CA-4", etiqueta, pid, "", "producto", "(no está en Audit App)", "(tiene movimientos en reportes)"))

        aviso = "" if total["lineas"] else "  ← SIN VENTAS en este rango: elige otro con COMPARAR_*"
        print(
            f"CA-4 · {etiqueta}: {len(resumen['productos'])} productos, {total['lineas']} ventas, "
            f"vendió Q{resumen['totales']['ingreso']}, ganancia Q{resumen['totales']['ganancia_neta']}.{aviso}"
        )


# --------------------------------------------------------------------- salida


def _guardar(diferencias):
    carpeta = pathlib.Path(
        os.environ.get("COMPARAR_SALIDA")
        or pathlib.Path.home() / "Desktop" / "audit-bot" / "db" / "verificacion" / "salida"
    )
    carpeta.mkdir(parents=True, exist_ok=True)
    ruta = carpeta / f"diferencias-{dt.datetime.now():%Y%m%d-%H%M%S}.csv"
    with ruta.open("w", newline="", encoding="utf-8") as archivo:
        salida = csv.writer(archivo)
        salida.writerow(["criterio", "rango", "producto_id", "producto", "campo", "audit_app", "reportes"])
        salida.writerows(diferencias)
    return ruta


def principal():
    rama = _comprobar_entorno()
    conexion = _conexion_de_solo_lectura(rama)
    _version(conexion)

    diferencias = []
    comparados = comparar_existencias(conexion, diferencias)
    if comparados == 0:
        _detener("no hay productos en la base.")
    comparar_totales(conexion, diferencias)

    ruta = _guardar(diferencias)
    ca3 = sum(1 for d in diferencias if d[0] == "CA-3")
    ca4 = sum(1 for d in diferencias if d[0] == "CA-4")
    print()
    print(f"CA-3: {ca3} diferencias.  CA-4: {ca4} diferencias.")
    print(f"Detalle en: {ruta}")
    if diferencias:
        print("HAY DIFERENCIAS. No apliques `reportes` en producción hasta entenderlas.")
        sys.exit(1)
    print("TODO CUADRA: existencias y totales son idénticos a los de Audit App.")
    sys.exit(0)


principal()
