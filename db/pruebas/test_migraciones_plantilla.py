"""Auditoría A4b-17 · `db/migraciones/README.md`: la plantilla y la comprobación de la ACL.

La próxima migración copia de ese archivo el bloque que exige la ACL del
contrato antes de sustituir funciones. Aquí se ejecuta ese mismo bloque,
leído del README, contra la base de pruebas tal como la instalan los
archivos del proyecto y contra cada variante. Todo se deshace al terminar.
"""

from __future__ import annotations

import re

import psycopg
import pytest

from reportes_base import RAIZ
from reportes_migraciones import a_la_1_2_0, migrar_a_1_3_0

README = RAIZ / "db" / "migraciones" / "README.md"
VENTAS = "reportes.ventas(date, date, timestamptz, timestamptz)"
VENTAS_ANTERIOR = "reportes.ventas(date, date)"
INFO = "reportes.info()"


def _bloque() -> str:
    texto = README.read_text(encoding="utf-8")
    entre = re.search(r"<!-- acl:inicio -->\n```sql\n(.*?)\n```\n<!-- acl:fin -->", texto, re.S)
    assert entre, "el README trae el bloque entre sus dos marcas"
    return entre.group(1)


def comprobar(con) -> None:
    """Ejecuta el bloque del README. Si falla, la transacción de la prueba sigue sirviendo."""
    with con.transaction():
        con.execute(_bloque())


def rechaza(con) -> str:
    with pytest.raises(psycopg.errors.RaiseException) as error:
        comprobar(con)
    return str(error.value)


def test_el_bloque_es_una_sola_sentencia_do_que_no_cambia_nada():
    bloque = _bloque()
    codigo = "\n".join(linea for linea in bloque.splitlines() if not linea.lstrip().startswith("--"))
    assert codigo.startswith("DO $acl$") and codigo.rstrip().endswith("$acl$;")
    assert not re.search(r"\b(GRANT|REVOKE|ALTER|DROP|CREATE|INSERT|UPDATE|DELETE)\b", codigo), "solo lee y avisa"
    assert "pg_catalog.aclexplode" in codigo and "is_grantable" in codigo and "acldefault" in codigo


def test_con_la_acl_que_instala_el_proyecto_pasa(dueno):
    acl = dueno.execute("SELECT DISTINCT proacl::text AS acl FROM pg_catalog.pg_proc"
                        " WHERE pronamespace = 'reportes'::regnamespace").fetchall()
    assert [f["acl"] for f in acl] == ["{reportes_definidor=X/reportes_definidor,reportes_lector=X/reportes_definidor}"]
    comprobar(dueno)


def test_tambien_pasa_si_el_lector_todavia_no_ejecuta_ninguna(dueno):
    """Entre `db/reportes.sql` y `db/rol-solo-lectura.sql` solo está el dueño."""
    dueno.execute("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector")
    comprobar(dueno)


def test_a4b_17_rechaza_al_lector_con_opcion_de_delegar(dueno):
    """El caso de la auditoría: con esta ACL, la 1.3.0 termina y la delegación se pierde sin aviso."""
    dueno.execute(f"GRANT EXECUTE ON FUNCTION {VENTAS} TO reportes_lector WITH GRANT OPTION")
    mensaje = rechaza(dueno)
    assert "reportes.ventas(" in mensaje and "reportes_lector con opción de delegar" in mensaje
    assert "no toca nada" in mensaje
    assert "reportes.info()" not in mensaje, "solo nombra la función que está fuera del contrato"


@pytest.mark.parametrize(("permiso", "se_lee"), [
    ("TO PUBLIC", "PUBLIC"),
    ("TO audit_app_dueno", "audit_app_dueno"),
    ("TO audit_app_dueno WITH GRANT OPTION", "audit_app_dueno con opción de delegar"),
], ids=["PUBLIC", "otro rol", "otro rol con delegación"])
def test_rechaza_un_permiso_a_quien_no_es_el_lector(dueno, permiso, se_lee):
    dueno.execute(f"GRANT EXECUTE ON FUNCTION {INFO} {permiso}")
    assert f"reportes.info(): {se_lee}" in rechaza(dueno)


def test_rechaza_un_permiso_del_lector_que_no_dio_el_dueno_de_la_funcion(admin):
    """El lector delega... y alguien que no es el dueño le concede: la entrada no es la del contrato."""
    admin.execute(f"GRANT EXECUTE ON FUNCTION {INFO} TO audit_app_dueno WITH GRANT OPTION")
    admin.execute(f"REVOKE EXECUTE ON FUNCTION {INFO} FROM reportes_lector")
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    admin.execute(f"GRANT EXECUTE ON FUNCTION {INFO} TO reportes_lector")
    admin.execute("RESET ROLE")
    mensaje = rechaza(admin)
    assert "concedido por audit_app_dueno" in mensaje


def test_rechaza_una_funcion_sin_acl_propia_porque_la_de_fabrica_incluye_a_public(admin):
    admin.execute("CREATE FUNCTION reportes.de_prueba() RETURNS integer LANGUAGE sql AS 'SELECT 1'")
    admin.execute("ALTER FUNCTION reportes.de_prueba() OWNER TO reportes_definidor")
    assert admin.execute("SELECT proacl IS NULL AS sin_acl FROM pg_catalog.pg_proc"
                         " WHERE oid = 'reportes.de_prueba()'::regprocedure").fetchone()["sin_acl"]
    assert "reportes.de_prueba(): PUBLIC" in rechaza(admin)


def test_a4b_17_con_la_variante_de_la_auditoria_se_detiene_antes_de_que_la_1_3_0_borre_nada(dueno):
    """Lo que habría pasado con este bloque en el paso 0: la 1.3.0 no llega a sustituir `ventas`."""
    a_la_1_2_0(dueno)
    comprobar(dueno)  # la 1.2.0 con la ACL del contrato pasa
    dueno.execute(f"GRANT EXECUTE ON FUNCTION {VENTAS_ANTERIOR} TO reportes_lector WITH GRANT OPTION")
    assert "reportes_lector con opción de delegar" in rechaza(dueno)
    # Sin el bloque, la migración termina y deja un EXECUTE simple: el caso documentado.
    migrar_a_1_3_0(dueno)
    assert not dueno.execute("SELECT has_function_privilege('reportes_lector', %s, 'EXECUTE WITH GRANT OPTION') AS v",
                             (VENTAS,)).fetchone()["v"]
    comprobar(dueno)  # y lo que dejó sí es la ACL del contrato


def test_el_readme_lista_las_migraciones_que_hay_y_documenta_el_caso_de_la_1_3_0():
    texto = README.read_text(encoding="utf-8")
    archivos = sorted(p.name for p in README.parent.glob("*.sql"))
    assert archivos and all(f"`{nombre}`" in texto for nombre in archivos)
    assert "## El caso de la 1.3.0, que ya está aplicada" in texto
    assert "test_a4b_una_acl_preexistente_con_delegacion_no_hace_ida_y_vuelta" in texto
    for parte in ("QUÉ TOCA", "DESDE DÓNDE SE PUEDE APLICAR", "PERMISOS DEL LECTOR (auditoría A4b-17)", "QUIÉN Y CÓMO",
                  "REVERSIÓN"):
        assert parte in texto, f"la plantilla del encabezado trae «{parte}»"
