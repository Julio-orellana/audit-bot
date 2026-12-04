"""Todo el texto del reporte: dinero, fechas, horas y frases (002 `plan.md` §4).

Reglas (002 `spec.md` §5 y R1):

* **Ninguna cifra de negocio se calcula aquí.** Todas llegan hechas desde
  `db/consultas/*.sql` (sumas, diferencias, porcentajes y totales). Este
  módulo solo les da formato y elige la frase. También llegan hechos los
  conteos y los destacados que se imprimen (auditoría A4b-16): cuántos
  asuntos hay para revisar (`asuntos_para_revisar.sql`), cuántos días no
  tuvieron ventas y cuál fue el mejor y el peor día (`resumen_por_dia.sql`)
  y cuál fue la mejor semana (`resumen_por_semana.sql`). Lo único que se
  cuenta aquí son elementos de una lista para acomodarlos en la página
  («y 3 más») y los registros de una misma frase («2 ventas con el reloj
  mal puesto»).
* **Sin depender del *locale*.** Los nombres de días y meses, el separador
  de miles y «a. m.» / «p. m.» están escritos aquí; nada usa `locale` ni
  `strftime`.
* **Dinero:** `Q1,234` si todas las cifras de un bloque son enteras; si
  alguna tiene centavos, todo el bloque va con dos decimales. Así lo que se
  ve cuadra al centavo.
* **Palabras prohibidas** (§5): ninguna frase de aquí las usa, y el texto
  libre que llega de la base (motivos, notas, nombres) pasa por `limpiar`.
* **Estilo** (005 spec, «Estilo de los PDF», 2/12/2026): ningún texto del PDF
  lleva comillas angulares, ni las que vengan escritas en la base; los
  títulos, los rótulos de las cifras y los avisos van en mayúsculas.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from reporte.fechas import DIAS, GUATEMALA, MESES
from reporte.periodos import Periodo, periodo
from reporte.periodos import nombre_archivo as nombre_archivo_periodo

MENOS = "−"  # «−», el signo menos (no el guion)
ESPACIO_FIJO = " "  # para que «a. m.» no se parta en dos líneas
SUBE, BAJA = "▲", "▼"  # en la comparación de la tarjeta VENDIÓ (Montserrat los tiene)

# 002 spec §5. Se buscan sin distinguir mayúsculas ni tildes.
PALABRAS_PROHIBIDAS = (
    "merma", "discrepancia", "alerta", "ajuste", "stock",
    "snapshot", "sku", "teorico", "derivado", "factor",
)

# Mientras no exista el bot, «y N más» remite a Audit App (plan §4). Sin
# nombrar una sección: los faltantes y los registros atrasados no están en
# «Correcciones» (revisión de Julio a las muestras, 29/11/2026).
DONDE_VER_MAS = "véalos en Audit App"

# Donde iría el monto de un faltante que la base no pudo valorar (001 T42; A14).
SIN_VALORAR = "(sin valorar)"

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


def sin_comillas(texto: str) -> str:
    """Sin comillas angulares: ningún texto del PDF las lleva (005 spec, 2/12/2026)."""
    return texto.replace("«", "").replace("»", "")


def limpiar(texto: str | None) -> str:
    """Texto libre de la base sin palabras prohibidas ni comillas angulares; el resto queda igual.

    Lo escribe el personal del bar (un motivo, una nota) y puede decir, por
    ejemplo, «merma por rotura». Se cambia la palabra entera por su término
    sencillo, con la misma mayúscula inicial.
    """
    if not texto:
        return ""
    texto = sin_comillas(texto)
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
    return sin_comillas(nombre or "") or "alguien sin usuario"


def _cita(texto: str | None) -> str:
    """Lo que escribió la persona, tal cual y sin el punto final (lo pone la frase)."""
    return limpiar(texto).rstrip(" .")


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
            str(valor), sin_comillas(str(valor)))
    return limpiar(str(valor))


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
        # Monto nulo en una discrepancia: no se pudo valorar (CONTRATO §2.7). No es Q0.
        valor = entre_parentesis or f" {SIN_VALORAR}"
        return (f"En el conteo {del_conteo} {verbo} {_cuantos(cantidad, producto)}{valor}. "
                "Todavía no se ha revisado, por eso no está sumado en la pérdida.")

    if tipo == "sobrante_sin_revisar":
        verbo = plural(cantidad or 0, "sobra", "sobran")
        return f"En el conteo {del_conteo} {verbo} {_cuantos(cantidad, producto)}. Todavía no se ha revisado."

    if tipo == "faltante_descartado":
        texto = (f"Se revisó un faltante de {_cuantos(cantidad, producto)} {del_conteo} "
                 f"y se decidió no contarlo. Lo hizo {quien}")
        return f"{texto}: {cita}." if cita else _punto(texto)

    if tipo == "faltante_reducido":
        # Auditoría A1 (A09): la frase dice dos hechos y no los une. Lo que
        # faltaba es contra el conteo original, y lo confirmado es lo que
        # quedó al cerrarlo. La diferencia pudo salir del recálculo por
        # registros atrasados y no de una decisión de quien lo cerró: la
        # base no guarda cuál de las dos fue. Por eso no dice «pero», ni
        # «solo», ni que alguien lo redujo; quién lo cerró va aparte.
        confirmadas = detalle.get("cantidad_confirmada")
        if confirmadas in (0, None):
            al_cerrarlo = "al cerrarlo no se confirmó ninguno"
        else:
            al_cerrarlo = (f"al cerrarlo se {plural(confirmadas, 'confirmó', 'confirmaron')} "
                           f"{entero(confirmadas)}")
        texto = (f"En el conteo {del_conteo} {plural(cantidad or 0, 'faltaba', 'faltaban')} "
                 f"{_cuantos(cantidad, producto)}; {al_cerrarlo}. Lo cerró {quien}")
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


# ------------------------------------------------------------------ contenido del PDF (diseño del 29/11/2026)

DIAS_CORTOS = ("Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom")

TITULOS = {"diario": "REPORTE DEL DÍA", "semanal": "REPORTE DE LA SEMANA", "mensual": "REPORTE DEL MES",
           "general": "REPORTE GENERAL"}
_NOMBRE = {"diario": "Reporte del día", "semanal": "Reporte de la semana", "mensual": "Reporte del mes",
           "general": "Reporte general"}
_ESTE = {"diario": "Este día", "semanal": "Esta semana", "mensual": "Este mes", "general": "En estos días"}
_ESTE_MINUSCULA = {"diario": "este día", "semanal": "esta semana", "mensual": "este mes",
                   "general": "en estos días"}
_GRAFICO = {
    "diario": "VENTAS DE LOS ÚLTIMOS 7 DÍAS",
    "semanal": "VENTAS DE CADA DÍA DE LA SEMANA",
    "mensual": "VENTAS DE CADA DÍA DEL MES",
    "general": "VENTAS DE CADA DÍA",
}
_GRAFICO_POR_SEMANA = "VENTAS DE CADA SEMANA"
MAX_BARRAS = 14  # el general: con más días, el gráfico va en columnas, como el mensual

MAX_IMPORTANTE = 3  # frases de «Para revisar» en la página 1 (spec §3)
NADA_PENDIENTE = "NADA PENDIENTE DE REVISAR"
SIN_VENTAS = "SIN VENTAS REGISTRADAS"  # el título del aviso
SELLO_MUESTRA = "MUESTRA · datos de prueba"
PIE_MUESTRA = "Muestra hecha con datos de prueba, para revisar el diseño. No son datos del bar."
INICIO_PIE = "Datos registrados en el sistema hasta"


@dataclass(frozen=True)
class Tarjeta:
    titulo: str
    valor: str
    nota: str  # la línea de apoyo de debajo
    rojo: bool
    simbolo: str  # lo que va en el cuadro azul de la barra: «Q», «+» o «−»


@dataclass(frozen=True)
class Fila:
    """Una fila de tabla, ya escrita. `tono` gris = fila secundaria; fuerte = total de un grupo (PDF a pedido)."""

    celdas: tuple[str, ...]
    tono: str = "normal"  # normal | gris | fuerte


@dataclass(frozen=True)
class Punto:
    """Un día del gráfico: lo que vendió según `resumen_por_dia`, tal cual (R1).

    Diario y semanal: una barra horizontal con `etiqueta` a la izquierda y
    `monto` al final. Mensual: una columna; `etiqueta` solo en los días 1, 8,
    15, 22 y 29, y `nota` («Vie 20») con `monto` encima solo en el mejor y
    el peor día.
    """

    etiqueta: str
    vendio: Decimal  # solo para el largo de la barra
    monto: str
    resaltado: bool = False  # en menta: el día del reporte (diario) o el mejor día (semanal y mensual)
    nota: str = ""  # el mensual: la fecha corta del mejor y del peor día


@dataclass(frozen=True)
class Porcion:
    """Una categoría de la página 2: el monto se muestra como lo da la consulta (R1)."""

    categoria: str
    monto: str
    valor: Decimal  # categoria_importe, solo para el largo de la barra


@dataclass(frozen=True)
class Contenido:
    """Todo lo que lleva el PDF, ya escrito. `pdf.py` solo lo acomoda."""

    tipo: str
    periodo: Periodo
    titulo: str  # «REPORTE DEL DÍA»
    periodo_texto: str  # «Miércoles 18 de noviembre de 2026»
    titulo_corto: str  # para el encabezado de las páginas 2 a 4
    muestra: str | None  # sello «MUESTRA · datos de prueba»
    sin_ventas: str | None
    tarjetas: tuple[Tarjeta, ...]
    calculo: tuple[tuple[str, str], ...]  # (etiqueta, cifra): vendió, costo, perdido, ganancia
    ganancia_negativa: bool
    perdida_rojo: bool  # la pérdida va en rojo si no es cero
    gastos: str
    grafico_titulo: str
    grafico: tuple[Punto, ...]
    destacados: tuple[str, ...]  # mejor y peor día (semanal y mensual)
    revisar: tuple[str, ...]
    asuntos: int  # cuántos asuntos hay para revisar, según `asuntos_para_revisar.sql`: el número que se imprime
    mas_vendido: tuple[Fila, ...]
    mas_vendido_vacio: str
    menos_vendido: tuple[Fila, ...]
    menos_vendido_vacio: str
    categorias: tuple[Porcion, ...]
    categorias_vacio: str
    se_acaba: tuple[Fila, ...]
    se_acaba_vacio: str
    se_acaba_nota: str
    perdidas_titulo: str
    perdidas: tuple[Fila, ...]
    perdidas_vacio: str
    perdidas_nota: str
    pie: str
    pie_muestra: str | None
    leyenda: str  # texto corto para Telegram
    nombre_archivo: str
    en_columnas: bool = False  # el gráfico: columnas (mensual) o barras horizontales
    # Solo el general: (cifra, si va en rojo) del período anterior, debajo de cada una de `calculo`.
    anterior: tuple[tuple[str, bool], ...] = ()
    sin_comparacion: str = ""  # solo el general: la línea que va en lugar de `anterior`

    @property
    def dia(self) -> date:
        return self.periodo.hasta

    def importante(self) -> list[str]:
        """Lo que va en el recuadro «Lo más importante» de la página 1."""
        if not self.revisar:
            return [NADA_PENDIENTE]
        return list(self.revisar[:MAX_IMPORTANTE])

    def remite_a_pagina_4(self) -> str:
        """La remisión cuando en la página 1 no cupieron todos. El número es el de la consulta."""
        return f"Vea los {self.asuntos} en la página 4." if len(self.revisar) > MAX_IMPORTANTE else ""


def resto(total: int, mostrados: int) -> str:
    """«Y N más: véalos en Audit App.» (plan §4), o nada si se mostró todo."""
    quedan = total - mostrados
    return f"Y {quedan} más: {DONDE_VER_MAS}." if quedan > 0 else ""


def _capital(texto: str) -> str:
    return texto[:1].upper() + texto[1:]


def rango_largo(desde: date, hasta: date) -> str:
    """«del lunes 16 al domingo 22 de noviembre de 2026» (con mes y año donde hacen falta)."""
    if desde.year != hasta.year:
        inicio = f"{dia_mes(desde)} de {desde.year}"
    elif desde.month != hasta.month:
        inicio = dia_mes(desde)
    else:
        inicio = dia_corto(desde)
    return f"del {inicio} al {dia_mes(hasta)} de {hasta.year}"


def _mes(dia: date) -> str:
    return MESES[dia.month - 1]


def _periodo_texto(p: Periodo) -> str:
    if p.tipo == "diario":
        return fecha_larga(p.hasta)
    if p.tipo in ("semanal", "general"):
        return _capital(rango_largo(p.desde, p.hasta))
    return f"{_capital(_mes(p.hasta))} de {p.hasta.year}"


def _periodo_corto(p: Periodo, periodo_texto: str) -> str:
    """Para el encabezado de las páginas 2 a 4. El general va en números: un rango largo no cabe en palabras."""
    if p.tipo == "general":
        desde, hasta = (f"{d.day}/{d.month}/{d.year}" for d in (p.desde, p.hasta))
        return f"del {desde} al {hasta}"
    return periodo_texto[:1].lower() + periodo_texto[1:]


def _anterior(p: Periodo) -> tuple[str, str]:
    """Cómo se nombra el período anterior: («que el miércoles pasado», «El miércoles pasado»)."""
    if p.tipo == "diario":
        nombre = f"el {DIAS[p.hasta.weekday()]} pasado"
        return f"que {nombre}", _capital(nombre)
    if p.tipo == "semanal":
        return "que la semana anterior", "La semana anterior"
    if p.tipo == "general":
        return f"que en los {p.dias} días anteriores", f"En los {p.dias} días anteriores"
    return f"que en {_mes(p.hasta_ant)}", f"En {_mes(p.hasta_ant)}"


SIN_COMPARACION_HOY = "Sin comparación: el período incluye hoy, que todavía no termina."


def _comparacion(comparado: Mapping, p: Periodo, anterior_completo: bool = True, incluye_hoy: bool = False) -> str:
    productos = comparado["productos_vendidos"]
    texto = f"{entero(productos)} {plural(productos, 'producto', 'productos')}"
    if incluye_hoy:
        return texto  # lo dice `SIN_COMPARACION_HOY`, debajo de la cuenta
    if not anterior_completo:
        return f"{texto} · no hay datos completos de los {p.dias} días anteriores"
    que, nombre = _anterior(p)
    if comparado["vendio_ant"] == 0:
        # «Q575 más que…» contra Q0 no dice nada (revisión de Julio, 29/11/2026).
        return f"{texto} · {nombre} no hubo ventas registradas"
    dif = comparado["vendio_dif"]
    if dif == 0:
        return f"{texto} · igual {que}"
    centavos = con_centavos(comparado["vendio"], dif)
    flecha = SUBE if dif > 0 else BAJA  # el signo de `vendio_dif` de la consulta: no se resta nada aquí
    texto += f" · {flecha}{ESPACIO_FIJO}{dinero(abs(dif), centavos)} {'más' if dif > 0 else 'menos'} {que}"
    # Nulo es «no comparable»: el anterior vendió Q0 (ya salió arriba) o, desde la 1.3.0, el
    # porcentaje no cabe en integer (A10). Se omite, sin decir por cuál de los dos falta.
    if comparado["vendio_pct"] is not None:
        texto += f" ({porcentaje(comparado['vendio_pct'])})"
    return texto


def _sin_ventas(p: Periodo) -> str:
    if p.tipo == "diario":
        cuando = f"el {dia_corto(p.hasta)}"
    elif p.tipo == "semanal":
        cuando = f"la semana {rango_largo(p.desde, p.hasta)}"
    elif p.tipo == "general":
        cuando = f"el período {rango_largo(p.desde, p.hasta)}"
    else:
        cuando = f"{_mes(p.hasta)} de {p.hasta.year}"
    return (f"No hay ventas registradas para {cuando}. "
            "Si el bar abrió, puede que las ventas no hayan llegado al sistema.")


DIAS_GUIA_MES = (1, 8, 15, 22, 29)  # los únicos números de día bajo las columnas del mensual


def _marcada(filas: Sequence[Mapping], columna: str) -> Mapping | None:
    """La fila que la consulta marcó en `columna` (`mejor_dia`, `peor_dia`), o nada si no marcó ninguna.

    Cuál es el mejor día, cuál el peor y cómo se desempata lo decide `resumen_por_dia.sql`
    (auditoría A4b-16): aquí no se comparan importes.
    """
    return next((f for f in filas if f[columna]), None)


def _dia_abreviado(dia: date) -> str:
    return f"{DIAS_CORTOS[dia.weekday()]} {dia.day}"


def _semana_abreviada(desde: date, hasta: date) -> str:
    """«16 al 22 nov», «28 sep al 4 oct» o «30 nov»: los días que de verdad suma la semana."""
    fin = f"{hasta.day} {_mes(hasta)[:3]}"
    if desde == hasta:
        return fin
    return f"{desde.day} al {fin}" if desde.month == hasta.month else f"{desde.day} {_mes(desde)[:3]} al {fin}"


def _grafico_semanas(por_semana: Sequence[Mapping]) -> tuple[Punto, ...]:
    """Una barra por semana de `resumen_por_semana.sql`; resaltada, la que la consulta marca como la mejor."""
    centavos = con_centavos(*(f["vendio"] for f in por_semana))
    return tuple(Punto(_semana_abreviada(f["desde"], f["hasta"]), _decimal(f["vendio"]),
                       dinero(f["vendio"], centavos), bool(f["mejor_semana"])) for f in por_semana)


def _en_columnas(p: Periodo) -> bool:
    return p.tipo == "mensual" or (p.tipo == "general" and not p.por_semana and p.dias > MAX_BARRAS)


def _grafico(por_dia: Sequence[Mapping], p: Periodo) -> tuple[Punto, ...]:
    centavos = con_centavos(*(f["vendio"] for f in por_dia))
    # El diario muestra los últimos 7 días y resalta el del reporte: ahí no hay mejor ni peor día.
    con_destacados = p.tipo != "diario"
    puntos = []
    for fila in por_dia:
        dia = fila["fecha"]
        mejor, peor = (fila["mejor_dia"], fila["peor_dia"]) if con_destacados else (False, False)
        if _en_columnas(p):
            # El general puede empezar cualquier día: su guía es uno de cada siete, desde el primero.
            guia = dia.day in DIAS_GUIA_MES if p.tipo == "mensual" else (dia - p.desde).days % 7 == 0
            etiqueta = str(dia.day) if guia else ""
            nota = _dia_abreviado(dia) if mejor or peor else ""
        else:
            etiqueta, nota = _dia_abreviado(dia), ""
        resaltado = dia == p.hasta if p.tipo == "diario" else bool(mejor)
        puntos.append(Punto(etiqueta, _decimal(fila["vendio"]), dinero(fila["vendio"], centavos), resaltado, nota))
    return tuple(puntos)


def _destacados(por_dia: Sequence[Mapping], p: Periodo) -> tuple[str, ...]:
    """El mejor y el peor día, y los días sin ventas (spec §3 y §4).

    Todo llega de `resumen_por_dia.sql` (auditoría A4b-16): qué día es el mejor (`mejor_dia`), cuál
    el peor (`peor_dia`), cuáles no tuvieron ventas (`sin_ventas`) y cuántos son (`dias_sin_ventas`).
    Aquí solo se escriben.
    """
    if p.tipo == "diario" or not por_dia:
        return ()
    mejor, peor = _marcada(por_dia, "mejor_dia"), _marcada(por_dia, "peor_dia")
    frases = []
    if mejor is not None:
        frases.append(f"Mejor día: {dia_corto(mejor['fecha'], p.hasta)}, vendió {dinero(mejor['vendio'])}.")
    if peor is not None:
        frases.append(f"Peor día: {dia_corto(peor['fecha'], p.hasta)}, vendió {dinero(peor['vendio'])}.")
    n = por_dia[0]["dias_sin_ventas"]
    if n > 0 and mejor is not None:
        texto = f"{entero(n)} {plural(n, 'día', 'días')} sin ventas registradas"
        if n <= 3:  # cuántos nombres caben en la frase: es del diseño
            dias = [dia_corto(f["fecha"], p.hasta) for f in por_dia if f["sin_ventas"]]
            texto += ": " + (dias[0] if len(dias) == 1 else ", ".join(dias[:-1]) + " y " + dias[-1])
        frases.append(texto + ".")
    return tuple(frases)


def _filas_ventas(filas: Sequence[Mapping]) -> tuple[Fila, ...]:
    centavos = con_centavos(*(f["importe"] for f in filas))
    return tuple(Fila((limpiar(f["producto"]), entero(f["cantidad"]), dinero(f["importe"], centavos)))
                 for f in filas)


def _categorias(filas: Sequence[Mapping]) -> tuple[Porcion, ...]:
    """Una barra por categoría, de mayor a menor, con su `categoria_importe` (no se suma nada aquí)."""
    vistas: dict[object, Mapping] = {}
    for fila in filas:
        vistas.setdefault(fila["categoria_id"], fila)
    unicas = sorted(vistas.values(), key=lambda f: (-f["categoria_importe"], f["categoria"]))
    centavos = con_centavos(*(f["categoria_importe"] for f in unicas))
    porciones = tuple(Porcion(limpiar(f["categoria"]), dinero(f["categoria_importe"], centavos),
                              _decimal(f["categoria_importe"])) for f in unicas)
    return porciones


def _filas_existencias(filas: Sequence[Mapping], p: Periodo) -> tuple[Fila, ...]:
    resultado = []
    for f in filas:
        if f["ultimo_conteo_fecha"] is None:
            conteo = "Nunca se ha contado"
        else:
            conteo = f"{entero(f['ultimo_conteo_cantidad'])} ({dia_corto(f['ultimo_conteo_fecha'], p.hasta)})"
        quedan = entero(f["existencias"]) if f["existencias"] is not None else "—"
        resultado.append(Fila((limpiar(f["producto"]), quedan, conteo)))
    return tuple(resultado)


def motivo_perdida(fila: Mapping) -> str:
    if fila["origen"] == "faltante_confirmado":
        # El motivo de un faltante confirmado lo escribe Audit App solo
        # («Ajuste confirmado por revisión de la discrepancia…»): no se muestra.
        return "Faltó en el conteo (ya revisado)"
    return _capital(limpiar(fila.get("motivo"))) or "Sin motivo escrito"


def _filas_perdidas(perdidas: Sequence[Mapping], confirmadas: Sequence[Mapping], p: Periodo,
                    centavos: bool) -> tuple[Fila, ...]:
    filas = []
    for f in perdidas:
        filas.append(Fila((limpiar(f["producto"]), motivo_perdida(f), entero(f["cantidad"]),
                           dinero(f["costo"], centavos))))
    for f in confirmadas:
        motivo = (f"Faltó en el conteo del {dia_corto(f['fecha'], p.hasta)}; se confirmó "
                  f"{_ESTE_MINUSCULA[p.tipo]} y ya está sumado a ese día")
        filas.append(Fila((limpiar(f["producto"]), motivo, entero(f["cantidad"]), dinero(f["costo"], centavos)),
                          "gris"))
    return tuple(filas)


def _leyenda(p: Periodo, ganancia: str, perdida: str, n_revisar: int) -> str:
    para_revisar = ("nada para revisar" if n_revisar == 0 else
                    f"{n_revisar} {plural(n_revisar, 'cosa', 'cosas')} para revisar")
    if p.tipo == "diario":
        cuando = _capital(dia_corto(p.hasta))
    elif p.tipo == "semanal":
        cuando = f"Semana {rango_largo(p.desde, p.hasta)}"
    elif p.tipo == "general":
        cuando = _capital(rango_largo(p.desde, p.hasta))
    else:
        cuando = f"{_capital(_mes(p.hasta))} de {p.hasta.year}"
    return f"{cuando}: ganancia {ganancia} · pérdida {perdida} · {para_revisar}"


def nota_retraso(p: Periodo) -> str:
    """«Reporte del lunes 30 de noviembre · enviado con retraso» (solo el mensaje de Telegram)."""
    if p.tipo == "diario":
        cual = f"Reporte del {dia_mes(p.hasta)}"
    elif p.tipo == "semanal":
        cual = f"Reporte de la semana {rango_largo(p.desde, p.hasta)}"
    else:
        cual = f"Reporte de {_mes(p.hasta)} de {p.hasta.year}"
    return f"{cual} · enviado con retraso"


def leyenda_con_retraso(contenido: Contenido) -> str:
    """La leyenda de siempre, con la nota de retraso en la primera línea. El PDF no cambia."""
    return f"{nota_retraso(contenido.periodo)}\n{contenido.leyenda}"


def _pie(corte: Mapping, p: Periodo) -> str:
    instante = corte["ultimo_en_servidor"]
    if instante is None:
        return f"{INICIO_PIE} ahora: todavía no hay ninguno."
    texto = f"{INICIO_PIE} las {hora(instante)} del {dia_mes(_dia_local(instante))}."
    if p.tipo == "diario":
        return texto + " Lo que se anote después para este día aparecerá en PARA REVISAR del reporte de mañana."
    return texto + " Lo que se anote después aparecerá en PARA REVISAR de los próximos reportes."


def _cuenta_anterior(comparado: Mapping, centavos: bool) -> tuple[tuple[str, bool], ...]:
    """Las cuatro cifras del período anterior (`*_ant`), en el orden de la cuenta."""
    perdida, ganancia = comparado["perdida_ant"], comparado["ganancia_ant"]
    return ((dinero(comparado["vendio_ant"], centavos), False), (dinero(comparado["costo_ant"], centavos), False),
            (dinero(perdida, centavos), perdida != 0), (dinero(ganancia, centavos), ganancia < 0))


def armar(leido: Mapping, p: Periodo, *, muestra: bool = False) -> Contenido:
    """Del resultado de las consultas (`generar.leer`) al texto del PDF. Solo formato (R1)."""
    comparado = leido["comparado"]
    vendio, costo = comparado["vendio"], comparado["costo"]
    perdida, ganancia = comparado["perdida"], comparado["ganancia"]

    # Tarjetas y cuenta muestran las mismas cifras: van con el mismo formato.
    centavos = con_centavos(vendio, costo, perdida, ganancia, comparado["vendio_dif"])
    # El general compara las cuatro cifras, si ya terminó y el período anterior tiene datos completos.
    completo, incluye_hoy = leido.get("anterior_completo", True), leido.get("incluye_hoy", False)
    anterior, gastos = (), GASTOS_NO_INCLUIDOS
    if p.tipo == "general" and completo and not incluye_hoy and comparado["dias_con_datos_ant"] > 0:
        centavos = centavos or con_centavos(*(comparado[f"{m}_ant"] for m in ("vendio", "costo", "perdida", "ganancia")))
        anterior = _cuenta_anterior(comparado, centavos)
        gastos = f"Antes: {rango_largo(p.desde_ant, p.hasta_ant)}. {gastos}"
    periodo_texto = _periodo_texto(p)
    hubo_ventas = comparado["lineas_venta"] > 0
    no_hubo_ventas = f"{_ESTE[p.tipo]} no hubo ventas."

    perdidas, confirmadas = leido["perdidas"], leido["confirmadas"]
    centavos_p = con_centavos(perdida, *(f["costo"] for f in perdidas), *(f["costo"] for f in confirmadas))

    revisar = tuple(ordenar_revisar(leido["revisar"], leido["tardios"], p.hasta))
    asuntos = leido["asuntos"]  # el número que se imprime: lo cuenta `asuntos_para_revisar.sql`
    categorias = _categorias(leido["categorias"])
    if not hubo_ventas:
        categorias_vacio = no_hubo_ventas
    else:
        categorias_vacio = "No hay ventas con categoría registrada."
    menos_vendido = _filas_ventas(leido["menos_vendido"]) if hubo_ventas else ()

    return Contenido(
        tipo=p.tipo,
        periodo=p,
        titulo=TITULOS[p.tipo],
        periodo_texto=periodo_texto.upper() if p.tipo == "general" else periodo_texto,
        titulo_corto=f"{_NOMBRE[p.tipo]} · {_periodo_corto(p, periodo_texto)}",
        muestra=SELLO_MUESTRA if muestra else None,
        sin_ventas=None if hubo_ventas else _sin_ventas(p),
        tarjetas=(
            Tarjeta("VENDIÓ", dinero(vendio, centavos), _comparacion(comparado, p, completo, incluye_hoy), False, "Q"),
            Tarjeta("GANANCIA", dinero(ganancia, centavos), "ya restado lo perdido",
                    ganancia < 0, "+"),
            Tarjeta("PÉRDIDAS", dinero(perdida, centavos), "producto quebrado o faltante",
                    perdida != 0, MENOS),
        ),
        calculo=(
            ("VENDIÓ", dinero(vendio, centavos)),
            ("COSTÓ", dinero(costo, centavos)),
            ("PÉRDIDAS", dinero(perdida, centavos)),
            ("GANANCIA", dinero(ganancia, centavos)),
        ),
        ganancia_negativa=ganancia < 0,
        perdida_rojo=perdida != 0,
        gastos=gastos,
        grafico_titulo=_GRAFICO_POR_SEMANA if p.por_semana else _GRAFICO[p.tipo],
        grafico=_grafico_semanas(leido["por_semana"]) if p.por_semana else _grafico(leido["por_dia"], p),
        destacados=_destacados(leido["por_dia"], p),
        revisar=revisar,
        asuntos=asuntos,
        mas_vendido=_filas_ventas(leido["mas_vendido"]),
        mas_vendido_vacio=no_hubo_ventas,
        menos_vendido=menos_vendido,
        menos_vendido_vacio=no_hubo_ventas if not hubo_ventas else "No hay productos activos.",
        categorias=categorias,
        categorias_vacio=categorias_vacio,
        se_acaba=_filas_existencias(leido["existencias"], p),
        se_acaba_vacio="No hay productos con compras registradas.",
        se_acaba_nota="Lo que dice el sistema al preparar este reporte.",
        perdidas_titulo=f"LO QUE SE PERDIÓ ({dinero(perdida, centavos_p)})",
        perdidas=_filas_perdidas(perdidas, confirmadas, p, centavos_p),
        perdidas_vacio=f"{_ESTE[p.tipo]} no se registró nada perdido.",
        perdidas_nota=AL_COSTO,
        pie=_pie(leido["corte"], p),
        pie_muestra=PIE_MUESTRA if muestra else None,
        leyenda=_leyenda(p, dinero(ganancia, centavos), dinero(perdida, centavos), asuntos),
        nombre_archivo=nombre_archivo_periodo(p),
        en_columnas=_en_columnas(p),
        anterior=anterior,
        sin_comparacion=SIN_COMPARACION_HOY if incluye_hoy else "",
    )


def armar_diario(leido: Mapping, dia: date, *, muestra: bool = False) -> Contenido:
    return armar(leido, periodo("diario", dia), muestra=muestra)


def nombre_archivo(dia: date) -> str:
    """`reporte-AAAA-MM-DD.pdf` (spec §2)."""
    return nombre_archivo_periodo(periodo("diario", dia))
