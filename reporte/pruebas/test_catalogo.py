"""004-a · `reporte/catalogo.py` sin base: la base es un doble y Telegram está simulado.

CA-1 a CA-3 de 004, las señales de R3, la lista cifrada (ausente o dañada),
una vez al día, las fallas y el registro (002 R7). Todos los nombres son
inventados. Con la base de verdad: `db/pruebas/test_catalogo_db.py`.
"""

from __future__ import annotations

import io
import json
import logging
import subprocess
import sys
from dataclasses import replace
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs

import psycopg
import pytest

from reporte import catalogo, generar
from reporte import datos as modulo_datos
from reporte.pruebas import datos_prueba as dp
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.telegram_simulado import OK, Simulado
from reporte.textos import normalizar

TOKEN = "123456:token-de-prueba-que-no-debe-salir"
ADMIN = "111111111"
DUENOS = ["222222222", "333333333"]
URL = "postgresql://reportes_lector:clave-que-no-debe-salir@base-secreta.ejemplo:5432/negocio"
ENTORNO = {
    "TELEGRAM_BOT_TOKEN": TOKEN,
    "TELEGRAM_CHAT_ID_ADMIN": ADMIN,
    "TELEGRAM_CHAT_IDS": ",".join([ADMIN, *DUENOS]),  # solo para comprobar que el administrador está en la lista
    "REPORTES_DATABASE_URL": URL,
    "REPORTES_ROL": "reportes_lector",
}
SABADO = datetime(2026, 11, 28, 6, 47, tzinfo=dp.GT)
DOMINGO = SABADO + timedelta(days=1)
LUNES = SABADO + timedelta(days=2)


def p(producto_id, nombre, categoria="Bebidas de prueba", *, activo=True, base=None, factor=1) -> dict:
    """Una fila como las de `reportes.productos()`; `producto_base` lo completa `lista()`."""
    return {
        "producto_id": producto_id, "nombre": nombre,
        "nombre_busqueda": " ".join(normalizar(nombre).split()), "categoria": categoria, "activo": activo,
        "es_derivado": base is not None, "producto_base_id": base if base is not None else producto_id,
        "factor": factor if base is not None else 1,
    }


def lista(*filas: dict) -> list[dict]:
    nombres = {f["producto_id"]: f["nombre"] for f in filas}
    return [{**f, "producto_base": nombres[f["producto_base_id"]]} for f in filas]


CERVEZA = p(1, "Cerveza de prueba", "Cervezas")
CUBETAZO = p(2, "Cubetazo de prueba", "Cubetazos de prueba", base=1, factor=6)
GASEOSA = p(3, "Gaseosa de prueba")
JUGO = p(4, "Jugo de prueba")
INICIAL = lista(CERVEZA, CUBETAZO, GASEOSA, JUGO)


def productos(filas: list[dict]) -> dict[int, catalogo.Producto]:
    return {f["producto_id"]: catalogo.Producto.de_fila(f) for f in filas}


class BaseFalsa:
    def __init__(self, filas):
        self.filas = filas

    def productos(self):
        return self.filas

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


class Corrida:
    """Varias ejecuciones sobre el mismo archivo de estado, como días seguidos del flujo."""

    def __init__(self, tmp_path: Path):
        self.estado = tmp_path / "estado" / "catalogo.bin"
        self.salida_github = tmp_path / "github_output"
        self.filas = INICIAL
        self.error: Exception | None = None
        self.aperturas = 0
        self.telegram = Simulado()
        self.salida = io.StringIO()

    def abrir(self, url, rol, **_):
        self.aperturas += 1
        if self.error:
            raise self.error
        return BaseFalsa(self.filas)

    def __call__(self, ahora, *argv, filas=None, entorno=None) -> int:
        if filas is not None:
            self.filas = filas
        self.salida = io.StringIO()
        self.salida_github.write_text("")
        self.antes = len(self.telegram.llamadas)
        entorno = {**(ENTORNO if entorno is None else entorno), "GITHUB_OUTPUT": str(self.salida_github)}
        return catalogo.main(["--estado", str(self.estado), *argv], entorno=entorno, ahora=ahora,
                             abrir=self.abrir, cliente_http=self.telegram.cliente(), esperar=lambda _s: None,
                             salida=self.salida)

    def formularios(self, *, todos=False) -> list[dict]:
        """Los mensajes de la última ejecución (o de todas)."""
        llamadas = self.telegram.llamadas[0 if todos else self.antes:]
        afirmar(all(s.url.path.endswith("/sendMessage") for s in llamadas), "solo mensajes de texto")
        return [parse_qs(s.read().decode()) for s in llamadas]

    def textos(self) -> list[str]:
        return [f["text"][0] for f in self.formularios()]

    def aviso(self) -> str:
        enviados = self.textos()
        afirmar_igual(len(enviados), 1, "un solo mensaje")
        return enviados[0]

    def registro_final(self) -> str:
        """El registro de la última ejecución."""
        return self.salida.getvalue()

    def se_guarda(self) -> bool:
        return self.salida_github.read_text() == "guardar=true\n"

    def cola(self) -> dict[int, int]:
        """Los productos que esperan apodos, como quedaron en la lista cifrada."""
        return self.guardado().apodos

    def guardado(self) -> catalogo.Estado:
        estado, motivo = catalogo.leer_estado(self.estado, TOKEN)
        afirmar(estado is not None, f"hay lista guardada ({motivo})")
        return estado


