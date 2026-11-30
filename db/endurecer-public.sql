-- =====================================================================
-- audit-bot · db/endurecer-public.sql        PROPUESTA · NO SE EJECUTA SOLA
--
-- Ningún otro archivo, flujo ni prueba aplica este. Lo decide Julio,
-- parte por parte. Las pruebas de db/pruebas lo ensayan dentro de una
-- transacción que se deshace.
--
-- DE QUÉ SE TRATA (auditoría A1: A02 y A19, y lo que quedaba de A01)
--   Postgres da algunos permisos a PUBLIC, es decir, a todos los roles a
--   la vez. `reportes_lector` los tiene como cualquiera, y quitárselos
--   solo a él no hace nada: mientras PUBLIC los tenga, él también.
--   db/rol-solo-lectura.sql los AVISA (paso 4.9 y comprobación V8) pero
--   no los toca, porque quitarlos a PUBLIC cambia lo que puede hacer
--   CUALQUIER rol de la base, no solo el lector.
--
--   Parte A · crear tablas temporales en esta base.
--   Parte B · crear «objetos grandes» (lo_create, lo_creat, lo_from_bytea).
--   Parte C · conectarse a otras bases del mismo servidor (solo se explica).
--
-- A QUIÉN NO DEBE AFECTAR
--   Al dueño de las tablas de Audit App (en Neon, `neondb_owner`): es el
--   rol con el que Audit App entra y ejecuta sus migraciones. Las partes
--   A y B le dan a ese rol, por su nombre, el permiso que hoy recibe de
--   PUBLIC ANTES de quitárselo a PUBLIC, y comprueban al final que lo
--   conserva. Si no lo conserva, se deshace la parte.
--
-- CUÁNTO IMPORTA
--   Poco, y por eso es opcional. Ninguna de las tres cosas deja al lector
--   leer ni escribir tablas de Audit App. Lo que cierran:
--     A · que una sesión del lector cree tablas que solo ella ve y que
--         desaparecen al cerrar. Desde la 1.1.0 las funciones de
--         `reportes` ya no miran el esquema temporal antes que el del
--         sistema (A01), así que una tabla temporal no las engaña.
--     B · que una sesión del lector que apague su solo lectura guarde
--         datos en la base (objetos grandes), fuera de las tablas de
--         Audit App: ocupa espacio hasta que alguien los borre.
--     C · que el lector abra una sesión en otra base del servidor, donde
--         no tiene permisos propios sobre nada.
--
-- CA-2 (huella): la parte B cambia la línea `resumen|pg_proc` de
--   db/verificacion/huella.sql, porque cambia permisos de funciones del
--   sistema. Si se aplica, la huella «de antes» de cualquier comparación
--   hay que tomarla después de aplicarla.
--
-- CÓMO
--   Cada parte es una transacción independiente: se puede aplicar una y
--   no la otra. Primero en la rama de prueba. Conectado como el dueño de
--   la base:
--     psql "<url del dueño>" -X -v ON_ERROR_STOP=1 -f db/endurecer-public.sql
--   o copiando solo la parte elegida. Después, las comprobaciones V8 de
--   db/rol-solo-lectura.sql y volver a abrir Audit App para ver que entra.
--
-- REVERSIÓN: al final de cada parte.
-- =====================================================================


-- =====================================================================
-- PARTE A · Tablas temporales
--
-- QUÉ HACE   REVOKE TEMPORARY ON DATABASE <esta> FROM PUBLIC, después de
--            dárselo por su nombre al dueño de las tablas de Audit App.
-- QUIÉN      El dueño de la base (en Neon, `neondb_owner`).
-- RIESGO     Cualquier OTRO rol que entre a esta base y use tablas
--            temporales deja de poder crearlas («permission denied to
--            create temporary tables»). Hoy los roles que entran son el
--            dueño (conserva el permiso) y el lector (es a quien se le
--            quiere quitar). Si más adelante se agrega un rol que las
--            necesite, se le da con
--              GRANT TEMPORARY ON DATABASE <base> TO <rol>;
--            El aviso final lista los roles con login que quedan sin él.
-- =====================================================================
BEGIN;

DO $parte_a$
DECLARE
  base   constant name := pg_catalog.current_database();
  dueno  name;
  sin_el text;
