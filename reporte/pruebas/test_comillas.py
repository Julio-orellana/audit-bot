"""Regla del proyecto (`spec/constitution/mission.md`): ningún texto que vea el usuario lleva
comillas angulares (U+00AB y U+00BB); se usan comillas rectas.

Dos cosas la sostienen en `reporte/`: los textos fijos no las traen, y lo que sale por Telegram
(`telegram.py` y el respaldo de `aviso_pedido.py`) cambia las que traiga cualquier otro texto,
por ejemplo un nombre escrito en Audit App. Con un nombre que viene de Postgres:
`db/pruebas/test_catalogo_db.py`. El PDF las quita desde antes (005): `test_pdf.py`.
"""

from __future__ import annotations

import ast
import io
from pathlib import Path
from urllib.parse import parse_qs

import pytest

from reporte import aviso_pedido, comillas
from reporte import telegram as tg
from reporte.pruebas import test_a_pedido as pedido
from reporte.pruebas import test_catalogo as cat
from reporte.pruebas.ayudas_texto import afirmar, afirmar_igual
from reporte.pruebas.telegram_simulado import OK, Simulado

RAIZ = Path(__file__).resolve().parents[2]
ABRE, CIERRA = "«", "»"


def sin_angulares(texto: str) -> bool:
    return ABRE not in texto and CIERRA not in texto


def test_rectas_cambia_las_dos_y_deja_lo_demas_igual():
    afirmar_igual(comillas.rectas(f"Motivo: {ABRE}se cayó la {ABRE}caja{CIERRA}{CIERRA}."), 'Motivo: "se cayó la "caja"".',
                  "las dos, también anidadas")
    otro = "Q1,234.50 | “curvas” | ‹simples› | 'rectas' | \"dobles\" | ¿qué? | 5 < 6 > 4"
    afirmar_igual(comillas.rectas(otro), otro, "otras comillas y signos no son de esta regla")
    afirmar_igual(comillas.rectas(""), "", "vacío")


# ------------------------------------------------------------------ última protección al enviar


def test_un_mensaje_que_las_trae_sale_con_comillas_rectas():
    s = Simulado(OK)
    tg.Telegram("123456:token-de-prueba", cliente=s.cliente()).enviar_mensaje("987654321", f"Cambió {ABRE}Gallo{CIERRA}.")
    afirmar_igual(parse_qs(s.llamadas[0].read().decode())["text"], ['Cambió "Gallo".'], "el texto enviado")


def test_la_leyenda_de_un_documento_tambien():
    s = Simulado(OK)
    tg.Telegram("123456:token-de-prueba", cliente=s.cliente()).enviar_documento(
        "987654321", "reporte.pdf", b"%PDF-1.4 prueba", f"Reporte de {ABRE}ayer{CIERRA}")
    cuerpo = s.llamadas[0].read().decode("utf-8", "replace")
    afirmar('Reporte de "ayer"' in cuerpo and sin_angulares(cuerpo), "la leyenda enviada")


def test_el_aviso_de_respaldo_del_pdf_a_pedido_tambien(monkeypatch, tmp_path):
    """`aviso_pedido.py` no usa `telegram.py`: envía con la biblioteca estándar y tiene su propia protección."""
    con = aviso_pedido.Textos(f"Falló {ABRE}algo{CIERRA}.", f"No pude generar el {ABRE}PDF{CIERRA}.", "sin Julio")
    original = aviso_pedido.avisar
    monkeypatch.setattr(aviso_pedido, "avisar", lambda *a, **k: original(*a, **{**k, "textos": con}))
    url = pedido.UrlFalsa()
    entorno = {**pedido._pedido_firmado(), "GITHUB_OUTPUT": str(tmp_path / "salida")}
    afirmar(aviso_pedido.main(entorno=entorno, ahora=pedido.JUEVES, abrir_url=url, salida=io.StringIO()) == 0, "termina bien")
    afirmar_igual([texto for _metodo, _chat, texto in url.llamadas], ['Falló "algo".', 'No pude generar el "PDF".'],
                  "los dos avisos, con comillas rectas")


def test_el_aviso_del_catalogo_con_nombres_que_las_traen(tmp_path):
    """El nombre lo escribe alguien en Audit App: llega entre comillas rectas y con las suyas cambiadas."""
    corrida = cat.Corrida(tmp_path)
    afirmar(corrida(cat.SABADO) == 0, "primera revisión")
    nuevo = cat.p(9, f"Cerveza {ABRE}especial{CIERRA} de prueba", "Cervezas")
    afirmar(corrida(cat.DOMINGO, filas=cat.lista(cat.CERVEZA, cat.CUBETAZO, cat.GASEOSA, cat.JUGO, nuevo)) == 0, "segunda")
    aviso = corrida.aviso()
    afirmar('• "Cerveza "especial" de prueba" · categoría: Cervezas' in aviso and sin_angulares(aviso), "el aviso enviado")


# ------------------------------------------------------------------ los textos fijos no las traen

# Lo único que se queda, por archivo y función: no son textos para el usuario.
PERMITIDOS = {
    ("consultas.py", "_validar"),  # un error para quien escribe una consulta: sale en una traza, no en un mensaje
    ("textos.py", "sin_comillas"),  # la función que las quita del PDF
}


def _docstrings(arbol: ast.AST) -> set[int]:
    ids = set()
    for nodo in ast.walk(arbol):
        if isinstance(nodo, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and nodo.body:
            primero = nodo.body[0]
            if isinstance(primero, ast.Expr) and isinstance(primero.value, ast.Constant) and isinstance(primero.value.value, str):
                ids.add(id(primero.value))
    return ids


def _con_angulares(ruta: Path) -> list[tuple[int, str]]:
    """Las cadenas del código (no los comentarios ni los docstrings) que las traen: (línea, dónde)."""
    arbol = ast.parse(ruta.read_text(encoding="utf-8"))
    docstrings, halladas = _docstrings(arbol), []

    def visitar(nodo: ast.AST, donde: str) -> None:
        if isinstance(nodo, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            donde = nodo.name
        if isinstance(nodo, ast.Constant) and isinstance(nodo.value, str) and id(nodo) not in docstrings \
                and not sin_angulares(nodo.value):
            halladas.append((nodo.lineno, donde))
        for hijo in ast.iter_child_nodes(nodo):
            visitar(hijo, donde)

    visitar(arbol, "")
    return halladas


def test_ningun_texto_de_reporte_las_trae():
    """Los mensajes, los avisos y los rótulos del PDF: todas las cadenas de `reporte/*.py`."""
    modulos = sorted((RAIZ / "reporte").glob("*.py"))
    afirmar(len(modulos) > 10, "encuentra los módulos")
    sobran = [(m.name, linea, donde) for m in modulos for linea, donde in _con_angulares(m)
              if (m.name, donde) not in PERMITIDOS]
    afirmar_igual(sobran, [], "cadenas con comillas angulares")


@pytest.mark.parametrize("flujo", sorted((RAIZ / ".github" / "workflows").glob("*.yml")), ids=lambda r: r.name)
def test_los_flujos_tampoco(flujo):
    """`pdf-a-pedido.yml` le escribe a Julio con `curl`: su texto es fijo y está en el flujo."""
    afirmar(sin_angulares(flujo.read_text(encoding="utf-8")), "sin comillas angulares")