@pytest.fixture
def corrida(tmp_path) -> Corrida:
    return Corrida(tmp_path)


@pytest.fixture
def con_lista(corrida) -> Corrida:
    """Ya hubo una revisión el sábado: la lista está guardada."""
    afirmar(corrida(SABADO) == 0, "primera revisión")
    return corrida


# ------------------------------------------------------------------ CA-1: productos nuevos


def test_ca1_producto_nuevo_con_su_categoria_y_su_base(con_lista):
    nuevas = lista(CERVEZA, CUBETAZO, GASEOSA, JUGO,
                   p(5, "Michelada de prueba", "Preparadas de prueba", base=1, factor=1),
                   p(6, "Agua mineral de prueba", "Gaseosas de prueba"))
    afirmar(con_lista(DOMINGO, filas=nuevas) == 0, "termina bien")
    aviso = con_lista.aviso()
    afirmar("Productos nuevos (2):" in aviso, "los cuenta")
    afirmar('• "Michelada de prueba" · categoría: Preparadas de prueba · producto base: "Cerveza de prueba" '
            "(factor 1)" in aviso, "el que descuenta de otro, con su categoría, su base y su factor")
    afirmar('• "Agua mineral de prueba" · categoría: Gaseosas de prueba · producto base: es él mismo '
            "(lleva sus propias existencias)" in aviso, "el producto base, con su categoría")
    afirmar("2 cambios desde la revisión del sábado 28 de noviembre." in aviso, "desde cuándo")


def test_004b_los_ids_nuevos_quedan_en_la_lista_cifrada_y_no_en_la_salida(con_lista):
    afirmar_igual(con_lista.cola(), {}, "sin nuevos, nada")
    con_lista(DOMINGO, filas=lista(CERVEZA, CUBETAZO, GASEOSA, JUGO, p(57, "Ron de prueba"), p(58, "Té de prueba", activo=False)))
    afirmar_igual(con_lista.cola(), {57: 0}, "solo el id del activo")
    afirmar_igual(con_lista.salida_github.read_text(), "guardar=true\n", "la salida no lleva ids")
    afirmar_igual([a.name for a in con_lista.estado.parent.iterdir()], [con_lista.estado.name], "ni un archivo en claro al lado")
    afirmar(b"apodos_pendientes" not in con_lista.estado.read_bytes(), "y la cola va cifrada con la lista")


def test_a5_12_la_cola_de_apodos_sigue_de_una_revision_a_la_siguiente(con_lista):
    """Lo que el bot no atendió ayer se vuelve a pedir hoy, aunque hoy no haya productos nuevos."""
    con_ron = lista(CERVEZA, CUBETAZO, GASEOSA, JUGO, p(57, "Ron de prueba"), p(59, "Vodka de prueba"))
    con_lista(DOMINGO, filas=con_ron)
    # `reporte.apodos` anotó un intento fallido del 57 y sacó el 59, que sí salió.
    catalogo.guardar_estado(con_lista.estado, TOKEN, replace(con_lista.guardado(), apodos={57: 1}))
    con_lista(DOMINGO + timedelta(days=1), filas=[*con_ron, *lista(p(60, "Gin de prueba"))])
    afirmar_igual(con_lista.cola(), {57: 1, 60: 0}, "el pendiente con su cuenta, y el nuevo")
    # Uno que se desactiva o desaparece ya no espera apodos.
    con_lista(DOMINGO + timedelta(days=2), filas=lista(CERVEZA, CUBETAZO, GASEOSA, JUGO, p(57, "Ron de prueba", activo=False), p(59, "Vodka de prueba")))
    afirmar_igual(con_lista.cola(), {}, "sin los que ya no están activos")


def test_a5_12_una_lista_guardada_antes_se_lee_con_la_cola_vacia(con_lista):
    crudo = json.loads(catalogo._cifrador(TOKEN).decrypt(con_lista.estado.read_bytes()))
    del crudo["apodos_pendientes"]
    con_lista.estado.write_bytes(catalogo._cifrador(TOKEN).encrypt(json.dumps(crudo).encode()))
    afirmar_igual(con_lista.cola(), {}, "sin la clave, vacía; la lista no se reinicia")
    afirmar_igual(con_lista(DOMINGO), 0, "y la revisión sigue")
    afirmar("Se reinició" not in " ".join(con_lista.textos()), "sin reinicio")


def test_un_producto_nuevo_desactivado_lo_dice(con_lista):
    con_lista(DOMINGO, filas=lista(CERVEZA, CUBETAZO, GASEOSA, JUGO, p(5, "Té de prueba", activo=False)))
    afirmar(con_lista.aviso().endswith("(lleva sus propias existencias) · está desactivado"), "lo dice")


# ------------------------------------------------------------------ CA-2: renombrar, desactivar, factor y lo demás


