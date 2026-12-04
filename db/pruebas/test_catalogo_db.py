"""004-a · La detección de cambios contra el Postgres de prueba, con Telegram simulado.

Pasa por `reporte.datos.abrir` como `reportes_lector` y por la
`reportes.productos()` de verdad. CA-1 a CA-3 de 004, las señales de R3, la
lista ausente o dañada y una falla que no toca el envío del reporte.

La revisión abre su propia conexión, así que aquí los productos de prueba se
**confirman** en la base y se borran al terminar cada prueba: los casos de
referencia quedan como estaban. Todo son datos inventados.
"""

from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs

import psycopg
import pytest

import reportes_ayudas as ay
from reporte import catalogo, generar
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.telegram_simulado import Simulado
from reportes_base import DIA_D, LECTOR

TOKEN = "123456:token-de-prueba-que-no-debe-salir"
ADMIN, DUENOS = "111111111", ["222222222", "333333333"]
GT = timezone(timedelta(hours=-6))
DIA_1 = datetime(2026, 11, 19, 6, 47, tzinfo=GT)
CERVEZAS = 1  # categoría de casos_referencia.sql
GALLO = 1


def _entorno(url: str) -> dict:
    return {"REPORTES_DATABASE_URL": url, "REPORTES_ROL": LECTOR, "TELEGRAM_BOT_TOKEN": TOKEN,
            "TELEGRAM_CHAT_ID_ADMIN": ADMIN, "TELEGRAM_CHAT_IDS": ",".join([ADMIN, *DUENOS])}


@pytest.fixture
def bar(entorno):
    """El dueño de las tablas, confirmando cada cambio. Al terminar borra lo que se agregó."""
    with psycopg.connect(entorno.dueno, autocommit=True) as con:
        productos = [f[0] for f in con.execute("SELECT id FROM public.inventario_producto")]
        categorias = [f[0] for f in con.execute("SELECT id FROM public.inventario_categoria")]
        try:
            yield con
        finally:
            con.execute("DELETE FROM public.inventario_producto WHERE NOT (id = ANY(%s))", (productos,))
            con.execute("DELETE FROM public.inventario_categoria WHERE NOT (id = ANY(%s))", (categorias,))


class Dias:
    """Ejecuciones seguidas de la revisión sobre el mismo archivo de estado."""

    def __init__(self, tmp_path, url: str):
        self.estado = tmp_path / "catalogo.bin"
        self.url = url
        self.telegram = Simulado()
        self.registro = ""

    def __call__(self, dia: int, *, url: str | None = None) -> tuple[int, list[str]]:
        salida, antes = io.StringIO(), len(self.telegram.llamadas)
        codigo = catalogo.main(["--estado", str(self.estado)], entorno=_entorno(url or self.url),
                               ahora=DIA_1 + timedelta(days=dia - 1), cliente_http=self.telegram.cliente(),
                               esperar=lambda _s: None, salida=salida)
        self.registro = salida.getvalue()
        nuevas = self.telegram.llamadas[antes:]
        afirmar(all(s.url.path.endswith("/sendMessage") for s in nuevas), "solo mensajes de texto")
        formularios = [parse_qs(s.read().decode()) for s in nuevas]
        afirmar(all(f["chat_id"] == [ADMIN] for f in formularios), "CA-3: solo al chat de Julio")
        return codigo, [f["text"][0] for f in formularios]


@pytest.fixture
def dias(entorno, tmp_path) -> Dias:
    return Dias(tmp_path, entorno.lector)


def test_ca1_ca2_ca3_nuevo_y_despues_renombrar_desactivar_y_factor(bar, dias):
    codigo, avisos = dias(1)
    afirmar(codigo == 0 and len(avisos) == 1 and "Se reinició la lista" in avisos[0], "día 1: arma la lista")
    afirmar("Para corregir" not in avisos[0], "los casos de referencia no tienen señales")
    afirmar_igual(dias.registro, "[reporte] catálogo: 0 cambios, 0 señales\n", "registro del día 1")

    cubetas = ay.categoria(bar, "Cubetas de prueba")
    nuevo = ay.producto(bar, "Cubeta nueva de prueba", cubetas, base=GALLO, factor=12)
    suelto = ay.producto(bar, "Bebida nueva de prueba", cubetas, factor=1)
    codigo, avisos = dias(2)
    afirmar(codigo == 0 and len(avisos) == 1, "día 2: un aviso")
    for esperado in (
        '• "Cubeta nueva de prueba" · categoría: Cubetas de prueba · producto base: "Gallo" (factor 12)',
        '• "Bebida nueva de prueba" · categoría: Cubetas de prueba · producto base: es él mismo '
        "(lleva sus propias existencias)",
    ):
        afirmar(esperado in avisos[0], "CA-1: con su categoría y su base")
    afirmar_igual(dias.registro, "[reporte] catálogo: 2 cambios, 0 señales\n", "registro sin nombres")

    bar.execute("UPDATE public.inventario_producto SET nombre = 'Bebida renombrada de prueba' WHERE id = %s",
                (suelto,))
    bar.execute("UPDATE public.inventario_producto SET factor_equivalencia = 24 WHERE id = %s", (nuevo,))
    apagado = ay.producto(bar, "Para apagar de prueba", cubetas)
    dias(3)
    bar.execute("UPDATE public.inventario_producto SET activo = false WHERE id = %s", (apagado,))
    bar.execute("UPDATE public.inventario_producto SET nombre = 'Bebida final de prueba' WHERE id = %s", (suelto,))
    bar.execute("UPDATE public.inventario_producto SET factor_equivalencia = 6 WHERE id = %s", (nuevo,))
    codigo, avisos = dias(4)
    afirmar(codigo == 0 and len(avisos) == 1, "día 4: un aviso")
    for esperado in (
        '• "Bebida renombrada de prueba" ahora se llama "Bebida final de prueba"',
        'Se desactivaron (1):\n• "Para apagar de prueba" · categoría: Cubetas de prueba',
        '• "Cubeta nueva de prueba" (descuenta de "Gallo"): el factor pasó de 24 a 6',
    ):
        afirmar(esperado in avisos[0], "CA-2")
    afirmar_igual(dias.registro, "[reporte] catálogo: 3 cambios, 0 señales\n", "registro del día 4")

    codigo, avisos = dias(5)
    afirmar(codigo == 0 and avisos == [], "sin cambios ni señales no hay aviso")


