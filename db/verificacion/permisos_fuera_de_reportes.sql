-- =====================================================================
-- audit-bot · db/verificacion/permisos_fuera_de_reportes.sql
--
-- Complemento de huella.sql (CA-2 y CA-8 de 001): lista TODO lo que los
-- dos roles de este proyecto pueden hacer fuera del esquema `reportes`.
-- Solo lee el catálogo; no escribe nada.
--
-- RESULTADO ESPERADO, exactamente 11 líneas, todas de `reportes_definidor`:
--   reportes_definidor|tabla|public.inventario_categoria|SELECT
--   reportes_definidor|tabla|public.inventario_conteofisico|SELECT
--   reportes_definidor|tabla|public.inventario_correccionhistorial|SELECT
--   reportes_definidor|tabla|public.inventario_discrepanciainventario|SELECT
--   reportes_definidor|tabla|public.inventario_lotecompra|SELECT
--   reportes_definidor|tabla|public.inventario_movimientosalida|SELECT
--   reportes_definidor|tabla|public.inventario_producto|SELECT
--   reportes_definidor|columna|public.auth_user.first_name|SELECT
--   reportes_definidor|columna|public.auth_user.id|SELECT
--   reportes_definidor|columna|public.auth_user.last_name|SELECT
--   reportes_definidor|columna|public.auth_user.username|SELECT
-- Ninguna línea de `reportes_lector`: el lector no toca Audit App.
-- Antes de aplicar db/reportes.sql, y después de la reversión: 0 líneas.
--
-- Aquí solo salen permisos dados directamente a esos dos roles. Lo que
-- Postgres da a todos (PUBLIC), como usar el esquema `public`, no cuenta.
--
-- USO
--   psql "<url>" -X -A -t -f db/verificacion/permisos_fuera_de_reportes.sql
-- =====================================================================

WITH
roles AS (
  SELECT r.oid, r.rolname
    FROM pg_catalog.pg_roles r
   WHERE r.rolname IN ('reportes_definidor', 'reportes_lector')
),
fuera AS (
  SELECT n.oid, n.nspname
    FROM pg_catalog.pg_namespace n
   WHERE n.nspname <> 'reportes'
),
permisos AS (
  SELECT r.rolname, 'esquema'::text AS clase, f.nspname::text AS objeto, a.privilege_type
    FROM fuera f
    JOIN pg_catalog.pg_namespace n ON n.oid = f.oid
   CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) a
    JOIN roles r ON r.oid = a.grantee

  UNION ALL
  SELECT r.rolname,
         CASE WHEN c.relkind = 'S' THEN 'secuencia' ELSE 'tabla' END,
         f.nspname || '.' || c.relname,
         a.privilege_type
    FROM pg_catalog.pg_class c
    JOIN fuera f ON f.oid = c.relnamespace
   CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
    JOIN roles r ON r.oid = a.grantee

  UNION ALL
  SELECT r.rolname, 'columna', f.nspname || '.' || c.relname || '.' || t.attname, a.privilege_type
    FROM pg_catalog.pg_attribute t
    JOIN pg_catalog.pg_class c ON c.oid = t.attrelid
    JOIN fuera f ON f.oid = c.relnamespace
   CROSS JOIN LATERAL pg_catalog.aclexplode(t.attacl) a
    JOIN roles r ON r.oid = a.grantee

  UNION ALL
  SELECT r.rolname, 'funcion',
         f.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
         a.privilege_type
    FROM pg_catalog.pg_proc p
    JOIN fuera f ON f.oid = p.pronamespace
   CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
    JOIN roles r ON r.oid = a.grantee

  UNION ALL
  -- Objetos de los que alguno de los dos sea dueño (no debe haber ninguno).
  SELECT r.rolname, 'dueño de tabla', f.nspname || '.' || c.relname, '(todo)'
    FROM pg_catalog.pg_class c
    JOIN fuera f ON f.oid = c.relnamespace
    JOIN roles r ON r.oid = c.relowner

  UNION ALL
  SELECT r.rolname, 'dueño de función', f.nspname || '.' || p.proname, '(todo)'
    FROM pg_catalog.pg_proc p
    JOIN fuera f ON f.oid = p.pronamespace
    JOIN roles r ON r.oid = p.proowner

  UNION ALL
  SELECT r.rolname, 'dueño de esquema', f.nspname::text, '(todo)'
    FROM pg_catalog.pg_namespace n
    JOIN fuera f ON f.oid = n.oid
    JOIN roles r ON r.oid = n.nspowner

  UNION ALL
  -- Membresías: ninguno de los dos debe ser miembro de otro rol.
  SELECT r.rolname, 'miembro de', pg_catalog.pg_get_userbyid(m.roleid)::text, '(hereda sus permisos)'
    FROM pg_catalog.pg_auth_members m
    JOIN roles r ON r.oid = m.member
)
SELECT pg_catalog.format('%s|%s|%s|%s', p.rolname, p.clase, p.objeto, p.privilege_type)
  FROM permisos p
 ORDER BY p.rolname,
          CASE p.clase WHEN 'tabla' THEN 1 WHEN 'columna' THEN 2 ELSE 3 END,
          p.objeto COLLATE "C",
          p.privilege_type;
