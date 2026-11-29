#!/usr/bin/env bash
# Prepara la base de pruebas del bot (pruebas/base.test.ts): el esquema de Audit App,
# reportes.sql, el rol reportes_lector y los 9 casos de referencia de 001 §6.
#
# SOLO para un Postgres local o el de la CI, nunca Neon: casos_referencia.sql se detiene
# si la base ya tiene productos. Uso, con un usuario que pueda crear roles:
#   bot/pruebas/preparar_base.sh postgresql://postgres@127.0.0.1:5432/audit_bot_ci
set -euo pipefail

admin="${1:?Falta la cadena de conexión del administrador de la base de pruebas}"
raiz="$(cd "$(dirname "$0")/../.." && pwd)"

for archivo in fixtures/esquema_audit_app.sql reportes.sql rol-solo-lectura.sql fixtures/casos_referencia.sql; do
  psql -X -q --set=ON_ERROR_STOP=1 "$admin" -f "$raiz/db/$archivo" >/dev/null
done
echo "Base de pruebas lista: reportes_lector puede leer los casos de referencia."