def test_ca2_renombrar_desactivar_y_cambiar_el_factor(con_lista):
    cambiadas = lista(CERVEZA, p(2, "Cubetazo de prueba", "Cubetazos de prueba", base=1, factor=12),
                      p(3, "Gaseosa de prueba 600 ml"), p(4, "Jugo de prueba", activo=False))
    afirmar(con_lista(DOMINGO, filas=cambiadas) == 0, "termina bien")
    aviso = con_lista.aviso()
    for esperado in (
        'Cambiaron de nombre (1):\n• "Gaseosa de prueba" ahora se llama "Gaseosa de prueba 600 ml"',
        'Se desactivaron (1):\n• "Jugo de prueba" · categoría: Bebidas de prueba',
        "Cambió el factor (cuánto descuenta de su producto base) (1):\n"
        '• "Cubetazo de prueba" (descuenta de "Cerveza de prueba"): el factor pasó de 6 a 12',
    ):
        afirmar(esperado in aviso, "renombrado, desactivado y factor")
    afirmar_igual(con_lista.registro_final(), "[reporte] catálogo: 3 cambios, 0 señales\n", "el registro")


def _tipos(antes: list[dict], despues: list[dict]) -> list[tuple[str, int]]:
    return [(c.tipo, c.producto.producto_id) for c in catalogo.comparar(productos(antes), productos(despues))]


@pytest.mark.parametrize(
    ("despues", "esperado"),
    [
        (INICIAL, []),
        (lista(CERVEZA, CUBETAZO, GASEOSA, p(4, "Jugo de prueba", "Naturales de prueba")), [("categoria", 4)]),
        # Cambia de producto base y conserva el factor.
        (lista(CERVEZA, p(2, "Cubetazo de prueba", "Cubetazos de prueba", base=3, factor=6), GASEOSA, JUGO),
         [("base", 2)]),
        # Cambian los dos.
        (lista(CERVEZA, p(2, "Cubetazo de prueba", "Cubetazos de prueba", base=3, factor=8), GASEOSA, JUGO),
         [("base", 2), ("factor", 2)]),
        # Deja de descontar de otro: es un solo cambio, no además «de factor 6 a 1».
        (lista(CERVEZA, p(2, "Cubetazo de prueba", "Cubetazos de prueba"), GASEOSA, JUGO), [("base", 2)]),
        # Empieza a descontar de otro.
        (lista(CERVEZA, CUBETAZO, GASEOSA, p(4, "Jugo de prueba", base=3, factor=2)), [("base", 4)]),
        # Renombrar la base no es un cambio de base de quien descuenta de ella.
        (lista(p(1, "Cerveza rubia de prueba", "Cervezas"), CUBETAZO, GASEOSA, JUGO), [("renombrado", 1)]),
        (lista(CERVEZA, CUBETAZO, GASEOSA), [("eliminado", 4)]),
    ],
)
def test_comparar(despues, esperado):
    afirmar_igual(_tipos(INICIAL, despues), esperado, "cambios")


def test_reactivado():
    apagado = lista(CERVEZA, CUBETAZO, GASEOSA, p(4, "Jugo de prueba", activo=False))
    afirmar_igual(_tipos(apagado, INICIAL), [("reactivado", 4)], "reactivado")


def test_las_frases_de_categoria_base_reactivado_y_eliminado(con_lista):
    apagadas = lista(CERVEZA, CUBETAZO, GASEOSA, p(4, "Jugo de prueba", activo=False))
    con_lista(DOMINGO, filas=apagadas)
    con_lista(LUNES, filas=lista(p(1, "Cerveza de prueba", "Licores de prueba"),
                                 p(2, "Cubetazo de prueba", "Cubetazos de prueba"), JUGO))
    aviso = con_lista.aviso()
    afirmar('• "Cerveza de prueba": de Cervezas a Licores de prueba' in aviso, "categoría")
    afirmar('• "Cubetazo de prueba": antes descontaba de "Cerveza de prueba" (factor 6); '
            "ahora lleva sus propias existencias" in aviso, "producto base")
    afirmar('Se volvieron a activar (1):\n• "Jugo de prueba" · categoría: Bebidas de prueba' in aviso, "reactivado")
    afirmar('Ya no aparecen en el catálogo (1):\n• "Gaseosa de prueba" · categoría: Bebidas de prueba' in aviso,
            "eliminado")


# ------------------------------------------------------------------ R3: las señales


def _senales(*filas: dict) -> list[tuple[str, list[int]]]:
    return [(s.tipo, [x.producto_id for x in s.productos]) for s in catalogo.senales(productos(lista(*filas)))]


def test_un_catalogo_sano_no_tiene_senales():
    afirmar_igual(_senales(CERVEZA, CUBETAZO, GASEOSA, JUGO), [], "sin señales")


@pytest.mark.parametrize("otro", ["gaseosa de prueba", "GASEOSA DE PRUEBA", "Gaseosa de prueba ", "Gaseosade prueba"])
def test_r3_nombres_que_solo_cambian_en_mayusculas_o_espacios(otro):
    afirmar_igual(_senales(GASEOSA, p(9, otro, "Promos de prueba")), [("nombres_casi_iguales", [3, 9])], "una señal")


