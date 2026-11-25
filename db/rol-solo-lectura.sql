-- =====================================================================
-- audit-bot · db/rol-solo-lectura.sql
--
-- Crea el rol `reportes_lector`, que usan el reporte diario (GitHub
-- Actions) y el bot (Cloudflare Worker vía Hyperdrive).
-- Puede LEER lo que hay en el esquema `reportes` y NADA MÁS. No puede
-- leer ni escribir ninguna tabla de Audit App.
--
-- QUIÉN Y CÓMO
--   * Lo ejecuta Julio, a mano, conectado como el rol dueño de la base
--     en Neon (el que creó las tablas de Audit App, normalmente
--     `neondb_owner`), desde el SQL Editor de Neon o con:
--       psql "<url del dueño>" -v ON_ERROR_STOP=1 -f db/rol-solo-lectura.sql
--   * NO crear este rol desde la consola, la API ni la CLI de Neon sin
--     `--access`: esos roles entran en `neon_superuser` y pueden
--     escribir en todo. Creado por SQL, no hereda nada.
--   * Primero en la rama `prueba-reportes`; después en `main`, con la
--     rama de respaldo ya creada (spec/features/001-vistas-reportes/plan.md §7).
--
-- CUÁNDO
--   * Se puede ejecutar en la fase 0: crea el rol, todavía sin permisos
--     de lectura.
--   * Se vuelve a ejecutar en la fase 1, después de db/reportes.sql: ahí
--     da los permisos sobre `reportes`.
--   * Ejecutarlo varias veces no cambia el resultado.
--
-- CONTRASEÑA: no va en este archivo (paso 2, al final).
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. El rol
--    Valores por defecto de CREATE ROLE: NOSUPERUSER, NOCREATEDB,
--    NOCREATEROLE, NOREPLICATION, NOBYPASSRLS. No se escriben a
--    propósito: en Neon, el dueño de la base no es superusuario y
--    algunos de esos atributos no los puede tocar. La consulta V1 de
--    abajo comprueba que quedaron así.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reportes_lector') THEN
    CREATE ROLE reportes_lector LOGIN NOINHERIT CONNECTION LIMIT 5;
  END IF;
END
$$;

-- Si ya existía, se deja igual que si se acabara de crear.
ALTER ROLE reportes_lector LOGIN NOINHERIT CONNECTION LIMIT 5;

-- Cada sesión de este rol arranca en solo lectura, con tiempos límite y
-- mirando primero el esquema `reportes`. Es una capa más, no la principal:
-- el rol podría cambiar estos valores en su sesión, pero aunque lo haga
-- sigue sin tener permisos para escribir (eso lo garantizan los GRANT).
ALTER ROLE reportes_lector SET default_transaction_read_only = on;
ALTER ROLE reportes_lector SET statement_timeout = '15s';
ALTER ROLE reportes_lector SET lock_timeout = '3s';
ALTER ROLE reportes_lector SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE reportes_lector SET search_path = reportes;

-- ---------------------------------------------------------------------
-- 2. Conectarse a esta base (y a ninguna otra)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO reportes_lector', current_database());
END
$$;

-- Por si alguna vez se le dio algo directamente sobre las tablas de
-- Audit App: se quita. Solo afecta a este rol, no toca permisos de nadie más.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM reportes_lector;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM reportes_lector;

-- ---------------------------------------------------------------------
-- 3. Lectura del esquema `reportes` (solo si ya existe)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'reportes') THEN
    RAISE NOTICE 'El esquema reportes todavía no existe. El rol quedó creado SIN permisos de lectura. Vuelve a ejecutar este archivo después de db/reportes.sql (fase 1).';
    RETURN;
  END IF;

  EXECUTE 'GRANT USAGE ON SCHEMA reportes TO reportes_lector';

  -- «ALL TABLES» incluye las vistas.
  EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA reportes TO reportes_lector';

  -- Lo que se cree después en `reportes` (por quien ejecuta este archivo)
  -- también será legible, sin volver a dar permisos.
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA reportes GRANT SELECT ON TABLES TO reportes_lector';

  -- Nunca escribir a través de una vista. Postgres deja escribir en una
  -- vista simple (de una sola tabla) si se tiene INSERT/UPDATE/DELETE
  -- sobre ella, y esa escritura llegaría a la tabla de Audit App.
  EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA reportes FROM reportes_lector';

  -- Nadie que no sea el dueño crea objetos en `reportes`.
  EXECUTE 'REVOKE CREATE ON SCHEMA reportes FROM PUBLIC';

  -- Decisión D2 = B (25/11/2026): `reportes` usa funciones en lugar de
  -- vistas, así que el lector necesita EXECUTE sobre ellas.
  -- db/reportes.sql le quita EXECUTE a PUBLIC en cada función: este es
  -- el único rol que las puede llamar. Quien ejecuta este archivo puede
  -- dar ese permiso porque db/reportes.sql lo dejó como miembro de
  -- `reportes_definidor`, el dueño de las funciones.
  EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA reportes TO reportes_lector';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA reportes GRANT EXECUTE ON FUNCTIONS TO reportes_lector';
END
$$;

COMMIT;


-- =====================================================================
-- PASO 2 · Contraseña (fuera de este archivo, una sola vez)
--
--   Genera una larga:   openssl rand -base64 32
--   Y asígnala desde psql (envía la contraseña ya cifrada, no en texto):
--       \password reportes_lector
--
--   Si Neon la rechaza por ese camino, usa en el SQL Editor:
--       ALTER ROLE reportes_lector PASSWORD '<la generada>';
--   y borra esa línea del historial del editor.
--
--   Con ella arma la cadena de conexión (con sslmode=require) para el
--   secreto REPORTES_DATABASE_URL de GitHub y para Hyperdrive. No la
--   guardes en el repositorio.
-- =====================================================================


