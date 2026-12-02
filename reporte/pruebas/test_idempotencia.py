"""002-T12 · `reporte/idempotencia.py`: buscar el artefacto `enviado-…` antes de enviar (R4, CA-9).

La API de GitHub está simulada con `httpx.MockTransport`: nada sale a la red.
"""

from __future__ import annotations

import io
import json
from datetime import date, datetime, timezone
from pathlib import Path

import httpx
import pytest

from reporte import generar, idempotencia
from reporte.fechas import GUATEMALA
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

REPO = "dueno/audit-bot"
TOKEN = "ghs_token-de-prueba-que-no-debe-salir"
# Domingo 29 de noviembre de 2026, 6:47 a. m. en Guatemala: «ayer» es el sábado 28.
AHORA = datetime(2026, 11, 29, 6, 47, tzinfo=GUATEMALA)


class GitHubSimulado:
    """Responde `GET /repos/{repo}/actions/artifacts?name=…` con los artefactos dados."""

    def __init__(self, artefactos=(), estados=()):
        self.artefactos = list(artefactos)
        self.estados = list(estados)  # códigos HTTP a devolver antes de responder bien
        self.pedidos: list[httpx.Request] = []

    def __call__(self, pedido: httpx.Request) -> httpx.Response:
        self.pedidos.append(pedido)
        if self.estados:
            return httpx.Response(self.estados.pop(0), json={"message": "simulado"})
        nombre = pedido.url.params.get("name")
        encontrados = [a for a in self.artefactos if a["name"] == nombre]
        return httpx.Response(200, json={"total_count": len(encontrados), "artifacts": encontrados})

    def cliente(self) -> httpx.Client:
        return httpx.Client(base_url="https://api.github.test", transport=httpx.MockTransport(self))


def _artefacto(nombre: str, vencido: bool = False) -> dict:
    return {"id": 1, "name": nombre, "expired": vencido, "size_in_bytes": 80}


def _correr(tmp_path: Path, github: GitHubSimulado, ahora: datetime = AHORA, **entradas) -> tuple[int, dict, str]:
    salida_gh = tmp_path / "salida.txt"
    entorno = {
        "ENTRADA_FECHA": "", "ENTRADA_TIPO": "auto", "ENTRADA_DESTINO": "duenos", "ENTRADA_FORZAR": "false",
        "GITHUB_REPOSITORY": REPO, "GITHUB_TOKEN": TOKEN, "GITHUB_OUTPUT": str(salida_gh),
        **{f"ENTRADA_{k.upper()}": v for k, v in entradas.items()},
    }
    registro = io.StringIO()
    codigo = idempotencia.main(entorno=entorno, ahora=ahora, cliente=github.cliente(),
                               esperar=lambda _s: None, salida=registro)
    valores = {}
    if salida_gh.exists():
        valores = dict(linea.split("=", 1) for linea in salida_gh.read_text().splitlines())
    return codigo, valores, registro.getvalue()


# ------------------------------------------------------------------ nombres


def test_nombre_del_artefacto():
    dia = date(2026, 11, 28)
    afirmar_igual(idempotencia.nombre_artefacto("diario", dia, "duenos"), "enviado-diario-2026-11-28",
                  "el de los dueños es exactamente enviado-<tipo>-<fecha>")
    afirmar_igual(idempotencia.nombre_artefacto("diario", dia, "julio"), "enviado-diario-2026-11-28-julio",
                  "el de las pruebas de Julio no choca con el de los dueños")


def test_nombre_del_artefacto_de_cada_tipo():
    dia = date(2026, 11, 29)  # domingo que cierra la semana del 23
    afirmar_igual([idempotencia.nombre_artefacto(t, dia, "duenos") for t in ("diario", "semanal")],
                  ["enviado-diario-2026-11-29", "enviado-semanal-2026-11-23"], "el semanal lleva la fecha del lunes")
    afirmar_igual(idempotencia.nombre_artefacto("mensual", date(2026, 11, 30), "julio"),
                  "enviado-mensual-2026-11-julio", "el mensual lleva AAAA-MM")


