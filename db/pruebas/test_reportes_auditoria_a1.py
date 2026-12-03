"""Auditoría A1 (spec/features/001-vistas-reportes/auditoria-a1.md) · hallazgos corregidos en 1.1.0.

Las pruebas que propuso el informe para A01, A03, A04, A05, A06, A07, A08, A12
y A13, más los casos vecinos de cada una. Tres se adaptaron:

* A05: Julio definió `con_compras` como «al menos un lote con cantidad > 0»
  (29/11/2026). El informe proponía que una compra de cantidad 0 contara.
* A02 y A19: lo que el lector recibe de PUBLIC no se puede quitar desde
  `db/rol-solo-lectura.sql`. Aquí se prueba que el archivo lo avisa y que la
  propuesta de `db/endurecer-public.sql` lo cierra, ensayada en una
  transacción que se deshace.

Lo que agrega cada prueba se deshace al terminar.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timezone
from decimal import Decimal

import psycopg
import pytest

import reportes_ayudas as ay
from reporte.datos import ejecutar
from reportes_base import DEFINIDOR, DUENO, ENDURECER, LECTOR, LLEGADA, RAIZ, ROL_LECTOR, transacciones

D = date(2026, 10, 1)
E = date(2026, 10, 2)
GT = "2026-10-01 12:00-06"

INT4_MAX = 2_147_483_647
INT4_MIN = -2_147_483_648


def revision(con, referencia):
    return con.execute(
        "SELECT * FROM reportes.para_revisar(%s,%s,false) WHERE referencia=%s",
        (D, E, referencia),
    ).fetchone()


# ---------------------------------------------------------------- A01 · ruta de búsqueda


def test_ruta_con_esquema_temporal_al_final(lector):
    filas = lector.execute("""
        SELECT proname, proconfig FROM pg_proc
        WHERE pronamespace='reportes'::regnamespace AND prosecdef
    """).fetchall()
    assert len(filas) == 10
    assert all(f["proconfig"] == ["search_path=pg_catalog, pg_temp"] for f in filas)


def test_una_tabla_temporal_con_nombre_de_tipo_del_sistema_no_cambia_nada(entorno):
    """Una tabla temporal crea un tipo con su nombre. Con la ruta anterior, `::text` dentro
    de una función podía resolverse al tipo temporal del lector."""
    with psycopg.connect(entorno.lector, autocommit=True) as con:
        con.execute("SET default_transaction_read_only = off")
        for tipo in ("text", "date", "jsonb", "numeric", "int4", "int8", "bool", "timestamptz"):
            con.execute(psycopg.sql.SQL("CREATE TEMP TABLE {} (x integer)").format(psycopg.sql.Identifier(tipo)))
        con.execute("SET search_path = pg_temp, reportes, public")
        assert con.execute("SELECT version, zona FROM reportes.info()").fetchone() == ("1.3.0", "America/Guatemala")
        assert con.execute("SELECT reportes.normalizar('Ron Zacapà')").fetchone()[0] == "ron zacapa"
        assert str(con.execute(
            "SELECT vendio FROM reportes.resumen_diario('2026-11-18', '2026-11-18')").fetchone()[0]) == "575.00"
        assert con.execute("SELECT count(*) FROM reportes.existencias()").fetchone()[0] == 4
        assert con.execute("SELECT count(*) FROM reportes.para_revisar('2026-11-18', '2026-11-18')").fetchone()[0] > 0
        assert con.execute("SELECT ultimo_en_servidor IS NOT NULL FROM reportes.corte_datos()").fetchone()[0]


def test_ninguna_funcion_depende_de_que_public_este_en_la_ruta(lector):
    """Todo lo de Audit App va como `public.tabla` y todo lo propio como `reportes.función`."""
    tablas = lector.execute(
        "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'"
    ).fetchall()
    funciones = lector.execute(
        "SELECT proname, prosrc FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace"
    ).fetchall()
    nombres = {f["proname"] for f in funciones}
    for f in funciones:
        cuerpo = re.sub(r"--[^\n]*", "", f["prosrc"])
        for t in tablas:
            assert re.findall(rf"(?<!public\.)\b{t['relname']}\b", cuerpo) == [], (f["proname"], t["relname"])
        # Una función de reportes solo se llama con su esquema (`normalizar.texto` es su parámetro).
        for otra in nombres:
            llamadas = re.findall(rf"(?<![\w.])(?<!reportes\.){otra}\s*\(", cuerpo)
            assert llamadas == [], (f["proname"], otra)


# ---------------------------------------------------------------- A05 · con_compras


def test_existencias_termina_en_con_compras(lector):
    columnas = [c.name for c in lector.execute("SELECT * FROM reportes.existencias() LIMIT 0").description]
    assert columnas[-1] == "con_compras"
    assert columnas[:-1] == [
        "producto_id", "producto", "categoria", "activo", "es_derivado", "producto_base_id", "existencias",
        "alcanza_para", "ultimo_conteo_fecha", "ultimo_conteo_cantidad", "ultimo_conteo_ocurrido_en",
    ]
    tipo = lector.execute("SELECT pg_typeof(con_compras)::text AS t FROM reportes.existencias() LIMIT 1").fetchone()
    assert tipo["t"] == "boolean"


@pytest.mark.parametrize(
    ("caso", "aparece"),
    [("sobrante sin compras", False), ("compra de cantidad 0", False), ("compra de 1", True)],
)
def test_clasifica_por_existencia_de_compra(dueno, caso, aparece):
    """Adaptada del informe: una compra de cantidad 0 no cuenta (decisión de Julio, 29/11/2026)."""
    p = ay.producto(dueno, "A1 inventario", 1)
    if caso == "sobrante sin compras":
        ay.salida(dueno, p, D, "ajuste", -2)
    elif caso == "compra de cantidad 0":
        ay.compra(dueno, p, D, 0, "2.00")
    else:
        ay.compra(dueno, p, D, 1, "2.00")
    filas = ejecutar(dueno, "existencias", producto_ids=[p], categoria_ids=None, orden="menos", limite=10)
    assert bool(filas) == aparece
    con_compras = dueno.execute("SELECT con_compras FROM reportes.existencias() WHERE producto_id=%s", (p,)).fetchone()
    assert con_compras["con_compras"] is aparece


def test_con_compras_de_un_derivado_es_el_de_su_base_y_no_depende_de_las_ventas(dueno):
    comprada = ay.producto(dueno, "A1 base comprada", 1)
    paquete = ay.producto(dueno, "A1 paquete", 2, base=comprada, factor=6)
    nunca = ay.producto(dueno, "A1 base sin compras", 1)
    paquete_nunca = ay.producto(dueno, "A1 paquete sin compras", 2, base=nunca, factor=6)
    ay.compra(dueno, comprada, D, 6, "10.00")
    # Vendido todo: existencias 0, pero sí tuvo compras.
    ay.salida(dueno, paquete, D, "venta", 1, precio="100.00", costo="60.00")
    # Ventas y sobrante sin ninguna compra: nunca tuvo.
    ay.salida(dueno, paquete_nunca, D, "venta", 2, precio="100.00")
    ay.salida(dueno, nunca, D, "ajuste", -30)
    filas = {f["producto_id"]: f for f in dueno.execute(
        "SELECT producto_id, existencias, alcanza_para, con_compras FROM reportes.existencias() "
        "WHERE producto_id = ANY(%s)", ([comprada, paquete, nunca, paquete_nunca],)).fetchall()}
    assert (filas[comprada]["existencias"], filas[comprada]["con_compras"]) == (0, True)
    assert filas[paquete]["con_compras"] is True
    assert (filas[nunca]["existencias"], filas[nunca]["con_compras"]) == (18, False)
    assert filas[paquete_nunca]["con_compras"] is False
    consulta = {f["producto_id"]: f["con_inventario"] for f in ejecutar(
        dueno, "existencias", producto_ids=[comprada, paquete, nunca, paquete_nunca], categoria_ids=None,
        orden=None, limite=None)}
    assert consulta == {comprada: True, paquete: True, nunca: False, paquete_nunca: False}


def test_existencias_sql_ya_no_recorre_ventas_ni_perdidas():
    texto = (RAIZ / "db" / "consultas" / "existencias.sql").read_text(encoding="utf-8")
    sin_comentarios = re.sub(r"--[^\n]*", "", texto)
    assert "reportes.ventas" not in sin_comentarios and "reportes.perdidas" not in sin_comentarios
    assert "infinity" not in sin_comentarios
    assert "con_compras" in sin_comentarios


# ---------------------------------------------------------------- A06 · conteos


def test_edicion_de_conteo_indica_cantidad_y_cambio(dueno):
    cid = ay.correccion(dueno, "ConteoFisico", 9, "edicion",
                        {"cantidad_contada": 8}, {"cantidad_contada": 5},
                        "Reconteo", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["cantidad"], f["detalle"]["cambios"]) == (8, ["cantidad"])
    assert (f["detalle"]["antes"], f["detalle"]["despues"]) == ({"cantidad": 8}, {"cantidad": 5})
    assert (f["tipo"], f["detalle"]["registro"], f["monto"]) == ("registro_editado", "conteo", None)


def test_eliminacion_de_conteo_indica_lo_que_se_habia_contado(dueno):
    antes = {"id": 4, "fecha": "2026-10-01", "cantidad_contada": 67, "notas": None, "producto": 1,
             "producto_nombre": "Gallo", "registrado_por": 3, "registrado_por_username": "mesero1",
             "ajuste_generado": None, "uuid": "no-debe-salir", "reloj_sospechoso": False}
    cid = ay.correccion(dueno, "ConteoFisico", 4, "eliminacion", antes, None, "Se contó dos veces", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["tipo"], f["producto"], f["cantidad"], f["monto"]) == ("registro_eliminado", "Gallo", 67, None)
    assert f["detalle"] == {"registro": "conteo", "antes": {
        "fecha": "2026-10-01", "cantidad": 67, "producto_nombre": "Gallo", "registrado_por_username": "mesero1"}}


def test_conteo_editado_solo_en_la_fecha_no_dice_que_cambio_la_cantidad(dueno):
    cid = ay.correccion(dueno, "ConteoFisico", 9, "edicion",
                        {"cantidad_contada": 8, "fecha": "2026-09-30"},
                        {"cantidad_contada": 8, "fecha": "2026-10-01"}, "Fecha mal puesta", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["cantidad"], f["detalle"]["cambios"]) == (8, ["fecha"])


def test_cantidad_contada_solo_se_proyecta_en_conteos(dueno):
    """En otro tipo de registro, `cantidad_contada` no es una clave permitida y no sale."""
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                        {"tipo": "venta", "cantidad_contada": 8}, None, "Caso sintético", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["cantidad"], f["detalle"]["antes"]) == (None, {"tipo": "venta"})


# ---------------------------------------------------------------- A07 · tipos del detalle


def test_detalle_de_correccion_expone_solo_valores_escalares(dueno):
    antes = {"tipo": "venta", "producto_nombre": {"campo_fuera_del_contrato": 17}}
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion", antes, None,
                        "Caso sintético", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["producto"], f["detalle"]["antes"].get("producto_nombre")) == (None, None)
    # El resto del evento se conserva.
    assert (f["tipo"], f["detalle"]["registro"], f["motivo"]) == ("venta_eliminada", "venta", "Caso sintético")


@pytest.mark.parametrize(
    ("clave", "valor", "queda"),
    [
        # Nombres y textos: solo un texto o nulo.
        ("producto_nombre", "Gallo", "Gallo"),
        ("producto_nombre", None, None),
        ("producto_nombre", 17, None),
        ("producto_nombre", True, None),
        ("producto_nombre", ["Gallo"], None),
        ("registrado_por_username", {"username": "ana", "password": "x"}, None),
        ("fecha", "2026-10-01", "2026-10-01"),
        ("fecha", 20261001, None),
        ("tipo", ["venta"], None),
        # Cantidad: solo un número.
        ("cantidad", 3, 3),
        ("cantidad", "3", None),
        ("cantidad", [3], None),
        ("cantidad", {"valor": 3}, None),
        # Precio y costo: un número, o un texto con forma de número (así los guarda Audit App).
        ("precio_venta_unitario", "35.00", "35.00"),
        ("precio_venta_unitario", 35, 35),
        ("precio_venta_unitario", "caro", None),
        ("precio_venta_unitario", {"q": "35.00"}, None),
        ("costo_unitario_snapshot", ["12.00"], None),
        ("costo_unitario_snapshot", "12.00", "12.00"),
    ],
)
def test_cada_clave_del_detalle_solo_admite_su_clase_de_valor(dueno, clave, valor, queda):
    antes = {"tipo": "venta", "cantidad": 2, "precio_venta_unitario": "10.00", "producto_nombre": "Gallo"}
    antes[clave] = valor
    despues = dict(antes)
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "edicion", antes, despues, "Caso sintético", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert f["detalle"]["antes"][clave] == queda
    assert f["detalle"]["despues"][clave] == queda
    assert f["detalle"]["cambios"] == []
    # Ningún valor del detalle es un objeto ni una lista.
    for lado in ("antes", "despues"):
        assert all(not isinstance(v, (dict, list)) for v in f["detalle"][lado].values())


def test_un_valor_compuesto_anula_ese_campo_y_no_el_monto_de_los_demas(dueno):
    antes = {"tipo": "venta", "cantidad": 3, "precio_venta_unitario": "35.00",
             "producto_nombre": ["no", "es", "texto"], "registrado_por_username": {"x": 1}}
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion", antes, None, "Caso sintético", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["tipo"], f["producto"], f["cantidad"], f["monto"]) == ("venta_eliminada", None, 3, Decimal("105.00"))
    assert f["detalle"]["antes"] == {"tipo": "venta", "cantidad": 3, "precio_venta_unitario": "35.00",
                                    "producto_nombre": None, "registrado_por_username": None}


def test_un_tipo_que_no_es_texto_no_decide_el_registro(dueno):
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                        {"tipo": {"valor": "venta"}, "cantidad": 3, "precio_venta_unitario": "35.00"},
                        None, "Caso sintético", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["tipo"], f["detalle"]["registro"], f["monto"]) == ("registro_eliminado", "salida", None)


# ---------------------------------------------------------------- A08 · corte de datos


def test_corte_incluye_la_resolucion_que_muestra_el_reporte(dueno):
    c = ay.conteo(dueno, 1, D, 3)
    instante = datetime(2030, 1, 1, 6, tzinfo=timezone.utc)
    did = ay.discrepancia(dueno, c, 1, 3, 4, estado="descartada", resuelta_en=instante)
    f = dueno.execute("""
        SELECT momento FROM reportes.para_revisar('2030-01-01','2030-01-01',false)
        WHERE referencia=%s
    """, (f"discrepancia:{did}",)).fetchone()
    assert f["momento"] == instante
    assert ejecutar(dueno, "corte")[0]["ultimo_en_servidor"] >= f["momento"]


def test_corte_no_cambia_con_una_discrepancia_sin_resolver_ni_la_hora_ocurrida(dueno):
    antes = ejecutar(dueno, "corte")[0]
    c = ay.conteo(dueno, 1, "2026-11-18", 3, ocurrido_en="2026-11-18 09:00-06")
    ay.discrepancia(dueno, c, 1, 3, 4)  # pendiente: resuelta_en es nulo
    assert ejecutar(dueno, "corte")[0] == antes
    ay.discrepancia(dueno, ay.conteo(dueno, 2, "2026-11-18", 3, ocurrido_en="2026-11-18 09:00-06"), 2, 3, 4,
                    estado="resuelta", confirmada=1, resuelta_en="2031-05-05 10:00-06")
    despues = ejecutar(dueno, "corte")[0]
    assert despues["ultimo_en_servidor"] == datetime(2031, 5, 5, 16, tzinfo=timezone.utc)
    assert despues["ultimo_ocurrido_en"] == antes["ultimo_ocurrido_en"]


# ---------------------------------------------------------------- A12 · cantidades de diez dígitos


def test_cantidad_entera_valida_en_historial(dueno):
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                        {"tipo": "venta", "cantidad": 1_000_000_000, "precio_venta_unitario": "0.01"},
                        None, "Prueba", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert (f["cantidad"], f["monto"]) == (1_000_000_000, Decimal("10000000.00"))


@pytest.mark.parametrize(
    ("cantidad", "esperada"),
    [
        (INT4_MAX, INT4_MAX),
        (INT4_MIN, INT4_MIN),
        (INT4_MAX + 1, None),
        (INT4_MIN - 1, None),
        (9_999_999_999, None),
        (99_999_999_999_999_999_999, None),
        (2.5, None),
        (0, 0),
        (-7, -7),
    ],
)
def test_conversion_segura_a_integer_en_los_dos_extremos(dueno, cantidad, esperada):
    cid = ay.correccion(dueno, "LoteCompra", 9, "eliminacion", {"cantidad": cantidad}, None, "Prueba", GT)
    f = revision(dueno, f"correccion:{cid}")
    assert f["cantidad"] == esperada
    assert f["monto"] is None


# ---------------------------------------------------------------- A13 · «alcanza para»


def test_alcanza_para_coincide_con_division_entera_exacta(dueno):
    raiz = ay.producto(dueno, "A1 base", 1)
    bulto = ay.producto(dueno, "A1 bulto", 1, base=raiz, factor=10**9)
    diez = ay.producto(dueno, "A1 decena", 1, base=raiz, factor=10)
    ay.salida(dueno, bulto, D, "venta", 10**9, precio="0.00")
    ay.salida(dueno, raiz, D, "venta", 1, precio="0.00")
    f = dueno.execute("SELECT alcanza_para FROM reportes.existencias() WHERE producto_id=%s",
                      (diez,)).fetchone()
    assert f["alcanza_para"] == (-(10**18) - 1) // 10


@pytest.mark.parametrize("existencias", [-13, -12, -7, -1, 0, 1, 5, 11, 12, 13, 2_147_483_647])
@pytest.mark.parametrize("factor", [1, 2, 6, 12, 24])
def test_alcanza_para_es_el_cociente_entero_de_python(dueno, existencias, factor):
    base = ay.producto(dueno, "A1 base chica", 1)
    derivado = ay.producto(dueno, "A1 presentación", 2, base=base, factor=factor)
    if existencias >= 0:
        ay.compra(dueno, base, D, existencias, "1.00")
    else:
        ay.salida(dueno, base, D, "venta", -existencias, precio="1.00")
    f = dueno.execute("SELECT alcanza_para FROM reportes.existencias() WHERE producto_id=%s", (derivado,)).fetchone()
    assert f["alcanza_para"] == existencias // factor


def test_factor_cero_sigue_dando_nulo(dueno):
    base = ay.producto(dueno, "A1 base cero", 1)
    derivado = ay.producto(dueno, "A1 factor cero", 2, base=base, factor=0)
    ay.compra(dueno, base, D, 7, "1.00")
    f = dueno.execute("SELECT existencias, alcanza_para FROM reportes.existencias() WHERE producto_id=%s",
                      (derivado,)).fetchone()
    assert (f["existencias"], f["alcanza_para"]) == (None, None)


# ---------------------------------------------------------------- A03 y A04 · el lector, tal cual o no se instala


def _instalar_lector_como_dueno(admin) -> list[str]:
    """Ejecuta `rol-solo-lectura.sql`, sin su COMMIT, como el dueño y dentro de la transacción
    de la prueba. Devuelve los WARNING que dio."""
    avisos: list[str] = []

    def anotar(aviso) -> None:  # el aviso solo se puede leer dentro de esta función
        if aviso.severity_nonlocalized == "WARNING":
            avisos.append(aviso.message_primary)

    admin.add_notice_handler(anotar)
    admin.execute(psycopg.sql.SQL("SET LOCAL ROLE {}").format(psycopg.sql.Identifier(DUENO)))
    (cuerpo,) = transacciones(ROL_LECTOR)
    try:
        admin.execute(cuerpo)
    finally:
        admin.remove_notice_handler(anotar)
    return avisos


def test_instalacion_rechaza_membresia_previa(admin):
    # Rol vacío en el fixture. Se conserva la transacción del test.
    admin.execute("CREATE ROLE a1_sin_permisos NOLOGIN")
    admin.execute("GRANT a1_sin_permisos TO reportes_lector")
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    sql = ROL_LECTOR.read_text(encoding="utf-8").split("BEGIN;", 1)[1]
    antes_de_confirmar = sql.split("COMMIT;", 1)[0]
    with pytest.raises(psycopg.Error) as error:
        admin.execute(antes_de_confirmar)
    assert "es miembro de otros roles: a1_sin_permisos" in str(error.value)


@pytest.mark.parametrize(
    ("preparar", "mensaje"),
    [
        ("GRANT pg_read_all_data TO reportes_lector", "es miembro de otros roles: pg_read_all_data"),
        ("ALTER ROLE reportes_lector CREATEDB", "atributos que no debe tener: CREATEDB"),
        ("ALTER ROLE reportes_lector BYPASSRLS", "atributos que no debe tener: BYPASSRLS"),
        ("CREATE SCHEMA a1_del_lector AUTHORIZATION reportes_lector", "es dueño de objetos en esta base: schema a1_del_lector"),
        ("ALTER DEFAULT PRIVILEGES FOR ROLE audit_app_dueno IN SCHEMA public GRANT SELECT ON TABLES TO reportes_lector",
         "permisos por defecto"),
        ("ALTER DEFAULT PRIVILEGES FOR ROLE audit_app_dueno GRANT EXECUTE ON FUNCTIONS TO reportes_lector",
         "permisos por defecto"),
        ("GRANT SELECT ON public.inventario_categoria TO PUBLIC", "public.inventario_categoria"),
        ("GRANT SELECT (username) ON public.auth_user TO PUBLIC", "public.auth_user"),
        ("GRANT USAGE ON SCHEMA public TO reportes_lector", "permisos propios sobre esquemas"),
        ("GRANT CREATE ON SCHEMA public TO PUBLIC", "puede crear objetos en estos esquemas: public"),
        ("CREATE FUNCTION public.a1_funcion() RETURNS integer LANGUAGE sql AS 'SELECT 1'; "
         "GRANT EXECUTE ON FUNCTION public.a1_funcion() TO reportes_lector",
         "permisos propios sobre funciones fuera de reportes"),
        ("ALTER ROLE reportes_lector IN DATABASE reportes_pruebas SET default_transaction_read_only = off",
         "valores de sesión propios de una base"),
        ("CREATE FUNCTION reportes.a1_extra() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
         "funciones fuera del contrato, o abiertas a PUBLIC: reportes.a1_extra()"),
        ("GRANT EXECUTE ON FUNCTION reportes.info() TO PUBLIC", "abiertas a PUBLIC: reportes.info()"),
    ],
)
def test_instalacion_se_detiene_y_dice_que_encontro(admin, preparar, mensaje):
    admin.execute(preparar)
    with pytest.raises(psycopg.errors.RaiseException) as error:
        _instalar_lector_como_dueno(admin)
    assert mensaje in str(error.value)


def test_lo_que_el_archivo_si_puede_dejar_bien_lo_corrige_y_sigue(admin):
    """Permisos dados directamente al lector sobre Audit App se quitan (ya lo hacía)."""
    admin.execute("GRANT SELECT ON public.inventario_producto TO reportes_lector")
    admin.execute("GRANT SELECT (password) ON public.auth_user TO reportes_lector")
    admin.execute("GRANT TEMPORARY ON DATABASE reportes_pruebas TO reportes_lector")
    _instalar_lector_como_dueno(admin)
    f = admin.execute("""
        SELECT has_table_privilege('reportes_lector', 'public.inventario_producto', 'SELECT') AS tabla,
               has_column_privilege('reportes_lector', 'public.auth_user', 'password', 'SELECT') AS columna,
               EXISTS (SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a
                        WHERE d.datname = current_database() AND a.grantee = 'reportes_lector'::regrole
                          AND a.privilege_type = 'TEMPORARY') AS temp_propio
    """).fetchone()
    assert f == {"tabla": False, "columna": False, "temp_propio": False}


def test_solo_acceso_a_objetos_explicitos(lector):
    filas = lector.execute("""
        SELECT d.defaclobjtype, a.privilege_type FROM pg_default_acl d
        CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclnamespace='reportes'::regnamespace
          AND a.grantee='reportes_lector'::regrole
    """).fetchall()
    assert not filas, filas
    assert lector.execute("SELECT count(*) AS n FROM pg_default_acl").fetchone()["n"] == 0


def test_volver_a_instalar_quita_los_permisos_por_defecto_de_la_version_anterior(admin):
    """Producción tiene hoy los dos permisos por defecto que daba el archivo anterior."""
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    admin.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA reportes GRANT SELECT ON TABLES TO reportes_lector")
    admin.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA reportes GRANT EXECUTE ON FUNCTIONS TO reportes_lector")
    admin.execute("RESET ROLE")
    assert admin.execute("SELECT count(*) AS n FROM pg_default_acl").fetchone()["n"] == 2
    _instalar_lector_como_dueno(admin)
    assert admin.execute("SELECT count(*) AS n FROM pg_default_acl").fetchone()["n"] == 0
    # Lo que el dueño cree después en `reportes` ya no nace con un permiso propio del lector.
    admin.execute("CREATE FUNCTION reportes.a1_nueva() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
    admin.execute("CREATE VIEW reportes.a1_vista AS SELECT 1 AS uno")
    f = admin.execute("""
        SELECT EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
                        WHERE p.oid = 'reportes.a1_nueva()'::regprocedure
                          AND a.grantee = 'reportes_lector'::regrole) AS funcion,
               has_table_privilege('reportes_lector', 'reportes.a1_vista', 'SELECT') AS vista
    """).fetchone()
    assert f == {"funcion": False, "vista": False}
    # Y una función de más, que Postgres crea ejecutable por PUBLIC, no deja volver a instalar.
    with pytest.raises(psycopg.errors.RaiseException) as error:
        (cuerpo,) = transacciones(ROL_LECTOR)
        admin.execute(cuerpo)
    assert "reportes.a1_nueva()" in str(error.value)


def test_el_lector_tiene_execute_exactamente_en_las_diez_del_contrato(lector):
    propios = lector.execute("""
        SELECT format('%s.%s(%s)', p.pronamespace::regnamespace, p.proname,
                      pg_get_function_identity_arguments(p.oid)) AS funcion,
               a.privilege_type
          FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
         WHERE a.grantee = 'reportes_lector'::regrole
         ORDER BY 1
    """).fetchall()
    assert [(f["funcion"], f["privilege_type"]) for f in propios] == [
        ("reportes.compras(desde timestamp with time zone)", "EXECUTE"),
        ("reportes.corte_datos()", "EXECUTE"),
        ("reportes.existencias()", "EXECUTE"),
        ("reportes.info()", "EXECUTE"),
        ("reportes.normalizar(texto text)", "EXECUTE"),
        ("reportes.para_revisar(desde date, hasta date, incluir_abiertos boolean)", "EXECUTE"),
        (f"reportes.perdidas(desde date, hasta date, {LLEGADA})", "EXECUTE"),
        ("reportes.productos()", "EXECUTE"),
        ("reportes.resumen_diario(desde date, hasta date)", "EXECUTE"),
        (f"reportes.ventas(desde date, hasta date, {LLEGADA})", "EXECUTE"),
    ]
    esquemas = lector.execute("""
        SELECT n.nspname, a.privilege_type
          FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
         WHERE a.grantee = 'reportes_lector'::regrole
    """).fetchall()
    assert [(e["nspname"], e["privilege_type"]) for e in esquemas] == [("reportes", "USAGE")]


def test_la_fase_0_sigue_funcionando_sin_el_esquema(dueno):
    """Antes de `reportes.sql`: crea el rol, sin permisos de lectura, y las guardas pasan."""
    dueno.execute("DROP SCHEMA reportes CASCADE")
    (cuerpo,) = transacciones(ROL_LECTOR)
    dueno.execute(cuerpo)
    f = dueno.execute("""
        SELECT count(*) AS n FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
         WHERE a.grantee = 'reportes_lector'::regrole
    """).fetchone()
    assert f["n"] == 0


# ---------------------------------------------------------------- A02 y A19 · lo que viene de PUBLIC

LO = ["pg_catalog.lo_create(oid)", "pg_catalog.lo_creat(integer)", "pg_catalog.lo_from_bytea(oid,bytea)"]


def _permisos_de_objetos_grandes(con, rol: str) -> list[bool]:
    return [f["permitido"] for f in con.execute("""
        SELECT has_function_privilege(%s, f, 'EXECUTE') AS permitido
        FROM unnest(%s::text[]) AS t(f)
    """, (rol, LO)).fetchall()]


def _reversion_de_la_parte(letra: str) -> list[str]:
    texto = ENDURECER.read_text(encoding="utf-8")
    bloque = texto[texto.index(f"REVERSIÓN DE LA PARTE {letra}"):]
    bloque = bloque[:bloque.index("\n\n")]
    return [m.group(1) for m in re.finditer(r"^--   (\S.*)$", bloque, re.M)]


def test_el_encabezado_ya_no_promete_exclusividad_de_base():
    texto = ROL_LECTOR.read_text(encoding="utf-8")
    assert "y a ninguna otra" not in texto
    assert "No impide entrar a otras bases" in texto


def test_la_instalacion_avisa_de_lo_que_el_lector_recibe_de_public(admin):
    """A02 y A19 tal como quedan sin tocar a PUBLIC: no se cierran, pero ya no pasan en silencio."""
    avisos = _instalar_lector_como_dueno(admin)
    assert any("tablas temporales" in a and "endurecer-public.sql, parte A" in a for a in avisos)
    assert any("objetos grandes" in a and "lo_create" in a and "parte B" in a for a in avisos)
    assert any("otras bases" in a and "postgres" in a and "parte C" in a for a in avisos)
    admin.execute("RESET ROLE")
    assert _permisos_de_objetos_grandes(admin, LECTOR) == [True, True, True]
    assert admin.execute(
        "SELECT has_database_privilege('reportes_lector','postgres','CONNECT') AS otra").fetchone()["otra"] is True


def test_endurecer_public_no_lo_ejecuta_nadie():
    """Es una propuesta: ni los flujos, ni las pruebas del bot, ni el arranque de estas pruebas lo aplican."""
    rutas = list((RAIZ / ".github").rglob("*.yml")) + [
        RAIZ / "bot" / "pruebas" / "preparar_base.sh", RAIZ / "db" / "pruebas" / "conftest.py",
        RAIZ / "db" / "reportes.sql", RAIZ / "db" / "migraciones" / "1.1.0.sql",
        RAIZ / "db" / "migraciones" / "1.2.0.sql", RAIZ / "db" / "migraciones" / "1.2.0-reversion.sql",
    ]
    for ruta in rutas:
        if ruta.exists():
            assert "endurecer" not in ruta.read_text(encoding="utf-8"), ruta
    partes = transacciones(ENDURECER)
    assert len(partes) == 2  # A y B; la C solo se explica


def test_parte_a_quita_las_tablas_temporales_al_lector_y_no_al_dueno(admin):
    parte_a, _ = transacciones(ENDURECER)
    admin.execute("SET LOCAL ROLE audit_app_dueno")  # el dueño de la base, como en Neon
    admin.execute(parte_a)
    admin.execute("RESET ROLE")
    f = admin.execute("""
        SELECT has_database_privilege('reportes_lector', current_database(), 'TEMPORARY') AS lector,
               has_database_privilege('audit_app_dueno', current_database(), 'TEMPORARY') AS dueno,
               has_database_privilege('public', current_database(), 'TEMPORARY') AS publico,
               has_database_privilege('reportes_lector', current_database(), 'CONNECT') AS lector_entra
    """).fetchone()
    assert f == {"lector": False, "dueno": True, "publico": False, "lector_entra": True}
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        with admin.transaction():
            admin.execute("SET LOCAL ROLE reportes_lector")
            admin.execute("CREATE TEMP TABLE a1_temporal (id integer)")
    with admin.transaction():
        admin.execute("SET LOCAL ROLE audit_app_dueno")
        admin.execute("CREATE TEMP TABLE a1_temporal (id integer)")
        admin.execute("DROP TABLE a1_temporal")
    # Las funciones no necesitan TEMP, y el archivo del lector deja de avisarlo.
    with admin.transaction():
        admin.execute("SET LOCAL ROLE reportes_lector")
        assert admin.execute("SELECT version FROM reportes.info()").fetchone()["version"] == "1.3.0"
    avisos = _instalar_lector_como_dueno(admin)
    assert not any("tablas temporales" in a for a in avisos)
    admin.execute("RESET ROLE")
    # La reversión documentada.
    for sentencia in _reversion_de_la_parte("A"):
        admin.execute(sentencia)
    assert admin.execute(
        "SELECT has_database_privilege('reportes_lector', current_database(), 'TEMPORARY') AS t").fetchone()["t"]


def test_lector_sin_capacidad_de_crear_objetos_grandes(admin):
    """La prueba del informe para A02, con la parte B aplicada (por un superusuario)."""
    _, parte_b = transacciones(ENDURECER)
    assert _permisos_de_objetos_grandes(admin, LECTOR) == [True, True, True]
    admin.execute(parte_b)
    assert _permisos_de_objetos_grandes(admin, LECTOR) == [False, False, False]
    assert _permisos_de_objetos_grandes(admin, "public") == [False, False, False]
    # El dueño de las tablas (Audit App) y el definidor: el primero conserva, el segundo nunca debe.
    assert _permisos_de_objetos_grandes(admin, DUENO) == [True, True, True]
    assert _permisos_de_objetos_grandes(admin, DEFINIDOR) == [False, False, False]
    for llamada in ("SELECT lo_create(0)", "SELECT lo_creat(-1)", "SELECT lo_from_bytea(0, '\\x00')"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            with admin.transaction():
                admin.execute("SET LOCAL ROLE reportes_lector")
                admin.execute(llamada)
    with admin.transaction():
        admin.execute("SET LOCAL ROLE audit_app_dueno")
        oid = admin.execute("SELECT lo_create(0) AS oid").fetchone()["oid"]
        admin.execute("SELECT lo_unlink(%s)", (oid,))
    avisos = _instalar_lector_como_dueno(admin)
    assert not any("objetos grandes" in a for a in avisos)
    admin.execute("RESET ROLE")
    for sentencia in _reversion_de_la_parte("B"):
        admin.execute(sentencia)
    assert _permisos_de_objetos_grandes(admin, LECTOR) == [True, True, True]


def test_parte_b_se_detiene_sin_cambiar_nada_si_no_la_ejecuta_un_superusuario(admin):
    """En Neon el dueño de la base no es superusuario: la parte B lo dice y no toca nada."""
    _, parte_b = transacciones(ENDURECER)
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with admin.transaction():
            admin.execute("SET LOCAL ROLE audit_app_dueno")
            admin.execute(parte_b)
    assert "no se puede aplicar como audit_app_dueno" in str(error.value)
    assert "réplica de lectura" in str(error.value)
    assert _permisos_de_objetos_grandes(admin, "public") == [True, True, True]


def test_parte_b_no_se_aplica_si_alguien_ya_usa_objetos_grandes(admin):
    _, parte_b = transacciones(ENDURECER)
    admin.execute("SELECT lo_create(0)")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with admin.transaction():
            admin.execute(parte_b)
    assert "ya hay objetos grandes" in str(error.value)
    assert _permisos_de_objetos_grandes(admin, "public") == [True, True, True]


def test_parte_a_se_detiene_si_no_la_ejecuta_el_dueno_de_la_base(admin):
    parte_a, _ = transacciones(ENDURECER)
    admin.execute("CREATE ROLE a1_otro NOLOGIN")
    with pytest.raises(psycopg.errors.RaiseException) as error:
        with admin.transaction():
            admin.execute("SET LOCAL ROLE a1_otro")
            admin.execute(parte_a)
    assert "la ejecuta el dueño de la base" in str(error.value)
    assert admin.execute(
        "SELECT has_database_privilege('public', current_database(), 'TEMPORARY') AS t").fetchone()["t"]
