-- =====================================================================
-- audit-bot · db/rol-solo-lectura.sql
--
-- Crea el rol `reportes_lector`, que usan el reporte diario (GitHub
-- Actions) y el bot (Cloudflare Worker vía Hyperdrive).
-- En esta base puede EJECUTAR las diez funciones del esquema `reportes`
-- y NADA MÁS. No puede leer ni escribir ninguna tabla de Audit App.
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
--   * Y después de cada migración que agrega una función (la 1.2.0
--     agrega `compras`) o le cambia los parámetros (la 1.3.0 agrega dos
--     a `ventas` y a `perdidas`): con una versión anterior de `reportes`
--     se detiene y dice qué función falta.
--   * Ejecutarlo varias veces no cambia el resultado.
--
-- SI ALGO NO ESTÁ COMO DEBE, NO SE INSTALA (auditoría A1, A03)
--   Antes de terminar, el paso 4 revisa al lector: atributos, membresías
--   en otros roles, objetos propios, permisos por defecto y permisos
--   sobre esquemas, tablas, columnas, secuencias y funciones. Si
--   encuentra algo que no debe tener, dice qué es y se deshace todo.
--   No intenta arreglarlo: quitar una membresía o un permiso que alguien
--   dio a propósito lo decide Julio.
--
-- LO QUE ESTE ARCHIVO NO PUEDE CERRAR (viene de PUBLIC)
--   Postgres da algunos permisos a todos los roles a la vez (PUBLIC), y
--   el lector los tiene como cualquiera. Quitárselos solo al lector no
--   sirve de nada; quitárselos a PUBLIC afecta a todos los roles. Por eso
--   aquí solo se AVISA (paso 4 y comprobación V8) y la propuesta está en
--   db/endurecer-public.sql, que no se ejecuta sola:
--     * Tablas temporales (permiso TEMP de la base). Viven solo en la
--       sesión del lector y no tocan nada de Audit App. Las funciones de
--       `reportes` ya no las miran antes que al sistema (A01).
--     * Crear «objetos grandes» (lo_create, lo_creat, lo_from_bytea):
--       escribe en la base, fuera de las tablas de Audit App, si la
--       sesión apaga su modo de solo lectura (A02).
--     * Conectarse a OTRAS bases del mismo servidor (A19). El paso 2 le
--       da CONNECT en esta base; no se lo quita en las demás, donde entra
--       con el permiso de PUBLIC y sin permisos propios sobre nada.
--
-- CONTRASEÑA: no va en este archivo (paso 2, al final).
-- =====================================================================

BEGIN;

-- Todo o nada. SAVEPOINT solo funciona dentro de una transacción: si una
-- herramienta manda cada sentencia por separado, falla aquí, antes de
-- cambiar nada (las guardas del paso 4 solo deshacen lo que va en su
-- misma transacción).
SAVEPOINT lector_en_una_sola_transaccion;

-- ---------------------------------------------------------------------
-- 1. El rol
--    Valores por defecto de CREATE ROLE: NOSUPERUSER, NOCREATEDB,
--    NOCREATEROLE, NOREPLICATION, NOBYPASSRLS. No se escriben a
--    propósito: en Neon, el dueño de la base no es superusuario y
--    algunos de esos atributos no los puede tocar. Si el rol ya existía
--    con alguno de ellos, el paso 4 detiene la instalación.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'reportes_lector') THEN
    CREATE ROLE reportes_lector LOGIN NOINHERIT CONNECTION LIMIT 5;
  END IF;
END
$$;

-- Lo que el dueño de la base sí puede dejar igual que en un rol nuevo.
ALTER ROLE reportes_lector LOGIN NOINHERIT CONNECTION LIMIT 5;

-- Cada sesión de este rol arranca en solo lectura, con tiempos límite y
-- mirando primero el esquema `reportes`. Es una capa más, no la principal:
-- el rol podría cambiar estos valores en su sesión, pero aunque lo haga
-- sigue sin tener permisos para escribir en Audit App (eso lo garantizan
-- los GRANT).
ALTER ROLE reportes_lector SET default_transaction_read_only = on;
ALTER ROLE reportes_lector SET statement_timeout = '15s';
ALTER ROLE reportes_lector SET lock_timeout = '3s';
ALTER ROLE reportes_lector SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE reportes_lector SET search_path = reportes;