@pytest.mark.parametrize("otro", ["Gaseosa de prueba 2", "Gaseosa de pruebas"])
def test_r3_nombres_distintos_no_son_senal(otro):
    afirmar_igual(_senales(GASEOSA, p(9, otro)), [], "sin señales")


@pytest.mark.parametrize("nombre", ["Ron de prueba", "BACARDY", "Old Parr de prueba", "Jägger de prueba",
                                    "Buchanan's de prueba", "WHISKY PRUEBA"])
def test_r3_licor_en_cervezas(nombre):
    afirmar_igual(_senales(p(9, nombre, "Cervezas")), [("licor_en_cervezas", [9])], "licor")


@pytest.mark.parametrize(("nombre", "categoria"), [
    ("Corona de prueba", "Cervezas"),  # «ron» solo cuenta como palabra completa
    ("Cerveza ginger de prueba", "Cervezas"),
    ("Ron de prueba", "Licores"),
])
def test_r3_lo_que_no_es_licor_en_cervezas(nombre, categoria):
    afirmar_igual(_senales(p(9, nombre, categoria)), [], "sin señales")


def test_r3_derivado_de_un_derivado():
    afirmar_igual(_senales(CERVEZA, CUBETAZO, p(9, "Combo de prueba", base=2, factor=2)),
                  [("derivado_de_derivado", [9, 2])], "el que está mal y su base")


def test_r3_factor_cero():
    afirmar_igual(_senales(CERVEZA, p(9, "Vaso de prueba", base=1, factor=0)), [("factor_cero", [9])], "factor 0")


def test_r3_doble_espacio():
    afirmar_igual(_senales(p(9, "Taco de  prueba")), [("doble_espacio", [9])], "doble espacio")


def test_r3_los_desactivados_no_dan_senales():
    """Desactivar es la forma de quitar un duplicado en Audit App."""
    afirmar_igual(_senales(
        CERVEZA, GASEOSA, p(7, "GASEOSA DE PRUEBA", activo=False), p(8, "Ron de  prueba", "Cervezas", activo=False),
        p(9, "Vaso de prueba", base=1, factor=0, activo=False)), [], "sin señales")


CON_LAS_5 = lista(
    CERVEZA, CUBETAZO, GASEOSA,
    p(10, "GASEOSA DE PRUEBA", "Promos de prueba"),
    p(11, "Ron de prueba", "Cervezas"),
    p(12, "Combo de prueba", base=2, factor=2),
    p(13, "Vaso de prueba", base=1, factor=0),
    p(14, "Taco de  prueba"),
)


def test_r3_el_aviso_dice_las_5_senales_aunque_no_haya_cambios(corrida):
    afirmar(corrida(SABADO, filas=CON_LAS_5) == 0 and corrida(DOMINGO) == 0, "termina bien")
    aviso = corrida.aviso()
    afirmar("Sin cambios desde la revisión del sábado 28 de noviembre." in aviso, "sin cambios")
    afirmar("Para corregir en Audit App (5). Se repiten cada día hasta que se corrijan:" in aviso, "son 5")
    for esperado in (
        '• Nombres que solo cambian en mayúsculas o espacios: "Gaseosa de prueba" (Bebidas de prueba) y '
        '"GASEOSA DE PRUEBA" (Promos de prueba)',
        '• "Ron de prueba" parece licor y está en la categoría Cervezas',
        '• Derivado de un derivado: "Combo de prueba" descuenta de "Cubetazo de prueba", que a su vez descuenta de '
        '"Cerveza de prueba"',
        '• Factor 0: "Vaso de prueba" no descuenta nada de "Cerveza de prueba"',
        '• Nombre con doble espacio: "Taco de  prueba"',
    ):
        afirmar(esperado in aviso, "cada señal con su frase")
    afirmar_igual(corrida.registro_final(), "[reporte] catálogo: 0 cambios, 5 señales\n", "el registro")


def test_sin_cambios_ni_senales_no_envia_nada_pero_guarda_el_dia(con_lista):
    afirmar(con_lista(DOMINGO) == 0, "termina bien")
    afirmar_igual(con_lista.textos(), [], "nada que avisar")
    afirmar(con_lista.se_guarda() and con_lista.guardado().revisado == date(2026, 11, 29), "queda revisado hoy")
    afirmar_igual(con_lista.registro_final(), "[reporte] catálogo: 0 cambios, 0 señales\n", "el registro")


# ------------------------------------------------------------------ CA-3: solo Julio


def test_ca3_los_duenos_nunca_reciben_nada(corrida):
    """Reinicio, cambios, señales, mensaje partido y falla: todo va al chat de administrador."""
    corrida(SABADO)
    corrida(DOMINGO, filas=CON_LAS_5)
    muchos = lista(CERVEZA, CUBETAZO, GASEOSA, JUGO,
                   *(p(100 + i, f"Producto largo de prueba número {i}") for i in range(150)))
    corrida(LUNES, filas=muchos)
    corrida.error = modulo_datos.ErrorConexion("no")
    corrida(LUNES + timedelta(days=1))
    formularios = corrida.formularios(todos=True)
    afirmar(len(formularios) >= 5, "hubo reinicio, cambios, un aviso partido y la falla")
    afirmar_igual({chat for f in formularios for chat in f["chat_id"]}, {ADMIN}, "solo el chat de Julio")
    cuerpos = b"".join(s.read() for s in corrida.telegram.llamadas)
    afirmar(all(d.encode() not in cuerpos for d in DUENOS), "ningún chat de dueño en ninguna solicitud")