BEGIN
  SELECT pg_catalog.pg_get_userbyid(c.relowner)
    INTO dueno
    FROM pg_catalog.pg_class c
   WHERE c.oid = pg_catalog.to_regclass('public.inventario_producto');
  IF dueno IS NULL THEN
    RAISE EXCEPTION 'Esta no parece la base de Audit App (no existe public.inventario_producto). No se cambia nada.';
  END IF;

  IF NOT EXISTS (SELECT 1
                   FROM pg_catalog.pg_database d
                  WHERE d.datname = base
                    AND (pg_catalog.pg_has_role(current_user, d.datdba, 'USAGE')
                         OR (SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user))) THEN
    RAISE EXCEPTION 'La parte A la ejecuta el dueño de la base %, no %. No se cambia nada.', base, current_user;
  END IF;

  -- Primero se conserva, después se quita.
  EXECUTE pg_catalog.format('GRANT TEMPORARY ON DATABASE %I TO %I', base, dueno);
  EXECUTE pg_catalog.format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', base);

  IF pg_catalog.has_database_privilege('public', base, 'TEMPORARY') THEN
    RAISE EXCEPTION 'PUBLIC conserva TEMP en la base %. No se cambia nada.', base;
  END IF;
  IF NOT pg_catalog.has_database_privilege(dueno, base, 'TEMPORARY') THEN
    RAISE EXCEPTION 'El dueño de las tablas de Audit App (%) se quedaría sin tablas temporales. No se cambia nada.', dueno;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'reportes_lector')
     AND pg_catalog.has_database_privilege('reportes_lector', base, 'TEMPORARY') THEN
    RAISE EXCEPTION 'reportes_lector conserva TEMP por otro camino (un permiso propio o una membresía). No se cambia nada: vuelve a ejecutar db/rol-solo-lectura.sql y mira qué avisa.';
  END IF;

  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(r.rolname), ', ' ORDER BY r.rolname)
    INTO sin_el
    FROM pg_catalog.pg_roles r
   WHERE r.rolcanlogin
     AND NOT pg_catalog.has_database_privilege(r.oid, base, 'TEMPORARY');
  RAISE NOTICE 'Parte A aplicada en %. El dueño de las tablas (%) conserva las tablas temporales. Roles con login que ya no pueden crearlas: %.',
    base, dueno, COALESCE(sin_el, '(ninguno)');
END
$parte_a$;

COMMIT;

-- REVERSIÓN DE LA PARTE A (deja la base como la crea Postgres):
--   DO $$ BEGIN EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', current_database()); END $$;
-- El permiso dado por su nombre al dueño de las tablas se puede dejar:
-- si además es el dueño de la base, ya lo tenía.


-- =====================================================================
-- PARTE B · Objetos grandes
--
-- QUÉ HACE   REVOKE EXECUTE ... FROM PUBLIC sobre las tres funciones del
--            sistema que CREAN un objeto grande, después de dárselo por
--            su nombre al dueño de las tablas de Audit App:
--              pg_catalog.lo_create(oid)
--              pg_catalog.lo_creat(integer)
--              pg_catalog.lo_from_bytea(oid, bytea)
--            Las demás (lo_open, lowrite, lo_put, lo_unlink…) solo sirven
--            sobre un objeto que ya existe y piden ser su dueño o tener
--            permiso sobre él: sin poder crear ninguno, el lector no
--            tiene sobre qué usarlas. lo_import y lo_export ya vienen
--            cerradas a PUBLIC.
-- QUIÉN      Solo quien sea dueño de esas funciones, es decir, un
--            SUPERUSUARIO. En Neon el dueño de la base NO lo es
--            (`neondb_owner` no es superusuario; las funciones del
--            sistema son del rol interno de la plataforma), así que lo
--            más probable es que en Neon esta parte NO se pueda aplicar.
--            No lo pude comprobar: no me conecto a Neon. La guarda de
--            abajo lo detecta y se detiene sin cambiar nada. Para saberlo
--            antes, solo lectura:
--              SELECT p.oid::regprocedure, pg_get_userbyid(p.proowner) AS dueno, p.proacl
--                FROM pg_proc p
--               WHERE p.oid IN ('pg_catalog.lo_create(oid)'::regprocedure,
--                               'pg_catalog.lo_creat(integer)'::regprocedure,
--                               'pg_catalog.lo_from_bytea(oid, bytea)'::regprocedure);
--            Si no se puede, la alternativa que no toca a PUBLIC es que
--            el lector entre por una réplica de lectura (en Neon, un
--            «read replica»): ahí el servidor rechaza toda escritura,
--            también esta y las tablas temporales. Es otra decisión
--            (cuesta cómputo) y no está en este archivo.
-- RIESGO     Cualquier OTRO rol que no sea superusuario deja de poder
--            crear objetos grandes en esta base. Audit App no los usa
--            (Django no los usa) y la guarda se detiene si en la base ya
--            existe alguno, porque eso querría decir que alguien sí.
--            Restaurar un respaldo con objetos grandes como un rol sin
--            este permiso fallaría; hoy no hay ninguno que restaurar.
-- =====================================================================
BEGIN;

DO $parte_b$
DECLARE
  firmas constant text[] := ARRAY[
    'pg_catalog.lo_create(oid)',
    'pg_catalog.lo_creat(integer)',
    'pg_catalog.lo_from_bytea(oid, bytea)'
  ];
  firma  text;
  dueno  name;
  ajenas text;
  mal    text;