-- ---------------------------------------------------------------------
-- 2. Conectarse a esta base
--    Esto PERMITE entrar aquí. No impide entrar a otras bases del mismo
--    servidor (ver «LO QUE ESTE ARCHIVO NO PUEDE CERRAR»).
-- ---------------------------------------------------------------------
DO $$
BEGIN
  EXECUTE pg_catalog.format('GRANT CONNECT ON DATABASE %I TO reportes_lector', pg_catalog.current_database());
  -- Por si alguna vez se le dio directamente: ni crear esquemas ni tablas
  -- temporales por un permiso propio. (El TEMP de PUBLIC no se toca aquí.)
  EXECUTE pg_catalog.format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM reportes_lector', pg_catalog.current_database());
END
$$;

-- Por si alguna vez se le dio algo directamente sobre las tablas de
-- Audit App: se quita. Solo afecta a este rol, no toca permisos de nadie más.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM reportes_lector;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM reportes_lector;

-- ---------------------------------------------------------------------
-- 3. Las funciones del esquema `reportes` (solo si ya existe)
--    Decisión D2 = B (25/11/2026): `reportes` tiene funciones, no vistas.
--    db/reportes.sql le quita EXECUTE a PUBLIC en cada una: este es el
--    único rol que las puede llamar. Quien ejecuta este archivo puede dar
--    ese permiso porque db/reportes.sql lo dejó como miembro de
--    `reportes_definidor`, el dueño de las funciones.
-- ---------------------------------------------------------------------
DO $$
DECLARE
  funciones constant text[] := ARRAY[
    'reportes.compras(timestamp with time zone)',
    'reportes.corte_datos()',
    'reportes.existencias()',
    'reportes.info()',
    'reportes.normalizar(text)',
    'reportes.para_revisar(date, date, boolean)',
    'reportes.perdidas(date, date, timestamp with time zone, timestamp with time zone)',
    'reportes.productos()',
    'reportes.resumen_diario(date, date)',
    'reportes.ventas(date, date, timestamp with time zone, timestamp with time zone)'
  ];
  funcion text;
  faltan  text;
  defecto record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'reportes') THEN
    RAISE NOTICE 'El esquema reportes todavía no existe. El rol quedó creado SIN permisos de lectura. Vuelve a ejecutar este archivo después de db/reportes.sql (fase 1).';
    RETURN;
  END IF;

  SELECT pg_catalog.string_agg(f.firma, ', ' ORDER BY f.firma)
    INTO faltan
    FROM pg_catalog.unnest(funciones) AS f(firma)
   WHERE pg_catalog.to_regprocedure(f.firma) IS NULL;
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'En el esquema reportes faltan funciones del contrato: %. Aplica antes db/reportes.sql o, si la base ya tiene una versión anterior de reportes, su migración (db/migraciones/).', faltan;
  END IF;

  EXECUTE 'GRANT USAGE ON SCHEMA reportes TO reportes_lector';

  -- Nadie que no sea el dueño crea objetos en `reportes`.
  EXECUTE 'REVOKE CREATE ON SCHEMA reportes FROM PUBLIC';
  EXECUTE 'REVOKE CREATE ON SCHEMA reportes FROM reportes_lector';

  -- A04. Los permisos por defecto que daba la versión anterior de este
  -- archivo se quitan: con ellos, cualquier tabla, vista o función que el
  -- dueño creara después en `reportes` nacía ya abierta al lector. Ahora
  -- cada objeto nuevo necesita su propio GRANT, a la vista en un PR.
  FOR defecto IN
    SELECT DISTINCT d.defaclrole, r.rolname, d.defaclobjtype
      FROM pg_catalog.pg_default_acl d
      JOIN pg_catalog.pg_roles r ON r.oid = d.defaclrole
     CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
     WHERE d.defaclnamespace = 'reportes'::regnamespace
       AND d.defaclobjtype IN ('r', 'f')
       AND a.grantee = 'reportes_lector'::regrole
  LOOP
    IF NOT pg_catalog.pg_has_role(current_user, defecto.defaclrole, 'USAGE') THEN
      RAISE EXCEPTION 'El rol % dejó permisos por defecto para reportes_lector en el esquema reportes, y % no puede quitarlos. Los quita ese rol con: ALTER DEFAULT PRIVILEGES FOR ROLE % IN SCHEMA reportes REVOKE ALL ON % FROM reportes_lector;',
        defecto.rolname, current_user, pg_catalog.quote_ident(defecto.rolname),
        CASE defecto.defaclobjtype WHEN 'r' THEN 'TABLES' ELSE 'FUNCTIONS' END;
    END IF;
    EXECUTE pg_catalog.format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA reportes REVOKE ALL ON %s FROM reportes_lector',
      defecto.rolname, CASE defecto.defaclobjtype WHEN 'r' THEN 'TABLES' ELSE 'FUNCTIONS' END);
  END LOOP;

  -- Se deja al lector sin nada en `reportes` y después se le da EXECUTE
  -- en las diez funciones del contrato, una por una, por su firma. Si
  -- alguien crea otra función o una tabla en `reportes`, el lector no la
  -- recibe hasta que se agregue aquí.
  EXECUTE 'REVOKE ALL ON ALL TABLES    IN SCHEMA reportes FROM reportes_lector';
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA reportes FROM reportes_lector';
  EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector';
  FOREACH funcion IN ARRAY funciones LOOP
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || funcion || ' TO reportes_lector';
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------
-- 4. Guardas (A03). El lector queda exactamente como se describe arriba,
--    o no queda: cualquier EXCEPTION de aquí deshace toda la transacción.
--    Lo que viene de PUBLIC y este archivo no puede cerrar sale como
--    WARNING y no detiene nada (propuesta: db/endurecer-public.sql).
-- ---------------------------------------------------------------------
DO $guardas$
DECLARE
  lector constant oid := 'reportes_lector'::regrole;
  base   constant oid := (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database());
  hay_reportes constant boolean := pg_catalog.to_regnamespace('reportes') IS NOT NULL;
  mal text;
