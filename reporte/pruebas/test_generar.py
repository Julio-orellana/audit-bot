"""002-T10 · `reporte/generar.py` sin base: la base es un doble que devuelve filas de prueba
y Telegram está simulado. Con la base de verdad: `db/pruebas/test_reporte_pdf.py`.

Cubre CA-7 (qué reportes tocan), R2 («ayer»), R4 (idempotencia), R5 (aviso a
Julio, nada a medias) y CA-12 (el registro no trae secretos ni datos del negocio).
"""

from __future__ import annotations

import io
import logging
import re
from datetime import date, datetime
from urllib.parse import parse_qs

import pytest

from reporte import datos as modulo_datos
from reporte import generar
from reporte.pruebas import datos_prueba as dp
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual, paginas
from reporte.pruebas.telegram_simulado import OK, Simulado

TOKEN = "123456:token-de-prueba-que-no-debe-salir"
ADMIN = "111111111"
DUENOS = ["222222222", "333333333"]
URL = "postgresql://reportes_lector:clave-que-no-debe-salir@base-secreta.ejemplo:5432/negocio"
ENTORNO = {
    "TELEGRAM_BOT_TOKEN": TOKEN,
    "TELEGRAM_CHAT_ID_ADMIN": ADMIN,
    "TELEGRAM_CHAT_IDS": ",".join([ADMIN, *DUENOS]),
    "REPORTES_DATABASE_URL": URL,
    "REPORTES_ROL": "reportes_lector",
}
# Jueves 19 de noviembre, 6:47 a. m.: «ayer» es el miércoles 18.
JUEVES = datetime(2026, 11, 19, 6, 47, tzinfo=dp.GT)


class DatosFalsos:
    """Hace las veces de `datos.Datos`: responde cada consulta con las filas de `leido`."""

    CONSULTAS = {
        "resumen_comparado": "comparado", "ventas_por_producto": "mas_vendido", "perdidas": "perdidas",
        "confirmadas_despues": "confirmadas", "para_revisar": "revisar", "registros_tardios": "tardios",
        "corte": "corte",
    }

    def __init__(self, leido):
        self.leido = leido
        self.pedidas: list[tuple[str, dict]] = []

    def consulta(self, nombre, **valores):
        self.pedidas.append((nombre, valores))
        filas = self.leido[self.CONSULTAS[nombre]]
        return filas if isinstance(filas, list) else [filas]

    def una(self, nombre, **valores):
        return self.consulta(nombre, **valores)[0]

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


class Corrida:
    def __init__(self, tmp_path, leido=None, error=None, telegram=None):
        self.tmp_path = tmp_path
        self.datos = DatosFalsos(leido or dp.referencia())
        self.error = error
        self.telegram = telegram or Simulado()
        self.salida = io.StringIO()
        self.esperas: list[float] = []

    def abrir(self, url, rol, **_):
        if self.error:
            raise self.error
        return self.datos

    def __call__(self, *argv, entorno=None, ahora=JUEVES) -> int:
        argumentos = [*argv, "--enviados", str(self.tmp_path / "enviados")]
        return generar.main(argumentos, entorno=ENTORNO if entorno is None else entorno, ahora=ahora,
                            abrir=self.abrir, cliente_http=self.telegram.cliente(), esperar=self.esperas.append,
                            salida=self.salida)

    def metodos(self) -> list[str]:
        return [s.url.path.rsplit("/", 1)[1] for s in self.telegram.llamadas]

    def chats(self, metodo="sendDocument") -> list[str]:
        encontrados = []
        for s in self.telegram.llamadas:
            if s.url.path.endswith(metodo):
                cuerpo = s.read().decode("latin-1")
                encontrados += [c for c in [ADMIN, *DUENOS] if c in cuerpo]
        return encontrados

    def registro(self) -> str:
        return self.salida.getvalue()


# ------------------------------------------------------------------ CA-7 y R2


@pytest.mark.parametrize(
    ("dia", "tipos"),
    [
        (date(2026, 11, 15), ["diario", "semanal"]),  # domingo: el lunes llegan diario y semanal
        (date(2026, 11, 30), ["diario", "mensual"]),  # el 1 de diciembre es martes
        (date(2027, 2, 28), ["diario", "semanal", "mensual"]),  # el 1 de marzo de 2027 es lunes
        (date(2026, 11, 18), ["diario"]),
        (date(2028, 2, 28), ["diario"]),  # bisiesto: el 29 de febrero no es día 1
        (date(2028, 2, 29), ["diario", "mensual"]),
    ],
)
def test_ca7_que_reportes_tocan(dia, tipos):
    afirmar_igual(generar.tipos_del_dia(dia), tipos, f"tipos para el {dia.isoformat()}")