@pytest.mark.parametrize("chats", [",".join(DUENOS), "", None, f"{ADMIN}0, {DUENOS[0]}"])
def test_a4b_01_se_niega_si_el_administrador_no_esta_en_la_lista(corrida, chats):
    """Los nombres de los productos son datos del negocio: salen solo a un chat de `TELEGRAM_CHAT_IDS`."""
    entorno = {k: v for k, v in ENTORNO.items() if k != "TELEGRAM_CHAT_IDS"} | ({} if chats is None else {"TELEGRAM_CHAT_IDS": chats})
    afirmar(corrida(SABADO, entorno=entorno) == 1, "termina con error")
    afirmar_igual(corrida.textos(), [
        "La revisión del catálogo no se envió: el chat de administrador (TELEGRAM_CHAT_ID_ADMIN) no está en "
        "TELEGRAM_CHAT_IDS, la lista de chats que reciben datos del negocio. Agréguelo a esa lista y vuelva a "
        "intentarlo."], "un texto fijo, sin nombres")
    afirmar_igual(corrida.formularios()[0]["chat_id"], [ADMIN], "al chat de administrador")
    afirmar(corrida.aperturas == 0 and not corrida.estado.exists(), "no lee la base ni guarda la lista")
    afirmar("guardar=true" not in corrida.salida_github.read_text(), "el flujo no guarda nada")
    afirmar(corrida.textos()[0] in corrida.registro_final() and "Se avisó a Julio." in corrida.registro_final(), "lo dice")
    _registro_limpio(corrida.registro_final())


def test_a4b_01_negado_no_borra_la_lista_y_al_arreglarlo_avisa_los_cambios(con_lista):
    """Mientras se niega, la lista conocida queda como estaba: al entrar a la lista, compara con ella."""
    antes = con_lista.estado.read_bytes()
    sin_admin = {**ENTORNO, "TELEGRAM_CHAT_IDS": ",".join(DUENOS)}
    afirmar(con_lista(DOMINGO, filas=lista(CERVEZA, CUBETAZO, GASEOSA), entorno=sin_admin) == 1, "se niega")
    afirmar_igual(con_lista.estado.read_bytes(), antes, "la lista no cambia")
    afirmar(con_lista(DOMINGO) == 0 and "Jugo de prueba" in con_lista.aviso(), "ya en la lista, avisa el cambio")


def test_a4b_01_negado_aunque_el_aviso_no_salga(corrida):
    corrida.telegram.respuestas = [(403, {"ok": False})]
    afirmar(corrida(SABADO, entorno={**ENTORNO, "TELEGRAM_CHAT_IDS": ",".join(DUENOS)}) == 1, "termina con error")
    afirmar("También falló el aviso a Julio" in corrida.registro_final() and corrida.aperturas == 0, "sin leer la base")
    _registro_limpio(corrida.registro_final())


def test_un_aviso_largo_sale_en_varios_mensajes_sin_perder_lineas(con_lista):
    nuevos = [p(100 + i, f"Producto largo de prueba número {i:03d}") for i in range(150)]
    con_lista(DOMINGO, filas=lista(CERVEZA, CUBETAZO, GASEOSA, JUGO, *nuevos))
    partes = con_lista.textos()
    afirmar(len(partes) > 1 and all(len(t) <= 4096 for t in partes), "varios mensajes que caben")
    junto = "\n".join(partes)
    afirmar(all(junto.count(f'número {i:03d}"') == 1 for i in range(150)), "cada producto, una vez")


def test_partir_corta_una_linea_que_no_cabe():
    afirmar_igual(catalogo.partir("a\n" + "x" * 25 + "\nb", 10), ["a", "x" * 10, "x" * 10, "x" * 5 + "\nb"], "partes")


# ------------------------------------------------------------------ la lista: ausente o dañada


def _otro_token(c: Corrida):
    productos_ = productos(INICIAL)
    catalogo.guardar_estado(c.estado, "999:otro-token", catalogo.Estado(date(2026, 11, 28), productos_))


def _cifrado(contenido):
    def escribir(c: Corrida):
        c.estado.write_bytes(catalogo._cifrador(TOKEN).encrypt(json.dumps(contenido).encode()))
    return escribir


