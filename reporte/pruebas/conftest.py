"""Permite importar el reporte también al invocar el ejecutable pytest."""

import sys
from pathlib import Path

RAIZ = str(Path(__file__).resolve().parents[2])
if RAIZ not in sys.path:
    sys.path.insert(0, RAIZ)