BEGIN
  SELECT pg_catalog.pg_get_userbyid(c.relowner)
    INTO dueno
    FROM pg_catalog.pg_class c
   WHERE c.oid = pg_catalog.to_regclass('public.inventario_producto');
  IF dueno IS NULL THEN
    RAISE EXCEPTION 'Esta no parece la base de Audit App (no existe public.inventario_producto). No se cambia nada.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_largeobject_metadata) THEN
    RAISE EXCEPTION 'En esta base ya hay objetos grandes: alguien los usa. No se cambia nada: primero hay que saber quién.';
  END IF;

  -- Solo el dueño de una función (o un superusuario) puede cambiar sus permisos.
  SELECT pg_catalog.string_agg(f.firma || ' (dueño: ' || pg_catalog.pg_get_userbyid(p.proowner) || ')', ', ' ORDER BY f.firma)
    INTO ajenas
    FROM pg_catalog.unnest(firmas) AS f(firma)
    JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(f.firma)
   WHERE NOT pg_catalog.pg_has_role(current_user, p.proowner, 'USAGE')
     AND NOT (SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user);
  IF ajenas IS NOT NULL THEN
    RAISE EXCEPTION 'La parte B no se puede aplicar como %: estas funciones son del sistema y solo su dueño (un superusuario) cambia sus permisos: %. No se cambia nada. Alternativa sin tocar a PUBLIC: que reportes_lector entre por una réplica de lectura.',
      current_user, ajenas;
  END IF;

  FOREACH firma IN ARRAY firmas LOOP
    -- Primero se conserva, después se quita.
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO %I', firma, dueno);
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', firma);
  END LOOP;

  SELECT pg_catalog.string_agg(f.firma, ', ' ORDER BY f.firma)
    INTO mal
    FROM pg_catalog.unnest(firmas) AS f(firma)
   WHERE pg_catalog.has_function_privilege('public', f.firma, 'EXECUTE')
      OR NOT pg_catalog.has_function_privilege(dueno, f.firma, 'EXECUTE')
      OR (EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'reportes_lector')
          AND pg_catalog.has_function_privilege('reportes_lector', f.firma, 'EXECUTE'));
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'No quedó como debe (PUBLIC o reportes_lector todavía pueden, o el dueño de las tablas ya no puede): %. No se cambia nada.', mal;
  END IF;

  RAISE NOTICE 'Parte B aplicada. PUBLIC ya no crea objetos grandes; el dueño de las tablas (%) sí.', dueno;
END
$parte_b$;

COMMIT;

-- REVERSIÓN DE LA PARTE B (deja las funciones como las trae Postgres):
--   GRANT EXECUTE ON FUNCTION pg_catalog.lo_create(oid) TO PUBLIC;
--   GRANT EXECUTE ON FUNCTION pg_catalog.lo_creat(integer) TO PUBLIC;
--   GRANT EXECUTE ON FUNCTION pg_catalog.lo_from_bytea(oid, bytea) TO PUBLIC;
-- La ejecuta el mismo rol que aplicó la parte. El permiso dado por su
-- nombre al dueño de las tablas se puede dejar.


-- =====================================================================
-- PARTE C · Conectarse a otras bases del servidor (A19)   SOLO EXPLICACIÓN
--
-- Aquí no hay nada que ejecutar. Postgres da CONNECT a PUBLIC en cada
-- base nueva, así que `reportes_lector` puede abrir una sesión en
-- cualquier otra base del mismo servidor que admita conexiones. Allí no
-- tiene ningún permiso propio: ve lo que vería un rol recién creado.
--
-- Dónde puede entrar hoy (solo lectura, desde cualquier base):
--   SELECT d.datname, pg_get_userbyid(d.datdba) AS dueno
--     FROM pg_database d
--    WHERE d.datallowconn
--      AND has_database_privilege('reportes_lector', d.oid, 'CONNECT');
--
-- Para cerrarlo en una base concreta, la ejecuta EL DUEÑO DE ESA BASE:
--   REVOKE CONNECT ON DATABASE <otra_base> FROM PUBLIC;
--   GRANT  CONNECT ON DATABASE <otra_base> TO <cada rol que sí debe entrar>;
-- y se revierte con  GRANT CONNECT ON DATABASE <otra_base> TO PUBLIC;
--
-- Por qué no se propone como sentencia lista:
--   * Hay que saber qué roles entran a esa otra base y dárselo a cada
--     uno ANTES: quitarlo a PUBLIC deja fuera a todos los que no sean su
--     dueño ni superusuarios.
--   * En Neon, las bases que no creó Julio (por ejemplo `postgres`) son
--     de la plataforma: el dueño de `neondb` no puede cambiar sus
--     permisos. Si hace falta aislar al lector de ellas, es una
--     configuración de Neon, no de este repositorio.
--   * En ESTA base no hace falta: el lector debe poder entrar.
-- =====================================================================
