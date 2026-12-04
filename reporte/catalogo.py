"""Detección de cambios en el catálogo del bar (004-a: spec R1 a R3, CA-1 a CA-3).

    python -m reporte.catalogo [--forzar] [--estado RUTA]

Compara `reportes.productos()` con la lista de productos conocidos de la
última revisión y le manda a Julio, y solo a Julio, un aviso en texto con
los cambios y las señales de calidad. Si no hay ni unos ni otras, no envía
nada.

**La lista de conocidos no va al repositorio** (decisión del 29/11/2026: es
público). Es un archivo que el flujo guarda en la caché de GitHub Actions.
La caché tampoco es privada: GitHub deja que los flujos de un PR, también
desde un fork, lean la caché de `main`. Por eso el archivo va **cifrado y
autenticado** (Fernet) con una clave que se deriva de `TELEGRAM_BOT_TOKEN`;
un PR de un fork no recibe secretos, así que no puede leerlo. Si cambia el
token, la lista vieja ya no se puede leer y se reinicia.

* Sin lista, o con una que no se puede leer: se arma de nuevo desde la base,
  **sin avisar cambios**, y Julio recibe un aviso corto (con las señales, si
  las hay).
* Corre una vez al día: la lista guarda el día de la revisión y otra
  ejecución del mismo día no hace nada, salvo con `--forzar`.
* La lista se guarda **después** de que el aviso salió. Si algo falla, queda
  la anterior y la siguiente ejecución vuelve a avisar: un aviso puede
  repetirse, pero no perderse.
* Si falla, Julio recibe un aviso de texto y el proceso termina con código 1.
  El flujo corre esto en un paso aparte, después del reporte y con
  `continue-on-error`, y `generar.py` no importa este módulo.
* El aviso lleva nombres de productos, que son datos del negocio, y
  `TELEGRAM_CHAT_IDS` es la única lista de chats que los reciben (decisión
  de Julio, 3/12/2026). Sale solo si el chat de administrador está también
  en esa lista, y sigue saliendo solo a ese chat. Si no está, no se lee la
  base ni se guarda nada, ese chat recibe un texto fijo que lo explica y el
  proceso termina con código 1.

R7: el registro no muestra nombres de productos. Si la revisión sale bien,
solo dice «catálogo: N cambios, M señales». Las bibliotecas tampoco escriben
nada: su registro queda en WARNING o más alto desde que arranca, igual que
en el diario y en el PDF a pedido.

Al terminar bien escribe `guardar=true` en `GITHUB_OUTPUT` para que el flujo
guarde la lista en la caché. Los ids de los productos nuevos quedan dentro de
la lista cifrada, en la cola de los que esperan su propuesta de apodos
(`Estado.apodos`), no en la salida: GitHub la mostraría en el registro, que es
público. `reporte/apodos.py` saca de esa cola los que el bot ya atendió; los
demás siguen ahí para la próxima revisión (auditoría A5-12).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import time
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass, field, fields
from datetime import date, datetime
from pathlib import Path
from typing import TextIO

import httpx
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from reporte import datos as modulo_datos
from reporte.fechas import GUATEMALA
from reporte.generar import (
    ADMIN_ENV,
    ADMIN_FUERA_DE_LA_LISTA,
    FALLO,
    SALIO_BIEN,
    TOKEN_ENV,
    Registro,
    admin_recibe_datos,
    causa_segura,
    chats_con_datos,
    negar,
    silenciar_bibliotecas,
)
from reporte.telegram import LARGO_MENSAJE, Telegram
from reporte.textos import dia_mes, plural

ESTADO = Path(__file__).resolve().parent / "estado" / "catalogo.bin"  # la ruta que cachea el flujo
VERSION_ESTADO = 1  # si cambian los campos guardados de un producto, se sube y la lista se reinicia

CATALOGO_NEGADO = f"La revisión del catálogo {ADMIN_FUERA_DE_LA_LISTA}"
SIN_LISTA = "no había una lista guardada"
LISTA_ILEGIBLE = "la lista guardada no se pudo leer"


class ErrorCatalogo(RuntimeError):
    """No se pudo revisar el catálogo. El mensaje nunca trae datos del negocio."""


# ------------------------------------------------------------------ productos


@dataclass(frozen=True)
class Producto:
    """Una fila de `reportes.productos()`: lo que se compara y lo que se muestra."""

    producto_id: int
    nombre: str
    nombre_busqueda: str  # sin mayúsculas ni tildes (CONTRATO §1.3)
    categoria: str
    activo: bool
    es_derivado: bool
    producto_base_id: int  # el propio id si es base
    producto_base: str
    factor: int  # 1 si es base

    @classmethod
    def de_fila(cls, fila: Mapping) -> Producto:
        return cls(**{campo.name: fila[campo.name] for campo in fields(cls)})


Catalogo = Mapping[int, Producto]


def leer_catalogo(datos: modulo_datos.Datos) -> dict[int, Producto]:
    actuales = {p.producto_id: p for p in map(Producto.de_fila, datos.productos())}
    if not actuales:
        # Con una lista vacía, mañana todo el catálogo saldría como «nuevo».
        raise ErrorCatalogo("la base devolvió un catálogo sin productos")
    return actuales


# ------------------------------------------------------------------ cambios (R1)


NUEVO = "nuevo"
RENOMBRADO = "renombrado"
DESACTIVADO = "desactivado"
REACTIVADO = "reactivado"
CATEGORIA = "categoria"
BASE = "base"
FACTOR = "factor"
ELIMINADO = "eliminado"

# El orden en que salen en el aviso, con su título.
TITULOS_CAMBIO = {
    NUEVO: "Productos nuevos",
    RENOMBRADO: "Cambiaron de nombre",
    DESACTIVADO: "Se desactivaron",
    REACTIVADO: "Se volvieron a activar",
    CATEGORIA: "Cambiaron de categoría",
    BASE: "Cambiaron de producto base",
    FACTOR: "Cambió el factor (cuánto descuenta de su producto base)",
    ELIMINADO: "Ya no aparecen en el catálogo",
}


@dataclass(frozen=True)
class Cambio:
    tipo: str
    producto: Producto  # como está hoy (si se eliminó, como estaba)
    antes: Producto | None = None  # como estaba (nulo si es nuevo)


def comparar(conocidos: Catalogo, actuales: Catalogo) -> list[Cambio]:
    """Los cambios entre las dos listas, por tipo y nombre. Se reconoce un producto por su id."""
    cambios: list[Cambio] = []
    for producto_id, ahora in actuales.items():
        antes = conocidos.get(producto_id)
        if antes is None:
            cambios.append(Cambio(NUEVO, ahora))
            continue
        tipos = []
        if antes.nombre != ahora.nombre:
            tipos.append(RENOMBRADO)
        if antes.activo != ahora.activo:
            tipos.append(REACTIVADO if ahora.activo else DESACTIVADO)
        if antes.categoria != ahora.categoria:
            tipos.append(CATEGORIA)
        if (antes.es_derivado, antes.producto_base_id) != (ahora.es_derivado, ahora.producto_base_id):
            tipos.append(BASE)  # su frase ya dice el factor
        if antes.es_derivado and ahora.es_derivado and antes.factor != ahora.factor:
            tipos.append(FACTOR)
        cambios += [Cambio(tipo, ahora, antes) for tipo in tipos]
    cambios += [Cambio(ELIMINADO, p, p) for i, p in conocidos.items() if i not in actuales]
    orden = list(TITULOS_CAMBIO)
    return sorted(cambios, key=lambda c: (orden.index(c.tipo), c.producto.nombre_busqueda, c.producto.producto_id))


# ------------------------------------------------------------------ señales de calidad (R3)


NOMBRES_CASI_IGUALES = "nombres_casi_iguales"
LICOR_EN_CERVEZAS = "licor_en_cervezas"
DERIVADO_DE_DERIVADO = "derivado_de_derivado"
FACTOR_CERO = "factor_cero"
DOBLE_ESPACIO = "doble_espacio"

CATEGORIA_CERVEZAS = "cervezas"

# Palabras (o marcas) de licor, como salen en `nombre_busqueda`: sin tildes y
# en minúsculas. Se buscan como palabras completas: «ron» no está en «corona».
LICORES = (
    "ron", "whisky", "whiskey", "vodka", "tequila", "ginebra", "gin", "aguardiente", "guaro", "licor",
    "brandy", "conac", "cognac", "mezcal",
    "bacardi", "bacardy", "zacapa", "botran", "quetzalteca", "venado", "jager", "jagger", "jagermeister",
    "buchanan", "buchanans", "buchanas", "old parr", "johnnie walker", "jose cuervo", "don julio",
    "smirnoff", "absolut",
)


@dataclass(frozen=True)
class Senal:
    tipo: str
    productos: tuple[Producto, ...]  # el que tiene el problema primero


def _palabras(texto: str) -> str:
    return " " + " ".join(re.findall(r"[a-z0-9]+", texto)) + " "


def _parece_licor(p: Producto) -> bool:
    nombre = _palabras(p.nombre_busqueda)
    return any(f" {licor} " in nombre for licor in LICORES)


def senales(actuales: Catalogo) -> list[Senal]:
    """Problemas evidentes del catálogo de hoy. Solo mira productos **activos**.

    Un producto con ventas no se puede borrar en Audit App: desactivarlo es
    la forma de quitar un duplicado, y así la señal también se quita.
    """
    activos = sorted((p for p in actuales.values() if p.activo), key=lambda p: (p.nombre_busqueda, p.producto_id))

    grupos: dict[str, list[Producto]] = {}
    for p in activos:
        grupos.setdefault("".join(p.nombre.split()).casefold(), []).append(p)
    encontradas = [Senal(NOMBRES_CASI_IGUALES, tuple(g)) for g in grupos.values() if len(g) > 1]

    encontradas += [
        Senal(LICOR_EN_CERVEZAS, (p,))
        for p in activos
        if p.categoria.strip().casefold() == CATEGORIA_CERVEZAS and _parece_licor(p)
    ]
    for p in activos:
        base = actuales.get(p.producto_base_id)
        if p.es_derivado and base is not None and base.es_derivado:
            encontradas.append(Senal(DERIVADO_DE_DERIVADO, (p, base)))
    encontradas += [Senal(FACTOR_CERO, (p,)) for p in activos if p.es_derivado and p.factor == 0]
    encontradas += [Senal(DOBLE_ESPACIO, (p,)) for p in activos if re.search(r"\s{2,}", p.nombre)]
    return encontradas


# ------------------------------------------------------------------ texto del aviso (R2)


def _c(nombre: str) -> str:
    """Un nombre entre comillas rectas: ningún texto que vea alguien lleva comillas angulares (`mission.md`)."""
    return f'"{nombre}"'


def _n(p: Producto) -> str:
    return _c(p.nombre)


def _descuenta(p: Producto, lleva: str, descuenta: str) -> str:
    """De dónde salen sus existencias, en el tiempo verbal que den `lleva` y `descuenta`."""
    if not p.es_derivado:
        return f"{lleva} sus propias existencias"
    return f"{descuenta} de {_c(p.producto_base)} (factor {p.factor})"


def frase_cambio(c: Cambio) -> str:
    p, antes = c.producto, c.antes
    if c.tipo == NUEVO:
        base = (f"{_c(p.producto_base)} (factor {p.factor})" if p.es_derivado
                else "es él mismo (lleva sus propias existencias)")
        apagado = "" if p.activo else " · está desactivado"
        return f"{_n(p)} · categoría: {p.categoria} · producto base: {base}{apagado}"
    if c.tipo == RENOMBRADO:
        return f"{_n(antes)} ahora se llama {_n(p)}"
    if c.tipo in (DESACTIVADO, REACTIVADO, ELIMINADO):
        return f"{_n(p)} · categoría: {p.categoria}"
    if c.tipo == CATEGORIA:
        return f"{_n(p)}: de {antes.categoria} a {p.categoria}"
    if c.tipo == BASE:
        return (f"{_n(p)}: antes {_descuenta(antes, 'llevaba', 'descontaba')}; "
                f"ahora {_descuenta(p, 'lleva', 'descuenta')}")
    return f"{_n(p)} (descuenta de {_c(p.producto_base)}): el factor pasó de {antes.factor} a {p.factor}"


def frase_senal(s: Senal) -> str:
    p = s.productos[0]
    if s.tipo == NOMBRES_CASI_IGUALES:
        lista = " y ".join(f"{_n(x)} ({x.categoria})" for x in s.productos)
        return f"Nombres que solo cambian en mayúsculas o espacios: {lista}"
    if s.tipo == LICOR_EN_CERVEZAS:
        return f"{_n(p)} parece licor y está en la categoría {p.categoria}"
    if s.tipo == DERIVADO_DE_DERIVADO:
        base = s.productos[1]
        return (f"Derivado de un derivado: {_n(p)} descuenta de {_n(base)}, "
                f"que a su vez descuenta de {_c(base.producto_base)}")
    if s.tipo == FACTOR_CERO:
        return f"Factor 0: {_n(p)} no descuenta nada de {_c(p.producto_base)}"
    return f"Nombre con doble espacio: {_n(p)}"


def _bloque_senales(encontradas: Sequence[Senal]) -> list[str]:
    if not encontradas:
        return []
    return ["", f"Para corregir en Audit App ({len(encontradas)}). Se repiten cada día hasta que se corrijan:",
            *(f"• {frase_senal(s)}" for s in encontradas)]


def texto_aviso(cambios: Sequence[Cambio], encontradas: Sequence[Senal], desde: date) -> str:
    """El aviso de un día normal. `desde` es el día de la revisión con la que se compara."""
    lineas = ["Catálogo del bar"]
    if cambios:
        lineas.append(f"{len(cambios)} {plural(len(cambios), 'cambio', 'cambios')} desde la revisión "
                      f"del {dia_mes(desde)}.")
    else:
        lineas.append(f"Sin cambios desde la revisión del {dia_mes(desde)}.")
    for tipo, titulo in TITULOS_CAMBIO.items():
        del_tipo = [c for c in cambios if c.tipo == tipo]
        if del_tipo:
            lineas += ["", f"{titulo} ({len(del_tipo)}):", *(f"• {frase_cambio(c)}" for c in del_tipo)]
    return "\n".join(lineas + _bloque_senales(encontradas))


def texto_reinicio(motivo: str, encontradas: Sequence[Senal]) -> str:
    lineas = ["Catálogo del bar",
              f"Se reinició la lista de productos conocidos porque {motivo}. "
              "Hoy no se avisan cambios; se vuelven a comparar desde la próxima revisión."]
    return "\n".join(lineas + _bloque_senales(encontradas))


def texto_falla(dia: date, causa: str) -> str:
    return (
        f"No se pudo revisar el catálogo del bar el {dia_mes(dia)}.\n"
        f"Causa: {causa}.\n"
        "El reporte no depende de esta revisión. Los cambios saldrán cuando una revisión salga bien. "
        "Revise el registro del flujo."
    )


def partir(texto: str, largo: int = LARGO_MENSAJE) -> list[str]:
    """Trozos de `largo` caracteres como máximo, cortando entre líneas. Telegram no admite más."""
    partes: list[str] = []
    actual = ""
    for linea in texto.split("\n"):
        candidata = f"{actual}\n{linea}" if actual else linea
        if len(candidata) <= largo:
            actual = candidata
            continue
        if actual:
            partes.append(actual)
        while len(linea) > largo:
            partes.append(linea[:largo])
            linea = linea[largo:]
        actual = linea
    partes.append(actual)
    return [p.strip("\n") for p in partes if p.strip()]


# ------------------------------------------------------------------ la lista de conocidos, cifrada


@dataclass(frozen=True)
class Estado:
    revisado: date  # día de Guatemala de la última revisión que terminó bien
    productos: dict[int, Producto]
    # Los productos nuevos que esperan su propuesta de apodos (004-b): id → en cuántas
    # ejecuciones se pidió sin lograrlo. Una lista guardada antes de A5-12 no la trae.
    apodos: dict[int, int] = field(default_factory=dict)


def _cifrador(token: str) -> Fernet:
    """La clave sale del token del bot con HKDF: así no hace falta otro secreto."""
    derivada = HKDF(algorithm=hashes.SHA256(), length=32, salt=b"audit-bot/catalogo",
                    info=b"lista de productos conocidos").derive(token.encode("utf-8"))
    return Fernet(base64.urlsafe_b64encode(derivada))


def guardar_estado(ruta: Path, token: str, estado: Estado) -> None:
    contenido = {
        "version": VERSION_ESTADO,
        "revisado": estado.revisado.isoformat(),
        "productos": [asdict(p) for _, p in sorted(estado.productos.items())],
        "apodos_pendientes": {str(i): n for i, n in sorted(estado.apodos.items())},
    }
    ruta.parent.mkdir(parents=True, exist_ok=True)
    # Entero o nada: si el proceso se corta a medias, queda la lista anterior y no una ilegible.
    temporal = ruta.with_name(ruta.name + ".tmp")
    temporal.write_bytes(_cifrador(token).encrypt(json.dumps(contenido, ensure_ascii=False).encode("utf-8")))
    os.replace(temporal, ruta)


def leer_estado(ruta: Path, token: str) -> tuple[Estado | None, str]:
    """La lista guardada, o `None` con el motivo por el que no se puede usar."""
    if not ruta.exists():
        return None, SIN_LISTA
    try:
        contenido = json.loads(_cifrador(token).decrypt(ruta.read_bytes()))
        if contenido["version"] != VERSION_ESTADO:
            return None, LISTA_ILEGIBLE
        productos = {p.producto_id: p for p in map(Producto.de_fila, contenido["productos"])}
        if not productos:
            return None, LISTA_ILEGIBLE
        apodos = {int(i): int(n) for i, n in contenido.get("apodos_pendientes", {}).items()}
        return Estado(date.fromisoformat(contenido["revisado"]), productos, apodos), ""
    except (OSError, InvalidToken, ValueError, KeyError, TypeError):
        return None, LISTA_ILEGIBLE


# ------------------------------------------------------------------ línea de comandos


def _argumentos(argv: list[str] | None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="python -m reporte.catalogo",
                                description="Avisa a Julio de los cambios del catálogo.")
    p.add_argument("--forzar", action="store_true", help="revisar aunque ya se haya revisado hoy")
    p.add_argument("--estado", type=Path, default=ESTADO, help="archivo cifrado con los productos conocidos")
    return p.parse_args(argv)


def _causa(error: Exception) -> str:
    return str(error) if isinstance(error, ErrorCatalogo) else causa_segura(error)


def _marcar_para_guardar(entorno: Mapping[str, str]) -> None:
    salida = entorno.get("GITHUB_OUTPUT")
    if salida:
        with open(salida, "a", encoding="utf-8") as f:
            f.write("guardar=true\n")


def cola_de_apodos(anterior: Estado | None, cambios: Sequence[Cambio], actuales: Catalogo) -> dict[int, int]:
    """Los productos que esperan apodos: los que ya esperaban y siguen activos, y los nuevos de hoy."""
    cola = {i: n for i, n in (anterior.apodos if anterior else {}).items() if i in actuales and actuales[i].activo}
    for cambio in cambios:
        if cambio.tipo == NUEVO and cambio.producto.activo:
            cola.setdefault(cambio.producto.producto_id, 0)
    return cola


def _enviar(telegram: Telegram, chat: str, textos_: Iterable[str]) -> None:
    for texto in textos_:
        telegram.enviar_mensaje(chat, texto)


def main(
    argv: list[str] | None = None,
    *,
    entorno: Mapping[str, str] | None = None,
    ahora: datetime | None = None,
    abrir: Callable[..., modulo_datos.Datos] = modulo_datos.abrir,
    cliente_http: httpx.Client | None = None,
    esperar: Callable[[float], object] = time.sleep,
    salida: TextIO | None = None,
) -> int:
    entorno = os.environ if entorno is None else entorno
    hoy = (ahora or datetime.now(GUATEMALA)).astimezone(GUATEMALA).date()
    args = _argumentos(argv)
    # Antes de leer la configuración: psycopg anota en DEBUG el servidor de cada intento de conexión y
    # httpx, en INFO, la URL con el token. Lo mismo que el diario y el PDF a pedido (auditoría A4a-11).
    silenciar_bibliotecas()

    token = entorno.get(TOKEN_ENV, "")
    # El único chat al que este módulo le escribe (CA-3). TELEGRAM_CHAT_IDS se lee solo para
    # comprobar que ese chat está en la lista de los que reciben datos: a los demás no les llega nada.
    admin = entorno.get(ADMIN_ENV, "").strip()
    chats = chats_con_datos(entorno)
    url = entorno.get(modulo_datos.URL_ENV, "")
    rol = entorno.get(modulo_datos.ROL_ENV, "")
    registro = Registro(salida or sys.stderr, [token, url, admin, *chats])

    faltan = [n for n, v in ((TOKEN_ENV, token), (ADMIN_ENV, admin)) if not v]
    if faltan:
        registro(f"catálogo: no se pudo revisar: falta la configuración de Telegram: {', '.join(faltan)}.")
        return FALLO
    telegram = Telegram(token, cliente=cliente_http, esperar=esperar)
    if not admin_recibe_datos(admin, chats):
        negar(telegram, admin, CATALOGO_NEGADO, registro)
        return FALLO

    try:
        anterior, motivo = leer_estado(args.estado, token)
        if anterior is not None and anterior.revisado == hoy and not args.forzar:
            registro("catálogo: ya se revisó hoy; no se repite.")
            return SALIO_BIEN

        with abrir(url or None, rol or None, esperar=esperar) as abiertos:
            actuales = leer_catalogo(abiertos)

        cambios = comparar(anterior.productos, actuales) if anterior is not None else []
        encontradas = senales(actuales)
        registro(f"catálogo: {len(cambios)} cambios, {len(encontradas)} señales")

        if anterior is None:
            _enviar(telegram, admin, partir(texto_reinicio(motivo, encontradas)))
        elif cambios or encontradas:
            _enviar(telegram, admin, partir(texto_aviso(cambios, encontradas, anterior.revisado)))

        # Solo ahora: si el aviso no salió, la lista anterior se queda y se vuelve a avisar.
        guardar_estado(args.estado, token, Estado(hoy, actuales, cola_de_apodos(anterior, cambios, actuales)))
        _marcar_para_guardar(entorno)
    except Exception as error:  # noqa: BLE001 — cualquier falla avisa a Julio, sin traza (R7)
        causa = _causa(error)
        registro(f"catálogo: no se pudo revisar: {causa}.")
        try:
            telegram.enviar_mensaje(admin, texto_falla(hoy, causa))
            registro("catálogo: se avisó a Julio.")
        except Exception as error_aviso:  # noqa: BLE001 — una traza podría mostrar la URL con el token
            registro(f"catálogo: también falló el aviso a Julio: {_causa(error_aviso)}.")
        return FALLO
    return SALIO_BIEN


if __name__ == "__main__":
    sys.exit(main())
