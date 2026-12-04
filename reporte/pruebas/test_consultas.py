"""Traductor de parámetros, cargador de `db/consultas/` y ventana de registros tardíos.

No necesitan base de datos. Lo que se ejecuta contra Postgres está en
`db/pruebas/test_consultas_*.py`.
"""

import re
import time
from datetime import date, datetime, timedelta, timezone

import pytest

from reporte import consultas
from reporte.consultas import ErrorConsulta, ErrorParametros, cargar, traducir, ventana_registros_tardios

# Los parámetros de cada consulta según db/consultas/CONTRATO.md §3.
PARAMETROS_DEL_CONTRATO = {
    "info": set(),
    "corte": set(),
    "resumen": {"desde", "hasta"},
    "resumen_comparado": {"desde", "hasta", "desde_ant", "hasta_ant"},
    "resumen_por_dia": {"desde", "hasta"},
    "resumen_por_semana": {"desde", "hasta"},
    "ventas_por_producto": {"desde", "hasta", "orden", "limite"},
    "ventas_unidades_base": {"desde", "hasta", "producto_base_ids"},
    "ventas_por_categoria": {"desde", "hasta", "categoria_ids", "limite"},
    "ventas_por_dia": {"desde", "hasta", "producto_base_ids", "categoria_ids"},
    "perdidas": {"desde", "hasta"},
    "confirmadas_despues": {"desde_evento", "hasta_evento"},
    "existencias": {"producto_ids", "categoria_ids", "orden", "limite"},
    "para_revisar": {"desde", "hasta"},
    "buscar_productos": {"texto"},
    "categorias": set(),
    "registros_tardios": {"antes_de", "desde_registro", "hasta_registro"},
    "compras_desde": {"desde"},
    "inventario_bajo": {"inicio", "cursor", "completa", "estado", "vistos"},
    "asuntos_para_revisar": {"desde", "hasta", "antes_de", "desde_registro", "hasta_registro"},
}

# Las funciones del esquema `reportes` (CONTRATO §2).
FUNCIONES = {
    "info", "normalizar", "productos", "ventas", "perdidas",
    "resumen_diario", "existencias", "para_revisar", "corte_datos", "compras",
}

GT = timezone(timedelta(hours=-6))


# ------------------------------------------------------------------ traductor


def test_traduce_un_parametro_con_su_conversion():
    sql, nombres = traducir("SELECT :desde::date")
    assert sql == "SELECT %(desde)s::date"
    assert nombres == {"desde"}


def test_doble_dos_puntos_no_es_parametro():
    sql, nombres = traducir("SELECT x::date, y::bigint[], '1'::numeric(14,2)")
    assert sql == "SELECT x::date, y::bigint[], '1'::numeric(14,2)"
    assert nombres == set()


def test_un_parametro_seguido_de_su_conversion_no_confunde_la_conversion():
    sql, nombres = traducir("f(:producto_ids::bigint[], :limite::integer)")
    assert sql == "f(%(producto_ids)s::bigint[], %(limite)s::integer)"
    assert nombres == {"producto_ids", "limite"}


@pytest.mark.parametrize(
    "texto",
    [
        "a:b",  # lo precede una letra
        "1:b",  # lo precede un dígito
        "_:b",  # lo precede un guion bajo
        "x::b",  # lo precede otro «:»
        "'10:30'",  # una hora dentro de un texto
        ": b",  # no hay nombre pegado al «:»
        ":B",  # el nombre empieza con mayúscula
        ":1",  # el nombre empieza con un dígito
    ],
)
def test_lo_que_no_es_parametro(texto):
    sql, nombres = traducir(texto)
    assert sql == texto
    assert nombres == set()


def test_un_nombre_repetido_va_siempre_al_mismo_marcador():
    sql, nombres = traducir(":desde::date <= x AND x <= :hasta::date OR y = :desde::date")
    assert sql == "%(desde)s::date <= x AND x <= %(hasta)s::date OR y = %(desde)s::date"
    assert nombres == {"desde", "hasta"}


