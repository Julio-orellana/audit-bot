# Migraciones del esquema `reportes`

Cada archivo de esta carpeta pasa el esquema `reportes` de una versión a la siguiente en una base que **ya** tiene la anterior. Para instalar desde cero se usa `db/reportes.sql`. El contrato está en `db/consultas/CONTRATO.md` (§5 dice qué es una versión menor y en qué orden se sube) y los pasos para aplicar cada una, en `spec/features/001-vistas-reportes/plan.md` §7.

| Archivo | De → a | Reversión | Estado |
| --- | --- | --- | --- |
| `1.1.0.sql` | 1.0.0 → 1.1.0 | `1.1.0-reversion.sql` | Aplicada en producción el 1/12/2026 |
| `1.2.0.sql` | 1.1.0 → 1.2.0 | `1.2.0-reversion.sql` | Aplicada en producción el 3/12/2026 |
| `1.3.0.sql` | 1.2.0 → 1.3.0 | `1.3.0-reversion.sql` | Aplicada en producción el 3/12/2026 |

**Una migración aplicada no se edita.** Si hay que corregir algo, va en la siguiente (por ejemplo, 1.3.1), que parte de lo que la anterior dejó. Por eso lo de este archivo se aplica **desde la próxima migración**: las tres de arriba se quedan como están.

## Reglas de toda migración

1. **Una sola transacción**, con la guarda que comprueba que el archivo llegó entero (`SAVEPOINT` y la marca `reportes.transaccion`). Si algo falla, no queda nada a medias.
2. **Paso 0: comprobar antes de tocar.** Versión de partida, las funciones que debe haber, el md5 del cuerpo de cada una, quién la ejecuta y, desde ahora, **la ACL de cada función** (abajo). Si algo no es lo que el archivo conoce, se detiene sin cambiar nada: no se migra sobre un estado desconocido.
3. **Las funciones son copia literal de `db/reportes.sql`**, entre las marcas `>>> INICIO` y `<<< FIN`. La prueba de la migración no deja que se separen.
4. **Comprobación final** con el md5 de cada cuerpo de la versión nueva, el dueño, la ruta de búsqueda, que PUBLIC no ejecuta y que el lector ejecuta lo mismo que antes.
5. **Su reversión**, con las mismas guardas, y la prueba de ida y vuelta: `db/pruebas/test_reportes_migracion_<versión>.py`.
6. **No toca nada de Audit App**: ni tablas, ni índices, ni roles, ni permisos sobre tablas. La huella (`db/verificacion/huella.sql`) es la misma antes y después.
7. **Primero la base y después el código** que usa lo nuevo; al revertir, al revés (CONTRATO §5).

## Plantilla del encabezado

Lo que lleva el comentario inicial de cada migración, en este orden. Se copia y se llena; ninguna parte se omite, y si una no aplica se dice.

```sql
-- =====================================================================
-- audit-bot · db/migraciones/<versión>.sql
--
-- Pasa el esquema `reportes` de la versión <anterior> a la <versión> en
-- una base que YA tiene la <anterior>. <Por qué: hallazgos o feature.>
--
-- QUÉ TOCA
--   * <Qué funciones se crean, se sustituyen o se borran, y cuáles quedan
--     byte por byte como estaban.>
--   * <Si una función cambia de parámetros (DROP + CREATE): qué se le
--     repone y cómo se comprueba.>
--   NO crea ni cambia roles, membresías ni permisos sobre tablas. NO toca
--   nada de `public` ni de Audit App.
--
-- DESDE DÓNDE SE PUEDE APLICAR
--   * Sobre la <anterior> publicada: el paso 0 compara el md5 del cuerpo
--     de cada función.
--   * Sobre la <versión>: se puede repetir; el resultado es el mismo.
--   * Con otra versión, con una función de más o de menos, con un lector
--     que ejecuta solo algunas, o con una ACL que no es la del contrato:
--     se detiene sin cambiar nada.
--
-- PERMISOS DEL LECTOR (auditoría A4b-17)
--   * El paso 0 exige la ACL del contrato en todas las funciones ANTES de
--     sustituir ninguna: el dueño y, si el lector las ejecuta, el lector
--     con EXECUTE sin opción de delegar, concedido por el dueño. Nadie
--     más, y nunca PUBLIC.
--   * <Qué permisos repone esta migración y a quién. Si no borra ninguna
--     función, CREATE OR REPLACE los conserva y aquí se dice eso.>
--
-- QUIÉN Y CÓMO
--   * El mismo rol que aplicó db/reportes.sql: el dueño de las tablas de
--     Audit App en Neon. Nunca el lector.
--       psql "<url del dueño>" -X -v ON_ERROR_STOP=1 -f db/migraciones/<versión>.sql
--   * Orden: rama de prueba → huella → este archivo → huella →
--     db/rol-solo-lectura.sql → comparación con Audit App → producción.
--   * <Qué va primero, la base o el código, y por qué.>
--
-- REVERSIÓN: db/migraciones/<versión>-reversion.sql.
-- =====================================================================
```