def test_auto_toca_segun_el_dia():
    afirmar_igual(idempotencia.tipos_que_tocan("auto", date(2026, 11, 28)), ["diario"], "un sábado, solo el diario")
    afirmar_igual(idempotencia.tipos_que_tocan("auto", date(2027, 2, 28)), ["diario", "semanal", "mensual"],
                  "el domingo antes de un lunes 1, los tres")
    afirmar_igual(idempotencia.tipos_que_tocan("semanal", date(2026, 11, 28)), ["semanal"], "a mano, el pedido")
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.tipos_que_tocan("anual", date(2026, 11, 28))


@pytest.mark.parametrize("tipo", ["diario", "semanal", "mensual"])
def test_la_marca_es_la_misma_que_escribe_generar(tipo):
    dia = date(2026, 11, 30)
    raiz = Path(generar.__file__).resolve().parents[1]
    afirmar_igual(raiz / idempotencia.ruta_marca(tipo, dia, "duenos"),
                  generar.marca(generar.ENVIADOS, tipo, dia, "duenos"),
                  "el flujo sube el archivo que generar.py deja")


def test_entradas_no_validas():
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.resolver_fecha("28/11/2026", AHORA)
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.nombre_artefacto("diario", date(2026, 11, 28), "todos")


# ------------------------------------------------------------------ decisión


def _envios(valores: dict) -> list[dict]:
    return json.loads(valores["envios"])


def _marcas(valores: dict) -> list[str]:
    return [valores[f"artefacto_{n}"] for n in range(1, idempotencia.MARCAS + 1) if f"artefacto_{n}" in valores]


def _ya(*nombres: str) -> GitHubSimulado:
    return GitHubSimulado([_artefacto(n) for n in nombres])


# El 26 y el 27 ya salieron: así las pruebas de un solo día se leen como antes.
ANTERIORES = ("enviado-diario-2026-11-26", "enviado-diario-2026-11-27")


def test_sin_artefacto_se_envia_el_reporte_de_ayer(tmp_path):
    github = _ya(*ANTERIORES)
    codigo, valores, _ = _correr(tmp_path, github)
    afirmar_igual(codigo, 0, "termina bien")
    afirmar_igual(valores, {
        "destino": "duenos", "forzar": "false", "enviar": "true",
        "envios": '[{"fecha":"2026-11-28","tipos":["diario"],"retraso":false}]',
        "artefacto_1": "enviado-diario-2026-11-28",
        "marca_1": "reporte/enviados/enviado-diario-2026-11-28-duenos.txt",
    }, "salidas para los pasos siguientes")
    pedido = github.pedidos[-1]
    afirmar_igual(pedido.url.path, f"/repos/{REPO}/actions/artifacts", "ruta de la API")
    afirmar_igual(pedido.url.params.get("name"), "enviado-diario-2026-11-28", "busca por nombre exacto")


def test_segunda_ejecucion_no_vuelve_a_enviar(tmp_path):
    """CA-9: si el artefacto existe y no se pidió forzar, termina en verde sin enviar."""
    github = _ya(*ANTERIORES, "enviado-diario-2026-11-28")
    codigo, valores, registro = _correr(tmp_path, github)
    afirmar(codigo == 0 and valores["enviar"] == "false" and _envios(valores) == [], "termina en verde y no envía")
    afirmar("no se vuelve a enviar" in registro, "el registro lo dice")


