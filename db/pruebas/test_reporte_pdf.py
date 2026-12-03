"""002-T11 · El PDF diario de punta a punta, con el Postgres de prueba y Telegram simulado.

* CA-1: casos de 001 §6 → vendió Q575, costo Q309, pérdida Q120, ganancia Q146.
* CA-2 a CA-5 y CA-11: 4 páginas A4 dentro de los márgenes, sin palabras
  prohibidas, frases fijas, la cuenta cuadra tal como se ve y menos de 400 KB,
  en el día de referencia, un día extremo (30 cosas para revisar), uno sin
  ventas, la semana y el mes.
* CA-8: cada chat recibe el documento (Telegram simulado).
* CA-10: base caída, versión equivocada y rol equivocado.
* CA-12: el registro no trae secretos ni datos del negocio (también R7).
* CA-14: una venta de D−1 registrada el día D a las 11:00 a. m.

Todo son datos de prueba. Lo que una prueba agrega se deshace al terminar.
Las comparaciones de texto no imprimen el contenido si fallan (spec R7).

Las 5 muestras de `reporte/muestras/` (y la vista de su página 1 en
`reporte/muestras/vista/`, con `pdftoppm` de poppler) salen de aquí:

    GUARDAR_MUESTRAS=1 .venv/bin/python -m pytest db/pruebas/test_reporte_pdf.py -q -k muestras
"""

from __future__ import annotations

import io
import os
import re
import shutil
import subprocess
from datetime import date, datetime, timedelta, timezone
from urllib.parse import parse_qs

import pytest

import reportes_ayudas as ay
from reporte import datos as modulo_datos
from reporte import generar
from reporte.datos import Datos
from reporte.pruebas import datos_prueba as dp
from reporte.periodos import periodo
from reporte.pruebas.ayudas_texto import (
    afirmar, afirmar_contiene, afirmar_cuatro_paginas_dentro_de_margenes, afirmar_igual, afirmar_no_contiene,
    afirmar_sin_comillas_angulares, afirmar_sin_prohibidas, cuenta_del_pdf, texto_pagina, texto_pdf,
)
from reporte.pruebas.telegram_simulado import Simulado
from reportes_base import DIA_D, LECTOR, RAIZ

D = date.fromisoformat(DIA_D)  # miércoles 18 de noviembre de 2026
UN_DIA = timedelta(days=1)
X = date(2026, 11, 20)  # viernes: el día extremo
GT = timezone(timedelta(hours=-6))
ANA, MESERO1, CARLOS = 1, 2, 3  # usuarios de casos_referencia.sql
GALLO = 1
MUESTRAS = RAIZ / "reporte" / "muestras"
LIMITE_BYTES = 400 * 1024  # CA-11
LIMITE_VISTA = 300 * 1024  # cada PNG de reporte/muestras/vista/

TOKEN = "123456:token-de-prueba-que-no-debe-salir"
ADMIN, DUENOS = "111111111", ["222222222", "333333333"]

CIFRAS_CA1 = {"cuenta": "Q575 − Q309 − Q120 = Q146", "tarjeta de vendió": "VENDIÓ Q575",
              "tarjeta de ganancia": "GANANCIA Q146", "tarjeta de pérdida": "PÉRDIDAS Q120"}
FRASES_FIJAS = {"gastos no incluidos": "No incluye sueldos, alquiler, luz ni otros gastos del negocio.",
                "línea del corte": "Datos registrados en el sistema hasta las"}


def _h(dia: date, h: int, m: int = 0) -> datetime:
    return datetime(dia.year, dia.month, dia.day, h, m, tzinfo=GT)


def _pdf(con, dia: date, *, tipo: str = "diario", muestra: bool = False) -> bytes:
    """El PDF leído con esta conexión (ve lo que la prueba agregó en su transacción)."""
    p = periodo(tipo, dia)
    _contenido, documento = generar.armar_pdf(generar.leer(Datos(con, {}), p), p, muestra=muestra)
    return documento


# ------------------------------------------------------------------ el día extremo


