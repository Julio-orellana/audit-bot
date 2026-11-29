"""Todo el texto del reporte: dinero, fechas, horas y frases (002 `plan.md` §4).

Reglas (002 `spec.md` §5 y R1):

* **Ninguna cifra de negocio se calcula aquí.** Todas llegan hechas desde
  `db/consultas/*.sql` (sumas, diferencias, porcentajes y totales). Este
  módulo solo les da formato y elige la frase. Lo único que cuenta son
  elementos de una lista para mostrarlos («y 3 más», «2 ventas con el
  reloj mal puesto»).
* **Sin depender del *locale*.** Los nombres de días y meses, el separador
  de miles y «a. m.» / «p. m.» están escritos aquí; nada usa `locale` ni
  `strftime`.
* **Dinero:** `Q1,234` si todas las cifras de un bloque son enteras; si
  alguna tiene centavos, todo el bloque va con dos decimales. Así lo que se
  ve cuadra al centavo.
* **Palabras prohibidas** (§5): ninguna frase de aquí las usa, y el texto
  libre que llega de la base (motivos, notas, nombres) pasa por `limpiar`.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal

from reporte.fechas import DIAS, GUATEMALA, MESES

MENOS = "−"  # «−», el signo menos (no el guion)
ESPACIO_FIJO = " "  # para que «a. m.» no se parta en dos líneas

# 002 spec §5. Se buscan sin distinguir mayúsculas ni tildes.
PALABRAS_PROHIBIDAS = (
    "merma", "discrepancia", "alerta", "ajuste", "stock",
    "snapshot", "sku", "teorico", "derivado", "factor",
)

# Mientras no exista el bot, «y N más» remite a Audit App (plan §4). Sin
# nombrar una sección: los faltantes y los registros atrasados no están en
# «Correcciones» (revisión de Julio a las muestras, 29/11/2026).
DONDE_VER_MAS = "véalos en Audit App"

GASTOS_NO_INCLUIDOS = "No incluye sueldos, alquiler, luz ni otros gastos del negocio."
AL_COSTO = "Se cuenta a lo que le costó el producto, no al precio de venta."


# ------------------------------------------------------------------ palabras prohibidas

_ORIGEN = "ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç"
_DESTINO = "AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc"
_SIN_TILDES = str.maketrans(_ORIGEN, _DESTINO)

# Lo que se pone en lugar de una palabra prohibida dentro de un texto libre.
_REEMPLAZOS = {
    "merma": ("pérdida", "pérdidas"),
    "discrepancia": ("diferencia", "diferencias"),
    "alerta": ("aviso", "avisos"),
    "ajuste": ("corrección", "correcciones"),
    "stock": ("existencias", "existencias"),
    "snapshot": ("copia", "copias"),
    "sku": ("código", "códigos"),
    "teorico": ("del sistema", "del sistema"),
    "derivado": ("presentación", "presentaciones"),
    "factor": ("equivalencia", "equivalencias"),
}
_PALABRA_PROHIBIDA = re.compile(
    r"[a-z0-9]*(" + "|".join(PALABRAS_PROHIBIDAS) + r")[a-z0-9]*", re.ASCII
)


def normalizar(texto: str) -> str:
    """Minúsculas y sin tildes, carácter por carácter (mide lo mismo que el original)."""
    sin_tildes = texto.translate(_SIN_TILDES)
    return "".join(c.lower() if len(c.lower()) == 1 else c for c in sin_tildes)


def prohibidas_en(texto: str) -> list[str]:
    """Las palabras prohibidas que aparecen en `texto` (sin distinguir mayúsculas ni tildes)."""
    plano = normalizar(texto)
    return [p for p in PALABRAS_PROHIBIDAS if p in plano]


def limpiar(texto: str | None) -> str:
    """Texto libre de la base sin palabras prohibidas; el resto queda igual.

    Lo escribe el personal del bar (un motivo, una nota) y puede decir, por
    ejemplo, «merma por rotura». Se cambia la palabra entera por su término
    sencillo, con la misma mayúscula inicial.
    """
    if not texto:
        return ""
    plano = normalizar(texto)
    partes: list[str] = []
    ultimo = 0
    for encontrada in _PALABRA_PROHIBIDA.finditer(plano):
        original = texto[encontrada.start():encontrada.end()]
        singular, plural = _REEMPLAZOS[encontrada.group(1)]
        nuevo = plural if encontrada.group(0).endswith("s") and encontrada.group(0) != "stock" else singular
        if original.isupper() and len(original) > 1:
            nuevo = nuevo.upper()
        elif original[:1].isupper():
            nuevo = nuevo[:1].upper() + nuevo[1:]
        partes += [texto[ultimo:encontrada.start()], nuevo]
        ultimo = encontrada.end()
    partes.append(texto[ultimo:])
    return "".join(partes).strip()


# ------------------------------------------------------------------ dinero y números


def _decimal(valor: object) -> Decimal:
    if isinstance(valor, Decimal):
        return valor
    if isinstance(valor, (int, str)) and not isinstance(valor, bool):
        return Decimal(valor)
    raise TypeError(f"Se esperaba una cantidad de dinero (Decimal), no {type(valor).__name__}.")


def con_centavos(*valores: object) -> bool:
    """Si alguna cifra del bloque tiene centavos (entonces todo el bloque los lleva)."""
    return any(
        (d := _decimal(v)) != d.to_integral_value() for v in valores if v is not None
    )


def dinero(valor: object, centavos: bool | None = None) -> str:
    """`Q1,234` o `Q1,234.50`; los negativos con el signo menos: `−Q50`.

    `centavos=None` decide solo con esta cifra; en un bloque se pasa lo que
    diga `con_centavos` de todas sus cifras.
    """
    d = _decimal(valor)
    if centavos is None:
        centavos = con_centavos(d)
    cifra = f"{abs(d):,.2f}" if centavos else f"{abs(d):,.0f}"
    return f"{MENOS if d < 0 else ''}Q{cifra}"


def resta(valor: object, centavos: bool | None = None) -> str:
    """Una cifra que se resta en la cuenta: `− Q309`."""
    return f"{MENOS} {dinero(valor, centavos)}"


def porcentaje(valor: int) -> str:
    """`+12%`, `−5%` o `0%` (el porcentaje llega redondeado desde SQL)."""
    if valor > 0:
        return f"+{valor}%"
    if valor < 0:
        return f"{MENOS}{abs(valor)}%"
    return "0%"


def entero(valor: int) -> str:
    return f"{MENOS if valor < 0 else ''}{abs(int(valor)):,}"


def plural(n: int, singular: str, plural_: str) -> str:
    return singular if n == 1 else plural_


# ------------------------------------------------------------------ fechas y horas


def _dia_local(instante: datetime) -> date:
    return instante.astimezone(GUATEMALA).date()


def fecha_larga(dia: date) -> str:
    """«Miércoles 18 de noviembre de 2026»."""
    texto = f"{DIAS[dia.weekday()]} {dia.day} de {MESES[dia.month - 1]} de {dia.year}"
    return texto[0].upper() + texto[1:]


def dia_mes(dia: date) -> str:
    """«jueves 19 de noviembre»."""
    return f"{DIAS[dia.weekday()]} {dia.day} de {MESES[dia.month - 1]}"


def dia_corto(dia: date, referencia: date | None = None) -> str:
    """«lunes 16». Con otra referencia de mes o de año, los agrega: «viernes 30 de octubre»."""
    texto = f"{DIAS[dia.weekday()]} {dia.day}"
    if referencia is not None and (dia.month, dia.year) != (referencia.month, referencia.year):
        texto += f" de {MESES[dia.month - 1]}"
        if dia.year != referencia.year:
            texto += f" de {dia.year}"
    return texto


def hora(instante: datetime) -> str:
    """«11:48 p. m.» en la hora de Guatemala, sin depender del equipo."""
    if instante.utcoffset() is None:
        raise ValueError("La hora necesita su zona horaria.")
    local = instante.astimezone(GUATEMALA)
    h12 = local.hour % 12 or 12
    sufijo = "a." if local.hour < 12 else "p."
    return f"{h12}:{local.minute:02d}{ESPACIO_FIJO}{sufijo}{ESPACIO_FIJO}m."


def _sin_sufijo(texto_hora: str) -> str:
    return texto_hora.split(ESPACIO_FIJO, 1)[0]


def rango_horas(primero: datetime, ultimo: datetime, dia_reporte: date) -> str:
    """«a las 9:10 a. m.» o «entre las 11:02 y las 11:52 a. m.», con el día delante.

    Devuelve la frase completa del momento: «El martes 25 a las 9:10 a. m.».
    """
    d1, d2 = _dia_local(primero), _dia_local(ultimo)
    h1, h2 = hora(primero), hora(ultimo)
    if d1 != d2:
        return f"Entre el {dia_corto(d1, dia_reporte)} a las {h1} y el {dia_corto(d2, dia_reporte)} a las {h2}"
    dia = f"El {dia_corto(d1, dia_reporte)}"
    if h1 == h2:
        return f"{dia} a las {h1}"
    if h1[-5:] == h2[-5:]:  # mismo «a. m.» o «p. m.»
        return f"{dia}, entre las {_sin_sufijo(h1)} y las {h2}"
    return f"{dia}, entre las {h1} y las {h2}"


def _a_las(momento: datetime, dia_reporte: date) -> str:
    """«a las 11:48 p. m.», o «el lunes 16 a las …» si fue otro día."""
    dia = _dia_local(momento)
    if dia == dia_reporte:
        return f"a las {hora(momento)}"
    return f"el {dia_corto(dia, dia_reporte)} a las {hora(momento)}"


# ------------------------------------------------------------------ frases de «Para revisar»


def _punto(texto: str) -> str:
    """Cierra la frase con un punto, sin duplicar el de «p. m.»."""
    return texto if texto.endswith(".") else texto + "."


def _quien(nombre: str | None) -> str:
    return nombre or "alguien sin usuario"


def _cita(texto: str | None) -> str:
    """«texto», sin el punto final (lo pone la frase)."""
    limpio = limpiar(texto).rstrip(" .")
    return f"«{limpio}»" if limpio else ""


def _fecha_iso(valor: object) -> date | None:
    if isinstance(valor, date):
        return valor
    if isinstance(valor, str):
        try:
            return date.fromisoformat(valor[:10])
        except ValueError:
            return None
    return None


_REGISTROS = {  # (con artículo, plural)
    "venta": ("una venta", "ventas"),
    "merma": ("una pérdida", "pérdidas"),
    "ajuste": ("un faltante o sobrante confirmado", "faltantes o sobrantes confirmados"),
    "compra": ("una compra", "compras"),
    "conteo": ("un conteo", "conteos"),
    "salida": ("una salida", "salidas"),
    "otro": ("un registro", "registros"),
}
_UNO = {  # para «Una venta se registró…»
    "venta": "Una venta", "merma": "Una pérdida", "ajuste": "Un faltante o sobrante confirmado",
    "compra": "Una compra", "conteo": "Un conteo", "salida": "Una salida", "otro": "Un registro",
}


def _registro(detalle: Mapping) -> str:
    clave = (detalle or {}).get("registro")
    return clave if clave in _REGISTROS else "otro"


def _de_producto(producto: str | None) -> str:
    return f" de {limpiar(producto)}" if producto else ""


def _cuantos(cantidad: int | None, producto: str | None) -> str:
    """«3 Michelada», o solo el producto si no hay cantidad."""
    nombre = limpiar(producto) or "producto"
    return f"{entero(cantidad)} {nombre}" if cantidad is not None else nombre


def _valor_cambio(clave: str, valor: object, dia_reporte: date) -> str:
    if valor is None:
        return "nada"
    if clave in ("precio_venta_unitario", "costo_unitario_snapshot"):
        try:
            return dinero(Decimal(str(valor)))
        except Exception:
            return str(valor)
    if clave == "fecha":
        dia = _fecha_iso(valor)
        return dia_corto(dia, dia_reporte) if dia else str(valor)
    if clave == "tipo":
        return {"venta": "venta", "merma": "pérdida", "ajuste": "faltante o sobrante confirmado"}.get(
            str(valor), str(valor))
    if clave == "producto_nombre":
        return limpiar(str(valor))
    return str(valor)


def _cambios(detalle: Mapping, dia_reporte: date) -> str:
    antes = (detalle or {}).get("antes") or {}
    despues = (detalle or {}).get("despues") or {}
    claves = list((detalle or {}).get("cambios") or [])
    partes = []
    if "cantidad" in claves:
        a, d = antes.get("cantidad"), despues.get("cantidad")
        partes.append(f"de {a} a {d} {plural(d if isinstance(d, int) else 2, 'unidad', 'unidades')}")
    etiquetas = {
        "precio_venta_unitario": "el precio",
        "costo_unitario_snapshot": "el costo",
        "fecha": "la fecha",
        "producto_nombre": "el producto",
        "tipo": "el tipo",
    }
    for clave, etiqueta in etiquetas.items():
        if clave in claves:
            a = _valor_cambio(clave, antes.get(clave), dia_reporte)
            d = _valor_cambio(clave, despues.get(clave), dia_reporte)
            conector = ("del", "al") if clave == "fecha" else ("de", "a")
            partes.append(f"{etiqueta}, {conector[0]} {a} {conector[1]} {d}")
    return "; ".join(partes)


def frase_revisar(fila: Mapping, dia_reporte: date) -> str:
    """Una fila de `para_revisar.sql` en una frase completa (plan §4).

    `reloj_mal_puesto` no pasa por aquí: se agrupa en `frase_reloj`.
    """
    tipo = fila["tipo"]
    detalle = fila.get("detalle") or {}
    monto = fila.get("monto")
    entre_parentesis = f" ({dinero(monto)})" if monto is not None else ""
    quien = _quien(fila.get("quien"))
    cita = _cita(fila.get("motivo"))
    conteo = _fecha_iso(detalle.get("fecha_conteo")) or fila["dia"]
    del_conteo = f"del {dia_corto(conteo, dia_reporte)}"
    cantidad = fila.get("cantidad")
    producto = fila.get("producto")

    if tipo == "venta_eliminada":
        texto = (f"Se borró una venta de {_cuantos(cantidad, producto)}{entre_parentesis}. "
                 f"La borró {quien} {_a_las(fila['momento'], dia_reporte)}")
        return f"{texto} y escribió: {cita}." if cita else _punto(texto)

    if tipo == "registro_eliminado":
        registro = _REGISTROS[_registro(detalle)][0]
        if _registro(detalle) == "ajuste" and isinstance(cantidad, int) and cantidad < 0:
            registro, cantidad = "un sobrante confirmado", -cantidad
        elif _registro(detalle) == "ajuste":
            registro = "un faltante confirmado"
        que = _cuantos(cantidad, producto) if cantidad is not None else limpiar(producto) or "un producto"
        texto = (f"Se borró {registro} de {que}{entre_parentesis}. "
                 f"Lo hizo {quien} {_a_las(fila['momento'], dia_reporte)}")
        return f"{texto} y escribió: {cita}." if cita else _punto(texto)

    if tipo == "registro_editado":
        registro = _REGISTROS[_registro(detalle)][0]
        cambios = _cambios(detalle, dia_reporte)
        texto = f"Se cambió {registro}{_de_producto(producto)}"
        texto += f": {cambios}." if cambios else "."
        texto += f" Lo hizo {quien} {_a_las(fila['momento'], dia_reporte)}"
        return f"{texto}: {cita}." if cita else _punto(texto)

    if tipo == "faltante_sin_revisar":
        verbo = plural(cantidad or 0, "falta", "faltan")
        return (f"En el conteo {del_conteo} {verbo} {_cuantos(cantidad, producto)}{entre_parentesis}. "
                "Todavía no se ha revisado, por eso no está sumado en la pérdida.")

    if tipo == "sobrante_sin_revisar":
        verbo = plural(cantidad or 0, "sobra", "sobran")
        return f"En el conteo {del_conteo} {verbo} {_cuantos(cantidad, producto)}. Todavía no se ha revisado."

    if tipo == "faltante_descartado":
        texto = (f"Se revisó un faltante de {_cuantos(cantidad, producto)} {del_conteo} "
                 f"y se decidió no contarlo. Lo hizo {quien}")
        return f"{texto}: {cita}." if cita else _punto(texto)

    if tipo == "faltante_reducido":
        confirmadas = detalle.get("cantidad_confirmada")
        if confirmadas in (0, None):
            pero = "pero no se confirmó ninguno"
        else:
            pero = f"pero solo se {plural(confirmadas, 'confirmó', 'confirmaron')} {entero(confirmadas)}"
        texto = (f"En el conteo {del_conteo} {plural(cantidad or 0, 'faltaba', 'faltaban')} "
                 f"{_cuantos(cantidad, producto)}, {pero}. Lo hizo {quien}")
        return f"{texto}: {cita}." if cita else _punto(texto)

    if tipo == "revisar_de_nuevo":
        diferencia = detalle.get("diferencia")
        cual = "El faltante" if isinstance(diferencia, int) and diferencia < 0 else (
            "El sobrante" if isinstance(diferencia, int) and diferencia > 0 else "El conteo")
        return (f"{cual}{_de_producto(producto)} {del_conteo} cambió porque llegaron registros atrasados. "
                "Hay que volver a revisarlo.")

    # Un tipo nuevo que este código no conoce: se avisa igual, sin inventar.
    return f"Hay algo para revisar{_de_producto(producto)} {del_conteo}{entre_parentesis}."


def frase_reloj(filas: Sequence[Mapping]) -> str:
    """Todas las filas `reloj_mal_puesto` en una sola frase (plan §4)."""
    cuantas: dict[str, int] = {}
    for fila in filas:
        clave = _registro(fila.get("detalle") or {})
        cuantas[clave] = cuantas.get(clave, 0) + 1
    if len(filas) == 1:
        return f"{_UNO[next(iter(cuantas))]} se registró con la hora de la computadora mal puesta."
    partes = [
        f"1 {_REGISTROS[clave][0].split(' ', 1)[1]}" if n == 1 else f"{n} {_REGISTROS[clave][1]}"
        for clave, n in cuantas.items()
    ]
    lista = partes[0] if len(partes) == 1 else ", ".join(partes[:-1]) + " y " + partes[-1]
    return f"{lista} se registraron con la hora de la computadora mal puesta."


def frase_tardio(fila: Mapping, dia_reporte: date) -> str:
    """Una fila de `registros_tardios.sql` (plan §4, `registro_tardio`)."""
    cuando = rango_horas(fila["primero"], fila["ultimo"], dia_reporte)
    quien = _quien(fila.get("registrado_por"))
    n = fila["registros"]
    del_dia = f"del {dia_corto(fila['fecha'], dia_reporte)}"
    monto = dinero(fila["monto"])
    if fila["tipo"] == "venta":
        que = "una venta" if n == 1 else f"{entero(n)} ventas"
        llegaron = ("Llegó después del reporte de ese día, así que no aparece en él." if n == 1 else
                    "Llegaron después del reporte de ese día, así que no aparecen en él.")
    else:
        que = "una pérdida" if n == 1 else f"{entero(n)} pérdidas"
        llegaron = "Llegó después del reporte de ese día." if n == 1 else "Llegaron después del reporte de ese día."
    return f"{cuando}, {quien} registró {que} {del_dia} ({monto}). {llegaron}"


def ordenar_revisar(para_revisar: Iterable[Mapping], tardios: Iterable[Mapping], dia_reporte: date) -> list[str]:
    """Las frases de «Para revisar» en el orden del plan §4.

    Borrados y cambios → registros atrasados (por monto) → descartados y
    reducidos → faltantes sin revisar (por monto) → revisar de nuevo → reloj.
    Dentro de cada grupo se respeta el orden que ya trae SQL (`orden` de
    `para_revisar.sql`, `monto` ↓ de `registros_tardios.sql`).
    """
    filas = sorted(para_revisar, key=lambda f: f["orden"])
    reloj = [f for f in filas if f["tipo"] == "reloj_mal_puesto"]
    resto = [f for f in filas if f["tipo"] != "reloj_mal_puesto"]
    frases = [frase_revisar(f, dia_reporte) for f in resto if f["prioridad"] <= 1]
    frases += [frase_tardio(f, dia_reporte) for f in tardios]
    frases += [frase_revisar(f, dia_reporte) for f in resto if f["prioridad"] > 1]
    if reloj:
        frases.append(frase_reloj(reloj))
    return frases


# ------------------------------------------------------------------ contenido del PDF diario


@dataclass(frozen=True)
class Renglon:
    texto: str
    valor: str
    tono: str = "normal"  # normal | rojo | gris | verde


@dataclass(frozen=True)
class ContenidoDiario:
    """Todo lo que lleva el PDF del día, ya escrito. `pdf.py` solo lo acomoda."""

    dia: date
    titulo: str
    fecha_larga: str
    muestra: str | None  # sello «MUESTRA…» en las muestras con datos de prueba
    ganancia: str
    ganancia_negativa: bool
    perdida: str
    nota_ganancia: str
    nota_perdida: str
    sin_ventas: str | None
    vendio: str
    productos_y_comparacion: str
    tono_comparacion: str  # verde | rojo | gris
    calculo: list[Renglon]
    ganancia_renglon: Renglon
    gastos: str
    mas_vendido: list[tuple[str, str, str]]  # (producto, «10 vendidos», importe)
    perdidas_titulo: str
    perdidas: list[Renglon]
    perdidas_vacio: str
    perdidas_nota: str
    revisar: list[str]
    pie: str
    pie_muestra: str | None
    leyenda: str = field(default="")  # texto corto para Telegram

    def resto_revisar(self, mostrados: int) -> str:
        quedan = len(self.revisar) - mostrados
        return f"Y {quedan} más: {DONDE_VER_MAS}." if quedan > 0 else ""

    def resto_perdidas(self, mostrados: int) -> str:
        quedan = len(self.perdidas) - mostrados
        return f"Y {quedan} más." if quedan > 0 else ""


def _comparacion(comparado: Mapping, dia: date) -> tuple[str, str]:
    productos = comparado["productos_vendidos"]
    texto = f"{entero(productos)} {plural(productos, 'producto', 'productos')}"
    pasado = f"el {DIAS[dia.weekday()]} pasado"
    if comparado["vendio_ant"] == 0:
        # «Q575 más que…» contra Q0 no dice nada (revisión de Julio, 29/11/2026).
        return f"{texto} · {pasado[0].upper()}{pasado[1:]} no hubo ventas registradas", "gris"
    dif = comparado["vendio_dif"]
    centavos = con_centavos(comparado["vendio"], dif)
    if dif == 0:
        return f"{texto} · igual que {pasado}", "gris"
    cuanto = dinero(abs(dif), centavos)
    texto += f" · {cuanto} {'más' if dif > 0 else 'menos'} que {pasado}"
    if comparado["vendio_pct"] is not None:  # nulo solo si ese día vendió Q0, que ya salió arriba
        texto += f" ({porcentaje(comparado['vendio_pct'])})"
    return texto, ("verde" if dif > 0 else "rojo")


def _renglones_perdidas(perdidas: Sequence[Mapping], confirmadas: Sequence[Mapping], dia: date,
                        centavos: bool) -> list[Renglon]:
    renglones = []
    for fila in perdidas:
        que = _cuantos(fila["cantidad"], fila["producto"])
        if fila["origen"] == "faltante_confirmado":
            # El motivo de un faltante confirmado lo escribe Audit App solo
            # («Ajuste confirmado por revisión de la discrepancia…»): no se muestra.
            faltaron = plural(fila["cantidad"], "faltó", "faltaron")
            texto = f"{que} que {faltaron} en el conteo (ya revisado)"
        else:
            motivo = limpiar(fila.get("motivo"))
            texto = f"{que}: {motivo}" if motivo else que
        renglones.append(Renglon(texto, dinero(fila["costo"], centavos), "rojo"))
    for fila in confirmadas:
        faltaron = plural(fila["cantidad"], "faltó", "faltaron")
        texto = (f"{_cuantos(fila['cantidad'], fila['producto'])} que {faltaron} en el conteo del "
                 f"{dia_corto(fila['fecha'], dia)}, confirmado este día (ya sumado a ese día)")
        renglones.append(Renglon(texto, dinero(fila["costo"], centavos), "gris"))
    return renglones


def armar_diario(leido: Mapping, dia: date, *, muestra: bool = False) -> ContenidoDiario:
    """Del resultado de las consultas (`generar.leer_diario`) al texto del PDF."""
    comparado = leido["comparado"]
    vendio, costo = comparado["vendio"], comparado["costo"]
    perdida, ganancia = comparado["perdida"], comparado["ganancia"]

    # Bloque principal: tarjetas, «Vendió en total» y la cuenta. Las mismas
    # cifras se ven en varios lugares, así que van con el mismo formato.
    centavos = con_centavos(vendio, costo, perdida, ganancia, comparado["vendio_dif"])

    sin_ventas = None
    if comparado["lineas_venta"] == 0:
        sin_ventas = (f"No hay ventas registradas para el {dia_corto(dia)}. "
                      "Si el bar abrió, puede que las ventas no hayan llegado al sistema.")
    comparacion, tono = _comparacion(comparado, dia)

    mas_vendido = leido["mas_vendido"]
    centavos_mv = con_centavos(*(f["importe"] for f in mas_vendido))
    filas_mv = [
        (limpiar(f["producto"]), f"{entero(f['cantidad'])} {plural(f['cantidad'], 'vendido', 'vendidos')}",
         dinero(f["importe"], centavos_mv))
        for f in mas_vendido
    ]

    perdidas, confirmadas = leido["perdidas"], leido["confirmadas"]
    centavos_p = con_centavos(perdida, *(f["costo"] for f in perdidas), *(f["costo"] for f in confirmadas))

    revisar = ordenar_revisar(leido["revisar"], leido["tardios"], dia)

    corte = leido["corte"]["ultimo_en_servidor"]
    if corte is None:
        pie = "Datos registrados en el sistema hasta ahora: todavía no hay ninguno."
    else:
        pie = (f"Datos registrados en el sistema hasta las {hora(corte)} del "
               f"{dia_mes(_dia_local(corte))}. Lo que se anote después para este día aparecerá "
               "en «Para revisar» del reporte de mañana.")

    n = len(revisar)
    para_revisar = "nada para revisar" if n == 0 else f"{n} {plural(n, 'cosa', 'cosas')} para revisar"
    leyenda = (f"{dia_corto(dia).capitalize()}: ganancia {dinero(ganancia, centavos)} · "
               f"pérdida {dinero(perdida, centavos)} · {para_revisar}")

    return ContenidoDiario(
        dia=dia,
        titulo="Reporte del día",
        fecha_larga=fecha_larga(dia),
        muestra="MUESTRA · datos de prueba" if muestra else None,
        ganancia=dinero(ganancia, centavos),
        ganancia_negativa=ganancia < 0,
        perdida=dinero(perdida, centavos),
        nota_ganancia="ya restado lo perdido",
        nota_perdida="producto quebrado o faltante",
        sin_ventas=sin_ventas,
        vendio=dinero(vendio, centavos),
        productos_y_comparacion=comparacion,
        tono_comparacion=tono,
        calculo=[
            Renglon("Lo que vendió", dinero(vendio, centavos)),
            Renglon("Menos lo que le costó ese producto", resta(costo, centavos)),
            Renglon("Menos lo que se perdió", resta(perdida, centavos), "rojo"),
        ],
        ganancia_renglon=Renglon("Ganancia del día", dinero(ganancia, centavos),
                                 "rojo" if ganancia < 0 else "verde"),
        gastos=GASTOS_NO_INCLUIDOS,
        mas_vendido=filas_mv,
        perdidas_titulo=f"Lo que se perdió ({dinero(perdida, centavos_p)})",
        perdidas=_renglones_perdidas(perdidas, confirmadas, dia, centavos_p),
        perdidas_vacio="Este día no se registró nada perdido.",
        perdidas_nota=AL_COSTO,
        revisar=revisar,
        pie=pie,
        pie_muestra=("Muestra hecha con datos de prueba, para revisar el diseño. No son datos del bar."
                     if muestra else None),
        leyenda=leyenda,
    )


def nombre_archivo(dia: date) -> str:
    """`reporte-AAAA-MM-DD.pdf` (spec §2)."""
    return f"reporte-{dia.isoformat()}.pdf"
