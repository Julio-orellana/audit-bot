# Auditoría A1 de los reportes SQL

**Veredicto: corregir antes de abrir el bot a los dueños.** Dos operaciones normales pueden dar una explicación equivocada de quién cambió un conteo o un faltante (A06 y A09). Antes de exponer el lector, endurecer también la resolución de nombres de las funciones privilegiadas (A01). El listado de inventario incumple la definición de compra registrada (A05).

Revisión de `cf22608c2dfee23983a9097e4de8e505e82e70d0`, contrato 1.0.0, 29 de noviembre de 2026. Se contrastaron la especificación §3 y §6, el plan §1–§3, el contrato §2–§3, el fixture y las fuentes de Audit App indicadas en el plan (29762c2). PostgreSQL 18.7 local en un contenedor exclusivo, con el dueño sin superusuario y los casos sintéticos del repositorio. No se accedió a Neon, a respaldos ni a bases operativas. La paridad CA-3/CA-4 de Julio es un antecedente sobre otros datos.

## 1. Hallazgos

| N.º | Severidad | Archivo y línea | Descripción |
| --- | --- | --- | --- |
| A01 | alta | [`db/reportes.sql:182`](../../../db/reportes.sql#L182) | Las nueve funciones privilegiadas dejan implícita la posición del esquema temporal. |
| A02 | media | [`db/rol-solo-lectura.sql:55`](../../../db/rol-solo-lectura.sql#L55) | El lector conserva permisos efectivos sobre rutinas que crean objetos grandes persistentes. |
| A03 | media | [`db/rol-solo-lectura.sql:113`](../../../db/rol-solo-lectura.sql#L113) | La instalación puede terminar con éxito aunque un lector preexistente conserve membresías inesperadas. |
| A04 | baja | [`db/rol-solo-lectura.sql:109`](../../../db/rol-solo-lectura.sql#L109) | Los permisos por defecto dan al lector acceso a futuros objetos del dueño en reportes. |
| A05 | media | [`db/consultas/existencias.sql:61`](../../../db/consultas/existencias.sql#L61) | La lista de inventario puede incluir un producto sin compras y excluir otro con una compra registrada. |
| A06 | alta | [`db/reportes.sql:615`](../../../db/reportes.sql#L615) | Editar únicamente la cantidad de un conteo deja al dueño sin la cantidad anterior y sin el cambio. |
| A07 | media | [`db/reportes.sql:623`](../../../db/reportes.sql#L623) | Un objeto JSON dentro de una clave permitida pasa completo al detalle y puede convertirse en nombre de producto. |
| A08 | media | [`db/reportes.sql:882`](../../../db/reportes.sql#L882) | El corte del servidor puede quedar antes de una resolución visible en el mismo reporte. |
| A09 | alta | [`db/reportes.sql:772`](../../../db/reportes.sql#L772) | Confirmar todo el faltante vigente puede atribuir al responsable una reducción que hizo el recálculo. |
| A10 | baja | [`db/consultas/resumen_comparado.sql:35`](../../../db/consultas/resumen_comparado.sql#L35) | Un porcentaje fuera de int4 impide devolver incluso los totales representables de ambos períodos. |
| A11 | baja | [`db/reportes.sql:297`](../../../db/reportes.sql#L297) | Importes que permiten las columnas fuente pueden desbordar numeric(14,2) y abortar el rango. |
| A12 | baja | [`db/reportes.sql:615`](../../../db/reportes.sql#L615) | La lectura del historial descarta cantidades válidas de diez dígitos. |
| A13 | baja | [`db/reportes.sql:492`](../../../db/reportes.sql#L492) | Con magnitudes grandes, la división numeric puede redondear antes de que floor calcule los paquetes. |
| A14 | baja | [`db/reportes.sql:674`](../../../db/reportes.sql#L674) | Una discrepancia a más de cinco niveles puede recibir costo cero aunque la raíz tenga lotes. |
| A15 | media | [`db/consultas/registros_tardios.sql:18`](../../../db/consultas/registros_tardios.sql#L18) | Una ventana corta puede materializar y descartar años de movimientos anteriores. |
| A16 | nota | [`db/reportes.sql:22`](../../../db/reportes.sql#L22) | Una lectura en curso retiene un bloqueo incompatible con algunas migraciones. |
| A17 | nota | [`db/reportes.sql:185`](../../../db/reportes.sql#L185) | La versión constante no detecta por sí sola una migración incompatible de Audit App. |
| A18 | nota | [`db/consultas/resumen_por_dia.sql:8`](../../../db/consultas/resumen_por_dia.sql#L8) | El calendario SQL acepta más de 366 días y la resta de fechas infinitas produce un error. |
| A19 | baja | [`db/rol-solo-lectura.sql:66`](../../../db/rol-solo-lectura.sql#L66) | Conceder CONNECT en una base no limita el lector a esa base. |

## 2. Evidencia, pruebas propuestas y correcciones

Los bloques Python forman un único módulo para `db/pruebas/`. Copiar el preámbulo una vez y después las pruebas deseadas. Se ejecutaron desde una copia temporal junto con el conftest existente. A16–A18 caracterizan el comportamiento actual y pasan. Las otras 19 variantes comprueban el comportamiento propuesto y fallaron en los puntos descritos. Los cambios de significado o tipo requieren acordar la versión del contrato.

### Preámbulo común

```python
from datetime import date, datetime, timezone
from decimal import Decimal

import psycopg
import pytest
import reportes_ayudas as ay
from reporte.consultas import cargar
from reporte.datos import ejecutar
from reportes_base import ROL_LECTOR

D = date(2026, 10, 1)
E = date(2026, 10, 2)


def revision(con, referencia):
    return con.execute(
        "SELECT * FROM reportes.para_revisar(%s,%s,false) WHERE referencia=%s",
        (D, E, referencia),
    ).fetchone()
```

### A01 · Las nueve funciones privilegiadas dejan implícita la posición del esquema temporal

Las nueve filas de pg_proc tienen el camino fijado a `pg_catalog, public`. Las tablas están calificadas, pero los cuerpos usan nombres de tipos sin esquema, por ejemplo `::text` en la línea 185. PostgreSQL busca relaciones y tipos en el esquema temporal antes que en el catálogo cuando se omite su posición. Las funciones y operadores tienen otras reglas de resolución. El lector del fixture tiene TEMP y carece de CREATE en public. La prueba existente de la línea 231 de `db/pruebas/test_reportes_ca8_seguridad.py` verifica tablas homónimas. La evidencia aquí es de configuración, sin demostrar ejecución de código ni acceso adicional a filas. [Resolución de nombres](https://www.postgresql.org/docs/18/runtime-config-client.html#GUC-SEARCH-PATH) · [Funciones con permisos del propietario](https://www.postgresql.org/docs/18/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY)

**Corrección sugerida.** Fijar `pg_catalog, pg_temp` en las nueve, mantener las referencias `public.tabla` y `reportes.función` explícitas y actualizar juntos el contrato §2, la guarda de `db/reportes.sql:980` y CA-8. Así se elimina también la confianza en futuras sobrecargas de un esquema public escribible.

```python
def test_ruta_con_esquema_temporal_al_final(lector):
    filas = lector.execute("""
        SELECT proname, proconfig FROM pg_proc
        WHERE pronamespace='reportes'::regnamespace AND prosecdef
    """).fetchall()
    assert len(filas) == 9
    assert all("search_path=pg_catalog, pg_temp" in f["proconfig"] for f in filas)
```

### A02 · El lector conserva permisos efectivos sobre rutinas que crean objetos grandes persistentes

El catálogo de PG 18.7 devuelve verdadero para los tres constructores examinados. PostgreSQL documenta que estas rutinas crean objetos grandes en la base. El modo de lectura es un valor inicial de sesión y el propio script lo describe así en la línea 53. La comprobación lee exclusivamente ACL. El alcance es almacenamiento fuera de las tablas de Audit App cuando la sesión admite escritura. Las consultas compartidas revisadas no llaman estas rutinas. [Funciones de objetos grandes](https://www.postgresql.org/docs/18/lo-funcs.html)

**Corrección sugerida.** Si el requisito abarca toda escritura persistente, usar una conexión impuesta como solo lectura por el servidor o revisar los EXECUTE heredados de PUBLIC en una base controlada. Inventariar previamente los consumidores legítimos de objetos grandes. Un REVOKE solo al lector deja vigentes los permisos de PUBLIC.

```python
def test_lector_sin_capacidad_de_crear_objetos_grandes(lector):
    firmas = ["pg_catalog.lo_create(oid)", "pg_catalog.lo_creat(integer)",
              "pg_catalog.lo_from_bytea(oid,bytea)"]
    filas = lector.execute("""
        SELECT f, has_function_privilege(current_user,f,'EXECUTE') AS permitido
        FROM unnest(%s::text[]) AS t(f)
    """, (firmas,)).fetchall()
    assert not any(f["permitido"] for f in filas), filas
```

### A03 · La instalación puede terminar con éxito aunque un lector preexistente conserve membresías inesperadas

Con una membresía previa en un rol vacío, el cuerpo anterior al COMMIT terminó como dueño de la base. V1–V4 son consultas de diagnóstico posteriores al COMMIT (líneas 141, 149, 158 y 173). La línea 49 tampoco restablece todos los atributos al reutilizar el rol. El impacto depende de los permisos preexistentes. Un rol recién creado en el fixture sí cumple la configuración prevista.

**Corrección sugerida.** Convertir los invariantes del lector en guardas dentro de la transacción. Revisar atributos, membresías, propiedad y privilegios efectivos de esquema, relación y columna. Si se detecta una excepción, identificar el permiso y detener la instalación. La prueba introduce una membresía sin privilegios y deja que el fixture la revierta.

```python
def test_instalacion_rechaza_membresia_previa(admin):
    # Rol vacío en el fixture. Se conserva la transacción del test.
    admin.execute("CREATE ROLE a1_sin_permisos NOLOGIN")
    admin.execute("GRANT a1_sin_permisos TO reportes_lector")
    admin.execute("SET LOCAL ROLE audit_app_dueno")
    sql = ROL_LECTOR.read_text(encoding="utf-8").split("BEGIN;", 1)[1]
    antes_de_confirmar = sql.split("COMMIT;", 1)[0]
    with pytest.raises(psycopg.Error):
        admin.execute(antes_de_confirmar)
```

### A04 · Los permisos por defecto dan al lector acceso a futuros objetos del dueño en reportes

En pg_default_acl aparecen SELECT sobre relaciones y EXECUTE sobre funciones. También hay concesiones globales a los objetos actuales en las líneas 88 y 108. Aunque hoy hay exactamente nueve funciones y ninguna tabla del esquema, una futura tabla, vista o función del mismo creador empieza accesible fuera de una decisión individual. Es un riesgo de evolución.

**Corrección sugerida.** Conceder EXECUTE por las firmas del contrato y retirar las dos entradas por defecto del lector para el propietario que las creó. Acompañar cada alta de objeto con una prueba de su ACL efectiva.

```python
def test_solo_acceso_a_objetos_explicitos(lector):
    filas = lector.execute("""
        SELECT d.defaclobjtype, a.privilege_type FROM pg_default_acl d
        CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclnamespace='reportes'::regnamespace
          AND a.grantee='reportes_lector'::regrole
    """).fetchall()
    assert not filas, filas
```

### A05 · La lista de inventario puede incluir un producto sin compras y excluir otro con una compra registrada

Un ajuste −2 sin compras hace aparecer el producto en «qué se está acabando». Una compra de cantidad cero produce el falso negativo inverso. El fixture admite cero en `db/fixtures/esquema_audit_app.sql:87`. El contrato exige la existencia de una fila de compra en `db/consultas/CONTRATO.md:442`. El primer caso ya es un fallo esperado en `db/pruebas/test_consultas_reglas.py:143`. El segundo amplía la cobertura.

**Corrección sugerida.** Calcular `EXISTS` sobre los lotes de la base dentro de la función con permisos de lectura, exponer el indicador en el contrato y usarlo también para los derivados. Eliminar la reconstrucción con todo el historial y activar la prueba hoy marcada xfail.

```python
@pytest.mark.parametrize("compra_cero", [False, True])
def test_clasifica_por_existencia_de_compra(dueno, compra_cero):
    p = ay.producto(dueno, "A1 inventario", 1)
    if compra_cero:
        ay.compra(dueno, p, D, 0, "2.00")
    else:
        ay.salida(dueno, p, D, "ajuste", -2)
    filas = ejecutar(dueno, "existencias", producto_ids=[p], categoria_ids=None,
                    orden="menos", limite=10)
    assert bool(filas) == compra_cero
```

### A06 · Editar únicamente la cantidad de un conteo deja al dueño sin la cantidad anterior y sin el cambio

Con cantidad contada de 8 antes y 5 después, salió `cantidad=NULL` y `cambios=[]`. El fixture usa `cantidad_contada` en la línea 93. Audit App guarda los campos por nombre (`inventario/services.py:787`, revisión 29762c2). El SQL busca `cantidad` y construye cambios desde la lista de la línea 556. La prueba de eliminación en `db/pruebas/test_reportes_reglas.py:332` incluso espera el nulo. En una edición por lo demás idéntica desaparece la única evidencia cuantitativa del cambio.

**Corrección sugerida.** Para ConteoFisico, proyectar cantidad_contada como cantidad en ambos snapshots antes de derivar cantidad, detalle y cambios. Conservar la fecha, persona y referencia. Extender la prueba a una eliminación, donde también importa la cantidad anterior.

```python
def test_edicion_de_conteo_indica_cantidad_y_cambio(dueno):
    cid = ay.correccion(dueno, "ConteoFisico", 9, "edicion",
                        {"cantidad_contada": 8}, {"cantidad_contada": 5},
                        "Reconteo", "2026-10-01 12:00-06")
    f = revision(dueno, f"correccion:{cid}")
    assert (f["cantidad"], f["detalle"]["cambios"]) == (8, ["cantidad"])
```

### A07 · Un objeto JSON dentro de una clave permitida pasa completo al detalle y puede convertirse en nombre de producto

El caso contiene solo un marcador sintético en producto_nombre. La proyección devolvió el objeto íntegro en `detalle.antes` y su serialización en `producto` (línea 591). La guarda de la línea 599 valida el objeto raíz. Las líneas 623 y 626 seleccionan las claves de primer nivel y conservan cada valor sin comprobar el tipo. Es propagación desde el historial ante datos anómalos. Las ACL de auth_user se verificaron por separado.

**Corrección sugerida.** Validar los tipos esperados de cada campo permitido antes de construir ambas proyecciones y su lista de cambios. Para nombres aceptar solo cadenas o nulo. Omitir o anular los valores compuestos y conservar el resto del evento.

```python
def test_detalle_de_correccion_expone_solo_valores_escalares(dueno):
    antes = {"tipo": "venta", "producto_nombre": {"campo_fuera_del_contrato": 17}}
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion", antes, None,
                        "Caso sintético", "2026-10-01 12:00-06")
    f = revision(dueno, f"correccion:{cid}")
    assert (f["producto"], f["detalle"]["antes"].get("producto_nombre")) == (None, None)
```

### A08 · El corte del servidor puede quedar antes de una resolución visible en el mismo reporte

Un descarte sintético a las 06:00 UTC del 1 de enero de 2030 aparece en para_revisar. El corte permanece en 19/11/2026 05:48 UTC, última marca del fixture. Audit App actualiza `resuelta_en` al descartar sin movimiento (`inventario/discrepancias.py:389`, 29762c2). La función respeta las cuatro fuentes enumeradas en `db/consultas/CONTRATO.md:241`. La omisión afecta al significado que se da a «datos hasta».

**Corrección sugerida.** Incluir la marca de resolución en el máximo del servidor y acordar si corresponde incluir la creación de discrepancias. Mantener el máximo de horas ocurridas con sus reglas de reloj actuales. Ajustar la definición pública del corte.

```python
def test_corte_incluye_la_resolucion_que_muestra_el_reporte(dueno):
    c = ay.conteo(dueno, 1, D, 3)
    instante = datetime(2030, 1, 1, 6, tzinfo=timezone.utc)
    did = ay.discrepancia(dueno, c, 1, 3, 4, estado="descartada", resuelta_en=instante)
    f = dueno.execute("""
        SELECT momento FROM reportes.para_revisar('2030-01-01','2030-01-01',false)
        WHERE referencia=%s
    """, (f"discrepancia:{did}",)).fetchone()
    assert f["momento"] == instante
    assert ejecutar(dueno, "corte")[0]["ultimo_en_servidor"] >= f["momento"]
```

### A09 · Confirmar todo el faltante vigente puede atribuir al responsable una reducción que hizo el recálculo

Con costo Q4 y diferencia original −8, Audit App propone 3 al recalcular a −3. Al confirmar las tres unidades se borra la recalculada, como en `inventario/discrepancias.py:343` y la propiedad de `inventario/models.py:474` de 29762c2. El SQL devuelve `faltante_reducido`, cantidad 8 y Q20. El ajuste real es de 3 unidades. La regla implementa literalmente `db/consultas/CONTRATO.md:217`. El defecto está en interpretar la comparación con el conteo original como una decisión de la persona. En los registros históricos que carecen de la diferencia al resolver es imposible distinguir ambos motivos solo con esas columnas.

**Corrección sugerida.** Para el historial existente, describir el resultado como diferencia frente al conteo original e impedir atribuciones personales. Para poder identificar una reducción decidida por quien revisó, conservar en origen la diferencia vigente justo antes de resolver y comparar con ella. Versionar el cambio de significado.

```python
def test_resolucion_tras_recalculo_no_atribuye_reduccion_a_la_persona(dueno):
    ay.compra(dueno, 1, D, 10, "4.00")
    c = ay.conteo(dueno, 1, D, 0)
    did = ay.discrepancia(dueno, c, 1, 0, 8, recalculada=-3, requiere_revision=True)
    ref = f"discrepancia:{did}"
    assert dueno.execute("""
        SELECT cantidad FROM reportes.para_revisar(%s,%s,false)
        WHERE referencia=%s AND tipo='revisar_de_nuevo'
    """, (D, E, ref)).fetchone()["cantidad"] == 3
    ajuste = ay.salida(dueno, 1, D, "ajuste", 3)
    dueno.execute("""
        UPDATE public.inventario_discrepanciainventario
        SET estado='resuelta', cantidad_confirmada=3, ajuste_id=%s,
            diferencia_recalculada=NULL, teorico_recalculado=NULL,
            requiere_revision=false, resuelta_en='2026-10-02 12:00-06' WHERE id=%s
    """, (ajuste, did))
    f = revision(dueno, ref)
    assert f is None or f["tipo"] != "faltante_reducido", (f["tipo"], f["monto"])
```

### A10 · Un porcentaje fuera de int4 impide devolver incluso los totales representables de ambos períodos

De Q0.01 a Q250,000.00 corresponde 2,499,999,900 %. PG devuelve SQLSTATE 22003. Los dos importes caben en sus tipos. El mismo estrechamiento aparece en las líneas 41, 46, 51 y 56. El denominador cero está protegido.

**Corrección sugerida.** Acordar la representación de porcentajes extremos. Una salida numeric entera y sus clientes pueden conservar el porcentaje exacto. Si se conserva int4, definir cómo informar el porcentaje fuera de rango y devolver los demás importes.

```python
def test_porcentaje_grande_con_importes_representables(dueno):
    ay.salida(dueno, 1, D, "venta", 1, precio="0.01")
    ay.salida(dueno, 1, E, "venta", 1, precio="250000.00")
    f = ejecutar(dueno, "resumen_comparado", desde=E, hasta=E, desde_ant=D, hasta_ant=D)[0]
    assert f["vendio_pct"] == 2499999900
```

### A11 · Importes que permiten las columnas fuente pueden desbordar numeric(14,2) y abortar el rango

Cantidad 2,000,000 por Q500,000.00 da Q1,000,000,000,000.00. Los tres ensayos dieron 22003 en ventas, mermas y correcciones. Las líneas 299, 358, 415–422 y 856 repiten el límite. También se estrechan agregados posteriores, por ejemplo en `db/consultas/resumen.sql:6` y `db/consultas/perdidas.sql:18`. Varias líneas individualmente válidas pueden rebasar el límite al sumarse. Los valores de la prueba son extremos para el negocio.

**Corrección sugerida.** Conservar numeric exacto y escala de dos decimales sin ese tope intermedio, o fijar y validar en origen un límite de negocio que cubra también los totales de período. Para snapshots dañados conservar la fila y marcar la valoración indeterminada según §2.7.

```python
@pytest.mark.parametrize("origen", ["venta", "merma", "correccion"])
def test_importe_admitido_por_la_fuente(dueno, origen):
    unidades, precio = 2_000_000, "500000.00"
    importe = unidades * Decimal(precio)
    if origen == "correccion":
        cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                            {"tipo": "venta", "cantidad": unidades, "precio_venta_unitario": precio},
                            None, "Prueba", "2026-10-01 12:00-06")
        assert revision(dueno, f"correccion:{cid}")["monto"] == importe
    else:
        ay.salida(dueno, 1, D, origen, unidades, precio=precio, costo=precio)
        f = ejecutar(dueno, "resumen", desde=D, hasta=D)[0]
        assert f["vendio" if origen == "venta" else "perdida_mermas"] == importe
```

### A12 · La lectura del historial descarta cantidades válidas de diez dígitos

Una venta eliminada con cantidad 1,000,000,000 y precio Q0.01 devuelve cantidad y monto nulos. Ambos resultados caben en los tipos de salida. La expresión regular admite hasta nueve dígitos, mientras que `db/fixtures/esquema_audit_app.sql:58` usa integer.

**Corrección sugerida.** Comprobar que el texto es un entero y está dentro del intervalo real de int4 antes de convertirlo. Conservar nulo para datos inválidos. Incluir ambos extremos de int4 al probar la conversión.

```python
def test_cantidad_entera_valida_en_historial(dueno):
    cid = ay.correccion(dueno, "MovimientoSalida", 9, "eliminacion",
                        {"tipo": "venta", "cantidad": 1_000_000_000, "precio_venta_unitario": "0.01"},
                        None, "Prueba", "2026-10-01 12:00-06")
    f = revision(dueno, f"correccion:{cid}")
    assert (f["cantidad"], f["monto"]) == (1_000_000_000, Decimal("10000000.00"))
```

### A13 · Con magnitudes grandes, la división numeric puede redondear antes de que floor calcule los paquetes

Con stock −1,000,000,000,000,000,001 y factor 10, PostgreSQL devolvió −100,000,000,000,000,000. Python devuelve −100,000,000,000,000,001 con //, la operación de `inventario/models.py:166` de 29762c2. Ambas respuestas caben en bigint. Bastan dos salidas sintéticas y factores admitidos por el fixture. El caso excede las escalas habituales del negocio.

**Corrección sugerida.** Calcular el cociente entero exacto con div y el resto con mod. Restar una unidad si el dividendo es negativo y el resto es distinto de cero. Mantener el tratamiento explícito del factor cero.

```python
def test_alcanza_para_coincide_con_division_entera_exacta(dueno):
    raiz = ay.producto(dueno, "A1 base", 1)
    bulto = ay.producto(dueno, "A1 bulto", 1, base=raiz, factor=10**9)
    diez = ay.producto(dueno, "A1 decena", 1, base=raiz, factor=10)
    ay.salida(dueno, bulto, D, "venta", 10**9, precio="0.00")
    ay.salida(dueno, raiz, D, "venta", 1, precio="0.00")
    f = dueno.execute("SELECT alcanza_para FROM reportes.existencias() WHERE producto_id=%s",
                      (diez,)).fetchone()
    assert f["alcanza_para"] == (-(10**18) - 1) // 10
```

### A14 · Una discrepancia a más de cinco niveles puede recibir costo cero aunque la raíz tenga lotes

Con seis niveles, factores 1, un faltante de una unidad y costo raíz Q4, salió Q0.00. En el nivel seis ya no hay fila en la cadena (línea 578). La búsqueda recae en el producto derivado y se aplica el mismo cero que a una raíz sin compras. La suite de `db/pruebas/test_reportes_reglas.py:585` comprueba la terminación, el tipo y el número de filas. El formulario de Audit App impide estas cadenas. La evidencia corresponde a datos anómalos admitidos por el esquema.

**Corrección sugerida.** Conservar un tope y distinguir explícitamente una raíz sin compras de una cadena sin raíz resuelta. Para el segundo caso devolver valoración desconocida, o resolver la raíz con detección de ciclos y un límite acordado.

```python
def test_costo_indeterminado_al_superar_profundidad(dueno):
    p = ay.producto(dueno, "A1 raíz", 1)
    ay.compra(dueno, p, D, 1, "4.00")
    for i in range(6):
        p = ay.producto(dueno, f"A1 nivel {i+1}", 1, base=p)
    c = ay.conteo(dueno, p, D, 0)
    did = ay.discrepancia(dueno, c, p, 0, 1)
    f = revision(dueno, f"discrepancia:{did}")
    assert f["monto"] in (None, Decimal("4.00"))
```

### A15 · Una ventana corta puede materializar y descartar años de movimientos anteriores

EXPLAIN ANALYZE sobre la consulta real mostró que una venta vieja fuera de la ventana llegó al Function Scan y allí se descartó. La llamada entrega ventas desde −infinito y el predicado de llegada se aplica fuera. Lo mismo se deduce de la rama de pérdidas (línea 28) y de `db/consultas/confirmadas_despues.sql:19`; `db/consultas/existencias.sql:45` y la línea 51 recorren toda la historia incluso para un producto. La evidencia mide trabajo ajeno a la ventana. El fixture pequeño no permite acreditar ni refutar el umbral productivo de dos segundos.

**Corrección sugerida.** Pasar los límites de llegada a una función que los aplique en las tablas fuente antes de materializar y conservar el criterio de fecha contable. Usar el indicador directo de compras de A05 para inventario. Comparar filas leídas y tiempo con un histórico sintético representativo.

```python
def test_tardios_no_procesa_ventas_ajenas_a_la_ventana(dueno):
    # Un registro sintético ya basta para observar el descarte en el plan.
    ay.salida(dueno, 1, D, "venta", 1, precio="1.00")
    consulta = cargar("registros_tardios")
    args = dict(antes_de=E, desde_registro="2026-10-02 12:00-06",
                hasta_registro="2026-10-03 12:00-06")
    plan = dueno.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + consulta.sql, args).fetchone()
    def nodos(n):
        yield n
        for hijo in n.get("Plans", []):
            yield from nodos(hijo)
    descartes = sum(n.get("Rows Removed by Filter", 0) for n in nodos(plan["QUERY PLAN"][0]["Plan"])
                    if n.get("Function Name") == "ventas")
    assert descartes == 0
```

### A16 · Una lectura en curso retiene un bloqueo incompatible con algunas migraciones

Tras terminar SELECT sobre productos y mantener abierta la transacción del lector, pg_locks muestra AccessShareLock concedido sobre la tabla fuente. Un ALTER que necesite AccessExclusiveLock debe esperar al final de esa transacción. CA-11 sí verifica que el cuerpo en texto permite cambiar columnas sin dependencias persistentes. Los límites del lector se configuran en `db/rol-solo-lectura.sql:56`; lock_timeout del lector no fija el tiempo de espera del migrador. [Bloqueos de tablas en PostgreSQL](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-TABLES)

**Corrección sugerida.** Precisar la garantía D2, mantener breves las transacciones de reporte y definir el tiempo de espera y reintento del proceso migrador. La prueba caracteriza el bloqueo sin lanzar una migración concurrente.

```python
def test_lectura_abierta_conserva_lock_de_migracion(lector):
    lector.execute("SELECT count(*) FROM reportes.productos()").fetchone()
    f = lector.execute("""
        SELECT EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid()
            AND relation='public.inventario_producto'::regclass
            AND mode='AccessShareLock' AND granted) AS retenido
    """).fetchone()
    assert f["retenido"]   # Caracterización mientras la transacción sigue abierta.
```

### A17 · La versión constante no detecta por sí sola una migración incompatible de Audit App

Al renombrar motivo en la copia transaccional, info siguió en 1.0.0 y la consulta de pérdidas devolvió UndefinedColumn. Amplía el caso de `db/pruebas/test_reportes_ca11_migraciones.py:82`. La versión identifica el contrato desplegado. La promesa de aviso por versión en `db/reportes.sql:23` cubre un supuesto adicional que info no prueba.

**Corrección sugerida.** Separar en la documentación la versión del contrato y la compatibilidad efectiva del esquema fuente. Para detectar deriva, probar las funciones dependientes tras un migrate con datos sintéticos o realizar una comprobación explícita de las columnas requeridas.

```python
def test_info_antes_y_despues_de_un_cambio_incompatible(dueno):
    dueno.execute("ALTER TABLE public.inventario_movimientosalida RENAME motivo TO a1_motivo")
    assert ejecutar(dueno, "info")[0]["version"] == "1.0.0"
    with pytest.raises(psycopg.errors.UndefinedColumn):
        dueno.execute("SELECT * FROM reportes.perdidas(%s,%s)", (D, E))
```

### A18 · El calendario SQL acepta más de 366 días y la resta de fechas infinitas produce un error

Con NULL el calendario fue vacío, con un rango inclusivo de 367 días devolvió 367 filas y con −infinito en el inicio falló con SQLSTATE 22008. El tamaño crece con los días aunque no existan movimientos. Para ventas y pérdidas las comparaciones con un límite nulo no seleccionan movimientos. En para_revisar los abiertos se incluyen independientemente del rango si se solicitan, y el booleano nulo equivale a verdadero (línea 864). El contrato §4 deja la validación del límite del bot al servidor y las consultas históricas usan infinitos deliberadamente. No se ensayaron cargas masivas.

**Corrección sugerida.** Validar finitud, orden y tamaño en cada entrada de calendario antes de restar fechas o expandir la serie. Conservar una vía explícita para el historial de movimientos y una respuesta distinguible para parámetros inválidos.

```python
def test_calendario_con_parametros_fuera_del_contrato(dueno):
    assert ejecutar(dueno, "resumen_por_dia", desde=None, hasta=D) == []
    assert len(ejecutar(dueno, "resumen_por_dia", desde=D, hasta=date(2027, 10, 2))) == 367
    with pytest.raises(psycopg.errors.DatetimeFieldOverflow):
        ejecutar(dueno, "resumen_por_dia", desde="-infinity", hasta=D)
```

### A19 · Conceder CONNECT en una base no limita el lector a esa base

La prueba de catálogo desde la base del fixture devolvió verdadero para CONNECT en la base de mantenimiento postgres del mismo contenedor, por el permiso de PUBLIC. El encabezado en la línea 62 promete exclusividad. Esto acredita el privilegio SQL, sin implicar acceso a tablas ajenas ni acreditar cómo autentica Neon otras bases.

**Corrección sugerida.** Precisar la garantía en el archivo. Si el aislamiento entre bases es obligatorio, comprobar las ACL efectivas de cada base conectable y configurar la política de conexiones con el administrador, teniendo en cuenta a los demás usuarios.

```python
def test_connect_queda_restringido_a_la_base_objetivo(lector):
    f = lector.execute("""
        SELECT has_database_privilege(current_user,'postgres','CONNECT') AS otra
    """).fetchone()
    assert f["otra"] is False
```

## 3. Cobertura y comprobaciones satisfactorias

En la suite original de `db/pruebas/` pasaron **371 pruebas**, una se omitió porque solo guarda muestras a petición y una quedó como fallo esperado (el sobrante sin compras). Se ejecutaron además los 22 casos propuestos arriba y tres controles independientes que pasaron: medianoche de Guatemala en dos zonas de sesión, rechazo de costo nulo por el esquema y permisos efectivos por columna. No se midió la latencia de producción.

| Función | Resultado contrastado |
| --- | --- |
| `info` | Una fila, versión 1.0.0, zona America/Guatemala y hora de corte 0. El alcance del control de versión se documenta en A17. |
| `normalizar` | Transformación por tabla de caracteres y espacios de §1.3, repetible, incluida la ruta de búsqueda. NULL se propaga. Las formas Unicode fuera de la tabla no tienen conversión prometida. |
| `productos` | Incluye inactivos, usa su propio id y factor 1 para una base, y usa el padre inmediato para un derivado. El precio de catálogo y el snapshot de la venta son campos distintos. |
| `ventas` | Precio nulo conserva cantidad y costo, con importe cero. El fixture rechazó un costo nulo con 23502 antes de llegar al reporte. Incluye inactivos y usa la fecha contable aunque la hora del evento sea de otro día. El factor actual se aplica una vez. |
| `perdidas` | Un ajuste negativo aumenta stock y queda fuera de pérdidas. Un faltante positivo suma por el movimiento una vez. Las dos asociaciones al ajuste tienen unicidad en el fixture (líneas 103 y 126). D3 mantiene fecha contable y hora de confirmación separadas. |
| `resumen_diario` | Agrupa ventas y pérdidas antes de combinarlas, también devuelve días con solo pérdidas. En el fixture de referencia vendió Q575, costo Q309, pérdida Q120 y ganancia Q146. |
| `existencias` | En una cadena sin ciclos, cada producto tiene un solo padre y el recorrido parte de raíces. Un ciclo desconectado de raíz no puede entrar en ese recorrido. Una cadena acíclica muy profunda sí cuesta trabajo aunque termine. El stock base descuenta salidas firmadas de derivados directos, igual que Audit App. El factor cero deja alcanza_para nulo. La venta de un nieto queda asignada al padre inmediato y fuera del desglose de una raíz; el contrato modela un nivel y la aplicación impide construir el segundo. |
| `para_revisar` | Pendiente usa la recalculada si existe. Con cero y revisión solicitada solo sale revisar_de_nuevo. Descartado usa la vigente para cantidad y la original en detalle, tal como exige §2.7. Se verifican mitad al par, factor del derivado y notas automáticas. Un array en la raíz del snapshot se trata como objeto vacío. En sesiones UTC y Asia/Tokyo las correcciones a 05:59:59 UTC y 06:00:00 UTC cayeron en días guatemaltecos consecutivos. Un descarte a 06:00:00 UTC cayó en el segundo día. |
| `corte_datos` | Excluye relojes sospechosos del máximo ocurrido. Las cuatro fuentes declaradas del máximo de servidor se reflejan en la función. A08 trata una quinta fuente visible al dueño. |

| Consulta compartida | Regla contrastada y límite relevante |
| --- | --- |
| `info.sql` | Proyecta los tres campos del contrato. A17. |
| `corte.sql` | Adjunta la zona al par de marcas, incluso sin movimientos. A08. |
| `resumen.sql` | Sin movimientos devuelve una fila con ceros y cero días con datos. A11. |
| `resumen_comparado.sql` | Anterior cero produce porcentaje nulo. Usa valor absoluto del anterior y redondeo a la mitad hacia afuera. A10 y A11. |
| `resumen_por_dia.sql` | Completa días vacíos por aritmética de fechas, incluidos los extremos. Rango invertido vacío. A18. |
| `ventas_por_producto.sql` | «Más» incluye inactivos con ventas. «Menos» incluye activos sin ventas. Totales previos al límite y desempates por cantidad, nombre e id. |
| `ventas_unidades_base.sql` | Separa las bases y suma presentaciones directas sin mezclar productos de nombre parecido. Un derivado inactivo aparece si vendió. Un id derivado pasado como base queda fuera. |
| `ventas_por_categoria.sql` | Agrupa según la categoría de la presentación vendida. Totales por categoría y globales previos al recorte. |
| `perdidas.sql` | Separa mermas y faltantes, excluye sobrantes, ordena por costo e id y obtiene totales de ventana. A11. |
| `confirmadas_despues.sql` | Exige fecha anterior al inicio de la ventana y confirmación dentro de los días de Guatemala. No vuelve a sumar la pérdida al día de confirmación. A15. |
| `existencias.sql` | Unión de ids y categorías, lista vacía distinta de NULL y último conteo del padre directo para derivados válidos. A05 y A15. |
| `para_revisar.sql` | Incluye los abiertos anteriores y ordena por prioridad, monto y momento. Se conservan referencia y tipo para desempate. A06–A09 afectan a los datos que recibe. |
| `buscar_productos.sql` | Todas las palabras se buscan como texto literal. % y _ no son comodines. NULL o vacío no devuelve filas. El orden de coincidencia prevalece sobre el estado activo y hay un tope de diez. |
| `categorias.sql` | Cuenta productos y productos activos por id. Excluye categorías sin productos, de acuerdo con §3.14. |
| `registros_tardios.sql` | La ventana de llegada incluye el inicio y excluye el fin. Informa ventas y mermas previas sin alterar los totales del día. A15. |

**Permisos y migraciones.** El catálogo del fixture confirma nueve funciones SQL STABLE SECURITY DEFINER con cuerpo de texto, propiedad del definidor NOLOGIN. PUBLIC carece de EXECUTE sobre las nueve. El lector tiene EXECUTE sobre ellas y cero columnas legibles de auth_user. El definidor puede leer solo id, username, first_name y last_name de esa tabla. Los cuerpos califican las tablas de aplicación, carecen de SQL dinámico y contienen consultas de lectura. No se observó una escritura en tablas de Audit App ni una lectura de credenciales. Las pruebas de permisos de tablas y migraciones pasan. A01, A02 y A16 delimitan, respectivamente, la resolución de nombres, el almacenamiento fuera de esas tablas y los bloqueos transitorios.

## 4. Decisión de apertura

**No apto para abrir el bot a los dueños en esta revisión.** Cerrar A01 y verificar las ACL efectivas del lector. Corregir o retirar temporalmente las respuestas que presentan inventario sin compra (A05), omiten la cantidad modificada (A06) o atribuyen una reducción sin evidencia (A09). A07 requiere validar los campos antes de reenviar el historial. El criterio de reapertura es que los ejemplos afectados den la respuesta acordada con permisos de lector y que continúen cuadrando CA-3 y CA-4. Los casos de magnitudes extremas y las notas operativas tienen una prioridad distinta de los errores que surgen del uso normal.