def armar_dia_extremo(con) -> date:
    """Viernes 20: nombres de 40 caracteres, 30 cosas para revisar y ganancia negativa."""
    cat = ay.categoria(con, "zz Extremo")
    productos = [ay.producto(con, dp.nombre_40(i), cat, precio="25.00") for i in range(6)]
    for p in productos:
        ay.compra(con, p, X - 2 * UN_DIA, 50, "40.00", por=CARLOS)

    # Ventas por debajo del costo (una con centavos) y pérdidas: la ganancia queda negativa.
    for i, p in enumerate(productos):
        ay.salida(con, p, X, "venta", 3 + i, precio="25.50" if i == 0 else "25.00", costo="40.00", por=MESERO1,
                  ocurrido_en=_h(X, 20, i))
    for p in productos[:3]:
        ay.salida(con, p, X, "merma", 2, costo="40.00", motivo="merma por rotura", por=ANA,
                  ocurrido_en=_h(X, 21))

    # 1–2 y 13–30. Veinte ventas borradas y 3. una editada.
    for minuto in (10, 20, *range(21, 39)):
        antes = {"tipo": "venta", "fecha": X.isoformat(), "cantidad": 2, "precio_venta_unitario": "25.00",
                 "costo_unitario_snapshot": "40.00", "producto_nombre": dp.nombre_40(0),
                 "registrado_por_username": "mesero1"}
        ay.correccion(con, "MovimientoSalida", 9000 + minuto, "eliminacion", antes, None,
                      "se registró dos veces", f"{X} 22:{minuto}:00-06", ANA)
    antes = {"tipo": "venta", "fecha": X.isoformat(), "cantidad": 10, "precio_venta_unitario": "25.00",
             "costo_unitario_snapshot": "40.00", "producto_nombre": dp.nombre_40(1),
             "registrado_por_username": "mesero1"}
    ay.correccion(con, "MovimientoSalida", 9100, "edicion", antes, dict(antes, cantidad=6), "me equivoqué",
                  f"{X} 22:30:00-06", ANA)
    # 4–5. Registros atrasados: una venta del jueves y una pérdida del miércoles, anotadas el viernes.
    ay.salida(con, productos[0], X - UN_DIA, "venta", 4, precio="25.00", costo="40.00", por=ANA,
              ocurrido_en=_h(X - UN_DIA, 23), creado_en=_h(X, 11))
    ay.salida(con, productos[1], X - 2 * UN_DIA, "merma", 1, costo="40.00", motivo="vencida", por=CARLOS,
              ocurrido_en=_h(X - 2 * UN_DIA, 22), creado_en=_h(X, 9, 10))

    def conteo(producto, contado, teorico, **kw):
        c = ay.conteo(con, producto, X, contado, por=CARLOS, ocurrido_en=_h(X, 23))
        return ay.discrepancia(con, c, producto, contado, teorico, **kw)

    # 6. Descartado, 7. reducido, 8. faltante y 9. sobrante sin revisar, 10. revisar de nuevo.
    conteo(productos[1], 40, 43, estado="descartada", nota="se contó mal", resuelta_en=_h(X, 23, 10),
           resuelta_por=ANA)
    conteo(productos[2], 38, 44, estado="resuelta", confirmada=2, resuelta_en=_h(X, 23, 20), resuelta_por=ANA)
    conteo(productos[3], 41, 44)
    conteo(productos[4], 45, 43)
    conteo(productos[5], 40, 42, requiere_revision=True, recalculada=0)
    # 11. Dos ventas con el reloj mal puesto: una sola frase.
    for p in productos[:2]:
        ay.salida(con, p, X, "venta", 1, precio="25.00", costo="40.00", por=MESERO1, reloj=True,
                  ocurrido_en=_h(X, 3), creado_en=_h(X, 23, 50))
    # 12. El faltante sin revisar del miércoles 18 (caso 5 de referencia) sigue abierto.
    return X


# ------------------------------------------------------------------ la semana y el mes de prueba

MES = periodo("mensual", date(2026, 11, 30))
SEMANA = periodo("semanal", date(2026, 11, 22))


