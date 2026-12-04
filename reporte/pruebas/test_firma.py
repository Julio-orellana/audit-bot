"""005 · La firma del PDF a pedido: los vectores del plan §1.1 y lo que no pasa (CA-4).

El bot comprueba los mismos vectores en TypeScript: si aquí cambia uno, el bot
deja de poder pedir un PDF.

Auditoría A4a-01: la hora del pedido (`emitido`) va firmada y un pedido viejo
o con la hora adelantada no se atiende.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from reporte import firma
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual

SECRETO = "secreto-de-prueba-0123456789abcdef"
RAIZ = Path(__file__).resolve().parents[2]
PLAN = RAIZ / "spec/features/005-pdf-a-pedido/plan.md"

# (chat, entradas sin destino_ref, destino_ref, firma, el mensaje del que el bot saca `pedido_id`)
VECTORES = [
    ("123456789", {"productos": "12,34", "categorias": "", "desde": "2026-12-01", "hasta": "2026-12-01",
                   "emitido": "2026-12-02T15:04:05Z", "pedido_id": "MndWi0nRp-XSxsibyT3vpk"},
     "FdL4GEfE_VWdFFYjvuYHxx", "P0ofRZF3TQBo3WjLmQfvSoYMnMNBKx11SEOYapToy9Y", "1001"),
    ("-1001234567890", {"productos": "", "categorias": "7", "desde": "2026-11-30", "hasta": "2026-12-02",
                        "emitido": "2026-12-03T03:59:58Z", "pedido_id": "iF_4MPGs9_vj8PB3M5ra5i"},
     "fnkwuHDOtWWVfGevgH36Sn", "wYO4h8H9-tmrNuwlUXssHkjgw4WY2m1dmyK-Ja0XaxM", "1002"),
]
EMITIDO = datetime(2026, 12, 2, 15, 4, 5, tzinfo=timezone.utc)  # el del vector 1
UN_MINUTO_DESPUES = EMITIDO + timedelta(minutes=1)


def _entorno(chat="123456789", secreto=SECRETO, emitido=None, **cambios) -> dict:
    """El vector 1 bien firmado. `emitido` cambia la hora y se firma con ella; `cambios` van sin volver a firmar."""
    entradas = {**VECTORES[0][1], "destino_ref": firma.referencia(SECRETO, chat)}
    if emitido is not None:
        entradas["emitido"] = emitido
    entorno = {f"ENTRADA_{k.upper()}": v for k, v in entradas.items()}
    return {**entorno, "ENTRADA_FIRMA": firma.firmar(SECRETO, entradas), "PDF_FIRMA_SECRETO": secreto, **cambios}


@pytest.mark.parametrize(("chat", "entradas", "ref", "esperada", "mensaje"), VECTORES, ids=["productos", "categoría"])
def test_vectores_del_plan(chat, entradas, ref, esperada, mensaje):
    afirmar_igual(firma.referencia(SECRETO, chat), ref, "destino_ref")
    afirmar_igual(firma.identidad_del_pedido(SECRETO, chat, mensaje), entradas["pedido_id"], "pedido_id")
    afirmar_igual(firma.firmar(SECRETO, {**entradas, "destino_ref": ref}), esperada, "firma")
    plan = PLAN.read_text(encoding="utf-8")
    afirmar(all(f"`{valor}`" in plan for valor in (SECRETO, chat, ref, esperada, entradas["emitido"], entradas["pedido_id"],
                                                    mensaje)),
            "el plan trae el mismo vector")


def test_a5_13_la_identidad_del_pedido_va_firmada_y_tiene_que_tener_su_forma():
    afirmar("pedido_id" in firma.ENTRADAS, "va en el mensaje que se firma")
    chats = ["123456789"]
    for otro in ("MndWi0nRp-XSxsibyT3vpl", ""):
        with pytest.raises(firma.PedidoAjeno, match="firma inválida"):
            firma.chat_del_pedido(_entorno(ENTRADA_PEDIDO_ID=otro), chats, UN_MINUTO_DESPUES)
    # Bien firmada, pero con otra forma: tampoco se atiende.
    for raro in ("", "corta", "con espacios  dentro  de22", "x" * 23):
        entradas = {**VECTORES[0][1], "destino_ref": VECTORES[0][2], "pedido_id": raro}
        entorno = {**{f"ENTRADA_{k.upper()}": v for k, v in entradas.items()},
                   "ENTRADA_FIRMA": firma.firmar(SECRETO, entradas), "PDF_FIRMA_SECRETO": SECRETO}
        with pytest.raises(firma.PedidoAjeno, match="identidad del pedido inválida"):
            firma.chat_del_pedido(entorno, chats, UN_MINUTO_DESPUES)
    afirmar_igual(firma.pedido_id_de(_entorno()), VECTORES[0][1]["pedido_id"], "la que llegó")


def test_el_mensaje_es_el_del_plan():
    mensaje = firma.mensaje({**VECTORES[0][1], "destino_ref": VECTORES[0][2]}).decode()
    afirmar(f"```text\n{mensaje}\n```" in PLAN.read_text(encoding="utf-8"), "el mensaje que se firma, tal cual")


def test_encuentra_el_chat_que_lo_pidio():
    chats = ["111111111", "123456789", "222222222"]
    afirmar_igual(firma.chat_del_pedido(_entorno(), chats, UN_MINUTO_DESPUES), "123456789", "el chat del pedido")
    afirmar_igual(firma.chat_del_pedido(_entorno(PDF_FIRMA_SECRETO=f" {SECRETO}\n"), chats, UN_MINUTO_DESPUES),
                  "123456789", "los espacios en los extremos del secreto no cuentan")


@pytest.mark.parametrize("cambio", [
    {"ENTRADA_PRODUCTOS": "12,35"}, {"ENTRADA_CATEGORIAS": "1"}, {"ENTRADA_DESDE": "2026-11-01"},
    {"ENTRADA_HASTA": "2026-12-02"}, {"ENTRADA_EMITIDO": "2026-12-02T15:04:06Z"},
    {"ENTRADA_DESTINO_REF": firma.referencia(SECRETO, "222222222")},
    {"ENTRADA_FIRMA": ""}, {"ENTRADA_FIRMA": VECTORES[0][3][:-1] + "l"}, {"ENTRADA_FIRMA": VECTORES[0][3] + "="},
    {"ENTRADA_FIRMA": "ñ"}, {"ENTRADA_FIRMA": "\udcff"}, {"ENTRADA_PRODUCTOS": "\udcff"},
    {"PDF_FIRMA_SECRETO": SECRETO[::-1]},
], ids=lambda c: next(iter(c)).removeprefix("ENTRADA_").lower())
def test_ca4_cualquier_cambio_la_invalida(cambio):
    with pytest.raises(firma.PedidoAjeno, match="firma inválida"):
        firma.chat_del_pedido(_entorno(**cambio), ["123456789", "222222222"], UN_MINUTO_DESPUES)


def test_ca4_un_chat_que_no_esta_autorizado():
    with pytest.raises(firma.PedidoAjeno, match="destino desconocido"):
        firma.chat_del_pedido(_entorno(), ["111111111", "222222222"], UN_MINUTO_DESPUES)


# ------------------------------------------------------------------ A4a-01: cuánto vale un pedido


def test_la_hora_del_pedido_va_firmada():
    afirmar("emitido" in firma.ENTRADAS and list(firma.ENTRADAS) == sorted(firma.ENTRADAS), "siete entradas, en orden")
    afirmar_igual(len(firma.ENTRADAS), 7, "siete")
    afirmar_igual(firma.escribir_emitido(datetime(2026, 12, 2, 9, 4, 5, 987654, tzinfo=timezone(timedelta(hours=-6)))),
                  VECTORES[0][1]["emitido"], "en UTC, al segundo y con Z")
    afirmar_igual(firma.leer_emitido(VECTORES[0][1]["emitido"]), EMITIDO, "y se lee igual")


@pytest.mark.parametrize(("despues", "gracia"), [
    (timedelta(0), timedelta(0)), (timedelta(minutes=15), timedelta(0)), (-timedelta(minutes=2), timedelta(0)),
    (timedelta(minutes=25), timedelta(minutes=10)),
], ids=["en el momento", "a los 15 minutos", "2 minutos adelantado", "el respaldo, a los 25 minutos"])
def test_un_pedido_reciente_pasa(despues, gracia):
    afirmar_igual(firma.chat_del_pedido(_entorno(), ["123456789"], EMITIDO + despues, gracia=gracia), "123456789",
                  "se atiende")


@pytest.mark.parametrize(("despues", "gracia", "causa"), [
    (timedelta(minutes=15, seconds=1), timedelta(0), "pedido vencido"),
    (timedelta(days=30), timedelta(0), "pedido vencido"),
    (timedelta(minutes=25, seconds=1), timedelta(minutes=10), "pedido vencido"),
    (-timedelta(minutes=2, seconds=1), timedelta(0), "pedido con la hora adelantada"),
    (-timedelta(minutes=2, seconds=1), timedelta(minutes=10), "pedido con la hora adelantada"),
], ids=["15 minutos y 1 segundo", "30 días", "el respaldo, pasado su margen", "adelantado", "adelantado, en el respaldo"])
def test_a4a_01_un_pedido_viejo_o_adelantado_no_pasa(despues, gracia, causa):
    with pytest.raises(firma.PedidoAjeno, match=causa):
        firma.chat_del_pedido(_entorno(), ["123456789"], EMITIDO + despues, gracia=gracia)


@pytest.mark.parametrize("emitido", [
    "", "2026-12-02", "2026-12-02T15:04:05", "2026-12-02T15:04:05.000Z", "2026-12-02T15:04:05+00:00",
    "2026-12-02 15:04:05Z", "2026-12-02t15:04:05z", "2026-13-02T15:04:05Z", "2026-11-31T15:04:05Z",
    "2026-12-02T24:00:00Z", "2026-12-02T15:04:60Z", "2026-12-02T15:04:05Z\n", "２０２６-12-02T15:04:05Z", "1764687845",
], ids=repr)
def test_a4a_01_la_hora_en_otro_formato_no_pasa_aunque_venga_firmada(emitido):
    afirmar(firma.leer_emitido(emitido) is None, "no es una hora del pedido")
    with pytest.raises(firma.PedidoAjeno, match="hora del pedido inválida"):
        firma.chat_del_pedido(_entorno(emitido=emitido), ["123456789"], UN_MINUTO_DESPUES)


def test_a4a_01_primero_la_firma_y_despues_la_hora():
    """Sin el secreto nadie averigua si un pedido viejo sigue vigente: la respuesta es «firma inválida»."""
    with pytest.raises(firma.PedidoAjeno, match="firma inválida"):
        firma.chat_del_pedido(_entorno(ENTRADA_FIRMA="x"), ["123456789"], EMITIDO + timedelta(days=30))


@pytest.mark.parametrize("secreto", ["", "   ", "corto"])
def test_sin_un_secreto_de_verdad_no_se_acepta_nada(secreto):
    """Con un secreto vacío cualquiera podría firmar."""
    with pytest.raises(firma.ErrorSecreto):
        firma.chat_del_pedido(_entorno(secreto=secreto), ["123456789"], UN_MINUTO_DESPUES)


# ------------------------------------------------------------------ A4b-13: la normalización del secreto

VECTORES_SECRETO = json.loads((RAIZ / "pruebas" / "firma_secreto.json").read_text(encoding="utf-8"))


def _con_python(caso: dict) -> dict | None:
    try:
        secreto = firma.secreto_de({firma.SECRETO_ENV: caso["clave"]})
    except firma.ErrorSecreto:
        return None
    return {"referencia": firma.referencia(secreto, str(caso["chat"])), "firma": firma.firmar(secreto, caso["entradas"])}


def test_a4b_13_estan_los_15_pares_de_la_auditoria():
    pares = [c for c in VECTORES_SECRETO if c["id"].startswith("a4b-")]
    afirmar_igual(len(pares), 15, "cinco bordes por tres juegos de entradas")
    afirmar_igual(sum(c["esperado"] is not None for c in pares), 6, "seis se aceptan; los otros nueve se rechazan")
    afirmar(len(VECTORES_SECRETO) > 25, "y los demás casos")


@pytest.mark.parametrize("caso", VECTORES_SECRETO, ids=[c["id"] for c in VECTORES_SECRETO])
def test_a4b_13_vectores_compartidos_con_el_bot(caso):
    """El bot lee el mismo archivo (`bot/pruebas/firma.test.ts`): los dos dan esto, o los dos rechazan la clave."""
    afirmar_igual(_con_python(caso), caso["esperado"], "referencia y firma, o clave rechazada")


@pytest.mark.parametrize(("nombre", "borde"), [
    ("U+FEFF", "\ufeff"), ("U+0085", "\u0085"), ("U+00A0", "\u00a0"), ("tabulador", "\t"), ("ancho cero", "\u200b"),
])
def test_a4b_13_un_caracter_que_no_se_ve_en_un_extremo_es_un_error(nombre, borde):
    for clave in (borde + SECRETO, SECRETO + borde, f" {SECRETO}{borde}\n"):
        with pytest.raises(firma.ErrorSecreto, match="empieza o termina con un carácter que no se ve") as error:
            firma.secreto_de({firma.SECRETO_ENV: clave})
        afirmar(SECRETO not in str(error.value), f"{nombre}: el mensaje no repite el valor")


def test_a4b_13_recorta_solo_espacios_ascii_y_saltos_de_linea():
    afirmar_igual(firma.secreto_de({firma.SECRETO_ENV: f"\r\n  {SECRETO} \n"}), SECRETO, "lo que deja un copiar y pegar")
    adentro = f"{SECRETO} con espacios\tadentro"
    afirmar_igual(firma.secreto_de({firma.SECRETO_ENV: f" {adentro} "}), adentro, "lo de adentro no se toca")


def test_a4b_13_el_flujo_se_detiene_con_el_motivo(tmp_path):
    """«Error al arrancar»: antes de comprobar la firma, y sin decir el valor."""
    with pytest.raises(firma.ErrorSecreto, match="carácter que no se ve"):
        firma.chat_del_pedido(_entorno(secreto=SECRETO + "\ufeff"), ["123456789"], UN_MINUTO_DESPUES)


_NODE_TS = """
import { readFileSync } from 'node:fs';
import { firmar, referencia, secretoDeFirma } from './bot/src/firma.ts';
const salida = [];
for (const caso of JSON.parse(readFileSync(0, 'utf8'))) {
  const k = secretoDeFirma(caso.clave);
  salida.push(k === null ? null : { referencia: await referencia(k, caso.chat), firma: await firmar(k, caso.entradas) });
}
console.log(JSON.stringify(salida));
"""


def _node_con_typescript() -> str | None:
    """Un `node` que cargue .ts sin compilar (22.18 o más nuevo). La CI de Python puede no tenerlo."""
    node = shutil.which("node")
    if node is None:
        return None
    prueba = subprocess.run([node, "-e", "process.exit(process.features.typescript ? 0 : 1)"], capture_output=True)
    return node if prueba.returncode == 0 else None


def test_a4b_13_cruzada_los_dos_lenguajes_lado_a_lado():
    """La reproducción de la auditoría: el mismo proceso le pasa cada clave a `firma.ts` y a `firma.py`.

    Antes de la corrección, 9 de los 15 pares coincidían y 6 no. Sin un `node` que cargue
    TypeScript se salta: los vectores compartidos de arriba comprueban lo mismo en cada CI.
    """
    node = _node_con_typescript()
    if node is None:
        pytest.skip("hace falta node 22.18 o más nuevo en PATH")
    corrida = subprocess.run([node, "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", _NODE_TS],
                             input=json.dumps(VECTORES_SECRETO), capture_output=True, text=True, cwd=RAIZ, check=True)
    del_bot = json.loads(corrida.stdout)
    de_python = [_con_python(caso) for caso in VECTORES_SECRETO]
    distintos = [caso["id"] for caso, a, b in zip(VECTORES_SECRETO, del_bot, de_python) if a != b]
    afirmar_igual(distintos, [], "casos en que el bot y Python no dan lo mismo")