def _alterado(c: Corrida):
    datos = bytearray(c.estado.read_bytes())
    datos[len(datos) // 2] = ord("A") if datos[len(datos) // 2] != ord("A") else ord("B")
    c.estado.write_bytes(bytes(datos))


DANOS = {
    "basura": lambda c: c.estado.write_bytes(b"\x00\xff no es una lista"),
    "vacia": lambda c: c.estado.write_bytes(b""),
    "alterada": _alterado,
    "cambio el token": _otro_token,
    "sin cifrar": lambda c: c.estado.write_text('{"version": 1, "revisado": "2026-11-28", "productos": []}'),
    "otra version": _cifrado({"version": 99, "revisado": "2026-11-28", "productos": []}),
    "sin productos": _cifrado({"version": 1, "revisado": "2026-11-28", "productos": []}),
    "otros campos": _cifrado({"version": 1, "revisado": "2026-11-28", "productos": [{"id": 1}]}),
    "no es un objeto": _cifrado([1, 2]),
    "es una carpeta": lambda c: (c.estado.unlink(), c.estado.mkdir()),
}


def test_sin_lista_se_arma_desde_la_base_sin_avisar_cambios(corrida):
    afirmar(corrida(SABADO) == 0, "termina bien")
    afirmar_igual(corrida.aviso(),
                  "Catálogo del bar\nSe reinició la lista de productos conocidos porque no había una lista guardada. "
                  "Hoy no se avisan cambios; se vuelven a comparar desde la próxima revisión.", "aviso corto")
    afirmar(corrida.se_guarda(), "se guarda")
    afirmar_igual(corrida.guardado().productos, productos(INICIAL), "la lista de hoy")


@pytest.mark.parametrize("dano", [d for d in DANOS if d != "es una carpeta"])
def test_lista_danada_se_regenera_sin_avisar_cambios(con_lista, dano):
    DANOS[dano](con_lista)
    cambiadas = lista(CERVEZA, p(2, "Otro nombre de prueba", base=1, factor=24), GASEOSA)
    afirmar(con_lista(DOMINGO, filas=cambiadas) == 0, "termina bien")
    aviso = con_lista.aviso()
    afirmar("porque la lista guardada no se pudo leer" in aviso, "dice por qué")
    afirmar("Otro nombre" not in aviso and "factor" not in aviso, "sin cambios")
    afirmar_igual(con_lista.guardado().productos, productos(cambiadas), "la lista nueva")
    afirmar_igual(con_lista.registro_final(), "[reporte] catálogo: 0 cambios, 0 señales\n", "el registro")


def test_si_la_ruta_no_se_puede_leer_ni_escribir_avisa_la_falla(con_lista):
    DANOS["es una carpeta"](con_lista)
    afirmar(con_lista(DOMINGO) == 1 and not con_lista.se_guarda(), "falla sin guardar")
    afirmar(con_lista.textos()[-1].startswith("No se pudo revisar el catálogo"), "Julio se entera")


def test_el_reinicio_tambien_dice_las_senales_y_al_otro_dia_ya_compara(corrida):
    corrida(SABADO, filas=CON_LAS_5)
    afirmar("Se reinició" in corrida.aviso() and "Para corregir en Audit App (5)" in corrida.aviso(), "con señales")
    corrida(DOMINGO, filas=INICIAL)
    afirmar("Ya no aparecen en el catálogo (5)" in corrida.aviso(), "ya compara")


def test_la_lista_va_cifrada(corrida):
    """R7: aunque alguien lea la caché, no ve ni un nombre."""
    corrida(SABADO, filas=CON_LAS_5)
    datos = corrida.estado.read_bytes()
    for fila in CON_LAS_5:
        for valor in (fila["nombre"], fila["nombre_busqueda"], fila["categoria"]):
            afirmar(valor.encode() not in datos, "sin nombres ni categorías")
    afirmar(b"productos" not in datos and b"revisado" not in datos and TOKEN.encode() not in datos, "todo cifrado")
    afirmar(catalogo.leer_estado(corrida.estado, "999:otro-token")[0] is None, "sin el token no se lee")


# ------------------------------------------------------------------ una vez al día


def test_una_vez_al_dia(con_lista):
    cambiadas = lista(CERVEZA, CUBETAZO, GASEOSA)
    afirmar(con_lista(DOMINGO, filas=cambiadas) == 0 and len(con_lista.textos()) == 1, "6:47: revisa y avisa")
    aperturas = con_lista.aperturas
    afirmar(con_lista(DOMINGO.replace(hour=7, minute=27), filas=INICIAL) == 0, "7:27")
    afirmar(con_lista.textos() == [] and con_lista.aperturas == aperturas, "ni lee la base ni avisa")
    afirmar(not con_lista.se_guarda(), "no guarda otra vez")
    afirmar_igual(con_lista.registro_final(), "[reporte] catálogo: ya se revisó hoy; no se repite.\n", "lo dice")
    afirmar(con_lista(LUNES) == 0 and len(con_lista.textos()) == 1, "al día siguiente sí")


def test_el_de_las_7_27_revisa_si_el_de_las_6_47_fallo(con_lista):
    con_lista.error = modulo_datos.ErrorConexion("no")
    afirmar(con_lista(DOMINGO) == 1, "6:47 falla")
    con_lista.error = None
    afirmar(con_lista(DOMINGO.replace(hour=7, minute=27), filas=lista(CERVEZA, CUBETAZO, GASEOSA)) == 0, "7:27")
    afirmar("Ya no aparecen" in con_lista.aviso(), "avisa")


def test_el_dia_es_el_de_guatemala(con_lista):
    """A las 11 p. m. del sábado en Guatemala ya es domingo en UTC: sigue siendo la revisión del sábado."""
    noche = datetime(2026, 11, 29, 5, 0, tzinfo=dp.timezone.utc)
    afirmar(con_lista(noche) == 0 and con_lista.aperturas == 1, "no se repite")


def test_forzar_revisa_otra_vez_el_mismo_dia(con_lista):
    afirmar(con_lista(SABADO, "--forzar", filas=lista(CERVEZA, CUBETAZO, GASEOSA)) == 0, "termina bien")
    afirmar("Ya no aparecen" in con_lista.aviso(), "compara y avisa")


# ------------------------------------------------------------------ fallas


@pytest.mark.parametrize(
    ("error", "causa"),
    [
        (modulo_datos.ErrorConexion("x"), "no se pudo conectar a la base"),
        (modulo_datos.ErrorVerificacion("La conexión es del rol 'neondb_owner'"), "rol lector"),
        (psycopg.errors.InsufficientPrivilege("permiso denegado a Cerveza de prueba"), "la base dio un error"),
        (RuntimeError(f"Cerveza de prueba {URL} {TOKEN}"), "error inesperado (RuntimeError)"),
    ],
)
def test_si_falla_avisa_a_julio_y_conserva_la_lista(con_lista, error, causa):
    antes = con_lista.estado.read_bytes()
    con_lista.error = error
    afirmar(con_lista(DOMINGO) == 1, "termina con error")
    aviso = con_lista.aviso()
    afirmar(aviso.startswith("No se pudo revisar el catálogo del bar el domingo 29 de noviembre."), "qué falló")
    afirmar(causa in aviso and "El reporte no depende de esta revisión." in aviso, "la causa")
    afirmar(all(s not in aviso for s in (TOKEN, "clave-que-no-debe-salir", "neondb_owner", "Cerveza")), "sin datos")
    afirmar(con_lista.estado.read_bytes() == antes and not con_lista.se_guarda(), "la lista no cambia")
    _registro_limpio(con_lista.registro_final())


def test_un_catalogo_vacio_es_una_falla_y_no_borra_la_lista(con_lista):
    antes = con_lista.estado.read_bytes()
    afirmar(con_lista(DOMINGO, filas=[]) == 1, "termina con error")
    afirmar("catálogo sin productos" in con_lista.aviso(), "la causa")
    afirmar(con_lista.estado.read_bytes() == antes, "la lista no cambia")


def test_una_fila_inesperada_es_una_falla_sin_traza(con_lista):
    afirmar(con_lista(DOMINGO, filas=[{"nombre": "Cerveza de prueba"}]) == 1, "termina con error")
    afirmar("error inesperado (KeyError)" in con_lista.aviso(), "solo el tipo")
    _registro_limpio(con_lista.registro_final())


def test_si_el_aviso_no_sale_se_repite_en_la_siguiente(con_lista):
    """La lista se guarda después de enviar: un cambio no se pierde."""
    cambiadas = lista(CERVEZA, CUBETAZO, GASEOSA)
    con_lista.telegram.respuestas = [(500, {"ok": False})] * 4 + [OK]  # los 4 intentos del aviso; la falla sí sale
    afirmar(con_lista(DOMINGO, filas=cambiadas) == 1, "termina con error")
    afirmar(not con_lista.se_guarda() and con_lista.guardado().revisado == date(2026, 11, 28), "lista anterior")
    afirmar(con_lista.textos()[-1].startswith("No se pudo revisar"), "Julio se entera")
    afirmar(con_lista(DOMINGO.replace(hour=7, minute=27)) == 0, "la siguiente")
    afirmar("Ya no aparecen en el catálogo (1)" in con_lista.aviso(), "vuelve a avisar")


@pytest.mark.parametrize("ultima", [(403, {"ok": False}), RuntimeError(f"{TOKEN} Cerveza de prueba")])
def test_si_telegram_no_funciona_termina_con_error_sin_traza(con_lista, ultima):
    con_lista.telegram.respuestas = [(403, {"ok": False}), ultima]
    afirmar(con_lista(DOMINGO, filas=lista(CERVEZA, CUBETAZO, GASEOSA)) == 1, "termina con error")
    afirmar("también falló el aviso a Julio" in con_lista.registro_final(), "lo dice")
    _registro_limpio(con_lista.registro_final())


@pytest.mark.parametrize("falta", ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID_ADMIN"])
def test_sin_configuracion_de_telegram_no_hace_nada(corrida, falta):
    entorno = {k: v for k, v in ENTORNO.items() if k != falta}
    afirmar(corrida(SABADO, entorno=entorno) == 1, "termina con error")
    afirmar(falta in corrida.registro_final() and corrida.aperturas == 0 and not corrida.estado.exists(), "nada")


# ------------------------------------------------------------------ la falla no toca el envío del reporte


def test_la_falla_de_la_deteccion_no_afecta_el_envio_del_reporte(tmp_path):
    """Como en el flujo: primero el reporte a los dueños; después la revisión, que falla."""
    from reporte.pruebas.test_generar import Corrida as CorridaReporte

    reporte = CorridaReporte(tmp_path)
    afirmar(reporte("--destino", "duenos") == 0, "el reporte sale")
    marcas, enviados = reporte.marcas(), reporte.archivos()

    revision = Corrida(tmp_path)
    revision.error = RuntimeError("falla de la detección")
    afirmar(revision(SABADO) == 1, "la revisión falla")
    afirmar_igual((reporte.marcas(), reporte.archivos(), reporte.chats()),
                  (marcas, enviados, ["111111111", "222222222", "333333333"]), "el reporte queda igual")
    afirmar_igual(revision.formularios()[0]["chat_id"], [ADMIN], "la falla va solo a Julio")


def test_el_reporte_no_importa_la_deteccion():
    """Aunque `catalogo.py` o su biblioteca de cifrado se rompan, el reporte arranca igual."""
    codigo = ("import sys, reporte.generar; "
              "sys.exit(any(m == 'reporte.catalogo' or m.split('.')[0] == 'cryptography' for m in sys.modules))")
    raiz = Path(__file__).resolve().parents[2]
    afirmar(subprocess.run([sys.executable, "-c", codigo], cwd=raiz, check=False).returncode == 0, "sin importarla")
    afirmar("catalogo" not in "".join(linea for linea in Path(generar.__file__).read_text().splitlines()
                                      if linea.startswith(("import ", "from "))), "ni en sus imports")


# ------------------------------------------------------------------ R7: el registro


def _registro_limpio(texto: str) -> None:
    __tracebackhide__ = True
    prohibido = [TOKEN, URL, "clave-que-no-debe-salir", "base-secreta", ADMIN, *DUENOS, "api.telegram.org",
                 "Cerveza", "Cubetazo", "Gaseosa", "Jugo", "Ron de", "Vaso", "Taco", "Combo", "Bebidas",
                 "Producto largo", "Traceback"]
    afirmar(all(s not in texto for s in prohibido), "sin secretos, nombres de productos ni de categorías")


@pytest.mark.parametrize("caso", ["reinicio", "cambios y señales", "falla"])
def test_r7_el_registro_y_las_salidas_del_flujo_no_traen_nombres(tmp_path, caplog, capsys, caso):
    caplog.set_level(logging.DEBUG)
    corrida = Corrida(tmp_path)
    corrida(SABADO)
    todo = corrida.registro_final()
    if caso != "reinicio":
        if caso == "falla":
            corrida.error = RuntimeError("Cerveza de prueba")
        corrida(DOMINGO, filas=CON_LAS_5)
        todo += corrida.registro_final()
    afirmar(todo.strip() != "", "hay registro")
    capturado = capsys.readouterr()
    _registro_limpio(todo + caplog.text + capturado.out + capturado.err + corrida.salida_github.read_text())


# ------------------------------------------------------------------ las bibliotecas, en WARNING (pendiente de M1)


@pytest.fixture
def registros_en_debug():
    """Como si alguien hubiera bajado el nivel de todo: la raíz y cada biblioteca, en DEBUG y con su manejador."""
    captura = io.StringIO()
    manejador = logging.StreamHandler(captura)
    registros = [logging.getLogger(nombre) for nombre in ("", *generar.BIBLIOTECAS, "otra_biblioteca_de_prueba")]
    niveles = [registro.level for registro in registros]
    for registro in registros:
        registro.setLevel(logging.DEBUG)
        registro.addHandler(manejador)
    yield captura
    for registro, nivel in zip(registros, niveles):
        registro.setLevel(nivel)
        registro.removeHandler(manejador)


def test_el_catalogo_deja_las_bibliotecas_en_warning_al_arrancar(tmp_path, registros_en_debug):
    """Antes solo subía httpx: psycopg quedaba como estuviera, y en DEBUG anota el servidor de la base."""
    corrida = Corrida(tmp_path)
    entorno = {k: v for k, v in ENTORNO.items() if k != "TELEGRAM_BOT_TOKEN"}
    afirmar_igual(corrida(SABADO, entorno=entorno), 1, "sin configuración termina antes de la base y de Telegram")
    afirmar_igual(corrida.aperturas, 0, "no llegó a abrir la base: lo hizo al arrancar")
    for nombre in ("", *generar.BIBLIOTECAS, "otra_biblioteca_de_prueba"):
        afirmar_igual(logging.getLogger(nombre).level, logging.WARNING, f"{nombre or 'la raíz'}, en WARNING")


def test_una_revision_del_catalogo_no_deja_nada_de_las_bibliotecas_en_el_registro(tmp_path, registros_en_debug):
    corrida = Corrida(tmp_path)
    corrida(SABADO)
    logging.getLogger("psycopg").debug("conexión a base-secreta.ejemplo:5432")
    logging.getLogger("httpx").info("POST https://api.telegram.org/bot%s/sendMessage", TOKEN)
    afirmar_igual(registros_en_debug.getvalue(), "", "ni psycopg ni httpx escriben por debajo de WARNING")