def test_r3_las_5_senales_con_los_datos_de_la_base(bar, dias):
    dias(1)
    promos = ay.categoria(bar, "Promos de prueba")
    ay.producto(bar, "GALLO", promos)  # solo cambia en mayúsculas respecto de «Gallo»
    ay.producto(bar, "Ron de prueba", CERVEZAS)
    ay.producto(bar, "Combo de prueba", promos, base=3, factor=2)  # 3 = Cubetazo gallo, que descuenta de Gallo
    ay.producto(bar, "Vaso de prueba", promos, base=GALLO, factor=0)
    ay.producto(bar, "Taco de  prueba", promos)
    codigo, avisos = dias(2)
    afirmar(codigo == 0 and len(avisos) == 1, "un aviso")
    for esperado in (
        '"Gallo" (Cervezas) y "GALLO" (Promos de prueba)',
        '• "Ron de prueba" parece licor y está en la categoría Cervezas',
        '• Derivado de un derivado: "Combo de prueba" descuenta de "Cubetazo gallo", que a su vez descuenta de '
        '"Gallo"',
        '• Factor 0: "Vaso de prueba" no descuenta nada de "Gallo"',
        '• Nombre con doble espacio: "Taco de  prueba"',
    ):
        afirmar(esperado in avisos[0], "cada señal")
    afirmar_igual(dias.registro, "[reporte] catálogo: 5 cambios, 5 señales\n", "registro")


def test_regla_del_proyecto_un_nombre_con_comillas_angulares_llega_con_rectas(bar, dias):
    """`spec/constitution/mission.md`: lo que alguien escribió en Audit App no llega con comillas angulares."""
    dias(1)
    ay.producto(bar, "Cerveza \u00abespecial\u00bb de prueba", CERVEZAS)
    codigo, avisos = dias(2)
    afirmar(codigo == 0 and len(avisos) == 1, "un aviso")
    afirmar('\u2022 "Cerveza "especial" de prueba" \u00b7 categoría: Cervezas' in avisos[0], "con comillas rectas")
    afirmar("\u00ab" not in avisos[0] and "\u00bb" not in avisos[0], "sin comillas angulares")


def test_lista_danada_se_regenera_desde_la_base_sin_avisar_cambios(bar, dias):
    dias(1)
    ay.producto(bar, "Producto que no se debe avisar", CERVEZAS)
    dias.estado.write_bytes(b"danada")
    codigo, avisos = dias(2)
    afirmar(codigo == 0 and len(avisos) == 1 and "no se pudo leer" in avisos[0], "reinicia y avisa corto")
    afirmar("Producto que no se debe avisar" not in avisos[0], "sin cambios")
    estado, _ = catalogo.leer_estado(dias.estado, TOKEN)
    afirmar("Producto que no se debe avisar" in {p.nombre for p in estado.productos.values()}, "ya está en la lista")


@pytest.mark.parametrize("falla", ["base caída", "rol equivocado"])
def test_la_falla_de_la_deteccion_no_afecta_el_envio_del_reporte(entorno, dias, tmp_path, falla):
    dias(1)
    antes = dias.estado.read_bytes()
    telegram, marcas = Simulado(), tmp_path / "enviados"
    codigo = generar.main(["--fecha", DIA_D, "--destino", "duenos", "--enviados", str(marcas)],
                          entorno=_entorno(entorno.lector), cliente_http=telegram.cliente(),
                          esperar=lambda _s: None, salida=io.StringIO())
    afirmar(codigo == 0, "el reporte sale bien")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendDocument"] * 3, "a los tres")

    url = ("postgresql://reportes_lector:clave-que-no-debe-salir@127.0.0.1:1/nada?connect_timeout=1"
           if falla == "base caída" else entorno.dueno)
    codigo, avisos = dias(2, url=url)  # `dias` comprueba que solo le escribe a Julio
    afirmar(codigo == 1 and len(avisos) == 1, "la revisión falla y avisa")
    afirmar(avisos[0].startswith("No se pudo revisar el catálogo del bar"), "el aviso de falla")
    afirmar("clave-que-no-debe-salir" not in avisos[0] + dias.registro and url not in dias.registro, "sin secretos")
    afirmar(dias.estado.read_bytes() == antes, "la lista no cambia")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendDocument"] * 3,
                  "el envío del reporte no cambia")
    afirmar_igual([m.name for m in marcas.iterdir()], [f"enviado-diario-{DIA_D}-duenos.txt"], "y queda marcado")