@pytest.mark.parametrize(
    ("ahora", "ayer"),
    [
        (JUEVES, date(2026, 11, 18)),
        (datetime(2026, 11, 19, 0, 30, tzinfo=dp.GT), date(2026, 11, 18)),
        (datetime(2026, 11, 19, 5, 30, tzinfo=dp.timezone.utc), date(2026, 11, 17)),  # 23:30 del 18 en Guatemala
        (datetime(2026, 12, 1, 7, 0, tzinfo=dp.GT), date(2026, 11, 30)),
    ],
)
def test_r2_ayer_en_guatemala(ahora, ayer):
    afirmar_igual(generar.fecha_de_ayer(ahora), ayer, "ayer")


def test_ca7_el_lunes_con_auto_sale_solo_el_diario_y_lo_dice(tmp_path):
    corrida = Corrida(tmp_path)
    lunes = datetime(2026, 11, 16, 6, 47, tzinfo=dp.GT)
    afirmar(corrida(ahora=lunes) == 0, "termina bien")
    afirmar_igual(corrida.metodos(), ["sendDocument"], "un solo documento: el diario")
    afirmar("El resumen semanal todavía no está disponible" in corrida.registro(), "dice qué faltó")


@pytest.mark.parametrize("tipo", ["semanal", "mensual"])
def test_semanal_y_mensual_todavia_no(tmp_path, tipo):
    corrida = Corrida(tmp_path)
    afirmar(corrida("--tipo", tipo) == 2, "termina con código 2")
    afirmar("todavía no está disponible" in corrida.registro(), "mensaje claro")
    afirmar(corrida.telegram.llamadas == [] and corrida.datos.pedidas == [], "no lee ni envía nada")


def test_lee_las_consultas_del_diario_con_sus_parametros(tmp_path):
    corrida = Corrida(tmp_path)
    corrida("--fecha", "2026-11-18")
    pedidas = dict(corrida.datos.pedidas)
    afirmar_igual(sorted(pedidas), sorted(DatosFalsos.CONSULTAS), "las 7 consultas del diario")
    afirmar_igual(pedidas["resumen_comparado"]["desde_ant"], date(2026, 11, 11), "contra el miércoles pasado")
    afirmar_igual(pedidas["ventas_por_producto"]["limite"], 5, "los 5 más vendidos")
    afirmar_igual(pedidas["registros_tardios"]["antes_de"], date(2026, 11, 18), "ventana de registros tardíos")


# ------------------------------------------------------------------ destino, idempotencia y --solo-pdf


def test_destino_julio_solo_a_julio(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida() == 0, "termina bien")
    afirmar_igual(corrida.chats(), [ADMIN], "solo el chat de Julio")


def test_destino_duenos_a_cada_chat(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida("--destino", "duenos") == 0, "termina bien")
    afirmar_igual(corrida.chats(), [ADMIN, *DUENOS], "cada chat de TELEGRAM_CHAT_IDS")
    documento = corrida.telegram.llamadas[0].read()
    afirmar(b'filename="reporte-2026-11-18.pdf"' in documento, "nombre del archivo")


def test_r4_no_se_envia_dos_veces_salvo_con_forzar(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida() == 0 and corrida() == 0, "las dos terminan bien")
    afirmar_igual(corrida.metodos(), ["sendDocument"], "la segunda no envía")
    afirmar("Ya se había enviado" in corrida.registro(), "lo dice")
    afirmar(corrida("--forzar") == 0 and len(corrida.metodos()) == 2, "con --forzar sí envía")
    afirmar(corrida("--destino", "duenos") == 0 and len(corrida.metodos()) == 5, "otro destino es otra marca")


def test_r4_la_marca_solo_dice_fecha_tipo_destino_y_hora(tmp_path):
    Corrida(tmp_path)()
    marcas = list((tmp_path / "enviados").iterdir())
    afirmar_igual([m.name for m in marcas], ["enviado-diario-2026-11-18-julio.txt"], "una marca")
    contenido = marcas[0].read_text()
    afirmar_igual([l.split("=")[0] for l in contenido.splitlines()], ["tipo", "fecha", "destino", "enviado_en"],
                  "solo esos campos")


def test_solo_pdf_guarda_y_no_envia(tmp_path):
    corrida = Corrida(tmp_path)
    ruta = tmp_path / "salida.pdf"
    afirmar(corrida("--solo-pdf", str(ruta), entorno={}) == 0, "no necesita Telegram")
    afirmar(paginas(ruta.read_bytes()) == 1 and corrida.telegram.llamadas == [], "PDF guardado, nada enviado")
    afirmar(not (tmp_path / "enviados").exists(), "sin marca de enviado")


