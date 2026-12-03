"""Ayudas comunes de las pruebas de `db/migraciones/`.

La base de pruebas se instala de cero con `db/reportes.sql` (hoy, la 1.3.0).
Para probar una migración hay que estar en la versión anterior, y a ella se
llega con las propias reversiones, que terminan comparando el md5 de cada
cuerpo con el de la versión publicada:

    1.3.0 ──reversión 1.3.0──▶ 1.2.0 ──reversión 1.2.0──▶ 1.1.0 ──reversión 1.1.0──▶ 1.0.0

Todo se ensaya dentro de la transacción de la prueba, que se deshace.
"""

from __future__ import annotations

import re

from reportes_base import (
    HUELLA, MIGRACION, MIGRACION_1_2_0, MIGRACION_1_3_0, PERMISOS, REVERSION_1_2_0, REVERSION_1_3_0,
    REVERSION_MIGRACION, lineas, transacciones,
)

RAYA = "-- " + "-" * 69 + "\n"

# md5 del cuerpo de cada función de la 1.0.0 (db/reportes.sql del commit 1450781),
# la que estuvo en producción del 25/11 al 1/12/2026.
HUELLAS_1_0_0 = {
    "corte_datos": "d5864f90ebb32f2f38931778638f1816",
    "existencias": "844779e0bbfa0e2dac2464a04bb44ded",
    "info": "34b99c14713bccd61770dc4817993455",
    "normalizar": "a29dce79e5a8bbcf0bbd8a46516fdb76",
    "para_revisar": "61e54df61256886ee8a80b6b9a1994f1",
    "perdidas": "893004cc8f74f207fe7311b6d1367c34",
    "productos": "31b54daa15a0b40e3f586b23f2e5b0e0",
    "resumen_diario": "402c0a388841df44621727f95a1b9b22",
    "ventas": "f2872a0608890b853c811f1904ab3b51",
}

# La 1.1.0 (db/reportes.sql del commit d0d7c40), en producción desde el 1/12/2026.
HUELLAS_1_1_0 = HUELLAS_1_0_0 | {
    "corte_datos": "6bb912e3f0d64aa15d5c6bcd936d9891",
    "existencias": "a0bcaa805b9dfac08fcf6424035ae39b",
    "info": "32d9abd859067c9cc96c65b3857a7cc2",
    "para_revisar": "48d18544ba2aedf1b9930958457c1ddb",
}

# La 1.2.0 (db/reportes.sql del commit c97ef93), en producción desde el 3/12/2026: cambia `info`
# (solo el número de versión) y se agrega `compras`.
HUELLAS_1_2_0 = HUELLAS_1_1_0 | {
    "compras": "1b8289458ac993de40e7f899e40b4c33",
    "info": "ae0e5199c7ca5b65253169a96e3c7991",
}

# La 1.3.0 (auditoría A1: A11, A14, A15 y A18): cambian cinco cuerpos y los otros cinco no.
HUELLAS_1_3_0 = HUELLAS_1_2_0 | {
    "info": "f5f9870595f39b667c4be94c52a45091",
    "para_revisar": "766a15d6fd1df62f7dfbfe0a46cbf5cd",
    "perdidas": "672fd206c9797288ed23dd88f0587aa5",
    "resumen_diario": "e9c9e00c614abeedd14cddc5beffc7e7",
    "ventas": "b71f88a4541c95e53fd1f69a415a44f2",
}


def estado(con) -> dict:
    """Lo que deja la instalación en `reportes`: cada función con su definición, dueño, permisos y comentario."""
    funciones = con.execute(
        """SELECT p.proname,
                  pg_get_functiondef(p.oid) AS definicion,
                  pg_get_userbyid(p.proowner) AS dueno,
                  p.proacl::text AS permisos,
                  obj_description(p.oid, 'pg_proc') AS comentario
             FROM pg_proc p
            WHERE p.pronamespace = 'reportes'::regnamespace
            ORDER BY 1"""
    ).fetchall()
    esquema = con.execute(
        "SELECT pg_get_userbyid(nspowner) AS dueno, nspacl::text AS permisos FROM pg_namespace WHERE nspname = 'reportes'"
    ).fetchall()
    membresias = con.execute(
        """SELECT pg_get_userbyid(roleid) AS rol, pg_get_userbyid(member) AS miembro, admin_option, inherit_option,
                  set_option
             FROM pg_auth_members
            WHERE pg_get_userbyid(roleid) LIKE 'reportes%%' OR pg_get_userbyid(member) LIKE 'reportes%%'
            ORDER BY 1, 2"""
    ).fetchall()
    return {
        "funciones": funciones,
        "esquema": esquema,
        "membresias": membresias,
        "permisos": lineas(con, PERMISOS),
        "huella": tuple(lineas(con, HUELLA)),
        "por_defecto": con.execute("SELECT count(*) AS n FROM pg_default_acl").fetchone()["n"],
    }


