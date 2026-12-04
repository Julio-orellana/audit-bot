"""Regla del proyecto (`spec/constitution/mission.md`): ningún texto que vea el usuario lleva
comillas angulares (U+00AB y U+00BB); se usan comillas rectas.

Los textos fijos ya no las traen. `rectas()` es la última protección al enviar por Telegram,
para lo que no escribe este código: un nombre o un motivo escrito en Audit App.

Solo la biblioteca estándar: lo usa también `aviso_pedido.py`, que corre aunque falle la
instalación de las dependencias. El PDF tiene su propia regla, más vieja (005): ahí las
comillas angulares se quitan (`textos.sin_comillas`).
"""

from __future__ import annotations

_RECTAS = {0x00AB: '"', 0x00BB: '"'}


def rectas(texto: str) -> str:
    """El mismo texto con comillas rectas en lugar de las angulares."""
    return texto.translate(_RECTAS)