def test_sin_configuracion_de_telegram_no_hace_nada(tmp_path):
    corrida = Corrida(tmp_path)
    entorno = {k: v for k, v in ENTORNO.items() if k != "TELEGRAM_CHAT_ID_ADMIN"}
    afirmar(corrida(entorno=entorno) == 1, "termina con error")
    afirmar("TELEGRAM_CHAT_ID_ADMIN" in corrida.registro() and corrida.datos.pedidas == [], "dice qué falta")


# ------------------------------------------------------------------ R5: fallas y aviso a Julio


@pytest.mark.parametrize(
    ("error", "causa"),
    [
        (modulo_datos.ErrorConexion("No se pudo conectar ... 3 intentos"), "no se pudo conectar a la base"),
        (modulo_datos.ErrorVerificacion("La conexión es del rol 'neondb_owner' y se esperaba"), "rol lector"),
        (modulo_datos.ErrorVerificacion("La base tiene el contrato de reportes 2.0.0 y este código espera la versión 1.x"),
         "versión del contrato"),
        (RuntimeError(f"algo raro con {URL}"), "error inesperado (RuntimeError)"),
    ],
)
def test_r5_si_falla_la_base_avisa_a_julio_y_nadie_recibe_el_pdf(tmp_path, error, causa):
    corrida = Corrida(tmp_path, error=error)
    afirmar(corrida("--destino", "duenos") == 1, "termina con error")
    afirmar_igual(corrida.metodos(), ["sendMessage"], "solo el aviso, ningún documento")
    afirmar_igual(corrida.chats("sendMessage"), [ADMIN], "el aviso va a Julio")
    aviso = parse_qs(corrida.telegram.llamadas[0].read().decode())["text"][0]
    afirmar(causa in aviso, "el aviso dice la causa")
    afirmar("neondb_owner" not in aviso and "clave-que-no-debe-salir" not in aviso, "sin datos de conexión")


def test_r5_si_un_chat_falla_los_demas_reciben_y_julio_se_entera(tmp_path):
    telegram = Simulado(OK, (403, {"ok": False}), OK, OK)
    corrida = Corrida(tmp_path, telegram=telegram)
    afirmar(corrida("--destino", "duenos") == 1, "termina con error")
    afirmar_igual(corrida.metodos(), ["sendDocument"] * 3 + ["sendMessage"], "intenta los tres y avisa")
    aviso = parse_qs(corrida.telegram.llamadas[-1].read().decode())["text"][0]
    afirmar("Se envió a 2 de 3 chats." in aviso, "cuántos recibieron")
    afirmar(not (tmp_path / "enviados").exists(), "no queda como enviado")


# ------------------------------------------------------------------ CA-12 y R7: el registro


PROHIBIDO_EN_REGISTRO = [TOKEN, URL, "clave-que-no-debe-salir", "base-secreta", ADMIN, *DUENOS,
                         "api.telegram.org"]


def afirmar_registro_limpio(texto: str) -> None:
    __tracebackhide__ = True
    afirmar(all(s not in texto for s in PROHIBIDO_EN_REGISTRO), "sin token, URL ni chats")
    afirmar(re.search(r"Q\s*\d", texto) is None, "sin cifras en quetzales")
    nombres = ["Gallo", "Michelada", "Ana López", "Carlos Pérez", "mesero1", "Cerveza artesanal", "Persona de"]
    afirmar(all(n not in texto for n in nombres), "sin nombres de productos ni de personas")
    afirmar("Ganancia" not in texto and "Para revisar" not in texto, "sin texto del PDF")


@pytest.mark.parametrize("caso", ["bien", "falla la base", "falla Telegram", "extremo"])
def test_ca12_el_registro_no_trae_secretos_ni_datos_del_negocio(tmp_path, caplog, caso):
    caplog.set_level(logging.DEBUG)
    if caso == "falla la base":
        corrida = Corrida(tmp_path, error=RuntimeError(f"{URL} {TOKEN}"))
    elif caso == "falla Telegram":
        corrida = Corrida(tmp_path, telegram=Simulado(*((500, {"description": TOKEN}) for _ in range(9))))
    else:
        corrida = Corrida(tmp_path, leido=dp.extremo() if caso == "extremo" else None)
    corrida("--destino", "duenos")
    afirmar(corrida.registro().strip() != "", "hay registro")
    afirmar_registro_limpio(corrida.registro() + caplog.text)