def armar_mes(con) -> None:
    """Noviembre de 2026 con ventas casi todos los días, en tres categorías (datos inventados).

    Se suma a los casos de referencia (que ya tienen el miércoles 18). Los
    domingos 1 y 8 y el lunes 9 quedan sin ventas, para el gráfico y los días sin ventas.
    """
    cervezas = ay.categoria(con, "Cervezas de prueba")
    gaseosas = ay.categoria(con, "Gaseosas de prueba")
    comida = ay.categoria(con, "Comida de prueba")
    productos = [
        (ay.producto(con, "Cerveza nacional de prueba", cervezas, precio="20.00"), "20.00", "11.00", 14),
        (ay.producto(con, "Cerveza importada de prueba", cervezas, precio="30.00"), "30.00", "18.00", 6),
        (ay.producto(con, "Gaseosa de prueba", gaseosas, precio="10.00"), "10.00", "5.00", 9),
        (ay.producto(con, "Agua de prueba", gaseosas, precio="8.00"), "8.00", "3.00", 4),
        (ay.producto(con, "Boquita de prueba", comida, precio="25.00"), "25.00", "12.00", 3),
    ]
    for producto_id, _precio, costo, _n in productos:
        ay.compra(con, producto_id, date(2026, 10, 31), 1000, costo, por=CARLOS)
    for dia in range(1, 31):
        fecha = date(2026, 11, dia)
        if dia in (1, 8, 9):
            continue
        for i, (producto_id, precio, costo, base) in enumerate(productos):
            cantidad = base + (dia * (i + 3)) % 7 + (6 if fecha.weekday() in (4, 5) else 0)
            ay.salida(con, producto_id, fecha, "venta", cantidad, precio=precio, costo=costo, por=MESERO1,
                      ocurrido_en=_h(fecha, 20, i))
        if dia % 6 == 0:
            ay.salida(con, productos[0][0], fecha, "merma", 2, costo=productos[0][2], motivo="se quebraron",
                      por=ANA, ocurrido_en=_h(fecha, 22))


# ------------------------------------------------------------------ CA-1 a CA-5


def test_ca1_casos_de_referencia(dueno):
    documento = _pdf(dueno, D)
    afirmar_contiene(texto_pdf(documento), CIFRAS_CA1)
    afirmar_igual(cuenta_del_pdf(documento), {"vendio": 575, "costo": 309, "perdida": 120, "ganancia": 146},
                  "la cuenta de los casos de referencia")


def test_el_dia_extremo_tiene_lo_que_se_pidio(dueno):
    dia = armar_dia_extremo(dueno)
    leido = generar.leer_diario(Datos(dueno, {}), dia)
    contenido, _ = generar.armar_pdf(leido, dia)
    afirmar_igual(len(contenido.revisar), 30, "30 cosas para revisar")
    afirmar(contenido.ganancia_negativa, "ganancia negativa")
    afirmar(all(len(f["producto"]) == 40 for f in leido["mas_vendido"]), "nombres de 40 caracteres")


def test_la_semana_y_el_mes_salen_de_las_consultas(dueno):
    armar_mes(dueno)
    for p in (SEMANA, MES):
        leido = generar.leer(Datos(dueno, {}), p)
        contenido, documento = generar.armar_pdf(leido, p)
        afirmar_igual(len(leido["por_dia"]), (p.hasta - p.desde).days + 1, f"{p.tipo}: un punto por día")
        afirmar(len(contenido.categorias) >= 3, f"{p.tipo}: la dona con sus categorías")
        afirmar(contenido.destacados and contenido.destacados[0].startswith("Mejor día:"), f"{p.tipo}: mejor día")
        afirmar_contiene(texto_pagina(documento, 1), {"título": contenido.titulo})
    mes = generar.leer(Datos(dueno, {}), MES)
    afirmar("3 días sin ventas registradas" in " ".join(generar.armar_pdf(mes, MES)[0].destacados),
            "los días 1, 8 y 9 sin ventas")


@pytest.fixture(params=["referencia", "extremo", "sin ventas", "semanal", "mensual"])
def escenario(request, dueno):
    if request.param == "extremo":
        return request.param, _pdf(dueno, armar_dia_extremo(dueno))
    if request.param in ("semanal", "mensual"):
        armar_mes(dueno)
        p = SEMANA if request.param == "semanal" else MES
        return request.param, _pdf(dueno, p.hasta, tipo=p.tipo)
    dia = D if request.param == "referencia" else D + UN_DIA
    return request.param, _pdf(dueno, dia)


def test_ca2_ca11_cuatro_paginas_dentro_de_los_margenes_y_menos_de_400_kb(escenario):
    nombre, documento = escenario
    afirmar_cuatro_paginas_dentro_de_margenes(documento, nombre)
    afirmar(len(documento) < LIMITE_BYTES, f"{nombre}: menos de 400 KB")