def test_con_forzar_si_vuelve_a_enviar_solo_ayer(tmp_path):
    """Forzar sin fecha repite el de ayer, como antes: no reenvía tres días a los dueños."""
    github = _ya(*ANTERIORES, "enviado-diario-2026-11-28")
    codigo, valores, _ = _correr(tmp_path, github, forzar="true")
    afirmar(codigo == 0 and valores["enviar"] == "true" and valores["forzar"] == "true", "forzar repite")
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-28", "tipos": ["diario"], "retraso": False}], "solo ayer")
    afirmar_igual([p.url.params.get("name") for p in github.pedidos], ["enviado-diario-2026-11-28"],
                  "ni siquiera mira los días anteriores")


def test_un_artefacto_vencido_no_cuenta(tmp_path):
    github = GitHubSimulado([*map(_artefacto, ANTERIORES), _artefacto("enviado-diario-2026-11-28", vencido=True)])
    _, valores, _ = _correr(tmp_path, github)
    afirmar_igual(valores["enviar"], "true", "vencido = como si no existiera")


def test_la_prueba_de_julio_no_bloquea_a_los_duenos(tmp_path):
    github = _ya(*ANTERIORES, *(f"{n}-julio" for n in ANTERIORES), "enviado-diario-2026-11-28-julio")
    (tmp_path / "duenos").mkdir()
    (tmp_path / "julio").mkdir()
    _, valores, _ = _correr(tmp_path / "duenos", github, destino="duenos")
    afirmar_igual(valores["enviar"], "true", "los dueños reciben su reporte")
    _, valores, _ = _correr(tmp_path / "julio", github, destino="julio")
    afirmar_igual(valores["enviar"], "false", "la segunda prueba de Julio no se repite")


# ------------------------------------------------------------------ sin huecos (2/12/2026)

# Miércoles 2 de diciembre de 2026, 5:21 a. m. en Guatemala (11:21 UTC), como la ejecución
# atrasada del 1/12: «ayer» es el martes 1 y se revisan el domingo 29, el lunes 30 y el martes 1.
MIERCOLES = datetime(2026, 12, 2, 5, 21, tzinfo=GUATEMALA)


def test_dias_a_revisar():
    afirmar_igual(idempotencia.dias_a_revisar("", "auto", False, MIERCOLES),
                  [date(2026, 11, 29), date(2026, 11, 30), date(2026, 12, 1)], "de ayer − 2 a ayer, en orden")
    afirmar_igual(idempotencia.dias_a_revisar("2026-11-18", "auto", False, MIERCOLES), [date(2026, 11, 18)],
                  "con fecha, solo esa")
    afirmar_igual(idempotencia.dias_a_revisar("", "diario", False, MIERCOLES), [date(2026, 12, 1)],
                  "con un tipo pedido a mano, solo ayer")
    afirmar_igual(idempotencia.dias_a_revisar("", "auto", True, MIERCOLES), [date(2026, 12, 1)],
                  "con forzar, solo ayer")


def test_ayer_es_en_hora_de_guatemala():
    """A las 23:30 del 1/12 en Guatemala ya son las 5:30 del 2/12 en UTC: «ayer» sigue siendo el 30."""
    noche = datetime(2026, 12, 2, 5, 30, tzinfo=timezone.utc)
    afirmar_igual(idempotencia.dias_a_revisar("", "auto", False, noche)[-1], date(2026, 11, 30),
                  "el día de Guatemala, no el de UTC")


def test_con_retraso():
    afirmar(not idempotencia.con_retraso(date(2026, 12, 1), MIERCOLES), "el de ayer, temprano: a tiempo")
    afirmar(idempotencia.con_retraso(date(2026, 11, 30), MIERCOLES), "el de antier: con retraso")
    tarde = datetime(2026, 12, 2, 12, 0, tzinfo=GUATEMALA)
    afirmar(idempotencia.con_retraso(date(2026, 12, 1), tarde), "el de ayer desde el mediodía: con retraso")
    afirmar(not idempotencia.con_retraso(date(2026, 12, 1), tarde.replace(hour=11, minute=59)), "antes, no")


