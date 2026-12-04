"""002-T10 · `reporte/generar.py` sin base: la base es un doble que devuelve filas de prueba
y Telegram está simulado. Con la base de verdad: `db/pruebas/test_reporte_pdf.py`.

Cubre CA-7 (qué reportes tocan, cada uno con su marca), R2 («ayer»), R4
(idempotencia), R5 (aviso a Julio, nada a medias) y CA-12 / R7 (el registro
no trae secretos, cifras ni nombres).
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
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual, paginas, texto_pdf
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
        "resumen_comparado": "comparado", "resumen_por_dia": "por_dia", "ventas_por_categoria": "categorias",
        "existencias": "existencias", "perdidas": "perdidas", "confirmadas_despues": "confirmadas",
        "para_revisar": "revisar", "registros_tardios": "tardios", "corte": "corte",
    }

    primer = date(2026, 1, 1)  # el primer día con datos (005, PDF a pedido)
    dias_con_datos = 1  # lo que dice `resumen.sql` del período de un PDF a pedido: 0 = sin ningún movimiento

    def __init__(self, leido):
        self.leido = leido
        self.pedidas: list[tuple[str, dict]] = []

    def primer_dia(self):
        return self.primer

    def consulta(self, nombre, **valores):
        self.pedidas.append((nombre, valores))
        if nombre == "ventas_por_producto":
            filas = self.leido["mas_vendido" if valores["orden"] == "mas" else "menos_vendido"]
        elif nombre == "categorias":
            filas = [{"categoria_id": i} for i in sorted({c["categoria_id"] for c in self.leido["categorias"]})]
        elif nombre == "asuntos_para_revisar":
            filas = {"asuntos": self.leido["asuntos"]}
        elif nombre == "resumen":
            filas = {"dias_con_datos": self.dias_con_datos}
        else:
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

    def archivos(self) -> list[str]:
        """Los nombres de los PDF enviados, en orden."""
        nombres = []
        for s in self.telegram.llamadas:
            if s.url.path.endswith("sendDocument"):
                nombres += re.findall(r'filename="([^"]+)"', s.read().decode("latin-1"))
        return nombres

    def marcas(self) -> list[str]:
        carpeta = self.tmp_path / "enviados"
        return sorted(m.name for m in carpeta.iterdir()) if carpeta.exists() else []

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


@pytest.mark.parametrize(
    ("ahora", "archivos", "marcas"),
    [
        # Lunes 16 de noviembre: diario del domingo 15 y la semana del 9 al 15.
        (datetime(2026, 11, 16, 6, 47, tzinfo=dp.GT), ["reporte-2026-11-15.pdf", "semana-2026-11-09.pdf"],
         ["enviado-diario-2026-11-15-julio.txt", "enviado-semanal-2026-11-09-julio.txt"]),
        # Martes 1 de diciembre: diario del 30 y noviembre.
        (datetime(2026, 12, 1, 6, 47, tzinfo=dp.GT), ["reporte-2026-11-30.pdf", "mes-2026-11.pdf"],
         ["enviado-diario-2026-11-30-julio.txt", "enviado-mensual-2026-11-julio.txt"]),
        # Lunes 1 de marzo de 2027: los tres.
        (datetime(2027, 3, 1, 6, 47, tzinfo=dp.GT),
         ["reporte-2027-02-28.pdf", "semana-2027-02-22.pdf", "mes-2027-02.pdf"],
         ["enviado-diario-2027-02-28-julio.txt", "enviado-mensual-2027-02-julio.txt",
          "enviado-semanal-2027-02-22-julio.txt"]),
        # Otro día: solo el diario.
        (JUEVES, ["reporte-2026-11-18.pdf"], ["enviado-diario-2026-11-18-julio.txt"]),
    ],
)
def test_ca7_auto_envia_lo_que_toca_cada_uno_con_su_marca(tmp_path, ahora, archivos, marcas):
    corrida = Corrida(tmp_path)
    afirmar(corrida(ahora=ahora) == 0, "termina bien")
    afirmar_igual(corrida.archivos(), archivos, "los PDF que tocan, el diario primero")
    afirmar_igual(corrida.marcas(), marcas, "una marca por reporte")


def test_ca7_cada_tipo_tiene_su_propia_marca(tmp_path):
    """Si el semanal no quedó marcado, la siguiente ejecución envía solo el semanal."""
    corrida = Corrida(tmp_path)
    lunes = datetime(2026, 11, 16, 6, 47, tzinfo=dp.GT)
    afirmar(corrida(ahora=lunes) == 0 and len(corrida.archivos()) == 2, "primera: los dos")
    afirmar(corrida(ahora=lunes) == 0 and len(corrida.archivos()) == 2, "segunda: nada")
    (tmp_path / "enviados" / "enviado-semanal-2026-11-09-julio.txt").unlink()
    afirmar(corrida(ahora=lunes) == 0, "tercera termina bien")
    afirmar_igual(corrida.archivos()[2:], ["semana-2026-11-09.pdf"], "tercera: solo el semanal")


def test_r5_si_falla_un_tipo_los_otros_salen_y_julio_se_entera(tmp_path, monkeypatch):
    original = generar.pdf.dibujar

    def dibujar(contenido):
        if contenido.tipo == "semanal":
            raise RuntimeError("falla de prueba")
        return original(contenido)

    monkeypatch.setattr(generar.pdf, "dibujar", dibujar)
    corrida = Corrida(tmp_path)
    afirmar(corrida(ahora=datetime(2026, 11, 16, 6, 47, tzinfo=dp.GT)) == 1, "termina con error")
    afirmar_igual(corrida.metodos(), ["sendMessage", "sendDocument"],
                  "Julio recibe el aviso (al armar los PDF) y después sale el diario")
    aviso = parse_qs(corrida.telegram.llamadas[0].read().decode())["text"][0]
    afirmar(aviso.startswith("No se pudo completar el reporte semanal del 2026-11-09."), "el aviso dice cuál")
    afirmar_igual(corrida.marcas(), ["enviado-diario-2026-11-15-julio.txt"], "solo el diario queda marcado")


@pytest.mark.parametrize(("tipo", "archivo"), [("semanal", "semana-2026-11-09.pdf"), ("mensual", "mes-2026-10.pdf"),
                                               ("diario,mensual", "reporte-2026-11-18.pdf")])
def test_tipo_pedido_a_mano(tmp_path, tipo, archivo):
    corrida = Corrida(tmp_path)
    afirmar(corrida("--tipo", tipo) == 0, "termina bien")
    afirmar_igual(corrida.archivos()[0], archivo, "el último período completo hasta ayer")


def test_tipo_no_valido_no_lee_ni_envia(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida("--tipo", "anual") == 2, "termina con código 2")
    afirmar(corrida.telegram.llamadas == [] and corrida.datos.pedidas == [], "no lee ni envía nada")


def test_lee_las_consultas_con_sus_parametros(tmp_path):
    corrida = Corrida(tmp_path)
    corrida("--fecha", "2026-11-18")
    pedidas = corrida.datos.pedidas
    nombres = sorted({n for n, _ in pedidas})
    afirmar_igual(nombres, sorted([*DatosFalsos.CONSULTAS, "ventas_por_producto", "categorias", "asuntos_para_revisar"]),
                  "las consultas")
    por_nombre = {n: v for n, v in pedidas}
    afirmar_igual(por_nombre["resumen_comparado"]["desde_ant"], date(2026, 11, 11), "contra el miércoles pasado")
    afirmar_igual((por_nombre["resumen_por_dia"]["desde"], por_nombre["resumen_por_dia"]["hasta"]),
                  (date(2026, 11, 12), date(2026, 11, 18)), "los últimos 7 días")
    ventas = {v["orden"]: v["limite"] for n, v in pedidas if n == "ventas_por_producto"}
    afirmar_igual(ventas, {"mas": 10, "menos": 5}, "10 más vendidos y 5 menos vendidos")
    afirmar_igual(por_nombre["ventas_por_categoria"]["categoria_ids"], [1, 2], "todas las categorías")
    afirmar_igual((por_nombre["existencias"]["orden"], por_nombre["existencias"]["limite"]), ("menos", 10),
                  "lo que se está acabando")
    afirmar_igual(por_nombre["registros_tardios"]["antes_de"], date(2026, 11, 18), "ventana de registros tardíos")
    # A4b-16: los asuntos se cuentan en la base, con el mismo rango y la misma ventana de las dos listas.
    afirmar_igual(por_nombre["asuntos_para_revisar"], {**por_nombre["para_revisar"], **por_nombre["registros_tardios"]},
                  "los parámetros de los asuntos")


def test_el_semanal_lee_su_semana(tmp_path):
    corrida = Corrida(tmp_path)
    corrida("--tipo", "semanal", "--fecha", "2026-11-22")
    por_nombre = {n: v for n, v in corrida.datos.pedidas}
    afirmar_igual({k: v.isoformat() for k, v in por_nombre["resumen_comparado"].items()},
                  {"desde": "2026-11-16", "hasta": "2026-11-22", "desde_ant": "2026-11-09", "hasta_ant": "2026-11-15"},
                  "la semana contra la anterior")
    afirmar_igual((por_nombre["registros_tardios"]["antes_de"], por_nombre["registros_tardios"]["hasta_registro"].date()),
                  (date(2026, 11, 16), date(2026, 11, 23)), "la ventana de tardíos cubre la semana")


# ------------------------------------------------------------------ destino, idempotencia y --solo-pdf


def test_destino_julio_solo_a_julio(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida() == 0, "termina bien")
    afirmar_igual(corrida.chats(), [ADMIN], "solo el chat de Julio")


@pytest.mark.parametrize("chats", [",".join(DUENOS), "", None, f"{ADMIN}0, {DUENOS[0]}"])
def test_a4b_01_destino_julio_se_niega_si_el_administrador_no_esta_en_la_lista(tmp_path, chats):
    """`TELEGRAM_CHAT_IDS` es la única lista que recibe datos: el PDF no sale al administrador por serlo."""
    corrida = Corrida(tmp_path)
    entorno = {k: v for k, v in ENTORNO.items() if k != "TELEGRAM_CHAT_IDS"} | ({} if chats is None else {"TELEGRAM_CHAT_IDS": chats})
    afirmar(corrida(entorno=entorno) == 1, "termina con error")
    afirmar_igual(corrida.metodos(), ["sendMessage"], "ningún PDF: solo el texto fijo")
    afirmar_igual(corrida.chats("sendMessage"), [ADMIN], "al chat de administrador")
    texto = parse_qs(corrida.telegram.llamadas[0].read().decode())["text"][0]
    afirmar_igual(texto, "El reporte no se envió: el chat de administrador (TELEGRAM_CHAT_ID_ADMIN) no está en "
                         "TELEGRAM_CHAT_IDS, la lista de chats que reciben datos del negocio. Agréguelo a esa lista "
                         "y vuelva a intentarlo.", "texto fijo, sin datos")
    afirmar(corrida.datos.pedidas == [] and corrida.marcas() == [], "no lee la base ni deja marca")
    afirmar(texto in corrida.registro() and "Se avisó a Julio." in corrida.registro(), "el registro lo dice")
    afirmar(all(c not in corrida.registro() for c in [ADMIN, *DUENOS]), "sin chats en el registro")


def test_a4b_01_destino_julio_negado_no_depende_de_que_el_aviso_salga(tmp_path):
    corrida = Corrida(tmp_path, telegram=Simulado((403, {"ok": False})))
    afirmar(corrida(entorno={**ENTORNO, "TELEGRAM_CHAT_IDS": ",".join(DUENOS)}) == 1, "termina con error")
    afirmar("También falló el aviso a Julio" in corrida.registro() and TOKEN not in corrida.registro(), "sin traza")
    afirmar(corrida.datos.pedidas == [], "no lee la base")


def test_a4b_01_destino_duenos_y_solo_pdf_no_miran_al_administrador(tmp_path):
    """La comprobación es del destino `julio`: los dueños reciben lo suyo y `--solo-pdf` no envía nada."""
    entorno = {**ENTORNO, "TELEGRAM_CHAT_IDS": ",".join(DUENOS)}
    corrida = Corrida(tmp_path)
    afirmar(corrida("--destino", "duenos", entorno=entorno) == 0, "a los dueños")
    afirmar_igual(corrida.chats(), DUENOS, "solo los de la lista")
    otra = Corrida(tmp_path / "otra")
    afirmar(otra("--solo-pdf", str(tmp_path / "pdf"), entorno=entorno) == 0 and otra.metodos() == [], "solo el archivo")


def test_destino_duenos_a_cada_chat(tmp_path):
    corrida = Corrida(tmp_path)
    afirmar(corrida("--destino", "duenos") == 0, "termina bien")
    afirmar_igual(corrida.chats(), [ADMIN, *DUENOS], "cada chat de TELEGRAM_CHAT_IDS")
    documento = corrida.telegram.llamadas[0].read()
    afirmar(b'filename="reporte-2026-11-18.pdf"' in documento, "nombre del archivo")


def _partes(solicitud) -> dict[str, bytes]:
    """Los campos del multipart de un `sendDocument`: `caption`, `document`…"""
    cuerpo = solicitud.read()
    limite = solicitud.headers["content-type"].split("boundary=")[1].encode()
    partes = {}
    for parte in cuerpo.split(b"--" + limite)[1:-1]:
        cabecera, _, valor = parte.partition(b"\r\n\r\n")
        nombre = re.search(rb'name="([^"]+)"', cabecera).group(1).decode()
        partes[nombre] = valor[:-2]  # sin el \r\n final
    return partes


def test_con_retraso_lo_dice_el_mensaje_y_no_el_pdf(tmp_path):
    """2/12/2026: un reporte que sale tarde lo dice en el mensaje de Telegram; el PDF es el mismo."""
    a_tiempo, tarde = Corrida(tmp_path / "a"), Corrida(tmp_path / "b")
    afirmar(a_tiempo("--fecha", "2026-11-30") == 0 and tarde("--fecha", "2026-11-30", "--con-retraso") == 0,
            "las dos terminan bien")
    normal, atrasado = _partes(a_tiempo.telegram.llamadas[0]), _partes(tarde.telegram.llamadas[0])
    leyenda = normal["caption"].decode()
    afirmar_igual(atrasado["caption"].decode(),
                  f"Reporte del lunes 30 de noviembre · enviado con retraso\n{leyenda}",
                  "la nota en la primera línea y debajo la leyenda de siempre")
    afirmar_igual(texto_pdf(atrasado["document"]), texto_pdf(normal["document"]), "el PDF dice exactamente lo mismo")
    afirmar("retraso" not in texto_pdf(atrasado["document"]), "ni una palabra del retraso en el PDF")


def test_con_retraso_en_el_semanal_y_el_mensual(tmp_path):
    """El 30/11/2026 es lunes y fin de mes: con `--tipo auto` del domingo 29 sale el semanal; del 30, el mensual."""
    corrida = Corrida(tmp_path)
    afirmar(corrida("--fecha", "2026-11-29", "--con-retraso") == 0, "domingo: diario y semanal")
    afirmar(corrida("--fecha", "2026-11-30", "--con-retraso") == 0, "fin de mes: diario y mensual")
    primeras = [_partes(s)["caption"].decode().split("\n")[0] for s in corrida.telegram.llamadas]
    afirmar_igual(primeras, [
        "Reporte del domingo 29 de noviembre · enviado con retraso",
        "Reporte de la semana del lunes 23 al domingo 29 de noviembre de 2026 · enviado con retraso",
        "Reporte del lunes 30 de noviembre · enviado con retraso",
        "Reporte de noviembre de 2026 · enviado con retraso",
    ], "cada mensaje dice qué reporte es")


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
    afirmar(paginas(ruta.read_bytes()) == 4 and corrida.telegram.llamadas == [], "PDF guardado, nada enviado")
    afirmar(not (tmp_path / "enviados").exists(), "sin marca de enviado")
    carpeta = tmp_path / "pdf"
    afirmar(corrida("--solo-pdf", str(carpeta), entorno={}, ahora=datetime(2027, 3, 1, 6, 47, tzinfo=dp.GT)) == 0,
            "lunes 1 a una carpeta")
    afirmar_igual(sorted(a.name for a in carpeta.iterdir()),
                  ["mes-2027-02.pdf", "reporte-2027-02-28.pdf", "semana-2027-02-22.pdf"], "los tres PDF")
    afirmar(corrida("--solo-pdf", str(ruta), entorno={}, ahora=datetime(2027, 3, 1, 6, 47, tzinfo=dp.GT)) == 2,
            "con varios tipos, un solo archivo .pdf no sirve")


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
    nombres = ["Gallo", "Michelada", "Ana López", "Carlos Pérez", "mesero1", "Cerveza artesanal", "Persona de",
               "Cubetazos", "Cervezas", "Agua pura", "Categoría de prueba"]
    afirmar(all(n not in texto for n in nombres), "sin nombres de productos ni de personas")
    afirmar("Ganancia" not in texto and "Para revisar" not in texto, "sin texto del PDF")


@pytest.mark.parametrize("caso", ["bien", "falla la base", "falla Telegram", "extremo", "lunes 1: los tres"])
def test_ca12_el_registro_no_trae_secretos_ni_datos_del_negocio(tmp_path, caplog, caso):
    caplog.set_level(logging.DEBUG)
    ahora = JUEVES
    if caso == "falla la base":
        corrida = Corrida(tmp_path, error=RuntimeError(f"{URL} {TOKEN}"))
    elif caso == "falla Telegram":
        corrida = Corrida(tmp_path, telegram=Simulado(*((500, {"description": TOKEN}) for _ in range(9))))
    else:
        corrida = Corrida(tmp_path, leido=dp.extremo() if caso == "extremo" else None)
        if caso.startswith("lunes 1"):
            ahora = datetime(2027, 3, 1, 6, 47, tzinfo=dp.GT)
    corrida("--destino", "duenos", ahora=ahora)
    afirmar(corrida.registro().strip() != "", "hay registro")
    afirmar_registro_limpio(corrida.registro() + caplog.text)


# ------------------------------------------------------------------ A4a: el registro de las bibliotecas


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


def test_el_diario_deja_las_bibliotecas_en_warning_al_arrancar(tmp_path, registros_en_debug):
    corrida = Corrida(tmp_path)
    corrida("--tipo", "no-existe")  # termina antes de la base y de Telegram: lo hizo al arrancar
    for nombre in ("", *generar.BIBLIOTECAS, "otra_biblioteca_de_prueba"):
        afirmar_igual(logging.getLogger(nombre).level, logging.WARNING, f"{nombre or 'la raíz'}, en WARNING")
    afirmar({"psycopg", "httpx"} <= set(generar.BIBLIOTECAS), "psycopg y httpx están en la lista")


def test_una_conexion_fallida_del_diario_no_deja_el_servidor_en_ningun_registro(tmp_path, registros_en_debug, capfd):
    """Con el controlador de verdad: no hay ningún Postgres en esa carpeta, y la carpeta lleva un nombre."""
    servidor = tmp_path / "PERSONA_DE_PRUEBA"
    corrida = Corrida(tmp_path)
    corrida.abrir = modulo_datos.abrir
    url = f"host={servidor} port=55704 dbname=postgres user=reportes_lector"
    afirmar(corrida(entorno={**ENTORNO, "REPORTES_DATABASE_URL": url}) == generar.FALLO, "termina con error")
    consola = capfd.readouterr()
    todo = registros_en_debug.getvalue() + corrida.registro() + consola.out + consola.err
    for dato in ("PERSONA_DE_PRUEBA", str(tmp_path), "55704", "reportes_lector", TOKEN, "api.telegram.org"):
        afirmar(dato not in todo, "ni el servidor, ni el puerto, ni el usuario, ni el token")
    afirmar_igual(registros_en_debug.getvalue(), "", "las bibliotecas no anotaron nada")
