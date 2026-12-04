"""`db/consultas/inventario_bajo.sql` (CONTRATO §3.20; feature 006, auditoría A4b).

La consulta le da hecho al aviso de inventario bajo todo lo que es una cuenta:
la carga vigente de cada producto, su referencia, lo que queda, el porcentaje
y el nivel. Lo que se recuerda entre revisiones (el cursor, los lotes vistos y
la referencia de cada producto) vive en KV y aquí entra por parámetros: estas
pruebas hacen de KV pasando a la revisión siguiente lo que salió de la anterior.

* A4b-02: la ventana hacia atrás, la cuenta por `lote_id` y la revisión completa.
* A4b-03: el orden de las cargas es el de Postgres, con microsegundos.
* A4b-06: la referencia, el porcentaje y el nivel.

Cada prueba arma su caso dentro de una transacción que se deshace.
"""

from __future__ import annotations

import datetime as dt
import json

import psycopg
import pytest

import reportes_ayudas as ay
from reporte import consultas, datos
from reportes_base import LECTOR

GT = dt.timezone(dt.timedelta(hours=-6))
INICIO = "2026-12-03T10:00:00-06:00"  # desde cuándo cuentan las cargas en casi todas las pruebas
VENTANA = dt.timedelta(hours=24)


def hora(texto: str) -> dt.datetime:
    """«11:00», «11:00:00.000900» o «2026-12-01T11:00» en Guatemala. Sin día, el 3/12/2026."""
    if "T" in texto:
        return dt.datetime.fromisoformat(texto).replace(tzinfo=GT)
    return dt.datetime.combine(dt.date(2026, 12, 3), dt.time.fromisoformat(texto), tzinfo=GT)


def instante(texto: str) -> dt.datetime:
    return dt.datetime.fromisoformat(texto)


class Revision:
    """Hace de KV: guarda lo que salió de una revisión y se lo pasa a la siguiente."""

    def __init__(self, con, inicio: str = INICIO):
        self.con, self.inicio, self.cursor = con, inicio, inicio
        self.vistos: list[int] = []
        self.estado: dict[int, dict] = {}

    def __call__(self, *, completa: bool = False) -> dict[int, dict]:
        guardado = [{"producto_id": i, "lote_id": f["lote_id"], "ocurrido": f["lote_ocurrido"],
                     "cargado": f["cargado"], "referencia": f["referencia"]} for i, f in self.estado.items()]
        filas = datos.ejecutar(self.con, "inventario_bajo", inicio=self.inicio, cursor=self.cursor, completa=completa,
                               estado=json.dumps(guardado), vistos=self.vistos)
        if filas:
            self.cursor, self.vistos = filas[0]["cursor"], filas[0]["vistos"]
        self.estado = {f["producto_id"]: f for f in filas}
        return self.estado


@pytest.fixture
def caso(dueno):
    categoria = ay.categoria(dueno, "Inventario bajo de prueba")
    uno = ay.producto(dueno, "Cerveza Uno de prueba", categoria)
    dos = ay.producto(dueno, "Cerveza Dos de prueba", categoria)
    cubetazo = ay.producto(dueno, "Cubetazo Uno de prueba", categoria, base=uno, factor=6)
    return dueno, uno, dos, cubetazo


def carga(con, producto: int, cantidad: int, ocurrio: str, llego: str | None = None) -> int:
    return ay.compra(con, producto, "2026-12-03", cantidad, "10.00", ocurrido_en=hora(ocurrio),
                     creado_en=hora(llego or ocurrio))


def venta(con, producto: int, cantidad: int, ocurrio: str, tipo: str = "venta") -> int:
    return ay.salida(con, producto, "2026-12-03", tipo, cantidad, precio="20.00", costo="10.00",
                     ocurrido_en=hora(ocurrio))


# ------------------------------------------------------------------ A4b-06: referencia, porcentaje y nivel


def test_la_referencia_es_lo_que_habia_despues_de_la_carga_y_el_porcentaje_sale_redondeado(caso):
    con, uno, _dos, _cubetazo = caso
    lote = carga(con, uno, 100, "11:00")
    venta(con, uno, 84, "12:00")
    fila = Revision(con)()[uno]
    assert {k: fila[k] for k in ("producto", "activo", "lote_id", "cargado", "referencia", "existencias",
                                 "porcentaje", "nivel", "rearmar")} == {
        "producto": "Cerveza Uno de prueba", "activo": True, "lote_id": lote, "cargado": 100, "referencia": 100,
        "existencias": 16, "porcentaje": 16, "nivel": "bajo", "rearmar": False}
    assert fila["cargado_dia"] == dt.date(2026, 12, 3)