def test_el_hueco_del_30_de_noviembre(tmp_path):
    """Lo que pasó: el 29 salió (con su semanal), el 1/12 salió y el 30 nunca. Ahora se envía
    el 30, con el mensual de noviembre que le toca y la nota de retraso, y nada más."""
    github = _ya("enviado-diario-2026-11-29", "enviado-semanal-2026-11-23", "enviado-diario-2026-12-01")
    codigo, valores, registro = _correr(tmp_path, github, ahora=MIERCOLES)
    afirmar_igual(codigo, 0, "termina bien")
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-30", "tipos": ["diario", "mensual"], "retraso": True}],
                  "solo el día que falta, con su mensual y con retraso")
    afirmar_igual(_marcas(valores), ["enviado-diario-2026-11-30", "enviado-mensual-2026-11"], "una marca por reporte")
    afirmar_igual(valores["marca_2"], "reporte/enviados/enviado-mensual-2026-11-duenos.txt", "la ruta de la marca")
    afirmar_igual([p.url.params.get("name") for p in github.pedidos], [
        "enviado-diario-2026-11-29", "enviado-semanal-2026-11-23",
        "enviado-diario-2026-11-30", "enviado-mensual-2026-11", "enviado-diario-2026-12-01",
    ], "revisa cada reporte de los tres días, del más viejo al más nuevo")
    afirmar("se revisan los días del 2026-11-29 al 2026-12-01" in registro, "el registro dice qué días mira")
    afirmar("sale con retraso" in registro, "y cuál sale tarde")


def test_varios_dias_pendientes_del_mas_viejo_al_mas_nuevo(tmp_path):
    """Nada enviado en tres días: salen los tres, cada uno con lo que le toca según `auto`."""
    codigo, valores, _ = _correr(tmp_path, GitHubSimulado(), ahora=MIERCOLES)
    afirmar_igual(codigo, 0, "termina bien")
    afirmar_igual(_envios(valores), [
        {"fecha": "2026-11-29", "tipos": ["diario", "semanal"], "retraso": True},
        {"fecha": "2026-11-30", "tipos": ["diario", "mensual"], "retraso": True},
        {"fecha": "2026-12-01", "tipos": ["diario"], "retraso": False},
    ], "domingo con su semanal, fin de mes con su mensual, y ayer a tiempo")
    afirmar_igual(_marcas(valores), [
        "enviado-diario-2026-11-29", "enviado-semanal-2026-11-23", "enviado-diario-2026-11-30",
        "enviado-mensual-2026-11", "enviado-diario-2026-12-01",
    ], "las cinco marcas, en el mismo orden")
    afirmar(len(_marcas(valores)) == idempotencia.MARCAS, "el máximo que guarda el flujo")


def test_un_hueco_en_medio(tmp_path):
    github = _ya("enviado-diario-2026-11-29", "enviado-semanal-2026-11-23", "enviado-mensual-2026-11",
                 "enviado-diario-2026-12-01")
    _, valores, _ = _correr(tmp_path, github, ahora=MIERCOLES)
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-30", "tipos": ["diario"], "retraso": True}],
                  "solo el diario del 30: su mensual ya había salido")


def test_un_dia_que_fallo_se_reintenta_al_dia_siguiente(tmp_path):
    """El 30 falló (no dejó marca); al otro día sale junto con el de ayer."""
    jueves = datetime(2026, 12, 3, 6, 47, tzinfo=GUATEMALA)
    github = _ya("enviado-diario-2026-12-01", "enviado-mensual-2026-11")
    _, valores, _ = _correr(tmp_path, github, ahora=jueves)
    afirmar_igual(_envios(valores), [
        {"fecha": "2026-11-30", "tipos": ["diario"], "retraso": True},
        {"fecha": "2026-12-02", "tipos": ["diario"], "retraso": False},
    ], "el 30 se reintenta; el 1 ya estaba")