def test_ca3_sin_palabras_prohibidas_ni_comillas_angulares(escenario):
    nombre, documento = escenario
    afirmar_sin_prohibidas(texto_pdf(documento), nombre)
    afirmar_sin_comillas_angulares(texto_pdf(documento), nombre)


def test_ca4_frases_fijas(escenario):
    _nombre, documento = escenario
    afirmar_contiene(texto_pdf(documento), FRASES_FIJAS)


def test_ca5_la_cuenta_cuadra_tal_como_se_ve(escenario):
    nombre, documento = escenario
    c = cuenta_del_pdf(documento)
    afirmar(c["vendio"] - c["costo"] - c["perdida"] == c["ganancia"], f"{nombre}: la cuenta cuadra")


def test_dia_sin_ventas_lo_dice(dueno):
    afirmar_contiene(texto_pdf(_pdf(dueno, D + UN_DIA)), {
        "aviso": "No hay ventas registradas para el jueves 19. Si el bar abrió, puede que las ventas no hayan "
                 "llegado al sistema."})


# ------------------------------------------------------------------ CA-14


def test_ca14_venta_de_ayer_registrada_hoy_a_las_11(dueno):
    antes = cuenta_del_pdf(_pdf(dueno, D))
    ay.salida(dueno, GALLO, D - UN_DIA, "venta", 3, precio="20.00", costo="12.00", por=ANA,
              ocurrido_en=_h(D - UN_DIA, 23, 30), creado_en=_h(D, 11))
    frase = ("El miércoles 18 a las 11:00 a. m., Ana López registró una venta del martes 17 (Q60). "
             "Llegó después del reporte de ese día, así que no aparece en él.")
    afirmar_contiene(texto_pdf(_pdf(dueno, D)), {"registro atrasado con persona, monto y hora": frase})
    for otro in (D - UN_DIA, D + UN_DIA):
        afirmar_no_contiene(texto_pdf(_pdf(dueno, otro)), {f"registro atrasado en el reporte del {otro}":
                                                           "registró una venta del martes 17"})
    afirmar_igual(cuenta_del_pdf(_pdf(dueno, D)), antes, "las cifras del día D no cambian")


# ------------------------------------------------------------------ de punta a punta: CA-8, CA-10, CA-12


def _entorno(url: str, rol: str = LECTOR) -> dict:
    return {"REPORTES_DATABASE_URL": url, "REPORTES_ROL": rol, "TELEGRAM_BOT_TOKEN": TOKEN,
            "TELEGRAM_CHAT_ID_ADMIN": ADMIN, "TELEGRAM_CHAT_IDS": ",".join([ADMIN, *DUENOS])}


def _correr(tmp_path, entorno: dict) -> tuple[int, Simulado, str]:
    telegram, salida = Simulado(), io.StringIO()
    codigo = generar.main(["--fecha", DIA_D, "--destino", "duenos", "--enviados", str(tmp_path)],
                          entorno=entorno, cliente_http=telegram.cliente(), esperar=lambda _s: None,
                          salida=salida)
    return codigo, telegram, salida.getvalue()


def _registro_limpio(registro: str, url: str) -> None:
    __tracebackhide__ = True
    clave = re.search(r"password=(\S+)", url) or re.search(r"://[^:]+:([^@]+)@", url)
    secretos = [TOKEN, url, ADMIN, *DUENOS, "api.telegram.org"] + ([clave.group(1)] if clave else [])
    afirmar(all(s not in registro for s in secretos), "registro sin token, URL, clave ni chats")
    afirmar(re.search(r"Q\s*\d", registro) is None, "registro sin cifras en quetzales")
    afirmar(all(n not in registro for n in ("Gallo", "Michelada", "Ana", "Carlos", "mesero1")),
            "registro sin nombres de productos ni de personas")