@pytest.mark.parametrize(("vendidas", "quedan", "nivel", "porcentaje"), [
    (87, 23, "normal", 21),   # 23 × 5 = 115 > 110
    (88, 22, "bajo", 20),     # 22 × 5 = 110: justo el 20 %
    (109, 1, "bajo", 1),
    (110, 0, "agotado", 0),
    (115, -5, "agotado", -5),
])
def test_ca2_el_umbral_con_10_mas_100_es_22(caso, vendidas, quedan, nivel, porcentaje):
    con, uno, _dos, _cubetazo = caso
    carga(con, uno, 10, "09:00")  # antes de `inicio`: no es una carga del aviso, pero cuenta en lo que había
    carga(con, uno, 100, "11:00")
    venta(con, uno, vendidas, "12:00")
    fila = Revision(con)()[uno]
    assert (fila["referencia"], fila["existencias"], fila["nivel"], fila["porcentaje"]) == (110, quedan, nivel, porcentaje)


@pytest.mark.parametrize(("cargado", "vendidas", "porcentaje"), [
    (1200, 1199, 0),    # 0.08 %: bajo con porcentaje 0 (quien escribe dice «menos de 1»)
    (200, 199, 1),      # 0.5 %: la mitad, hacia afuera
    (40, 37, 8),        # 7.5 %
    (8, 7, 13),         # 12.5 %
    (1000, 804, 20),    # 19.6 %
])
def test_el_porcentaje_redondea_la_mitad_hacia_afuera(caso, cargado, vendidas, porcentaje):
    con, uno, _dos, _cubetazo = caso
    carga(con, uno, cargado, "11:00")
    venta(con, uno, vendidas, "12:00")
    fila = Revision(con)()[uno]
    assert (fila["porcentaje"], fila["nivel"]) == (porcentaje, "bajo")


def test_con_una_referencia_que_no_es_mayor_que_cero_el_porcentaje_es_nulo_y_el_nivel_agotado(caso):
    con, uno, _dos, _cubetazo = caso
    venta(con, uno, 150, "10:30")  # se vendió sin que el sistema tuviera: −150
    carga(con, uno, 100, "11:00")  # −50 después de la carga
    fila = Revision(con)()[uno]
    assert (fila["referencia"], fila["existencias"], fila["porcentaje"], fila["nivel"]) == (-50, -50, None, "agotado")


def test_ca6_lo_que_se_vende_en_una_presentacion_descuenta_de_su_base(caso):
    con, uno, _dos, cubetazo = caso
    carga(con, uno, 100, "11:00")
    venta(con, cubetazo, 14, "12:00")  # 14 × 6 = 84
    estado = Revision(con)()
    assert set(estado) == {uno}, "la presentación no tiene fila propia"
    assert (estado[uno]["existencias"], estado[uno]["nivel"]) == (16, "bajo")


def test_no_son_cargas_el_lote_de_una_presentacion_ni_uno_de_cero_unidades(caso):
    con, _uno, dos, cubetazo = caso
    carga(con, cubetazo, 5, "11:00")
    carga(con, dos, 0, "11:30")
    assert Revision(con)() == {}


def test_un_producto_inactivo_sale_con_activo_en_falso(caso):
    con, uno, _dos, _cubetazo = caso
    carga(con, uno, 100, "11:00")
    venta(con, uno, 100, "12:00")
    con.execute("UPDATE public.inventario_producto SET activo = false WHERE id = %s", (uno,))
    fila = Revision(con)()[uno]
    assert (fila["activo"], fila["nivel"]) == (False, "agotado")


def test_un_producto_que_pasa_a_ser_presentacion_de_otro_deja_de_salir(caso):
    con, uno, dos, _cubetazo = caso
    carga(con, dos, 100, "11:00")
    revision = Revision(con)
    assert set(revision()) == {dos}
    con.execute("UPDATE public.inventario_producto SET producto_base_id = %s, factor_equivalencia = 2 WHERE id = %s",
                (uno, dos))
    assert revision() == {}