def test_un_dia_que_ya_salio_del_rango_no_se_envia(tmp_path):
    """De ayer − 2 para atrás no se mira: un hueco viejo se manda a mano con su fecha."""
    viernes = datetime(2026, 12, 4, 6, 47, tzinfo=GUATEMALA)
    github = _ya("enviado-diario-2026-12-01", "enviado-diario-2026-12-02", "enviado-diario-2026-12-03")
    _, valores, _ = _correr(tmp_path, github, ahora=viernes)
    afirmar_igual(valores["enviar"], "false", "el 30 ya no entra")
    afirmar("2026-11-30" not in str([p.url for p in github.pedidos]), "ni se consulta")


def test_semanal_atrasado_sin_su_diario(tmp_path):
    """El domingo salió el diario y falló el semanal: al revisar, sale solo el semanal, con retraso."""
    github = _ya("enviado-diario-2026-11-29", "enviado-diario-2026-11-30", "enviado-mensual-2026-11",
                 "enviado-diario-2026-12-01")
    _, valores, _ = _correr(tmp_path, github, ahora=MIERCOLES)
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-29", "tipos": ["semanal"], "retraso": True}], "el semanal")
    afirmar_igual(_marcas(valores), ["enviado-semanal-2026-11-23"], "su marca")


def test_con_fecha_se_comporta_como_antes(tmp_path):
    """Con fecha explícita: un solo día, sin mirar otros y sin nota de retraso aunque sea viejo."""
    github = GitHubSimulado()
    _, valores, _ = _correr(tmp_path, github, ahora=MIERCOLES, fecha="2026-11-30", tipo="auto")
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-30", "tipos": ["diario", "mensual"], "retraso": False}],
                  "el día pedido, con lo que le toca, sin nota")
    afirmar_igual([p.url.params.get("name") for p in github.pedidos],
                  ["enviado-diario-2026-11-30", "enviado-mensual-2026-11"], "solo consulta ese día")


def test_la_tarde_del_mismo_dia_va_con_retraso(tmp_path):
    """El horario de GitHub que corre a las 21:13 (como el del 30/11) manda el de ayer con la nota."""
    noche = datetime(2026, 11, 30, 21, 13, tzinfo=GUATEMALA)
    github = _ya("enviado-diario-2026-11-27", "enviado-diario-2026-11-28")
    _, valores, _ = _correr(tmp_path, github, ahora=noche)
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-29", "tipos": ["diario", "semanal"], "retraso": True}],
                  "el domingo, con su semanal, con retraso")


def test_fecha_pedida_a_mano(tmp_path):
    _, valores, _ = _correr(tmp_path, GitHubSimulado(), fecha="2026-11-18", tipo="diario", destino="julio")
    afirmar_igual((_envios(valores)[0]["fecha"], valores["artefacto_1"]),
                  ("2026-11-18", "enviado-diario-2026-11-18-julio"), "fecha y nombre")


# Lunes 30 de noviembre de 2026, 6:47 a. m.: «ayer» es el domingo 29 (diario y semanal).
LUNES = datetime(2026, 11, 30, 6, 47, tzinfo=GUATEMALA)
ANTES_DEL_LUNES = ("enviado-diario-2026-11-27", "enviado-diario-2026-11-28")


def _correr_lunes(tmp_path: Path, github: GitHubSimulado, **entradas) -> tuple[int, dict, str]:
    return _correr(tmp_path, github, ahora=LUNES, **entradas)