-- =====================================================================
-- COMPROBACIONES (solo lectura). Ejecutarlas después de cada corrida.
-- =====================================================================

-- V1. Atributos del rol.
-- Esperado: rolsuper, rolcreaterole, rolcreatedb, rolreplication,
-- rolbypassrls y rolinherit en false; rolcanlogin en true;
-- rolconnlimit = 5; rolconfig con los cinco valores del paso 1.
SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
       rolbypassrls, rolinherit, rolcanlogin, rolconnlimit, rolconfig
FROM pg_roles
WHERE rolname = 'reportes_lector';

-- V2. No es miembro de ningún otro rol.
-- Esperado: 0 filas. En especial: ni neon_superuser, ni pg_read_all_data,
-- ni pg_write_all_data.
SELECT r.rolname AS es_miembro_de
FROM pg_auth_members m
JOIN pg_roles r ON r.oid = m.roleid
WHERE m.member = 'reportes_lector'::regrole;

-- V3. Nada fuera de `reportes`.
-- Esperado: 0 filas. Si apareciera algo de un esquema propio de Neon
-- (por ejemplo `neon`), no es de Audit App; lo que no puede aparecer
-- nunca es una tabla de `public`.
SELECT n.nspname AS esquema, c.relname AS objeto, c.relkind AS tipo
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND n.nspname <> 'reportes'
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg_toast%'
  AND has_table_privilege('reportes_lector', c.oid,
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER');

-- V4. No puede crear tablas ni esquemas.
-- Esperado: false, false.
-- Si `crea_en_public` da true (Postgres 14 o anterior), NO corrijas nada
-- por tu cuenta: arreglarlo toca permisos que usa Audit App. Avísame y lo
-- decidimos.
SELECT has_schema_privilege('reportes_lector', 'public', 'CREATE')                AS crea_en_public,
       has_database_privilege('reportes_lector', current_database(), 'CREATE')   AS crea_esquemas;

-- ---- V5 y V6 tienen sentido cuando ya existe `reportes` (fase 1). ----
-- ---- En la fase 0 dan NULL y 0 filas, sin error.                  ----

-- V5. Permisos sobre el esquema.  Esperado en la fase 1: true, false.
SELECT has_schema_privilege('reportes_lector', to_regnamespace('reportes'), 'USAGE')  AS usa_reportes,
       has_schema_privilege('reportes_lector', to_regnamespace('reportes'), 'CREATE') AS crea_en_reportes;

-- V6. Dentro de `reportes`: lee todo y no escribe nada.
-- Esperado: puede_leer = true y puede_escribir = false en cada fila.
SELECT c.relname AS objeto,
       has_table_privilege('reportes_lector', c.oid, 'SELECT') AS puede_leer,
       has_table_privilege('reportes_lector', c.oid,
         'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS puede_escribir
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'reportes'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
ORDER BY 1;

-- V7. Las funciones de `reportes` (decisión D2 = B): las ejecuta todas.
-- Esperado: puede_ejecutar = true y publico_puede = false en cada fila.
SELECT p.proname AS funcion,
       has_function_privilege('reportes_lector', p.oid, 'EXECUTE') AS puede_ejecutar,
       has_function_privilege('public', p.oid, 'EXECUTE')          AS publico_puede
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'reportes'
ORDER BY 1;


-- =====================================================================
-- PRUEBA DE HUMO, conectado COMO reportes_lector (fase 1)
--
--   SELECT * FROM reportes.info;                          -- funciona
--   SELECT count(*) FROM public.inventario_producto;      -- ERROR: permission denied
--   SELECT count(*) FROM public.auth_user;                -- ERROR: permission denied
--   CREATE TABLE reportes.prueba (id int);                -- ERROR
--   SHOW transaction_read_only;                           -- on
-- =====================================================================


--   Una tabla TEMPORAL sí la puede crear si apaga el solo lectura en su
--   propia sesión: vive solo en esa sesión, desaparece al cerrarla y no
--   toca nada de Audit App. Viene del permiso TEMP que Postgres da a
--   todos; quitarlo afectaría a todos los roles, así que se deja.
-- =====================================================================


-- =====================================================================
-- REVERSIÓN (no ejecutar salvo que se quiera quitar el rol)
-- `DROP OWNED BY` no sirve aquí: el dueño de la base no es
-- superusuario y en Postgres 16 eso falla. Se quitan los permisos uno
-- por uno. Si el esquema `reportes` ya no existe (porque antes se hizo
-- `DROP SCHEMA reportes CASCADE`, ver db/reportes.sql), omite las cinco
-- primeras líneas: quedan solo las dos últimas.
--
--   BEGIN;
--   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector;
--   ALTER DEFAULT PRIVILEGES IN SCHEMA reportes REVOKE EXECUTE ON FUNCTIONS FROM reportes_lector;
--   REVOKE ALL ON ALL TABLES IN SCHEMA reportes FROM reportes_lector;
--   ALTER DEFAULT PRIVILEGES IN SCHEMA reportes REVOKE SELECT ON TABLES FROM reportes_lector;
--   REVOKE ALL ON SCHEMA reportes FROM reportes_lector;
--   DO $$ BEGIN EXECUTE format('REVOKE ALL ON DATABASE %I FROM reportes_lector', current_database()); END $$;
--   DROP ROLE reportes_lector;
--   COMMIT;
-- =====================================================================