def test_nombres_que_empiezan_igual_son_distintos():
    sql, nombres = traducir(":desde, :desde_ant, :desde_evento")
    assert sql == "%(desde)s, %(desde_ant)s, %(desde_evento)s"
    assert nombres == {"desde", "desde_ant", "desde_evento"}


def test_duplica_los_porcentajes_pero_no_los_de_sus_marcadores():
    sql, nombres = traducir("SELECT '5%' || :texto::text, 10 % 3")
    assert sql == "SELECT '5%%' || %(texto)s::text, 10 %% 3"
    assert nombres == {"texto"}


def test_al_principio_del_texto_y_tras_un_parentesis():
    sql, _ = traducir(":a,(:b),[:c]")
    assert sql == "%(a)s,(%(b)s),[%(c)s]"


def test_el_traductor_usa_la_expresion_del_contrato():
    # CONTRATO §1.1. `\w` en ASCII, como en JavaScript.
    assert consultas.PARAMETRO.pattern == r"(?<![:\w]):([a-z_][a-z0-9_]*)"
    assert consultas.PARAMETRO.flags & re.ASCII


# ------------------------------------------------------------------ parámetros que faltan o sobran


def test_rechaza_parametros_que_faltan():
    with pytest.raises(ErrorParametros, match=r"resumen\.sql: faltan hasta \(espera: desde, hasta\)"):
        cargar("resumen").argumentos({"desde": date(2026, 11, 18)})


def test_rechaza_parametros_que_sobran():
    with pytest.raises(ErrorParametros, match=r"sobran dia"):
        cargar("resumen").argumentos({"desde": date(2026, 11, 18), "hasta": date(2026, 11, 18), "dia": 1})


def test_dice_a_la_vez_lo_que_falta_y_lo_que_sobra():
    with pytest.raises(ErrorParametros, match=r"faltan desde, hasta; sobran dia"):
        cargar("resumen").argumentos({"dia": date(2026, 11, 18)})


def test_una_consulta_sin_parametros_no_acepta_ninguno():
    assert cargar("info").argumentos({}) == {}
    assert cargar("info").argumentos(None) == {}
    with pytest.raises(ErrorParametros, match=r"sobran desde \(espera: ninguno\)"):
        cargar("info").argumentos({"desde": None})


def test_none_cuenta_como_valor_dado():
    valores = {"producto_ids": None, "categoria_ids": None, "orden": None, "limite": None}
    assert cargar("existencias").argumentos(valores) == valores


# ------------------------------------------------------------------ los archivos de db/consultas


def test_hay_una_consulta_por_cada_una_del_contrato():
    assert set(consultas.nombres()) == set(PARAMETROS_DEL_CONTRATO)


@pytest.mark.parametrize("nombre", sorted(PARAMETROS_DEL_CONTRATO))
def test_cada_consulta_tiene_los_parametros_del_contrato(nombre):
    assert cargar(nombre).parametros == PARAMETROS_DEL_CONTRATO[nombre]


@pytest.mark.parametrize("nombre", sorted(PARAMETROS_DEL_CONTRATO))
def test_cada_consulta_cumple_las_reglas_del_contrato(nombre):
    texto = cargar(nombre).texto
    codigo = re.sub(r"--[^\n]*", "", texto)
    comentarios = "\n".join(re.findall(r"--[^\n]*", texto))
    # Una sola sentencia, sin «;» ni «%» (§1.1).
    assert ";" not in texto
    assert "%" not in texto
    # Ningún «:palabra» dentro de los comentarios.
    assert not consultas.PARAMETRO.search(comentarios)
    # Cada parámetro lleva su conversión explícita (§1.1).
    for uso in consultas.PARAMETRO.finditer(codigo):
        assert codigo[uso.end():uso.end() + 2] == "::", f"{nombre}: «{uso.group(0)}» sin conversión"
    # Solo lee funciones de `reportes` (§1.1) y nunca con SELECT * (§5).
    assert re.findall(r"\breportes\.([a-z_]+)\s*\(", codigo)
    assert set(re.findall(r"\breportes\.([a-z_]+)", codigo)) <= FUNCIONES
    assert not re.search(r"\b(public|pg_catalog|information_schema)\s*\.", codigo)
    assert not re.search(r"\b(inventario_|auth_)\w*", codigo)
    assert not re.search(r"(SELECT|,)\s*([a-z_]+\.)?\*", codigo, re.IGNORECASE)


