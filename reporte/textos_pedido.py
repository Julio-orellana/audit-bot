"""Textos del PDF a pedido (005 spec, «Contenido del PDF»): uno o más productos, o categorías.

Igual que `textos.py`: aquí solo se da formato (R1). Cada cifra llega escrita
en una columna de `db/consultas/`, también los totales; no se suma nada.
Cuando una consulta no trae un total (las pérdidas de un solo producto), el
PDF muestra cada fila y no inventa el total.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from reporte import textos
from reporte.fechas import DIAS, MESES, resolver_periodo
from reporte.textos import Fila, Punto, Tarjeta, con_centavos, dinero, entero, limpiar

MAX_PERDIDAS = 40  # las de mayor costo; el resto, en «Y N más»
SIN_VENTAS_REGISTRADAS = "Sin ventas registradas"  # una categoría pedida que la consulta no trae (A4a-07)

# Cómo se nombra el período si es uno de estos, visto desde el día en que sale el PDF.
_RELATIVOS = (("hoy", "Hoy"), ("ayer", "Ayer"), ("esta_semana", "Esta semana"), ("semana_pasada", "La semana pasada"),
              ("este_mes", "Este mes"), ("mes_pasado", "El mes pasado"))


@dataclass(frozen=True)
class ContenidoPedido:
    """Todo lo que lleva el PDF a pedido, ya escrito. `pdf_pedido.py` solo lo acomoda."""

    titulo: str  # «Gallo»: los nombres van tal cual
    periodo_texto: str  # «Ayer, martes 1 de diciembre»
    datos_hasta: str
    titulo_corto: str  # para el encabezado de la página 2 en adelante
    muestra: str | None
    tarjetas: tuple[Tarjeta, ...]
    ventas_titulo: str
    ventas: tuple[Fila, ...]  # producto, cantidad, (unidades) y lo que vendió
    ventas_con_unidades: bool
    ventas_vacio: str
    ventas_nota: str
    por_dia: tuple[Punto, ...]  # vacío si el período es un solo día
    existencias: tuple[Fila, ...]
    existencias_vacio: str
    perdidas: tuple[Fila, ...]
    perdidas_mas: str
    perdidas_con_fecha: bool
    perdidas_vacio: str
    perdidas_nota: str
    pie: str
    pie_muestra: str | None
    leyenda: str  # texto corto para Telegram
    nombre_archivo: str


def enumerar(nombres: Sequence[str]) -> str:
    """«Gallo», «Gallo y Corona» o «Gallo, Corona y Modelo»."""
    return nombres[0] if len(nombres) == 1 else f"{', '.join(nombres[:-1])} y {nombres[-1]}"


def periodo_en_palabras(desde: date, hasta: date, ahora: datetime) -> str:
    if desde == hasta:
        texto = textos.dia_mes(hasta)
        largo = textos.fecha_larga(hasta)
    else:
        texto = textos.rango_largo(desde, hasta)
        largo = texto[:1].upper() + texto[1:]
    for tipo, nombre in _RELATIVOS:
        limites = resolver_periodo({"tipo": tipo}, ahora)
        if (limites["desde"], limites["hasta"]) == (desde.isoformat(), hasta.isoformat()):
            return f"{nombre}, {texto}"
    return largo


def _nombre_archivo(titulo: str, desde: date, hasta: date) -> str:
    nombre = re.sub(r"[^a-z0-9]+", "-", textos.normalizar(titulo)).strip("-")[:40].strip("-") or "datos"
    fechas = desde.isoformat() if desde == hasta else f"{desde.isoformat()}-a-{hasta.isoformat()}"
    return f"{nombre}-{fechas}.pdf"


# ------------------------------------------------------------------ ventas


def _ventas_de_productos(filas: Sequence[Mapping], varios: bool) -> list[tuple]:
    """Las presentaciones con ventas. Con varios productos, el que vendió otras presentaciones
    empieza con su total, y el que no vendió nada sale en cero."""
    resultado: list[tuple] = []
    for base_id in dict.fromkeys(f["producto_base_id"] for f in filas):
        propias = [f for f in filas if f["producto_base_id"] == base_id]
        con_ventas = [f for f in propias if f["cantidad"]]
        if varios and any(f["es_derivado"] for f in con_ventas):
            base = propias[0]
            resultado.append(("fuerte", base["producto_base"], None, base["base_unidades"], base["base_importe"]))
        elif varios and not con_ventas:
            con_ventas = propias[:1]  # el propio producto base, que va primero en la consulta
        resultado += [("normal", f["producto"], f["cantidad"], f["unidades_base"], f["importe"]) for f in con_ventas]
    return resultado


def _ventas_de_categorias(filas: Sequence[Mapping], nombres: Mapping[int, str]) -> list[tuple]:
    """Los productos con ventas; con varias categorías, cada una empieza con su total.

    El total de una categoría viene en sus filas. Si la consulta no trae ninguna, no hay total
    que mostrar: se dice «Sin ventas registradas» y no se escriben ceros que nadie calculó (R1).
    """
    resultado: list[tuple] = []
    for categoria_id, nombre in nombres.items():
        propias = [f for f in filas if f["categoria_id"] == categoria_id]
        if len(nombres) > 1 and propias:
            total = propias[0]
            resultado.append(("fuerte", nombre, total["categoria_cantidad"], total["categoria_unidades_base"],
                              total["categoria_importe"]))
        elif len(nombres) > 1:
            resultado += [("fuerte", nombre, None, None, None), ("gris", SIN_VENTAS_REGISTRADAS, None, None, None)]
        resultado += [("normal", f["producto"], f["cantidad"], f["unidades_base"], f["importe"]) for f in propias]
    return resultado


def _filas_ventas(filas: Sequence[tuple], con_unidades: bool, centavos: bool) -> tuple[Fila, ...]:
    """Una cifra que no llegó (`None`) deja su celda vacía."""
    resultado = []
    for tono, producto, cantidad, unidades, importe in filas:
        celdas = [limpiar(producto), "" if cantidad is None else entero(cantidad)]
        if con_unidades:
            celdas.append("" if unidades is None else entero(unidades))
        resultado.append(Fila((*celdas, "" if importe is None else dinero(importe, centavos)), tono))
    return tuple(resultado)


def _por_dia(filas: Sequence[Mapping], centavos: bool) -> tuple[Punto, ...]:
    """Una barra por día, también los que no vendieron. En menta, el de más ventas.

    Cuál es ese día lo marca `ventas_por_dia.sql` en `mejor_dia` (auditoría A4b-16).
    """
    if len(filas) < 2:
        return ()
    varios_meses = filas[0]["fecha"].month != filas[-1]["fecha"].month
    puntos = []
    for f in filas:
        dia = f["fecha"]
        etiqueta = f"{DIAS[dia.weekday()][:3].capitalize()} {dia.day}"
        if varios_meses:
            etiqueta += f" {MESES[dia.month - 1][:3]}"
        puntos.append(Punto(etiqueta, f["importe"], dinero(f["importe"], centavos), bool(f["mejor_dia"])))
    return tuple(puntos)


# ------------------------------------------------------------------ existencias y pérdidas


def _existencias(filas: Sequence[Mapping]) -> tuple[Fila, ...]:
    """Cada producto base con lo que queda y, debajo, para cuántas de sus presentaciones alcanza."""
    resultado = []
    for base in (f for f in filas if not f["es_derivado"]):
        queda = entero(base["existencias"]) if base["con_inventario"] else "—"
        resultado.append(Fila((limpiar(base["producto"]), queda, "")))
        resultado += [Fila((limpiar(f["producto"]), "", entero(f["alcanza_para"])), "gris") for f in filas
                      if f["es_derivado"] and f["producto_base_id"] == base["producto_id"]
                      and f["activo"] and f["con_inventario"] and f["alcanza_para"] is not None]
    return tuple(resultado)


def _perdidas(filas: Sequence[Mapping], con_fecha: bool, referencia: date) -> tuple[Fila, ...]:
    centavos = con_centavos(*(f["costo"] for f in filas))
    resultado = []
    for f in filas[:MAX_PERDIDAS]:
        dia = (textos.dia_corto(f["fecha"], referencia).capitalize(),) if con_fecha else ()
        resultado.append(Fila((*dia, limpiar(f["producto"]), textos.motivo_perdida(f), entero(f["cantidad"]),
                               dinero(f["costo"], centavos))))
    return tuple(resultado)


# ------------------------------------------------------------------ armar


def _tarjetas(leido: Mapping, dias: int, centavos: bool) -> tuple[Tarjeta, ...]:
    total = leido["por_dia"][0]
    tarjetas = [Tarjeta("VENDIÓ", dinero(total["total_importe"], centavos),
                        "en el día" if dias == 1 else f"en {dias} días", False, "Q")]
    if leido["categorias"]:
        cantidad, unidades = total["total_cantidad"], total["total_unidades_base"]
        nota = "productos vendidos" if cantidad == unidades else f"equivalen a {entero(unidades)} unidades"
        tarjetas.append(Tarjeta("CANTIDAD", entero(cantidad), nota, False, "#"))
    elif len(leido["productos"]) == 1:  # nunca se suman unidades de productos distintos (CONTRATO §3.7)
        tarjetas.append(Tarjeta("UNIDADES", entero(total["total_unidades_base"]),
                                "contando todas sus presentaciones", False, "#"))
        base = next(f for f in leido["existencias"] if not f["es_derivado"])
        if base["con_inventario"]:
            tarjetas.append(Tarjeta("QUEDAN", entero(base["existencias"]), "hoy, según el sistema",
                                    base["existencias"] < 0, "="))
    return tuple(tarjetas)


def armar(leido: Mapping, desde: date, hasta: date, ahora: datetime, *, muestra: bool = False) -> ContenidoPedido:
    """Del resultado de las consultas (`a_pedido.leer`) al texto del PDF.

    `leido["productos"]` y `leido["categorias"]` son {id: nombre}; uno de los dos está vacío.
    """
    categorias = leido["categorias"]
    nombres = [limpiar(n) for n in (categorias or leido["productos"]).values()]
    titulo = enumerar(nombres)
    dias = len(leido["por_dia"])
    este = "Este día" if dias == 1 else "En este período"
    periodo_texto = periodo_en_palabras(desde, hasta, ahora)
    periodo_minuscula = periodo_texto[:1].lower() + periodo_texto[1:]

    centavos = con_centavos(leido["por_dia"][0]["total_importe"], *(f["importe"] for f in leido["ventas"]),
                            *(f["importe"] for f in leido["por_dia"]))
    if categorias:
        ventas = _ventas_de_categorias(leido["ventas"], categorias)
    else:
        ventas = _ventas_de_productos(leido["ventas"], len(leido["productos"]) > 1)
    con_unidades = any(f["es_derivado"] and f["cantidad"] for f in leido["ventas"])

    instante = leido["corte"]["ultimo_en_servidor"]
    if instante is None:
        hasta_cuando = "todavía no hay ninguno"
        pie = "Datos de Audit App: todavía no hay ninguno."
    else:
        dia_datos = textos._dia_local(instante)
        hasta_cuando = f"hasta las {textos.hora(instante)} del {textos.dia_mes(dia_datos)}"
        pie = f"Datos de Audit App {hasta_cuando}."

    perdidas = _perdidas(leido["perdidas"], dias > 1, hasta)
    return ContenidoPedido(
        titulo=titulo,
        periodo_texto=periodo_texto,
        datos_hasta=f"Datos {hasta_cuando}.",
        titulo_corto=f"{titulo} · {periodo_minuscula.split(', ')[0]}",  # «Gallo · ayer»
        muestra=textos.SELLO_MUESTRA if muestra else None,
        tarjetas=_tarjetas(leido, dias, centavos),
        ventas_titulo="VENTAS POR PRODUCTO" if categorias or len(nombres) > 1 else "VENTAS POR PRESENTACIÓN",
        ventas=_filas_ventas(ventas, con_unidades, centavos),
        ventas_con_unidades=con_unidades,
        ventas_vacio=f"{este} no hay ventas registradas.",
        ventas_nota="En UNIDADES, cada presentación cuenta por las que lleva adentro." if con_unidades else "",
        por_dia=_por_dia(leido["por_dia"], centavos),
        existencias=_existencias(leido["existencias"]),
        existencias_vacio="No hay productos con compras registradas.",
        perdidas=perdidas,
        perdidas_mas=textos.resto(len(leido["perdidas"]), len(perdidas)),
        perdidas_con_fecha=dias > 1,
        perdidas_vacio=f"{este} no se registró nada perdido.",
        perdidas_nota=textos.AL_COSTO,
        pie=f"{pie} Generado a pedido de este chat.",
        pie_muestra=textos.PIE_MUESTRA if muestra else None,
        leyenda=f"{titulo} · {periodo_minuscula}",
        nombre_archivo=_nombre_archivo(titulo, desde, hasta),
    )