def test_orden_por_nombre_y_el_cursor_y_los_vistos_van_iguales_en_todas_las_filas(caso):
    con, uno, dos, _cubetazo = caso
    a = carga(con, uno, 100, "11:00")
    b = carga(con, dos, 50, "11:30:00.250001")
    filas = datos.ejecutar(con, "inventario_bajo", inicio=INICIO, cursor=INICIO, completa=False, estado="[]", vistos=[])
    assert [f["producto"] for f in filas] == ["Cerveza Dos de prueba", "Cerveza Uno de prueba"]
    assert {f["cursor"] for f in filas} == {filas[0]["cursor"]} and filas[0]["vistos"] == filas[1]["vistos"] == [a, b]
    assert instante(filas[0]["cursor"]) == hora("11:30:00.250001")
    assert ".250001" in filas[0]["cursor"], "el cursor sale con sus microsegundos"


# ------------------------------------------------------------------ A4b-03: el orden, con microsegundos


def test_a4b_03_dos_cargas_en_el_mismo_milisegundo_se_ordenan_por_sus_microsegundos(caso):
    con, uno, _dos, _cubetazo = caso
    ultima_real = carga(con, uno, 100, "11:00:00.000900")
    anterior_real = carga(con, uno, 50, "11:00:00.000100")
    assert anterior_real > ultima_real, "la que ocurrió antes tiene el id mayor"
    fila = Revision(con)()[uno]
    assert (fila["lote_id"], fila["cargado"], fila["referencia"]) == (ultima_real, 100, 150)
    assert instante(fila["lote_ocurrido"]) == hora("11:00:00.000900")
    assert ".0009" in fila["lote_ocurrido"], "la hora de la carga sale como texto con microsegundos"


def test_a4b_03_con_el_mismo_instante_desempata_el_id(caso):
    con, uno, _dos, _cubetazo = caso
    carga(con, uno, 100, "11:00:00.000500")
    segunda = carga(con, uno, 50, "11:00:00.000500")
    fila = Revision(con)()[uno]
    assert (fila["lote_id"], fila["referencia"]) == (segunda, 150)


def test_a4b_03_la_hora_guardada_vuelve_tal_cual_y_sigue_ordenando_bien(caso):
    """La carga vigente ya no se lee (salió de la ventana): compite con el texto guardado, al microsegundo."""
    con, uno, dos, _cubetazo = caso
    revision = Revision(con, "2026-12-01T10:00:00-06:00")
    vigente = carga(con, uno, 100, "2026-12-01T11:00:00.000900")
    assert revision()[uno]["lote_id"] == vigente
    carga(con, dos, 10, "12:00")  # mueve el cursor al día 3
    revision()
    assert vigente not in revision.vistos
    # Ocurrió 800 µs antes que la vigente y llega ahora: es atrasada, no la nueva vigente.
    carga(con, uno, 50, "2026-12-01T11:00:00.000100", "13:00")
    fila = revision()[uno]
    assert (fila["lote_id"], fila["cargado"], fila["referencia"]) == (vigente, 100, 150)
    assert instante(fila["lote_ocurrido"]) == hora("2026-12-01T11:00:00.000900")
    # Y una que ocurrió 1 µs después sí la reemplaza.
    nueva = carga(con, uno, 5, "2026-12-01T11:00:00.000901", "14:00")
    assert revision()[uno]["lote_id"] == nueva


# ------------------------------------------------------------------ A4b-02: ventana, vistos y revisión completa


def test_a4b_02_una_carga_visible_despues_con_el_mismo_creado_en_no_se_pierde(caso):
    con, uno, dos, _cubetazo = caso
    revision = Revision(con)
    primera = carga(con, uno, 100, "11:00:00.123456")
    revision()
    assert instante(revision.cursor) == hora("11:00:00.123456") and revision.vistos == [primera]
    segunda = carga(con, dos, 50, "11:00:00.123456")
    estado = revision()
    assert estado[dos]["lote_id"] == segunda and estado[dos]["referencia"] == 50
    assert revision.vistos == [primera, segunda]


def test_a4b_02_una_carga_visible_despues_con_un_id_menor_cuenta(caso):
    con, uno, _dos, _cubetazo = caso
    revision = Revision(con)
    primera = carga(con, uno, 100, "11:00")
    revision()
    nueva = carga(con, uno, 50, "12:00")
    menor = primera - 1_000
    con.execute("UPDATE public.inventario_lotecompra SET id = %s WHERE id = %s", (menor, nueva))
    fila = revision()[uno]
    assert (fila["lote_id"], fila["referencia"], fila["cargado"]) == (menor, 150, 50)