def huellas(con) -> dict[str, str]:
    return {f["proname"]: f["huella"] for f in con.execute(
        "SELECT proname, md5(prosrc) AS huella FROM pg_proc WHERE pronamespace = 'reportes'::regnamespace"
    ).fetchall()}


def version(con) -> str:
    return con.execute("SELECT version FROM reportes.info()").fetchone()["version"]


def lector_ejecuta(con) -> list[str]:
    """Las funciones de `reportes` que `reportes_lector` puede ejecutar."""
    return [f["proname"] for f in con.execute(
        """SELECT p.proname FROM pg_proc p
            WHERE p.pronamespace = 'reportes'::regnamespace
              AND has_function_privilege('reportes_lector', p.oid, 'EXECUTE')
            ORDER BY 1"""
    ).fetchall()]


def _aplicar(con, ruta) -> None:
    (cuerpo,) = transacciones(ruta)
    con.execute(cuerpo)


def revertir_la_1_3_0(con) -> None:
    _aplicar(con, REVERSION_1_3_0)


def a_la_1_2_0(con) -> None:
    """De la 1.3.0 instalada de cero a la 1.2.0 publicada. Si la base ya no está en la 1.3.0, no hace nada."""
    if version(con) == "1.3.0":
        revertir_la_1_3_0(con)


def revertir_la_1_2_0(con) -> None:
    _aplicar(con, REVERSION_1_2_0)


def a_la_1_1_0(con) -> None:
    """A la 1.1.0 publicada, pasando por la 1.2.0. Si la base ya está en la 1.1.0 o antes, no hace nada."""
    a_la_1_2_0(con)
    if version(con) == "1.2.0":
        revertir_la_1_2_0(con)


def a_la_1_0_0(con) -> None:
    """A la 1.0.0 publicada, pasando por la 1.1.0. Sobre la 1.0.0 se puede repetir."""
    a_la_1_1_0(con)
    _aplicar(con, REVERSION_MIGRACION)


def migrar_a_1_1_0(con) -> None:
    _aplicar(con, MIGRACION)


def migrar_a_1_2_0(con) -> None:
    _aplicar(con, MIGRACION_1_2_0)


def migrar_a_1_3_0(con) -> None:
    _aplicar(con, MIGRACION_1_3_0)


def entre(texto: str, titulo: str) -> str:
    """Lo que hay entre `-- >>> INICIO · <título>` y el siguiente `-- <<< FIN · `."""
    inicio = texto.index(f"-- >>> INICIO · {titulo}\n") + len(f"-- >>> INICIO · {titulo}\n")
    return texto[inicio:texto.index("-- <<< FIN · ", inicio)]


def pasos_de_reportes(texto: str) -> tuple[str, str]:
    """Los pasos 4 y 5 (las funciones, sus dueños y permisos) y el paso 6 (la comprobación) de un reportes.sql."""
    i4 = texto.index(RAYA + "-- 4. Las funciones")
    i6 = texto.index(RAYA + "-- 6. Comprobación final")
    fin = texto.index("$comprobacion$;", i6) + len("$comprobacion$;\n")
    return texto[i4:i6], texto[i6:fin]


def cuerpos(texto: str) -> dict[str, str]:
    """El cuerpo de cada función de un .sql, tal como queda en `pg_proc.prosrc`."""
    return dict(re.findall(
        r"CREATE OR REPLACE FUNCTION reportes\.(\w+)\(.*?AS \$cuerpo\$(.*?)\$cuerpo\$;", texto, re.S))


def bloque(ruta, nombre: str) -> str:
    """Un bloque `DO $nombre$ … $nombre$;` de un archivo."""
    return re.search(rf"^DO \${nombre}\$.*?^\${nombre}\$;", ruta.read_text(encoding="utf-8"), re.M | re.S).group(0)


def clases_de_sentencia(cuerpo: str) -> set[str]:
    """Las dos primeras palabras de cada sentencia, fuera de los cuerpos de función y de los bloques DO."""
    sql = re.sub(r"--[^\n]*", "", cuerpo)
    sin_cuerpos = re.sub(r"\$(\w+)\$.*?\$\1\$", "''", sql, flags=re.S)
    return {" ".join(s.split()[:2]).upper() for s in sin_cuerpos.split(";") if s.strip()}