def test_el_cargador_rechaza_un_punto_y_coma(monkeypatch, tmp_path):
    (tmp_path / "dos.sql").write_text("SELECT 1; SELECT 2", encoding="utf-8")
    monkeypatch.setattr(consultas, "CARPETA", tmp_path)
    with pytest.raises(ErrorConsulta, match="sola sentencia"):
        consultas.cargar.__wrapped__("dos")


def test_el_cargador_rechaza_lo_que_no_es_un_select(monkeypatch, tmp_path):
    (tmp_path / "borra.sql").write_text("-- comentario\nDELETE FROM x", encoding="utf-8")
    monkeypatch.setattr(consultas, "CARPETA", tmp_path)
    with pytest.raises(ErrorConsulta, match="SELECT"):
        consultas.cargar.__wrapped__("borra")


@pytest.mark.parametrize("nombre", ["no_existe", "../reportes", "Resumen", ""])
def test_el_cargador_rechaza_nombres_desconocidos_o_raros(nombre):
    with pytest.raises(ErrorConsulta):
        cargar(nombre)


# ------------------------------------------------------------------ ventana de registros_tardios


def test_ventana_del_dia_d():
    ventana = ventana_registros_tardios(date(2026, 11, 18))
    assert ventana["antes_de"] == date(2026, 11, 18)
    assert ventana["desde_registro"] == datetime(2026, 11, 18, 6, 45, tzinfo=GT)
    assert ventana["hasta_registro"] == datetime(2026, 11, 19, 6, 45, tzinfo=GT)
    assert ventana["desde_registro"].utcoffset() == timedelta(hours=-6)
    assert set(ventana) == cargar("registros_tardios").parametros


@pytest.mark.parametrize(
    "dia",
    [date(2026, 12, 31), date(2028, 2, 28), date(2028, 2, 29), date(2027, 2, 28), date(2026, 11, 30)],
)
def test_ventanas_de_dias_seguidos_se_tocan_sin_traslaparse(dia):
    hoy = ventana_registros_tardios(dia)
    manana = ventana_registros_tardios(dia + timedelta(days=1))
    assert hoy["hasta_registro"] == manana["desde_registro"]
    assert hoy["hasta_registro"] - hoy["desde_registro"] == timedelta(hours=24)


def test_la_ventana_no_depende_de_la_zona_del_equipo(monkeypatch):
    esperado = ventana_registros_tardios(date(2026, 11, 18))
    for zona in ("UTC", "Asia/Tokyo", "America/New_York", "Pacific/Kiritimati"):
        monkeypatch.setenv("TZ", zona)
        time.tzset()
        ventana = ventana_registros_tardios(date(2026, 11, 18))
        assert ventana == esperado
        assert ventana["desde_registro"].astimezone(timezone.utc) == datetime(2026, 11, 18, 12, 45, tzinfo=timezone.utc)
    monkeypatch.undo()
    time.tzset()


@pytest.mark.parametrize("valor", [datetime(2026, 11, 18, 7, 0, tzinfo=GT), "2026-11-18", None])
def test_la_ventana_pide_un_dia(valor):
    with pytest.raises(TypeError):
        ventana_registros_tardios(valor)