def test_a4b_02_la_ventana_va_24_horas_atras_del_cursor_y_nunca_antes_del_inicio(caso):
    con, uno, dos, _cubetazo = caso
    revision = Revision(con, "2026-12-01T10:00:00-06:00")
    carga(con, uno, 10, "2026-12-01T09:59:59.999999")  # antes del inicio: nunca cuenta
    carga(con, dos, 100, "12:00")
    estado = revision()
    assert set(estado) == {dos}
    cursor = instante(revision.cursor)
    justo_afuera = carga(con, uno, 20, "13:00")
    # El creado_en igual a cursor − 24 h queda fuera (se leen los posteriores); un microsegundo después, dentro.
    con.execute("UPDATE public.inventario_lotecompra SET creado_en = %s WHERE id = %s", (cursor - VENTANA, justo_afuera))
    assert set(revision()) == {dos}
    con.execute("UPDATE public.inventario_lotecompra SET creado_en = %s WHERE id = %s",
                (cursor - VENTANA + dt.timedelta(microseconds=1), justo_afuera))
    assert set(revision()) == {uno, dos}
    assert set(revision(completa=True)) == {uno, dos}, "ni la revisión completa lee antes del inicio"


def test_a4b_02_el_solapamiento_no_suma_dos_veces_una_carga_atrasada(caso):
    con, uno, dos, _cubetazo = caso
    revision = Revision(con, "2026-12-01T10:00:00-06:00")
    vigente = carga(con, uno, 100, "2026-12-01T11:00")
    revision()
    carga(con, dos, 10, "12:00")
    revision()
    assert vigente not in revision.vistos, "la carga vigente ya salió de la ventana"
    atrasada = carga(con, uno, 25, "2026-12-01T10:30", "13:00")
    for _vez in range(3):  # la atrasada vuelve a salir en cada revisión y suma solo la primera
        fila = revision()[uno]
        assert (fila["lote_id"], fila["referencia"], fila["cargado"]) == (vigente, 125, 100)
    assert atrasada in revision.vistos
    assert revision(completa=True)[uno]["referencia"] == 125, "la revisión completa, que la recalcula, dice lo mismo"


def test_a4b_02_mientras_la_carga_vigente_esta_en_la_ventana_su_referencia_se_calcula_de_nuevo(caso):
    con, uno, _dos, _cubetazo = caso
    revision = Revision(con)
    vigente = carga(con, uno, 100, "12:00")
    assert revision()[uno]["referencia"] == 100
    carga(con, uno, 10, "11:00", "12:30")
    for _vez in range(2):
        fila = revision()[uno]
        assert (fila["lote_id"], fila["referencia"]) == (vigente, 110), "ya la incluye: no se suma otra vez"


def test_a4b_02_la_revision_completa_recupera_un_atraso_mas_largo_que_la_ventana(caso):
    con, uno, dos, cubetazo = caso
    revision = Revision(con, "2026-12-01T10:00:00-06:00")
    vigente = carga(con, uno, 100, "2026-12-01T11:00")
    revision()
    carga(con, cubetazo, 1, "12:00")  # no es una carga, pero mueve el cursor
    revision()
    assert instante(revision.cursor) == hora("12:00")
    carga(con, uno, 60, "2026-12-01T10:30", "2026-12-02T09:00")  # más de 24 h antes del cursor
    de_otro = carga(con, dos, 40, "2026-12-01T13:00", "2026-12-02T09:30")
    estado = revision()
    assert estado[uno]["referencia"] == 100 and dos not in estado, "la ventana no las alcanza"
    estado = revision(completa=True)
    assert (estado[uno]["lote_id"], estado[uno]["referencia"]) == (vigente, 160)
    assert (estado[dos]["lote_id"], estado[dos]["referencia"]) == (de_otro, 40)
    assert instante(revision.cursor) == hora("12:00"), "el cursor no retrocede"


def test_a4b_02_la_revision_completa_no_usa_la_referencia_guardada(caso):
    con, uno, dos, _cubetazo = caso
    revision = Revision(con, "2026-12-01T10:00:00-06:00")
    lote = carga(con, uno, 100, "2026-12-01T11:00")
    revision()
    carga(con, dos, 10, "12:00")
    revision()
    con.execute("UPDATE public.inventario_lotecompra SET cantidad = 80 WHERE id = %s", (lote,))
    assert revision()[uno]["referencia"] == 100, "fuera de la ventana se conserva la guardada"
    fila = revision(completa=True)[uno]
    assert (fila["referencia"], fila["cargado"]) == (80, 80)
    con.execute("DELETE FROM public.inventario_lotecompra WHERE id = %s", (lote,))
    assert uno not in revision(completa=True), "sin su carga, el producto deja de seguirse"