BEGIN
  -- 4.1 Atributos del rol.
  SELECT pg_catalog.concat_ws(', ',
           CASE WHEN r.rolsuper       THEN 'SUPERUSER' END,
           CASE WHEN r.rolcreaterole  THEN 'CREATEROLE' END,
           CASE WHEN r.rolcreatedb    THEN 'CREATEDB' END,
           CASE WHEN r.rolreplication THEN 'REPLICATION' END,
           CASE WHEN r.rolbypassrls   THEN 'BYPASSRLS' END,
           CASE WHEN r.rolinherit     THEN 'INHERIT' END,
           CASE WHEN NOT r.rolcanlogin THEN 'NOLOGIN' END,
           CASE WHEN r.rolconnlimit <> 5 THEN 'CONNECTION LIMIT ' || r.rolconnlimit END)
    INTO mal
    FROM pg_catalog.pg_roles r
   WHERE r.oid = lector;
  IF mal <> '' THEN
    RAISE EXCEPTION 'reportes_lector tiene atributos que no debe tener: %. No se instala. Un rol con privilegios los corrige con ALTER ROLE reportes_lector NO<atributo>, o se borra el rol y se vuelve a crear con este archivo.', mal;
  END IF;

  SELECT pg_catalog.string_agg(v.esperado, ', ' ORDER BY v.esperado)
    INTO mal
    FROM (VALUES ('default_transaction_read_only=on'),
                 ('statement_timeout=15s'),
                 ('lock_timeout=3s'),
                 ('idle_in_transaction_session_timeout=30s'),
                 ('search_path=reportes')) AS v(esperado)
   WHERE NOT EXISTS (SELECT 1
                       FROM pg_catalog.pg_db_role_setting s
                      WHERE s.setrole = lector
                        AND s.setdatabase = 0
                        AND v.esperado = ANY (s.setconfig));
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'A reportes_lector le faltan valores de sesión: %.', mal;
  END IF;

  -- Un valor fijado solo para esta base manda sobre el del rol: no debe
  -- haber ninguno que apague el solo lectura o cambie la ruta.
  SELECT pg_catalog.string_agg(c.valor, ', ' ORDER BY c.valor)
    INTO mal
    FROM pg_catalog.pg_db_role_setting s
   CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS c(valor)
   WHERE s.setrole = lector
     AND s.setdatabase <> 0;
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector tiene valores de sesión propios de una base, que mandan sobre los de este archivo: %. Se quitan con ALTER ROLE reportes_lector IN DATABASE <base> RESET <valor>.', mal;
  END IF;

  -- 4.2 No es miembro de ningún rol (ni neon_superuser, ni
  --     pg_read_all_data, ni ningún otro, tenga o no permisos hoy).
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(r.rolname), ', ' ORDER BY r.rolname)
    INTO mal
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles r ON r.oid = m.roleid
   WHERE m.member = lector;
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector es miembro de otros roles: %. No se instala: con una membresía puede recibir permisos que este archivo no ve. Si no debe tenerla: REVOKE <rol> FROM reportes_lector; y vuelve a ejecutar este archivo.', mal;
  END IF;

  -- 4.3 No es dueño de nada en esta base (ni de la base).
  SELECT pg_catalog.string_agg(pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
    INTO mal
    FROM pg_catalog.pg_shdepend d
   WHERE d.refclassid = 'pg_catalog.pg_authid'::regclass
     AND d.refobjid = lector
     AND d.deptype = 'o'
     AND (d.dbid = base OR (d.dbid = 0 AND d.classid = 'pg_catalog.pg_database'::regclass AND d.objid = base));
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector es dueño de objetos en esta base: %. Un dueño puede escribir en lo suyo. No se instala.', mal;
  END IF;

  -- 4.4 Ningún permiso por defecto lo nombra, en ningún esquema (A04).
  SELECT pg_catalog.string_agg(
           pg_catalog.format('rol %s, esquema %s, objetos %s',
             pg_catalog.pg_get_userbyid(d.defaclrole),
             CASE WHEN d.defaclnamespace = 0 THEN '(todos)' ELSE d.defaclnamespace::regnamespace::text END,
             d.defaclobjtype), '; ')
    INTO mal
    FROM pg_catalog.pg_default_acl d
   WHERE EXISTS (SELECT 1 FROM pg_catalog.aclexplode(d.defaclacl) a WHERE a.grantee = lector);
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'Hay permisos por defecto que darían a reportes_lector acceso a objetos futuros: %. No se instala. Se quitan con ALTER DEFAULT PRIVILEGES ... REVOKE ... FROM reportes_lector.', mal;
  END IF;

  -- 4.5 La base: entra, y no crea esquemas. Sin permisos propios más
  --     allá de CONNECT.
  IF pg_catalog.has_database_privilege(lector, base, 'CREATE') THEN
    RAISE EXCEPTION 'reportes_lector puede crear esquemas en esta base. No se instala.';
  END IF;
  SELECT pg_catalog.string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type)
    INTO mal
    FROM pg_catalog.pg_database d
   CROSS JOIN LATERAL pg_catalog.aclexplode(d.datacl) a
   WHERE d.oid = base
     AND a.grantee = lector
     AND a.privilege_type <> 'CONNECT';
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector tiene permisos propios sobre la base además de CONNECT: %. No se instala.', mal;
  END IF;

  -- 4.6 Esquemas: no crea en ninguno, y con permiso propio solo usa `reportes`.
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(n.nspname), ', ' ORDER BY n.nspname)
    INTO mal
    FROM pg_catalog.pg_namespace n
   WHERE n.nspname NOT LIKE 'pg\_temp\_%'
     AND n.nspname NOT LIKE 'pg\_toast\_temp\_%'
     AND pg_catalog.has_schema_privilege(lector, n.oid, 'CREATE');
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector puede crear objetos en estos esquemas: %. No se instala. Si el permiso viene de PUBLIC (bases creadas con Postgres 14 o anterior), quitarlo afecta a todos los roles: lo decide Julio (db/endurecer-public.sql).', mal;
  END IF;
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(n.nspname) || ' (' || a.privilege_type || ')', ', ' ORDER BY n.nspname)
    INTO mal
    FROM pg_catalog.pg_namespace n
   CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) a
   WHERE a.grantee = lector
     AND NOT (n.nspname = 'reportes' AND a.privilege_type = 'USAGE');
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector tiene permisos propios sobre esquemas que no le tocan: %. No se instala.', mal;
  END IF;

  -- 4.7 Tablas, vistas, columnas y secuencias.
  --     * Con permiso propio (su nombre en la lista de permisos): en ninguna.
  --     * Por cualquier camino, PUBLIC incluido: en ninguna de `public`
  --       (Audit App) ni de `reportes`.
  SELECT pg_catalog.string_agg(DISTINCT x.objeto, ', ')
    INTO mal
    FROM (
      -- Los nombres se arman con su esquema: `::regclass` lo omite cuando
      -- el esquema está en la ruta de quien ejecuta.
      SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS objeto
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
       WHERE a.grantee = lector
      UNION ALL
      SELECT pg_catalog.format('%I.%I.%I', n.nspname, c.relname, t.attname)
        FROM pg_catalog.pg_attribute t
        JOIN pg_catalog.pg_class c ON c.oid = t.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL pg_catalog.aclexplode(t.attacl) a
       WHERE a.grantee = lector
      UNION ALL
      SELECT pg_catalog.format('%I.%I', n.nspname, c.relname)
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'reportes')
         -- CASE y no AND: Postgres no promete evaluar el tipo de objeto
         -- antes que la función, y cada una solo acepta los suyos.
         AND CASE
               WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
                 pg_catalog.has_table_privilege(lector, c.oid,
                   'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                 OR pg_catalog.has_any_column_privilege(lector, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
               WHEN c.relkind = 'S' THEN
                 pg_catalog.has_sequence_privilege(lector, c.oid, 'USAGE, SELECT, UPDATE')
               ELSE false
             END
    ) x;
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector tiene permisos sobre tablas, columnas o secuencias: %. No debe leer ni escribir ninguna. No se instala.', mal;
  END IF;

  -- 4.8 Funciones: con permiso propio, exactamente las diez de `reportes`
  --     (ninguna si el esquema todavía no existe).
  SELECT pg_catalog.string_agg(
           pg_catalog.format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)),
           ', ' ORDER BY n.nspname, p.proname)
    INTO mal
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
   WHERE a.grantee = lector
     AND n.nspname <> 'reportes';
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'reportes_lector tiene permisos propios sobre funciones fuera de reportes: %. No se instala.', mal;
  END IF;
  IF hay_reportes THEN
    -- Sus permisos propios en `reportes` son EXECUTE en las diez del
    -- contrato y nada más. Una función de más en el esquema detiene la
    -- instalación: nace ejecutable por PUBLIC (así crea Postgres las
    -- funciones) y el lector, que sí entra al esquema, la podría llamar.
    SELECT pg_catalog.string_agg(
             pg_catalog.format('reportes.%I(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)),
             ', ' ORDER BY p.proname)
      INTO mal
      FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = pg_catalog.to_regnamespace('reportes')
       AND (   NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(p.proacl) a
                            WHERE a.grantee = lector AND a.privilege_type = 'EXECUTE')
            OR pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE'));
    IF mal IS NOT NULL THEN
      RAISE EXCEPTION 'En reportes hay funciones fuera del contrato, o abiertas a PUBLIC: %. No se instala. Las funciones de reportes las crea db/reportes.sql, que les quita EXECUTE a PUBLIC; si es una nueva del contrato, agrégala también a la lista del paso 3.', mal;
    END IF;
    IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc p
         WHERE p.pronamespace = pg_catalog.to_regnamespace('reportes')) <> 10 THEN
      RAISE EXCEPTION 'El esquema reportes no tiene exactamente las diez funciones del contrato.';
    END IF;
    IF NOT pg_catalog.has_schema_privilege(lector, 'reportes', 'USAGE') THEN
      RAISE EXCEPTION 'reportes_lector no puede usar el esquema reportes.';
    END IF;
  END IF;

  -- 4.9 Lo que viene de PUBLIC. Se avisa; no se cambia ni se detiene.
  IF pg_catalog.has_database_privilege(lector, base, 'TEMPORARY') THEN
    RAISE WARNING 'reportes_lector puede crear tablas temporales en su sesión (permiso TEMP que Postgres da a PUBLIC). No tocan Audit App. Propuesta para quitarlo: db/endurecer-public.sql, parte A.';
  END IF;

  SELECT pg_catalog.string_agg(f.firma, ', ' ORDER BY f.firma)
    INTO mal
    FROM pg_catalog.unnest(ARRAY[
           'pg_catalog.lo_create(oid)',
           'pg_catalog.lo_creat(integer)',
           'pg_catalog.lo_from_bytea(oid, bytea)'
         ]) AS f(firma)
   WHERE pg_catalog.to_regprocedure(f.firma) IS NOT NULL
     AND pg_catalog.has_function_privilege(lector, pg_catalog.to_regprocedure(f.firma), 'EXECUTE');
  IF mal IS NOT NULL THEN
    RAISE WARNING 'reportes_lector puede crear objetos grandes (%): es un permiso de PUBLIC. Solo funciona si la sesión apaga el solo lectura, y no toca las tablas de Audit App. Propuesta para quitarlo: db/endurecer-public.sql, parte B.', mal;
  END IF;

  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(d.datname), ', ' ORDER BY d.datname)
    INTO mal
    FROM pg_catalog.pg_database d
   WHERE d.oid <> base
     AND d.datallowconn
     AND pg_catalog.has_database_privilege(lector, d.oid, 'CONNECT');
  IF mal IS NOT NULL THEN
    RAISE WARNING 'reportes_lector también puede conectarse a otras bases de este servidor (%), por el CONNECT de PUBLIC. Allí no tiene permisos propios. Ver db/endurecer-public.sql, parte C.', mal;
  END IF;

  SELECT pg_catalog.string_agg(pg_catalog.format('%I.%I', n.nspname, c.relname), ', ' ORDER BY n.nspname, c.relname)
    INTO mal
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname NOT IN ('public', 'reportes', 'pg_catalog', 'information_schema')
     AND n.nspname NOT LIKE 'pg\_toast%'
     AND n.nspname NOT LIKE 'pg\_temp%'
     AND CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
              THEN pg_catalog.has_table_privilege(lector, c.oid,
                     'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              ELSE false
         END;
  IF mal IS NOT NULL THEN
    RAISE WARNING 'reportes_lector tiene permisos, por PUBLIC, sobre objetos de otros esquemas que no son de Audit App: %. Revísalos (comprobación V3).', mal;
  END IF;
END
$guardas$;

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
-- Las mismas reglas ya las exige el paso 4 antes de terminar; estas
-- consultas sirven para verlas y guardarlas como evidencia.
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
-- (por ejemplo `neon`), no es de Audit App y el paso 4 lo avisa sin
-- detenerse; lo que no puede aparecer nunca es una tabla de `public`
-- (con eso el paso 4 no deja instalar).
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
-- Si `crea_en_public` da true (Postgres 14 o anterior), el paso 4 no deja
-- instalar. NO corrijas nada por tu cuenta: arreglarlo toca permisos que
-- usa Audit App. Avísame y lo decidimos.
SELECT has_schema_privilege('reportes_lector', 'public', 'CREATE')                AS crea_en_public,
       has_database_privilege('reportes_lector', current_database(), 'CREATE')   AS crea_esquemas;

-- ---- V5 a V7 tienen sentido cuando ya existe `reportes` (fase 1). ----
-- ---- En la fase 0 dan NULL y 0 filas, sin error.                  ----

-- V5. Permisos sobre el esquema.  Esperado en la fase 1: true, false.
SELECT has_schema_privilege('reportes_lector', to_regnamespace('reportes'), 'USAGE')  AS usa_reportes,
       has_schema_privilege('reportes_lector', to_regnamespace('reportes'), 'CREATE') AS crea_en_reportes;

-- V6. En `reportes` no hay tablas ni vistas (decisión D2 = B) y ningún
-- permiso por defecto nombra al lector (A04).
-- Esperado: 0 filas en las dos consultas.
SELECT c.relname AS objeto, c.relkind AS tipo
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'reportes';

SELECT pg_get_userbyid(d.defaclrole) AS de_quien,
       CASE WHEN d.defaclnamespace = 0 THEN '(todos)' ELSE d.defaclnamespace::regnamespace::text END AS esquema,
       d.defaclobjtype AS objetos,
       d.defaclacl AS permisos
FROM pg_default_acl d
WHERE EXISTS (SELECT 1 FROM aclexplode(d.defaclacl) a WHERE a.grantee = 'reportes_lector'::regrole);

-- V7. Las funciones de `reportes` (decisión D2 = B): las ejecuta todas.
-- Esperado: diez filas, con puede_ejecutar = true y publico_puede = false.
SELECT p.proname AS funcion,
       has_function_privilege('reportes_lector', p.oid, 'EXECUTE') AS puede_ejecutar,
       has_function_privilege('public', p.oid, 'EXECUTE')          AS publico_puede
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'reportes'
ORDER BY 1;

-- V8. Lo que el lector tiene por PUBLIC y este archivo no cierra.
-- Hoy se espera true en las cuatro primeras columnas (es el estado normal
-- de Postgres). Después de aplicar db/endurecer-public.sql, false en las
-- partes que se hayan aplicado. `otras_bases` lista dónde más puede entrar.
SELECT has_database_privilege('reportes_lector', current_database(), 'TEMPORARY')        AS tablas_temporales,
       has_function_privilege('reportes_lector', 'pg_catalog.lo_create(oid)', 'EXECUTE')  AS lo_create,
       has_function_privilege('reportes_lector', 'pg_catalog.lo_creat(integer)', 'EXECUTE') AS lo_creat,
       has_function_privilege('reportes_lector', 'pg_catalog.lo_from_bytea(oid, bytea)', 'EXECUTE') AS lo_from_bytea,
       (SELECT string_agg(d.datname, ', ' ORDER BY d.datname)
          FROM pg_database d
         WHERE d.datname <> current_database()
           AND d.datallowconn
           AND has_database_privilege('reportes_lector', d.oid, 'CONNECT'))               AS otras_bases;


-- =====================================================================
-- PRUEBA DE HUMO, conectado COMO reportes_lector (fase 1)
--
--   SELECT * FROM reportes.info();                        -- funciona
--   SELECT count(*) FROM public.inventario_producto;      -- ERROR: permission denied
--   SELECT count(*) FROM public.auth_user;                -- ERROR: permission denied
--   CREATE TABLE reportes.prueba (id int);                -- ERROR
--   SHOW transaction_read_only;                           -- on
-- =====================================================================


-- =====================================================================
-- REVERSIÓN (no ejecutar salvo que se quiera quitar el rol)
-- `DROP OWNED BY` no sirve aquí: el dueño de la base no es
-- superusuario y en Postgres 16 eso falla. Se quitan los permisos uno
-- por uno. Si el esquema `reportes` ya no existe (porque antes se hizo
-- `DROP SCHEMA reportes CASCADE`, ver db/reportes.sql), omite las dos
-- primeras líneas: quedan solo las dos últimas.
-- Si en esta base se aplicó la versión anterior de este archivo y nunca
-- esta, quedan sus permisos por defecto y el DROP ROLE falla: vuelve a
-- ejecutar este archivo (los quita) y después esta lista.
--
--   BEGIN;
--   REVOKE ALL ON ALL FUNCTIONS IN SCHEMA reportes FROM reportes_lector;
--   REVOKE ALL ON SCHEMA reportes FROM reportes_lector;
--   DO $$ BEGIN EXECUTE format('REVOKE ALL ON DATABASE %I FROM reportes_lector', current_database()); END $$;
--   DROP ROLE reportes_lector;
--   COMMIT;
-- =====================================================================