def test_ca8_ca1_de_punta_a_punta_con_el_lector(entorno, tmp_path):
    codigo, telegram, registro = _correr(tmp_path, _entorno(entorno.lector))
    afirmar(codigo == 0, "termina bien")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendDocument"] * 3,
                  "un documento por chat")
    cuerpos = [s.read() for s in telegram.llamadas]
    for chat, cuerpo in zip([ADMIN, *DUENOS], cuerpos):
        afirmar(chat.encode() in cuerpo, "cada chat recibe el suyo")
    documento = re.search(rb"%PDF.*%%EOF", cuerpos[0], re.S).group(0)
    afirmar_contiene(texto_pdf(documento), CIFRAS_CA1)
    afirmar(len(documento) < LIMITE_BYTES, "menos de 400 KB")
    _registro_limpio(registro, entorno.lector)


@pytest.mark.parametrize("falla", ["base caída", "versión equivocada", "rol equivocado"])
def test_ca10_nadie_recibe_el_pdf_julio_recibe_el_aviso(entorno, tmp_path, monkeypatch, falla):
    url = entorno.lector
    if falla == "base caída":
        url = "postgresql://reportes_lector:clave-que-no-debe-salir@127.0.0.1:1/nada?connect_timeout=1"
    elif falla == "versión equivocada":
        monkeypatch.setattr(modulo_datos, "VERSION_MAYOR", 2)
    else:
        url = entorno.dueno  # se conecta, pero no es el rol lector
    codigo, telegram, registro = _correr(tmp_path, _entorno(url))
    afirmar(codigo == 1, "termina con error")
    afirmar_igual([s.url.path.rsplit("/", 1)[1] for s in telegram.llamadas], ["sendMessage"],
                  "ningún documento, solo el aviso")
    formulario = parse_qs(telegram.llamadas[0].read().decode())
    afirmar_igual(formulario["chat_id"], [ADMIN], "el aviso va solo a Julio")
    aviso = formulario["text"][0]
    afirmar(aviso.startswith(f"No se pudo completar el reporte diario del {DIA_D}."), "el aviso dice qué reporte")
    _registro_limpio(registro, url)
    _registro_limpio(aviso, url)  # el texto del aviso tampoco trae secretos ni datos del negocio
    afirmar("audit_app_dueno" not in registro + aviso, "sin el rol con que se conectó")


# ------------------------------------------------------------------ muestras para Julio


@pytest.mark.skipif(os.environ.get("GUARDAR_MUESTRAS") != "1", reason="solo con GUARDAR_MUESTRAS=1")
def test_guardar_muestras(dueno):
    """Las 5 muestras de reporte/muestras/, con datos de prueba (nunca de la base real).

    También la página 1 de cada una en PNG, en reporte/muestras/vista/, para
    verlas sin abrir el PDF (necesita `pdftoppm`, de poppler).
    """
    MUESTRAS.mkdir(exist_ok=True)
    salidas = {
        "muestra-1-casos-de-referencia": _pdf(dueno, D, muestra=True),
        "muestra-3-dia-sin-ventas": _pdf(dueno, D + UN_DIA, muestra=True),
    }
    # Cada caso en su propio punto de guardado, que se deshace: así el mes no
    # trae el día extremo ni al revés.
    with dueno.transaction(force_rollback=True):
        salidas["muestra-2-dia-extremo"] = _pdf(dueno, armar_dia_extremo(dueno), muestra=True)
    with dueno.transaction(force_rollback=True):
        armar_mes(dueno)
        salidas["muestra-4-semanal"] = _pdf(dueno, SEMANA.hasta, tipo="semanal", muestra=True)
        salidas["muestra-5-mensual"] = _pdf(dueno, MES.hasta, tipo="mensual", muestra=True)
    vista = MUESTRAS / "vista"
    vista.mkdir(exist_ok=True)
    pdftoppm = shutil.which("pdftoppm")
    for nombre, documento in sorted(salidas.items()):
        afirmar_cuatro_paginas_dentro_de_margenes(documento, nombre)
        afirmar(len(documento) < LIMITE_BYTES, f"{nombre}: menos de 400 KB")
        (MUESTRAS / f"{nombre}.pdf").write_bytes(documento)
        if pdftoppm:
            subprocess.run([pdftoppm, "-png", "-r", "80", "-f", "1", "-l", "1", "-singlefile",
                            str(MUESTRAS / f"{nombre}.pdf"), str(vista / nombre)], check=True)
            afirmar((vista / f"{nombre}.png").stat().st_size < LIMITE_VISTA, f"{nombre}.png: menos de 300 KB")