def test_los_vistos_son_solo_los_lotes_que_pueden_volver_a_salir(caso):
    con, uno, dos, _cubetazo = caso
    revision = Revision(con, "2026-12-01T10:00:00-06:00")
    viejo = carga(con, uno, 100, "2026-12-01T11:00")
    revision()
    assert revision.vistos == [viejo]
    nuevo = carga(con, dos, 10, "12:00")
    revision()
    assert revision.vistos == [nuevo]
    revision(completa=True)
    assert revision.vistos == [nuevo], "la revisión completa lee todo, pero recuerda solo la ventana"


# ------------------------------------------------------------------ rearmar


def test_rearmar_si_una_carga_atrasada_deja_el_producto_por_encima_del_umbral(caso):
    con, uno, _dos, _cubetazo = caso
    revision = Revision(con)
    carga(con, uno, 100, "12:00")
    venta(con, uno, 100, "13:00")
    assert (revision()[uno]["nivel"], revision.estado[uno]["rearmar"]) == ("agotado", False)
    carga(con, uno, 50, "11:00", "14:00")  # quedan 50 de 150
    fila = revision()[uno]
    assert (fila["referencia"], fila["existencias"], fila["nivel"], fila["rearmar"]) == (150, 50, "normal", True)
    assert revision()[uno]["rearmar"] is False, "solo la revisión en que creció"


def test_no_rearma_si_sigue_bajo_ni_con_una_carga_nueva(caso):
    con, uno, _dos, _cubetazo = caso
    revision = Revision(con)
    carga(con, uno, 100, "12:00")
    venta(con, uno, 95, "13:00")
    revision()
    carga(con, uno, 10, "11:00", "14:00")  # quedan 15 de 110: sigue bajo
    fila = revision()[uno]
    assert (fila["referencia"], fila["nivel"], fila["rearmar"]) == (110, "bajo", False)
    carga(con, uno, 500, "15:00")  # otra carga: es otro lote, y eso ya lo ve quien lleva los avisos
    fila = revision()[uno]
    assert (fila["nivel"], fila["rearmar"]) == ("normal", False)


# ------------------------------------------------------------------ parámetros y permisos


def test_estado_y_vistos_nulos_valen_como_listas_vacias(caso):
    con, uno, _dos, _cubetazo = caso
    carga(con, uno, 100, "11:00")
    filas = datos.ejecutar(con, "inventario_bajo", inicio=INICIO, cursor=INICIO, completa=None, estado=None, vistos=None)
    assert [f["producto_id"] for f in filas] == [uno]


def test_un_estado_mal_formado_falla_y_no_devuelve_nada(caso):
    con, _uno, _dos, _cubetazo = caso
    with pytest.raises(psycopg.Error):
        with con.transaction():
            datos.ejecutar(con, "inventario_bajo", inicio=INICIO, cursor=INICIO, completa=False,
                           estado='{"producto_id": 1}', vistos=[])


def test_un_producto_seguido_que_ya_no_existe_no_sale(caso):
    con, _uno, _dos, _cubetazo = caso
    estado = json.dumps([{"producto_id": 987654321, "lote_id": 1, "ocurrido": INICIO, "cargado": 5, "referencia": 5}])
    assert datos.ejecutar(con, "inventario_bajo", inicio=INICIO, cursor=INICIO, completa=False, estado=estado,
                          vistos=[]) == []


def test_el_lector_la_ejecuta_sobre_los_casos_de_referencia(entorno):
    with datos.abrir(entorno.lector, LECTOR) as abiertos:
        filas = abiertos.consulta("inventario_bajo", inicio="2026-11-01T00:00:00Z", cursor="2026-11-01T00:00:00Z",
                                  completa=True, estado="[]", vistos=[])
    assert [(f["producto"], f["lote_id"], f["referencia"], f["existencias"], f["porcentaje"], f["nivel"])
            for f in filas] == [("Gallo", 1, 100, 70, 70, "normal"), ("Gallo lata", 2, 24, 19, 79, "normal")]
    assert filas[0]["vistos"] == [1, 2] and filas[0]["cargado_dia"] == dt.date(2026, 11, 17)


def test_solo_lee_funciones_de_reportes_y_ninguna_tabla():
    codigo = "\n".join(linea.split("--")[0] for linea in consultas.cargar("inventario_bajo").texto.splitlines())
    assert "public." not in codigo and "inventario_" not in codigo
    for funcion in ("reportes.compras(", "reportes.existencias()", "reportes.info()"):
        assert funcion in codigo
