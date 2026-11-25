-- =====================================================================
-- audit-bot · db/verificacion/huella.sql   (criterio CA-2 de 001)
--
-- Saca una «huella» de todo lo que hay en la base FUERA del esquema
-- `reportes`: esquemas, tablas, índices, vistas, columnas, funciones y
-- permisos por defecto. Si la huella de antes y la de después de
-- aplicar db/reportes.sql y db/rol-solo-lectura.sql son idénticas, no
-- se cambió nada de Audit App.
--
-- Solo lee el catálogo de Postgres. No lee ni un dato del negocio y no
-- escribe nada. Lo puede ejecutar cualquier rol.
--
-- USO
--   psql "<url>" -X -A -t -f db/verificacion/huella.sql > db/verificacion/salida/huella-antes.txt
--   ... aplicar db/reportes.sql y db/rol-solo-lectura.sql ...
--   psql "<url>" -X -A -t -f db/verificacion/huella.sql > db/verificacion/salida/huella-despues.txt
--   diff db/verificacion/salida/huella-antes.txt db/verificacion/salida/huella-despues.txt && echo IDENTICA
--
-- QUÉ SALE
--   * Líneas `resumen|<catálogo>|filas=N|md5=...`: una por catálogo
--     (pg_namespace, pg_class, pg_attribute, pg_proc, pg_default_acl),
--     con TODO lo que no es `reportes`, incluidos los esquemas del sistema.
--   * Líneas `detalle|...`: cada objeto de los esquemas que no son del
--     sistema (los de Audit App), para ver con `diff` qué cambió.
--
-- QUÉ NO ENTRA, Y POR QUÉ
--   * El esquema `reportes` (es lo que se crea) y los esquemas
--     temporales y de TOAST.
--   * Columnas que cambian solas (tamaños, estadísticas, vacuum).
--   * Los permisos del rol `reportes_definidor`. Con la decisión D2 = B
--     ese rol recibe SELECT sobre 8 tablas de Audit App: es el único
--     cambio fuera de `reportes`, es intencional y se comprueba aparte,
--     uno por uno, con db/verificacion/permisos_fuera_de_reportes.sql.
--     Los permisos de cualquier otro rol, incluido `reportes_lector`,
--     SÍ entran: si el lector recibiera algo sobre Audit App, la huella
--     cambiaría.
--   * Una tabla sin permisos explícitos y la misma tabla con solo los
--     permisos por defecto de su dueño cuentan como iguales: Postgres
--     escribe esa lista la primera vez que alguien hace un GRANT, y no
--     vuelve a dejarla vacía al quitarlo.
-- =====================================================================