def test_ca7_el_lunes_busca_el_diario_y_el_semanal(tmp_path):
    github = _ya(*ANTES_DEL_LUNES)
    codigo, valores, _ = _correr_lunes(tmp_path, github)
    afirmar(codigo == 0 and valores["enviar"] == "true", "envía")
    afirmar_igual(_envios(valores), [{"fecha": "2026-11-29", "tipos": ["diario", "semanal"], "retraso": False}],
                  "los dos")
    afirmar_igual(_marcas(valores), ["enviado-diario-2026-11-29", "enviado-semanal-2026-11-23"],
                  "un artefacto por tipo")
    afirmar_igual(valores["marca_2"], "reporte/enviados/enviado-semanal-2026-11-23-duenos.txt", "su marca")
    afirmar_igual([p.url.params.get("name") for p in github.pedidos][-2:],
                  ["enviado-diario-2026-11-29", "enviado-semanal-2026-11-23"], "busca los dos")


def test_si_ya_salio_el_diario_solo_se_envia_el_semanal(tmp_path):
    github = _ya(*ANTES_DEL_LUNES, "enviado-diario-2026-11-29")
    _, valores, registro = _correr_lunes(tmp_path, github)
    afirmar_igual(_envios(valores)[0]["tipos"], ["semanal"], "solo el que falta")
    afirmar_igual(_marcas(valores), ["enviado-semanal-2026-11-23"], "solo su artefacto")
    afirmar("El diario ya se había enviado" in registro, "el registro lo dice")


def test_si_ya_salieron_los_dos_no_se_envia_nada(tmp_path):
    github = _ya(*ANTES_DEL_LUNES, "enviado-diario-2026-11-29", "enviado-semanal-2026-11-23")
    codigo, valores, _ = _correr_lunes(tmp_path, github)
    afirmar(codigo == 0 and valores["enviar"] == "false" and _marcas(valores) == [], "termina en verde sin enviar")
    _, valores, _ = _correr_lunes(tmp_path, github, forzar="true")
    afirmar_igual(_envios(valores)[0]["tipos"], ["diario", "semanal"], "con forzar se repiten los dos")


# ------------------------------------------------------------------ fallas


def test_reintenta_ante_5xx(tmp_path):
    github = GitHubSimulado(estados=[502, 503])
    codigo, valores, _ = _correr(tmp_path, github, fecha="2026-11-28")
    afirmar(codigo == 0 and valores["enviar"] == "true" and len(github.pedidos) == 3, "dos 5xx y luego bien")


def test_si_github_no_responde_falla_sin_enviar(tmp_path):
    github = GitHubSimulado(estados=[500, 500, 500])
    codigo, valores, registro = _correr(tmp_path, github)
    afirmar(codigo == 1 and not valores, "termina con error y no deja salidas: no se envía")
    afirmar("HTTP 500" in registro and len(github.pedidos) == 3, "tres intentos")


def test_403_no_se_reintenta(tmp_path):
    github = GitHubSimulado(estados=[403])
    codigo, _, _ = _correr(tmp_path, github)
    afirmar(codigo == 1 and len(github.pedidos) == 1, "403 sin reintento")


def test_entrada_no_valida_falla_sin_consultar(tmp_path):
    github = GitHubSimulado()
    codigo, valores, _ = _correr(tmp_path, github, fecha="ayer")
    afirmar(codigo == 1 and not valores and not github.pedidos, "no consulta ni envía")


def test_el_registro_no_muestra_el_token(tmp_path):
    """R6 y R7: el registro solo dice fecha, tipo, destino y artefacto."""
    for estados in ([], [500, 500, 500]):
        _, _, registro = _correr(tmp_path, GitHubSimulado(estados=estados))
        afirmar(TOKEN not in registro and REPO not in registro, "sin token ni datos de GitHub")


def test_cliente_real_lleva_el_token_solo_en_la_cabecera():
    cliente = idempotencia.cliente_github({"GITHUB_TOKEN": TOKEN, "GITHUB_API_URL": "https://api.github.test"})
    afirmar_igual(cliente.headers["Authorization"], f"Bearer {TOKEN}", "cabecera")
    afirmar(TOKEN not in str(cliente.base_url), "nunca en la URL")
    with pytest.raises(idempotencia.ErrorEntrada):
        idempotencia.cliente_github({})