## La ACL del contrato, antes de sustituir funciones

La ACL que deja `db/reportes.sql` más `db/rol-solo-lectura.sql` en cada función de `reportes` es esta, y ninguna otra:

```text
{reportes_definidor=X/reportes_definidor,reportes_lector=X/reportes_definidor}
```

Es decir: el dueño de la función, y `reportes_lector` con `EXECUTE` **sin** opción de delegar (`X`, no `X*`), concedido por el dueño. Antes de ejecutar `db/rol-solo-lectura.sql` solo está el dueño; eso también es del contrato. PUBLIC no aparece nunca.

El bloque siguiente va en el paso 0 de la migración, **antes** de cualquier `DROP FUNCTION` o `CREATE OR REPLACE FUNCTION`, dentro de la transacción. Si alguna función tiene otra cosa, se detiene y lo dice: quién tiene el permiso, si puede delegarlo y quién se lo dio. No cambia nada.

<!-- acl:inicio -->
```sql
-- La ACL de cada función es la del contrato (auditoría A4b-17). Se
-- comprueba ANTES de sustituir funciones: una migración que borra una
-- función y la vuelve a crear solo sabe reponer el EXECUTE simple del
-- lector. Si alguien tuviera otra cosa (EXECUTE con opción de delegar,
-- un permiso a otro rol o a PUBLIC), se perdería sin aviso.
DO $acl$
DECLARE
  fuera text;
BEGIN
  SELECT pg_catalog.string_agg(
           pg_catalog.format(
             '%s: %s%s%s',
             p.oid::pg_catalog.regprocedure,
             CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END,
             CASE WHEN a.is_grantable THEN ' con opción de delegar' ELSE '' END,
             CASE WHEN a.grantor <> p.proowner
                  THEN ', concedido por ' || pg_catalog.pg_get_userbyid(a.grantor)::text ELSE '' END),
           '; ' ORDER BY p.proname, a.grantee)
    INTO fuera
    FROM pg_catalog.pg_proc p
   CROSS JOIN LATERAL pg_catalog.aclexplode(
           COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
   WHERE p.pronamespace = 'reportes'::pg_catalog.regnamespace
     AND NOT (    a.privilege_type = 'EXECUTE'
              AND a.grantor = p.proowner
              AND (   a.grantee = p.proowner
                   OR (    NOT a.is_grantable
                       AND a.grantee = (SELECT r.oid
                                          FROM pg_catalog.pg_roles r
                                         WHERE r.rolname = 'reportes_lector'))));
  IF fuera IS NOT NULL THEN
    RAISE EXCEPTION 'Las funciones de reportes tienen permisos que no son los del contrato (el dueño y reportes_lector con EXECUTE sin opción de delegar): %. Esta migración no los conoce y no toca nada: hay que ver por qué están antes de migrar.', fuera;
  END IF;
END
$acl$;
```
<!-- acl:fin -->

Cómo lee cada entrada: `aclexplode` da una fila por permiso con quién lo tiene (`grantee`; 0 es PUBLIC), quién lo dio (`grantor`) y si lo puede delegar (`is_grantable`). Una función sin ACL propia (`proacl` nulo) tiene la de fábrica, que incluye a PUBLIC: por eso se mira `acldefault` y también se rechaza.

La comprobación de siempre se queda: el lector ejecuta las diez funciones o ninguna. Esta es más estricta y va además de aquella. `db/pruebas/test_migraciones_plantilla.py` ejecuta este mismo bloque, leído de aquí, contra la ACL del contrato y contra cada variante.

## El caso de la 1.3.0, que ya está aplicada

`1.3.0.sql` borra `ventas(date, date)` y `perdidas(date, date)` y las crea con cuatro parámetros. Antes de borrarlas anota quién tenía `EXECUTE` y después se lo devuelve, pero mira solo **si** podía ejecutar (`has_function_privilege`), no la entrada completa de la ACL. La auditoría A4b (hallazgo 17, baja y condicional) encontró lo que eso deja pasar:

- Si antes de migrar alguien le hubiera dado al lector `EXECUTE ... WITH GRANT OPTION` sobre `ventas`, la migración termina bien y deja un `EXECUTE` simple. La opción de delegar se pierde sin aviso, y la reversión tampoco la devuelve.
- Con la ACL del contrato, que es la que instalan los archivos del proyecto, no pasa nada de eso: el lector termina con lo mismo que tenía. Para saber si una base la tiene, el bloque de arriba se puede ejecutar suelto: solo lee.

No se corrige en `1.3.0.sql`: ya está aplicada, y perder una delegación que el contrato nunca dio no es un daño que reparar. Queda documentado aquí y en `db/pruebas/test_reportes_migracion_1_3_0.py` (`test_a4b_una_acl_preexistente_con_delegacion_no_hace_ida_y_vuelta`), y la próxima migración lleva el bloque de arriba: con esa misma variante se detiene antes de borrar nada.
