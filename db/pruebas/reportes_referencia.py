"""Las fórmulas de Audit App, transcritas a Python puro para las pruebas.

Fuente: `inventario/services.py` y `inventario/models.py` de Audit App,
commit 29762c2 (el que está en producción el 25/11/2026):

* `Motor` copia `MotorStockCosto` (que reproduce `Producto.stock_teorico()`
  y `Producto.costo_promedio()`), incluida la división entera `//` y el
  redondeo de `Decimal.quantize`, que por defecto es «mitad al par».
* `totales` copia los totales de `resumen_general()` cuando se le pasan
  TODOS los productos.

No es el código real: es una copia hecha a mano para poder probar sin
Audit App. La comparación contra el código real es
`db/verificacion/comparar_con_audit_app.py`.
"""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal

DOS = Decimal("0.01")


def money(valor) -> Decimal:
    """`services._money`."""
    if valor is None:
        valor = Decimal("0")
    if not isinstance(valor, Decimal):
        valor = Decimal(str(valor))
    return valor.quantize(DOS)


class Motor:
    """`services.MotorStockCosto`, alimentado con filas ya leídas."""

    def __init__(self, productos, compras, salidas):
        # productos: (id, producto_base_id, factor_equivalencia)
        self._mapa = {pid: (base, factor) for pid, base, factor in productos}
        self._derivados_por_base = defaultdict(list)
        for pid, (base, factor) in self._mapa.items():
            if base is not None:
                self._derivados_por_base[base].append((pid, factor))
        # compras: (producto_id, fecha, cantidad, costo_unitario)
        self._compras = defaultdict(list)
        for pid, fecha, cantidad, costo in compras:
            self._compras[pid].append((fecha, cantidad, costo))
        # salidas: (producto_id, fecha, cantidad)
        self._salidas = defaultdict(list)
        for pid, fecha, cantidad in salidas:
            self._salidas[pid].append((fecha, cantidad))

    @staticmethod
    def _suma_hasta(filas, hasta_fecha):
        if hasta_fecha is None:
            return sum(f[1] for f in filas)
        return sum(f[1] for f in filas if f[0] <= hasta_fecha)

    def stock_teorico(self, producto_id, hasta_fecha=None):
        base, factor = self._mapa[producto_id]
        if base is not None:
            return self.stock_teorico(base, hasta_fecha) // factor
        total_compras = self._suma_hasta(self._compras.get(producto_id, []), hasta_fecha)
        total_salidas = self._suma_hasta(self._salidas.get(producto_id, []), hasta_fecha)
        total_derivados = 0
        for derivado_id, derivado_factor in self._derivados_por_base.get(producto_id, []):
            total_derivados += self._suma_hasta(self._salidas.get(derivado_id, []), hasta_fecha) * derivado_factor
        return total_compras - total_salidas - total_derivados

    def costo_promedio(self, producto_id, hasta_fecha=None):
        base, factor = self._mapa[producto_id]
        if base is not None:
            return (self.costo_promedio(base, hasta_fecha) * factor).quantize(DOS)
        filas = self._compras.get(producto_id, [])
        if hasta_fecha is not None:
            filas = [f for f in filas if f[0] <= hasta_fecha]
        total_unidades = sum(cantidad for _f, cantidad, _c in filas)
        if not total_unidades:
            return Decimal("0.00")
        total_costo = sum(cantidad * costo for _f, cantidad, costo in filas)
        return (total_costo / total_unidades).quantize(DOS)


def totales(movimientos, desde, hasta) -> dict:
    """Totales de `resumen_general(desde, hasta, productos=todos)`.

    movimientos: (producto_id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot)
    Se calcula por producto y se suma, igual que Audit App.
    """
    por_producto = defaultdict(lambda: defaultdict(lambda: None))

    def acumular(pid, clave, valor):
        if valor is None:  # Sum() de SQL ignora los nulos
            return
        actual = por_producto[pid][clave]
        por_producto[pid][clave] = valor if actual is None else actual + valor

    for pid, fecha, tipo, cantidad, precio, costo in movimientos:
        if not (desde <= fecha <= hasta):
            continue
        if tipo == "venta":
            acumular(pid, "unidades", cantidad)
            acumular(pid, "ingreso", None if precio is None else cantidad * precio)
            acumular(pid, "costo", cantidad * costo)
        elif tipo == "merma":
            acumular(pid, "merma", cantidad * costo)
        elif tipo == "ajuste" and cantidad > 0:
            acumular(pid, "ajuste", cantidad * costo)

    total = {
        "unidades_vendidas": 0,
        "ingreso": Decimal("0.00"),
        "costo_de_lo_vendido": Decimal("0.00"),
        "perdida_por_merma": Decimal("0.00"),
        "perdida_por_ajuste": Decimal("0.00"),
        "ganancia_neta": Decimal("0.00"),
    }
    for datos in por_producto.values():
        ingreso = money(datos["ingreso"])
        costo = money(datos["costo"])
        merma = money(datos["merma"])
        ajuste = money(datos["ajuste"])
        ganancia_bruta = money(ingreso - costo)
        total["unidades_vendidas"] += datos["unidades"] or 0
        total["ingreso"] += ingreso
        total["costo_de_lo_vendido"] += costo
        total["perdida_por_merma"] += merma
        total["perdida_por_ajuste"] += ajuste
        total["ganancia_neta"] += money(ganancia_bruta - merma - ajuste)
    return {clave: (money(v) if isinstance(v, Decimal) else v) for clave, v in total.items()}


def normalizar(texto: str) -> str:
    """La normalización de CONTRATO.md §1.3, para compararla con `reportes.normalizar`."""
    origen = "ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç"
    destino = "AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc"
    tabla = str.maketrans(origen, destino)
    sin_tildes = texto.translate(tabla)
    minusculas = "".join(c.lower() if "A" <= c <= "Z" else c for c in sin_tildes)
    partes = []
    palabra = ""
    for c in minusculas:
        if c in " \t\n\r":
            if palabra:
                partes.append(palabra)
            palabra = ""
        else:
            palabra += c
    if palabra:
        partes.append(palabra)
    return " ".join(partes)