WITH
excluidos AS (
  SELECT n.oid
    FROM pg_catalog.pg_namespace n
   WHERE n.nspname = 'reportes'
      OR n.nspname LIKE 'pg\_toast%'
      OR n.nspname LIKE 'pg\_temp%'
),
sistema AS (
  SELECT n.oid
    FROM pg_catalog.pg_namespace n
   WHERE n.nspname IN ('pg_catalog', 'information_schema')
),
rol_definidor AS (
  SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = 'reportes_definidor'
),
lineas AS (
  -- Esquemas
  SELECT 'pg_namespace'::text AS catalogo,
         n.oid IN (SELECT s.oid FROM sistema s) AS del_sistema,
         pg_catalog.format('%s|dueno=%s|permisos=%s',
           n.nspname,
           pg_catalog.pg_get_userbyid(n.nspowner),
           (SELECT COALESCE(pg_catalog.string_agg(
                     pg_catalog.format('%s:%s%s<%s',
                       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
                       a.privilege_type,
                       CASE WHEN a.is_grantable THEN '*' ELSE '' END,
                       pg_catalog.pg_get_userbyid(a.grantor)),
                     ',' ORDER BY 1), '')
              FROM pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) a
             WHERE a.grantee NOT IN (SELECT d.oid FROM rol_definidor d))
         ) AS linea
    FROM pg_catalog.pg_namespace n
   WHERE n.oid NOT IN (SELECT e.oid FROM excluidos e)

  UNION ALL
  -- Tablas, índices, secuencias, vistas…
  SELECT 'pg_class',
         c.relnamespace IN (SELECT s.oid FROM sistema s),
         pg_catalog.format('%s.%s|tipo=%s|dueno=%s|persistencia=%s|columnas=%s|checks=%s|indices=%s|reglas=%s|triggers=%s|rls=%s/%s|particion=%s|opciones=%s|definicion=%s|permisos=%s',
           c.relnamespace::regnamespace,
           c.relname,
           c.relkind,
           pg_catalog.pg_get_userbyid(c.relowner),
           c.relpersistence,
           c.relnatts,
           c.relchecks,
           c.relhasindex,
           c.relhasrules,
           c.relhastriggers,
           c.relrowsecurity,
           c.relforcerowsecurity,
           c.relispartition,
           COALESCE(c.reloptions::text, ''),
           CASE
             WHEN c.relkind IN ('i', 'I') THEN pg_catalog.md5(pg_catalog.pg_get_indexdef(c.oid))
             WHEN c.relkind IN ('v', 'm') THEN pg_catalog.md5(pg_catalog.pg_get_viewdef(c.oid))
             ELSE ''
           END,
           (SELECT COALESCE(pg_catalog.string_agg(
                     pg_catalog.format('%s:%s%s<%s',
                       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
                       a.privilege_type,
                       CASE WHEN a.is_grantable THEN '*' ELSE '' END,
                       pg_catalog.pg_get_userbyid(a.grantor)),
                     ',' ORDER BY 1), '')
              FROM pg_catalog.aclexplode(COALESCE(c.relacl,
                     pg_catalog.acldefault(CASE WHEN c.relkind = 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))) a
             WHERE a.grantee NOT IN (SELECT d.oid FROM rol_definidor d))
         )
    FROM pg_catalog.pg_class c
   WHERE c.relnamespace NOT IN (SELECT e.oid FROM excluidos e)

  UNION ALL
  -- Columnas
  SELECT 'pg_attribute',
         c.relnamespace IN (SELECT s.oid FROM sistema s),
         pg_catalog.format('%s.%s|n=%s|%s|tipo=%s|no_nulo=%s|con_defecto=%s|identidad=%s|generada=%s|borrada=%s|permisos=%s',
           c.relnamespace::regnamespace,
           c.relname,
           t.attnum,
           t.attname,
           pg_catalog.format_type(t.atttypid, t.atttypmod),
           t.attnotnull,
           t.atthasdef,
           t.attidentity,
           t.attgenerated,
           t.attisdropped,
           (SELECT COALESCE(pg_catalog.string_agg(
                     pg_catalog.format('%s:%s%s<%s',
                       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
                       a.privilege_type,
                       CASE WHEN a.is_grantable THEN '*' ELSE '' END,
                       pg_catalog.pg_get_userbyid(a.grantor)),
                     ',' ORDER BY 1), '')
              FROM pg_catalog.aclexplode(t.attacl) a
             WHERE a.grantee NOT IN (SELECT d.oid FROM rol_definidor d))
         )
    FROM pg_catalog.pg_attribute t
    JOIN pg_catalog.pg_class c ON c.oid = t.attrelid
   WHERE t.attnum > 0
     AND c.relnamespace NOT IN (SELECT e.oid FROM excluidos e)

  UNION ALL
  -- Funciones y procedimientos
  SELECT 'pg_proc',
         p.pronamespace IN (SELECT s.oid FROM sistema s),
         pg_catalog.format('%s.%s(%s)|dueno=%s|lenguaje=%s|clase=%s|definer=%s|volatilidad=%s|estricta=%s|conjunto=%s|configuracion=%s|cuerpo=%s|permisos=%s',
           p.pronamespace::regnamespace,
           p.proname,
           pg_catalog.pg_get_function_identity_arguments(p.oid),
           pg_catalog.pg_get_userbyid(p.proowner),
           (SELECT l.lanname FROM pg_catalog.pg_language l WHERE l.oid = p.prolang),
           p.prokind,
           p.prosecdef,
           p.provolatile,
           p.proisstrict,
           p.proretset,
           COALESCE(p.proconfig::text, ''),
           pg_catalog.md5(COALESCE(p.prosrc, '') || '|' || COALESCE(p.probin, '') || '|' || (p.prosqlbody IS NOT NULL)::text),
           (SELECT COALESCE(pg_catalog.string_agg(
                     pg_catalog.format('%s:%s%s<%s',
                       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
                       a.privilege_type,
                       CASE WHEN a.is_grantable THEN '*' ELSE '' END,
                       pg_catalog.pg_get_userbyid(a.grantor)),
                     ',' ORDER BY 1), '')
              FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
             WHERE a.grantee NOT IN (SELECT d.oid FROM rol_definidor d))
         )
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace NOT IN (SELECT e.oid FROM excluidos e)

  UNION ALL
  -- Permisos por defecto (ALTER DEFAULT PRIVILEGES) que no son de `reportes`
  SELECT 'pg_default_acl',
         false,
         pg_catalog.format('rol=%s|esquema=%s|objetos=%s|permisos=%s',
           pg_catalog.pg_get_userbyid(d.defaclrole),
           CASE WHEN d.defaclnamespace = 0 THEN '(todos)' ELSE d.defaclnamespace::regnamespace::text END,
           d.defaclobjtype,
           d.defaclacl::text)
    FROM pg_catalog.pg_default_acl d
   WHERE d.defaclnamespace NOT IN (SELECT e.oid FROM excluidos e)
)
SELECT x.salida
  FROM (
    SELECT 1 AS bloque,
           c.catalogo AS orden,
           pg_catalog.format('resumen|%s|filas=%s|md5=%s',
             c.catalogo,
             (SELECT pg_catalog.count(*) FROM lineas l WHERE l.catalogo = c.catalogo),
             pg_catalog.md5(COALESCE(
               (SELECT pg_catalog.string_agg(l.linea, E'\n' ORDER BY l.linea COLLATE "C")
                  FROM lineas l WHERE l.catalogo = c.catalogo), ''))
           ) AS salida
      FROM (VALUES ('pg_namespace'), ('pg_class'), ('pg_attribute'), ('pg_proc'), ('pg_default_acl')) AS c(catalogo)
    UNION ALL
    SELECT 2,
           l.catalogo || '|' || l.linea,
           pg_catalog.format('detalle|%s|%s', l.catalogo, l.linea)
      FROM lineas l
     WHERE NOT l.del_sistema
  ) x
 ORDER BY x.bloque, x.orden COLLATE "C";
