-- =====================================================================
-- audit-bot · db/migraciones/1.3.0.sql
--
-- Pasa el esquema `reportes` de la versión 1.2.0 a la 1.3.0 en una base
-- que YA tiene la 1.2.0 (hoy: producción, migrada el 3/12/2026, y sus
-- ramas en Neon). Cierra cinco hallazgos de la auditoría A1 que habían
-- quedado para después (spec/features/001-vistas-reportes/auditoria-a1.md):
--   * A11: el dinero es `numeric` exacto redondeado con round(…, 2), sin
--     el tope intermedio numeric(14,2) (ventas, perdidas, resumen_diario
--     y para_revisar);
--   * A14: en para_revisar, la cadena de derivados sube hasta 32 niveles
--     y detecta ciclos. Si no llega a su producto base, el monto sale
--     nulo en vez de Q0.00;
--   * A15: ventas() y perdidas() reciben dos parámetros opcionales,
--     `llegada_desde` y `llegada_hasta`, para que las consultas de
--     ventana corta no armen toda la historia;
--   * A18: para_revisar() valida los límites del calendario y falla con
--     SQLSTATE 22023 si no cumplen;
--   * `reportes.info()` pasa a decir 1.3.0.
--   A10 (porcentajes extremos) es solo de db/consultas/resumen_comparado.sql:
--   no toca ninguna función.
--
-- QUÉ TOCA
--   * Vuelve a crear las diez funciones del esquema `reportes`, igual que
--     db/reportes.sql. Cambian cinco cuerpos (info, ventas, perdidas,
--     resumen_diario y para_revisar) y cinco quedan byte por byte como
--     estaban. La comprobación final compara el md5 de los diez cuerpos
--     con los de este archivo.
--   * `ventas` y `perdidas` cambian de lista de parámetros, y para
--     Postgres eso es otra función: se borran `ventas(date, date)` y
--     `perdidas(date, date)` y se crean las nuevas en esta misma
--     transacción. A las nuevas se les repone lo que tenían las
--     anteriores: dueño `reportes_definidor`, search_path = pg_catalog,
--     pg_temp, sin EXECUTE para PUBLIC y el EXECUTE de quien lo tuviera
--     (`reportes_lector`). Las llamadas con dos argumentos siguen
--     funcionando: los parámetros nuevos tienen valor por defecto.
--   * `reportes_lector` termina ejecutando exactamente lo que ejecutaba:
--     las diez si ejecutaba las diez, ninguna si no ejecutaba ninguna (o
--     el rol no existe). La comprobación final lo exige.
--   NO crea ni cambia roles, membresías ni permisos sobre tablas. NO toca
--   nada de `public` ni de Audit App: no crea tablas, índices, vistas,
--   triggers ni dependencias (los cuerpos siguen siendo texto, nunca
--   BEGIN ATOMIC), así que el `migrate` de Audit App no se entera. No
--   escribe ni un dato.
--   El bloque de la copia que en la 1.1.0 borraba la `existencias()`
--   anterior aquí no hace nada: la que hay ya tiene `con_compras`.
--
-- DESDE DÓNDE SE PUEDE APLICAR
--   * Sobre la 1.2.0 publicada: el paso 0 compara el cuerpo de las diez
--     funciones con los de la 1.2.0 (md5). Si alguno es distinto, no se
--     aplica sobre algo que no se conoce: se detiene sin cambiar nada.
--   * Sobre la 1.3.0: se puede repetir; el resultado es el mismo.
--   * Sin el esquema `reportes`, con otra versión (la 1.1.0 pasa antes
--     por db/migraciones/1.2.0.sql), con una función de más o de menos, o
--     con un lector que ejecuta solo algunas de las diez: se detiene.
--     Para instalar desde cero se usa db/reportes.sql.
--
-- QUIÉN Y CÓMO
--   * El mismo rol que aplicó db/reportes.sql: el dueño de las tablas de
--     Audit App en Neon (`neondb_owner`). Nunca el lector.
--       psql "<url del dueño>" -X -v ON_ERROR_STOP=1 -f db/migraciones/1.3.0.sql
--     o el archivo completo, de una vez, en una sola transacción.
--   * Orden (spec/features/001-vistas-reportes/plan.md §7.3): rama de
--     prueba → huella → este archivo → huella → db/rol-solo-lectura.sql →
--     comparación con Audit App (CA-3, CA-4) → producción.
--   * Primero la base y después el código que la usa: las consultas
--     registros_tardios.sql y confirmadas_despues.sql de esta versión
--     llaman a ventas() y perdidas() con cuatro argumentos, y en la 1.2.0
--     esas firmas no existen. El PDF y el bot de hoy llaman con dos:
--     funcionan igual con la 1.2.0 y con la 1.3.0.
--
-- REVERSIÓN: db/migraciones/1.3.0-reversion.sql (al final se explica).
--
-- Los pasos 4, 5 y 6 son copia literal de db/reportes.sql;
-- db/pruebas/test_reportes_migracion_1_3_0.py no deja que se separen.
-- =====================================================================

SET client_encoding = 'UTF8';

BEGIN;

-- Todo o nada. SAVEPOINT solo funciona dentro de una transacción: si una
-- herramienta parte este archivo y manda cada sentencia por separado,
-- falla aquí, antes de cambiar nada.
SAVEPOINT reportes_en_una_sola_transaccion;

-- ---------------------------------------------------------------------
-- 0. De dónde se parte. No cambia nada.
-- ---------------------------------------------------------------------
DO $partida$
DECLARE
  de_la_1_2_0 constant text[] := ARRAY[
    'compras(desde timestamp with time zone)',
    'corte_datos()',
    'existencias()',
    'info()',
    'normalizar(texto text)',
    'para_revisar(desde date, hasta date, incluir_abiertos boolean)',
    'perdidas(desde date, hasta date)',
    'productos()',
    'resumen_diario(desde date, hasta date)',
    'ventas(desde date, hasta date)'
  ];
  -- En la 1.3.0, `ventas` y `perdidas` llevan dos parámetros más.
  de_la_1_3_0 constant text[] := ARRAY[
    'compras(desde timestamp with time zone)',
    'corte_datos()',
    'existencias()',
    'info()',
    'normalizar(texto text)',
    'para_revisar(desde date, hasta date, incluir_abiertos boolean)',
    'perdidas(desde date, hasta date, llegada_desde timestamp with time zone, llegada_hasta timestamp with time zone)',
    'productos()',
    'resumen_diario(desde date, hasta date)',
    'ventas(desde date, hasta date, llegada_desde timestamp with time zone, llegada_hasta timestamp with time zone)'
  ];
  encontradas  text[];
  version      text;
  distintas    text;
  lector_antes bigint;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION 'Hace falta Postgres 16 o superior (este servidor es %).',
      pg_catalog.current_setting('server_version');
  END IF;
  IF pg_catalog.getdatabaseencoding() <> 'UTF8' THEN
    RAISE EXCEPTION 'La base debe estar en UTF8 (está en %).', pg_catalog.getdatabaseencoding();
  END IF;

  IF pg_catalog.to_regnamespace('reportes') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'reportes_definidor') THEN
    RAISE EXCEPTION 'En esta base no está instalado el esquema reportes. Este archivo solo cambia de versión una instalación que ya existe; para instalar desde cero se usa db/reportes.sql.';
  END IF;
  IF pg_catalog.to_regprocedure('reportes.info()') IS NULL THEN
    RAISE EXCEPTION 'El esquema reportes no tiene la función info(): no se sabe de qué versión se parte. No se toca nada.';
  END IF;

  -- Lo ejecuta el mismo rol que aplicó db/reportes.sql: el dueño del
  -- esquema, que es miembro de reportes_definidor (dueño de las funciones).
  IF current_user IN ('reportes_lector', 'reportes_definidor') THEN
    RAISE EXCEPTION 'Este archivo no lo ejecuta %: lo ejecuta el dueño de las tablas de Audit App.', current_user;
  END IF;
  IF NOT (pg_catalog.pg_has_role(current_user, 'reportes_definidor', 'USAGE')
          AND pg_catalog.pg_has_role(current_user, 'reportes_definidor', 'SET')) THEN
    RAISE EXCEPTION '% no puede actuar como reportes_definidor, el dueño de las funciones. Este archivo lo ejecuta el mismo rol que aplicó db/reportes.sql.', current_user;
  END IF;
  IF NOT pg_catalog.pg_has_role(current_user,
           (SELECT n.nspowner FROM pg_catalog.pg_namespace n WHERE n.nspname = 'reportes'), 'USAGE') THEN
    RAISE EXCEPTION '% no es el dueño del esquema reportes.', current_user;
  END IF;

  SELECT pg_catalog.array_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
                              ORDER BY p.proname)
    INTO encontradas
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'reportes'::regnamespace;

  SELECT i.version INTO version FROM reportes.info() i;
  IF version = '1.3.0' THEN
    IF encontradas IS DISTINCT FROM de_la_1_3_0 THEN
      RAISE EXCEPTION 'La base dice 1.3.0, pero el esquema reportes no tiene exactamente las diez funciones del contrato. Hay: %. No se toca nada.', encontradas;
    END IF;
    RAISE NOTICE 'Esta base ya está en reportes 1.3.0. Se vuelve a aplicar; el resultado es el mismo.';
  ELSIF version = '1.2.0' THEN
    IF encontradas IS DISTINCT FROM de_la_1_2_0 THEN
      RAISE EXCEPTION 'La base dice 1.2.0, pero el esquema reportes no tiene exactamente las diez funciones de esa versión. Hay: %. No se toca nada.', encontradas;
    END IF;
    SELECT pg_catalog.string_agg(p.proname, ', ' ORDER BY p.proname)
      INTO distintas
      FROM pg_catalog.pg_proc p
      LEFT JOIN (VALUES
    ('compras', '1b8289458ac993de40e7f899e40b4c33'),
    ('corte_datos', '6bb912e3f0d64aa15d5c6bcd936d9891'),
    ('existencias', 'a0bcaa805b9dfac08fcf6424035ae39b'),
    ('info', 'ae0e5199c7ca5b65253169a96e3c7991'),
    ('normalizar', 'a29dce79e5a8bbcf0bbd8a46516fdb76'),
    ('para_revisar', '48d18544ba2aedf1b9930958457c1ddb'),
    ('perdidas', '893004cc8f74f207fe7311b6d1367c34'),
    ('productos', '31b54daa15a0b40e3f586b23f2e5b0e0'),
    ('resumen_diario', '402c0a388841df44621727f95a1b9b22'),
    ('ventas', 'f2872a0608890b853c811f1904ab3b51')
      ) AS e(funcion, huella) ON e.funcion = p.proname
     WHERE p.pronamespace = 'reportes'::regnamespace
       AND pg_catalog.md5(p.prosrc) IS DISTINCT FROM e.huella;
    IF distintas IS NOT NULL THEN
      RAISE EXCEPTION 'La base dice 1.2.0, pero el cuerpo de estas funciones no es el de la 1.2.0 publicada: %. No se toca nada: hay que ver qué cambió antes de migrar.', distintas;
    END IF;
  ELSE
    RAISE EXCEPTION 'Esta migración parte de reportes 1.2.0 (o repite la 1.3.0). La base tiene la versión %. No se toca nada.', version;
  END IF;

  -- La marca de esta transacción (solo dura hasta el COMMIT): los pasos
  -- que borran o dan permisos comprueban que siguen en ella.
  PERFORM pg_catalog.set_config('reportes.transaccion', pg_catalog.txid_current()::text, true);

  -- Qué podía ejecutar el lector antes de empezar. Al terminar debe
  -- ejecutar lo mismo: las diez o ninguna (la comprobación final lo exige).
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'reportes_lector') THEN
    PERFORM pg_catalog.set_config('reportes.lector_antes', 'sin rol', true);
  ELSE
    SELECT pg_catalog.count(*)
      INTO lector_antes
      FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'reportes'::regnamespace
       AND pg_catalog.has_function_privilege('reportes_lector', p.oid, 'EXECUTE');
    IF lector_antes NOT IN (0, 10) THEN
      RAISE EXCEPTION 'reportes_lector puede ejecutar % de las diez funciones: ni todas ni ninguna. Este archivo no conoce ese estado y no toca nada: hay que ver por qué antes de migrar.', lector_antes;
    END IF;
    PERFORM pg_catalog.set_config('reportes.lector_antes', lector_antes::text, true);
  END IF;
END
$partida$;

-- >>> INICIO · copia literal de db/reportes.sql, pasos 4 y 5
-- ---------------------------------------------------------------------
-- 4. Las funciones (contrato 1.3.0)
-- ---------------------------------------------------------------------

-- 4.1 info: versión del contrato, zona horaria y hora de corte de jornada.
CREATE OR REPLACE FUNCTION reportes.info()
RETURNS TABLE (
  version            text,
  zona               text,
  hora_corte_jornada integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
ROWS 1
AS $cuerpo$
  SELECT '1.3.0'::text,
         'America/Guatemala'::text,
         0::integer   -- D1 = A: el día es la columna `fecha`
$cuerpo$;

-- 4.2 normalizar: minúsculas sin tildes y con espacios simples.
--     Una sola definición para `nombre_busqueda`, las categorías y el
--     texto que se busca (CONTRATO §1.3). No depende de la configuración
--     regional de la base: todo se hace con translate().
CREATE OR REPLACE FUNCTION reportes.normalizar(texto text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  SELECT btrim(
           regexp_replace(
             translate(
               normalizar.texto,
               'ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñçABCDEFGHIJKLMNOPQRSTUVWXYZ',
               'aaaaaeeeeiiiiooooouuuuncaaaaaeeeeiiiiooooouuuuncabcdefghijklmnopqrstuvwxyz'
             ),
             '[ ' || chr(9) || chr(10) || chr(13) || ']+', ' ', 'g'
           ),
           ' '
         )
$cuerpo$;

-- 4.3 productos: el catálogo, con su producto base y su factor.
CREATE OR REPLACE FUNCTION reportes.productos()
RETURNS TABLE (
  producto_id         bigint,
  nombre              text,
  nombre_busqueda     text,
  categoria_id        bigint,
  categoria           text,
  activo              boolean,
  es_derivado         boolean,
  producto_base_id    bigint,
  producto_base       text,
  factor              integer,
  precio_venta_actual numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  SELECT p.id,
         p.nombre::text,
         reportes.normalizar(p.nombre::text),
         p.categoria_id,
         c.nombre::text,
         p.activo,
         p.producto_base_id IS NOT NULL,
         COALESCE(p.producto_base_id, p.id),
         COALESCE(b.nombre, p.nombre)::text,
         CASE WHEN p.producto_base_id IS NULL THEN 1 ELSE p.factor_equivalencia END,
         p.precio_venta_actual
    FROM public.inventario_producto p
    JOIN public.inventario_categoria c ON c.id = p.categoria_id
    LEFT JOIN public.inventario_producto b ON b.id = p.producto_base_id
   ORDER BY c.nombre, p.nombre
$cuerpo$;

-- 4.4 ventas: una fila por venta vigente (las eliminadas ya no existen).
--     Mismas sumas que services.resumen_general() de Audit App:
--       vendió = Σ cantidad × precio_venta_unitario
--       costo  = Σ cantidad × costo_unitario_snapshot
--     El dinero es `numeric` exacto redondeado a centavos con round(…, 2),
--     aquí y en todas las funciones. Hasta la 1.2.0 se convertía a
--     numeric(14,2), y un importe que las columnas de Audit App sí admiten
--     (o la suma de varios) desbordaba y hacía fallar el rango entero (A11).
--
--     `llegada_desde` y `llegada_hasta` (1.3.0, A15) son opcionales y
--     acotan además por la hora en que el registro llegó al servidor:
--     llegada_desde <= creado_en < llegada_hasta. Nulo = sin ese límite.
--     El día sigue siendo la columna `fecha` (`desde` y `hasta`): esto no
--     cambia a qué día pertenece una venta, solo deja de leer las que no
--     llegaron en la ventana. Una función SECURITY DEFINER no se puede
--     filtrar desde afuera: sin estos límites, quien busca lo que llegó
--     ayer tenía que traer toda la historia y descartarla después.
--
--     Hasta la 1.2.0 `ventas` y `perdidas` recibían solo (desde, hasta).
--     Con dos parámetros más son, para Postgres, otras funciones: si
--     están las anteriores se borran aquí y se vuelven a crear abajo, en
--     la misma transacción (quien llama con dos argumentos no nota la
--     diferencia: los nuevos tienen valor por defecto). Se anota quién
--     tenía EXECUTE en cada una para devolvérselo en el paso 5.
DO $firmas_anteriores$
DECLARE
  conservar text;
BEGIN
  -- Sin la misma transacción no hay garantía de volver a crearlas ni de
  -- devolver el permiso: no se borra.
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  conservar := '';
  IF pg_catalog.to_regprocedure('reportes.ventas(date, date)') IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.string_agg(pg_catalog.quote_ident(r.rolname), ', ' ORDER BY r.rolname), '')
      INTO conservar
      FROM pg_catalog.pg_proc p
     CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
     WHERE p.oid = pg_catalog.to_regprocedure('reportes.ventas(date, date)')
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> p.proowner;
    DROP FUNCTION reportes.ventas(date, date);
  END IF;
  -- Solo dura esta transacción.
  PERFORM pg_catalog.set_config('reportes.conservar_execute_ventas', conservar, true);

  conservar := '';
  IF pg_catalog.to_regprocedure('reportes.perdidas(date, date)') IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.string_agg(pg_catalog.quote_ident(r.rolname), ', ' ORDER BY r.rolname), '')
      INTO conservar
      FROM pg_catalog.pg_proc p
     CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
     WHERE p.oid = pg_catalog.to_regprocedure('reportes.perdidas(date, date)')
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> p.proowner;
    DROP FUNCTION reportes.perdidas(date, date);
  END IF;
  PERFORM pg_catalog.set_config('reportes.conservar_execute_perdidas', conservar, true);
END
$firmas_anteriores$;

CREATE OR REPLACE FUNCTION reportes.ventas(
  desde         date,
  hasta         date,
  llegada_desde timestamptz DEFAULT NULL,
  llegada_hasta timestamptz DEFAULT NULL
)
RETURNS TABLE (
  movimiento_id    bigint,
  fecha            date,
  jornada          date,
  ocurrido_en      timestamptz,
  creado_en        timestamptz,
  producto_id      bigint,
  producto         text,
  categoria        text,
  producto_base_id bigint,
  producto_base    text,
  cantidad         integer,
  precio_unitario  numeric,
  importe          numeric,
  costo_unitario   numeric,
  costo            numeric,
  unidades_base    bigint,
  registrado_por   text,
  reloj_sospechoso boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  SELECT m.id,
         m.fecha,
         CASE WHEN i.hora_corte_jornada = 0 THEN m.fecha
              ELSE ((m.ocurrido_en AT TIME ZONE i.zona)
                    - make_interval(hours => i.hora_corte_jornada))::date
         END,
         m.ocurrido_en,
         m.creado_en,
         p.id,
         p.nombre::text,
         c.nombre::text,
         COALESCE(p.producto_base_id, p.id),
         COALESCE(b.nombre, p.nombre)::text,
         m.cantidad,
         m.precio_venta_unitario,
         -- Sin precio, la venta suma 0: Sum() de Django ignora los nulos.
         round(COALESCE(m.cantidad * m.precio_venta_unitario, 0), 2),
         m.costo_unitario_snapshot,
         round(m.cantidad * m.costo_unitario_snapshot, 2),
         m.cantidad::bigint
           * CASE WHEN p.producto_base_id IS NULL THEN 1 ELSE p.factor_equivalencia END,
         COALESCE(NULLIF(btrim(u.first_name || ' ' || u.last_name), ''), u.username)::text,
         m.reloj_sospechoso
    FROM public.inventario_movimientosalida m
   CROSS JOIN reportes.info() i
    JOIN public.inventario_producto p ON p.id = m.producto_id
    JOIN public.inventario_categoria c ON c.id = p.categoria_id
    LEFT JOIN public.inventario_producto b ON b.id = p.producto_base_id
    LEFT JOIN public.auth_user u ON u.id = m.registrado_por_id
   WHERE m.tipo = 'venta'
     AND m.fecha >= ventas.desde
     AND m.fecha <= ventas.hasta
     AND (ventas.llegada_desde IS NULL OR m.creado_en >= ventas.llegada_desde)
     AND (ventas.llegada_hasta IS NULL OR m.creado_en <  ventas.llegada_hasta)
$cuerpo$;

-- 4.5 perdidas: mermas y faltantes confirmados, al costo.
--     El faltante confirmado se toma SOLO del ajuste (cantidad > 0),
--     nunca también de la discrepancia: así no se cuenta dos veces.
--     Un sobrante (ajuste con cantidad < 0) no entra, igual que en
--     services._perdida_por_ajuste_faltante().
--     `llegada_desde` y `llegada_hasta` (1.3.0, A15): como en ventas(),
--     sobre el `creado_en` del movimiento, que aquí sale como
--     `confirmado_en`. La firma anterior se borró en el bloque de 4.4.
CREATE OR REPLACE FUNCTION reportes.perdidas(
  desde         date,
  hasta         date,
  llegada_desde timestamptz DEFAULT NULL,
  llegada_hasta timestamptz DEFAULT NULL
)
RETURNS TABLE (
  movimiento_id    bigint,
  fecha            date,
  jornada          date,
  confirmado_en    timestamptz,
  origen           text,
  producto_id      bigint,
  producto         text,
  producto_base_id bigint,
  cantidad         integer,
  costo_unitario   numeric,
  costo            numeric,
  motivo           text,
  registrado_por   text,
  discrepancia_id  bigint,
  fecha_conteo     date
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  SELECT m.id,
         m.fecha,
         CASE WHEN i.hora_corte_jornada = 0 THEN m.fecha
              ELSE ((m.ocurrido_en AT TIME ZONE i.zona)
                    - make_interval(hours => i.hora_corte_jornada))::date
         END,
         -- El ajuste nace con la fecha del conteo, pero su `creado_en` es
         -- la hora en que alguien lo confirmó (decisión D3).
         m.creado_en,
         CASE WHEN m.tipo = 'merma' THEN 'merma' ELSE 'faltante_confirmado' END::text,
         p.id,
         p.nombre::text,
         COALESCE(p.producto_base_id, p.id),
         m.cantidad,
         m.costo_unitario_snapshot,
         round(m.cantidad * m.costo_unitario_snapshot, 2),
         m.motivo::text,
         COALESCE(NULLIF(btrim(u.first_name || ' ' || u.last_name), ''), u.username)::text,
         d.id,
         COALESCE(cd.fecha, cg.fecha)
    FROM public.inventario_movimientosalida m
   CROSS JOIN reportes.info() i
    JOIN public.inventario_producto p ON p.id = m.producto_id
    LEFT JOIN public.auth_user u ON u.id = m.registrado_por_id
    LEFT JOIN public.inventario_discrepanciainventario d
           ON d.ajuste_id = m.id AND m.tipo = 'ajuste'
    LEFT JOIN public.inventario_conteofisico cd ON cd.id = d.conteo_id
    LEFT JOIN public.inventario_conteofisico cg
           ON cg.ajuste_generado_id = m.id AND m.tipo = 'ajuste'
   WHERE (m.tipo = 'merma' OR (m.tipo = 'ajuste' AND m.cantidad > 0))
     AND m.fecha >= perdidas.desde
     AND m.fecha <= perdidas.hasta
     AND (perdidas.llegada_desde IS NULL OR m.creado_en >= perdidas.llegada_desde)
     AND (perdidas.llegada_hasta IS NULL OR m.creado_en <  perdidas.llegada_hasta)
$cuerpo$;

-- 4.6 resumen_diario: por día, lo que vendió, costó, perdió y ganó.
--     No tiene definiciones propias: suma lo que dan ventas() y
--     perdidas(), para que no pueda haber dos versiones de un número.
--     ganancia = vendió − costo − pérdida (el `ganancia_neta` de Audit App).
CREATE OR REPLACE FUNCTION reportes.resumen_diario(desde date, hasta date)
RETURNS TABLE (
  fecha              date,
  vendio             numeric,
  productos_vendidos bigint,
  costo              numeric,
  perdida_mermas     numeric,
  perdida_faltantes  numeric,
  perdida            numeric,
  ganancia           numeric,
  lineas_venta       bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  WITH v AS (
    SELECT x.fecha,
           sum(x.importe)          AS vendio,
           sum(x.cantidad)::bigint AS productos_vendidos,
           sum(x.costo)            AS costo,
           count(*)                AS lineas_venta
      FROM reportes.ventas(resumen_diario.desde, resumen_diario.hasta) x
     GROUP BY x.fecha
  ),
  p AS (
    SELECT x.fecha,
           COALESCE(sum(x.costo) FILTER (WHERE x.origen = 'merma'), 0)               AS mermas,
           COALESCE(sum(x.costo) FILTER (WHERE x.origen = 'faltante_confirmado'), 0) AS faltantes
      FROM reportes.perdidas(resumen_diario.desde, resumen_diario.hasta) x
     GROUP BY x.fecha
  )
  SELECT COALESCE(v.fecha, p.fecha),
         round(COALESCE(v.vendio, 0), 2),
         COALESCE(v.productos_vendidos, 0)::bigint,
         round(COALESCE(v.costo, 0), 2),
         round(COALESCE(p.mermas, 0), 2),
         round(COALESCE(p.faltantes, 0), 2),
         round(COALESCE(p.mermas, 0) + COALESCE(p.faltantes, 0), 2),
         round(COALESCE(v.vendio, 0) - COALESCE(v.costo, 0)
                 - COALESCE(p.mermas, 0) - COALESCE(p.faltantes, 0), 2),
         COALESCE(v.lineas_venta, 0)::bigint
    FROM v
    FULL JOIN p ON p.fecha = v.fecha
   ORDER BY 1
$cuerpo$;

-- 4.7 existencias: la regla de Producto.stock_teorico() de Audit App,
--     sin argumentos (todo lo registrado, sin filtrar por activo ni tipo).
--       base     = compras − salidas propias − Σ(salidas de cada derivado
--                  directo × su factor_equivalencia ACTUAL)
--       derivado = existencias de su base // factor  (división entera de
--                  Python: redondea hacia abajo también con negativos)
--     Se calcula con div() y mod(), que son exactos con cualquier
--     tamaño: div() redondea hacia cero y se le resta 1 cuando sobra
--     resto y los signos son distintos (A13). La división de numeric
--     seguida de floor() redondeaba antes de tiempo con números enormes.
--     Un factor 0 daría división por cero en Audit App; aquí da nulo.
--     `con_compras` (1.1.0, A05): su producto base tiene al menos un lote
--     de compra con cantidad mayor que 0. Se mira directamente en los
--     lotes, no se deduce de las existencias.
--
--     La 1.0.0 no tenía `con_compras`, y Postgres no deja cambiar las
--     columnas de salida con CREATE OR REPLACE. Si la función que hay es
--     la anterior, se borra aquí y se vuelve a crear abajo, en la misma
--     transacción. Se anota quién tenía EXECUTE para devolvérselo en el
--     paso 5 (el lector no se queda sin ella).
DO $existencias_anterior$
DECLARE
  anterior oid := pg_catalog.to_regprocedure('reportes.existencias()');
  conservar text := '';
BEGIN
  -- Sin la misma transacción no hay garantía de volver a crearla ni de
  -- devolver el permiso: no se borra.
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  IF anterior IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                      WHERE p.oid = anterior
                        AND p.proargnames = ARRAY[
                              'producto_id', 'producto', 'categoria', 'activo', 'es_derivado',
                              'producto_base_id', 'existencias', 'alcanza_para', 'ultimo_conteo_fecha',
                              'ultimo_conteo_cantidad', 'ultimo_conteo_ocurrido_en', 'con_compras'
                            ]::text[]) THEN
    SELECT COALESCE(pg_catalog.string_agg(pg_catalog.quote_ident(r.rolname), ', ' ORDER BY r.rolname), '')
      INTO conservar
      FROM pg_catalog.pg_proc p
     CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
     WHERE p.oid = anterior
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> p.proowner;
    DROP FUNCTION reportes.existencias();
  END IF;
  -- Solo dura esta transacción.
  PERFORM pg_catalog.set_config('reportes.conservar_execute_existencias', conservar, true);
END
$existencias_anterior$;

CREATE OR REPLACE FUNCTION reportes.existencias()
RETURNS TABLE (
  producto_id               bigint,
  producto                  text,
  categoria                 text,
  activo                    boolean,
  es_derivado               boolean,
  producto_base_id          bigint,
  existencias               bigint,
  alcanza_para              bigint,
  ultimo_conteo_fecha       date,
  ultimo_conteo_cantidad    integer,
  ultimo_conteo_ocurrido_en timestamptz,
  con_compras               boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  WITH RECURSIVE
  compras AS (
    SELECT l.producto_id, sum(l.cantidad)::bigint AS unidades
      FROM public.inventario_lotecompra l
     GROUP BY l.producto_id
  ),
  salidas AS (
    -- Todas las salidas, con su signo: ventas, mermas y ajustes.
    SELECT m.producto_id, sum(m.cantidad)::bigint AS unidades
      FROM public.inventario_movimientosalida m
     GROUP BY m.producto_id
  ),
  salidas_derivados AS (
    SELECT d.producto_base_id AS base_id,
           sum(s.unidades * d.factor_equivalencia)::bigint AS unidades
      FROM public.inventario_producto d
      JOIN salidas s ON s.producto_id = d.id
     WHERE d.producto_base_id IS NOT NULL
     GROUP BY d.producto_base_id
  ),
  arbol AS (
    -- Productos base: existencias reales.
    SELECT p.id AS producto_id,
           (COALESCE(c.unidades, 0) - COALESCE(s.unidades, 0)
              - COALESCE(sd.unidades, 0))::numeric AS valor
      FROM public.inventario_producto p
      LEFT JOIN compras c ON c.producto_id = p.id
      LEFT JOIN salidas s ON s.producto_id = p.id
      LEFT JOIN salidas_derivados sd ON sd.base_id = p.id
     WHERE p.producto_base_id IS NULL
    UNION ALL
    -- Derivados: cuántos alcanzan con lo que tiene su base. Se baja
    -- desde los productos base, así que un ciclo en los datos nunca se
    -- recorre (esos productos quedan con nulo).
    -- `valor` siempre es entero. Cociente entero exacto, como el // de
    -- Python: redondea hacia abajo también con negativos.
    SELECT d.id,
           div(a.valor, NULLIF(d.factor_equivalencia, 0))
             - CASE WHEN mod(a.valor, NULLIF(d.factor_equivalencia, 0)) <> 0
                         AND (a.valor < 0) <> (d.factor_equivalencia < 0)
                    THEN 1 ELSE 0 END
      FROM arbol a
      JOIN public.inventario_producto d ON d.producto_base_id = a.producto_id
  ),
  ultimo AS (
    SELECT DISTINCT ON (cf.producto_id)
           cf.producto_id, cf.fecha, cf.cantidad_contada, cf.ocurrido_en
      FROM public.inventario_conteofisico cf
     ORDER BY cf.producto_id, cf.fecha DESC, cf.ocurrido_en DESC, cf.id DESC
  )
  SELECT p.id,
         p.nombre::text,
         c.nombre::text,
         p.activo,
         p.producto_base_id IS NOT NULL,
         COALESCE(p.producto_base_id, p.id),
         CASE WHEN p.producto_base_id IS NULL     THEN a.valor::bigint END,
         CASE WHEN p.producto_base_id IS NOT NULL THEN a.valor::bigint END,
         u.fecha,
         u.cantidad_contada,
         u.ocurrido_en,
         EXISTS (SELECT 1
                   FROM public.inventario_lotecompra l
                  WHERE l.producto_id = COALESCE(p.producto_base_id, p.id)
                    AND l.cantidad > 0)
    FROM public.inventario_producto p
    JOIN public.inventario_categoria c ON c.id = p.categoria_id
    LEFT JOIN arbol a ON a.producto_id = p.id
    LEFT JOIN ultimo u ON u.producto_id = p.id AND p.producto_base_id IS NULL
   ORDER BY c.nombre, p.nombre
$cuerpo$;

-- 4.8 para_revisar: lo que los dueños deben mirar.
--     Devuelve lo que cae entre `desde` y `hasta` y, si se pide, todo lo
--     que sigue abierto sin importar su día.
--     El costo promedio para valorar un faltante es el de
--     Producto.costo_promedio(hasta_fecha = fecha del conteo): la misma
--     cifra que tendrá el ajuste cuando alguien lo confirme. Audit App lo
--     redondea a centavos «mitad al par» (el redondeo por defecto de
--     Decimal en Python), no «mitad hacia arriba» como round() de
--     Postgres, así que se hace con enteros para que dé idéntico.
--
--     Límites del calendario (1.3.0, A18). `desde` y `hasta` tienen que
--     ser dos días de verdad (ni nulos ni infinitos), con desde <= hasta
--     y como mucho 366 días contando los dos. Si no, la función falla con
--     SQLSTATE 22023 (parámetro no válido) antes de leer ninguna tabla, y
--     el mensaje lleva un texto fijo que empieza por «reportes, rango de
--     fechas no válido»: nunca los valores recibidos. Antes, con un nulo
--     devolvía solo lo abierto y con cualquier rango recorría todo.
--     En una función LANGUAGE sql no existe RAISE. El error lo da
--     pg_size_bytes(), que rechaza con ese SQLSTATE un texto que no es
--     un tamaño; con un rango válido recibe '0' y no pasa nada. El texto
--     va dentro de un CASE que depende de los parámetros para que
--     Postgres no lo evalúe al planificar.
CREATE OR REPLACE FUNCTION reportes.para_revisar(
  desde            date,
  hasta            date,
  incluir_abiertos boolean DEFAULT true
)
RETURNS TABLE (
  tipo       text,
  dia        date,
  momento    timestamptz,
  producto   text,
  cantidad   integer,
  monto      numeric,
  quien      text,
  motivo     text,
  detalle    jsonb,
  referencia text,
  abierto    boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  WITH RECURSIVE
  -- Lo único que se copia de los datos guardados en una corrección, y
  -- la clase de valor que admite cada clave (A07):
  --   texto   = un texto o nulo
  --   entero  = un número o nulo
  --   decimal = un número, o un texto con forma de número (Audit App
  --             guarda los precios como texto, «35.00»), o nulo
  -- Cualquier otra cosa (un objeto, una lista, un texto donde va un
  -- número) se cambia por nulo. El resto de la corrección se conserva.
  claves AS (
    SELECT k.clave, k.clase
      FROM (VALUES ('tipo',                    'texto'),
                   ('fecha',                   'texto'),
                   ('cantidad',                'entero'),
                   ('precio_venta_unitario',   'decimal'),
                   ('costo_unitario_snapshot', 'decimal'),
                   ('producto_nombre',         'texto'),
                   ('registrado_por_username', 'texto')
           ) AS k(clave, clase)
  ),
  usuarios AS (
    SELECT u.id,
           COALESCE(NULLIF(btrim(u.first_name || ' ' || u.last_name), ''), u.username)::text AS nombre
      FROM public.auth_user u
  ),
  -- Cada producto con su producto base final (su «raíz») y el factor
  -- acumulado hasta ella. Se sube desde el producto por `producto_base`
  -- hasta llegar a uno que ya no tiene base (1.3.0, A14):
  --   * `camino` lleva los productos ya visitados: si la cadena vuelve a
  --     uno de ellos es un ciclo (A → B → A) y se corta ahí;
  --   * `nivel` pone el tope: como mucho 32 niveles de derivados.
  -- Audit App no deja encadenar derivados, así que en datos válidos el
  -- nivel máximo es 1.
  cadena AS (
    SELECT p.id               AS producto_id,
           p.id               AS actual_id,
           p.producto_base_id AS base_id,
           (CASE WHEN p.producto_base_id IS NULL THEN 1 ELSE p.factor_equivalencia END)::numeric AS factor,
           0                  AS nivel,
           ARRAY[p.id]        AS camino
      FROM public.inventario_producto p
    UNION ALL
    SELECT c.producto_id,
           b.id,
           b.producto_base_id,
           c.factor * CASE WHEN b.producto_base_id IS NULL THEN 1 ELSE b.factor_equivalencia END,
           c.nivel + 1,
           c.camino || b.id
      FROM cadena c
      JOIN public.inventario_producto b ON b.id = c.base_id
     WHERE c.nivel < 32
       AND b.id <> ALL (c.camino)
  ),
  -- Solo las cadenas que llegaron a su raíz: como mucho una fila por
  -- producto. Un producto en un ciclo o a más de 32 niveles no tiene fila.
  raices AS (
    SELECT c.producto_id, c.actual_id AS raiz_id, c.factor
      FROM cadena c
     WHERE c.base_id IS NULL
  ),
  -- ----- Correcciones hechas por una persona (las notas automáticas no) -----
  correcciones AS (
    SELECT ch.id,
           ch.accion,
           ch.fecha,
           ch.motivo,
           ch.realizado_por_id,
           x.registro,
           x.cantidad,
           x.precio,
           x.costo,
           w.antes ->> 'producto_nombre' AS producto,
           jsonb_build_object('registro', x.registro, 'antes', w.antes)
             || CASE WHEN ch.accion = 'edicion'
                     THEN jsonb_build_object('despues', w.despues, 'cambios', y.cambios)
                     ELSE '{}'::jsonb
                END AS detalle
      FROM public.inventario_correccionhistorial ch
     -- o: los dos lados de la corrección, siempre como objeto.
     CROSS JOIN LATERAL (
       SELECT CASE WHEN jsonb_typeof(ch.datos_anteriores) = 'object'
                   THEN ch.datos_anteriores ELSE '{}'::jsonb END AS antes,
              CASE WHEN jsonb_typeof(ch.datos_nuevos) = 'object'
                   THEN ch.datos_nuevos ELSE '{}'::jsonb END AS despues
     ) o
     -- j: un conteo guarda su cantidad como `cantidad_contada`. Se pasa a
     -- `cantidad` en los dos lados ANTES de sacar cantidad, detalle y
     -- cambios, para que cambiar un conteo de 8 a 5 se vea (A06).
     CROSS JOIN LATERAL (
       SELECT CASE WHEN ch.tipo_registro = 'ConteoFisico' AND (o.antes -> 'cantidad_contada') IS NOT NULL
                   THEN o.antes || jsonb_build_object('cantidad', o.antes -> 'cantidad_contada')
                   ELSE o.antes END AS antes,
              CASE WHEN ch.tipo_registro = 'ConteoFisico' AND (o.despues -> 'cantidad_contada') IS NOT NULL
                   THEN o.despues || jsonb_build_object('cantidad', o.despues -> 'cantidad_contada')
                   ELSE o.despues END AS despues
     ) j
     -- w: de cada lado, solo las claves permitidas y solo con la clase de
     -- valor que les toca (A07). Lo demás queda en nulo.
     CROSS JOIN LATERAL (
       SELECT COALESCE(jsonb_object_agg(s.clave, s.valor) FILTER (WHERE s.lado = 'antes'),   '{}'::jsonb) AS antes,
              COALESCE(jsonb_object_agg(s.clave, s.valor) FILTER (WHERE s.lado = 'despues'), '{}'::jsonb) AS despues
         FROM (
           SELECT l.lado,
                  k.clave,
                  CASE
                    WHEN jsonb_typeof(e.valor) = 'null' THEN e.valor
                    WHEN k.clase = 'texto'   AND jsonb_typeof(e.valor) = 'string' THEN e.valor
                    WHEN k.clase = 'entero'  AND jsonb_typeof(e.valor) = 'number' THEN e.valor
                    WHEN k.clase = 'decimal' AND jsonb_typeof(e.valor) = 'number' THEN e.valor
                    WHEN k.clase = 'decimal' AND jsonb_typeof(e.valor) = 'string'
                         AND (e.valor #>> '{}') ~ '^-?[0-9]{1,8}([.][0-9]{1,4})?$' THEN e.valor
                    ELSE 'null'::jsonb
                  END AS valor
             FROM (VALUES ('antes', j.antes), ('despues', j.despues)) AS l(lado, datos)
            CROSS JOIN claves k
            CROSS JOIN LATERAL (SELECT l.datos -> k.clave AS valor) e
            WHERE e.valor IS NOT NULL
         ) s
     ) w
     CROSS JOIN LATERAL (
       SELECT CASE ch.tipo_registro
                WHEN 'MovimientoSalida' THEN
                  CASE WHEN w.antes ->> 'tipo' IN ('venta', 'merma', 'ajuste')
                       THEN w.antes ->> 'tipo' ELSE 'salida' END
                WHEN 'LoteCompra'   THEN 'compra'
                WHEN 'ConteoFisico' THEN 'conteo'
                ELSE 'otro'
              END AS registro,
              -- Solo se convierte lo que de verdad cabe en la columna: un
              -- dato raro en una corrección no debe tumbar el reporte.
              -- Los CASE van anidados porque Postgres solo garantiza el
              -- orden de evaluación dentro de un CASE, no en un AND.
              -- cantidad: un número entero dentro del rango de integer
              -- (A12: antes se perdían los de diez dígitos).
              CASE WHEN jsonb_typeof(w.antes -> 'cantidad') = 'number' THEN
                CASE WHEN (w.antes ->> 'cantidad') ~ '^-?[0-9]{1,10}$' THEN
                  CASE WHEN (w.antes ->> 'cantidad')::bigint BETWEEN -2147483648 AND 2147483647
                       THEN (w.antes ->> 'cantidad')::integer END
                END
              END AS cantidad,
              CASE WHEN jsonb_typeof(w.antes -> 'precio_venta_unitario') IN ('number', 'string') THEN
                CASE WHEN (w.antes ->> 'precio_venta_unitario') ~ '^-?[0-9]{1,8}([.][0-9]{1,4})?$'
                     THEN (w.antes ->> 'precio_venta_unitario')::numeric END
              END AS precio,
              CASE WHEN jsonb_typeof(w.antes -> 'costo_unitario_snapshot') IN ('number', 'string') THEN
                CASE WHEN (w.antes ->> 'costo_unitario_snapshot') ~ '^-?[0-9]{1,8}([.][0-9]{1,4})?$'
                     THEN (w.antes ->> 'costo_unitario_snapshot')::numeric END
              END AS costo
     ) x
     CROSS JOIN LATERAL (
       SELECT COALESCE((SELECT jsonb_agg(k.clave ORDER BY k.clave)
                          FROM claves k
                         WHERE (w.antes -> k.clave) IS DISTINCT FROM (w.despues -> k.clave)),
                       '[]'::jsonb) AS cambios
     ) y
     WHERE ch.accion IN ('eliminacion', 'edicion')
  ),
  -- ----- Diferencias de los conteos físicos -----
  discrepancias AS (
    SELECT d.id,
           d.estado,
           d.requiere_revision,
           d.contado,
           d.diferencia,
           COALESCE(d.diferencia_recalculada, d.diferencia) AS vigente,
           d.cantidad_confirmada,
           d.nota_resolucion,
           d.resuelta_en,
           d.resuelta_por_id,
           cf.fecha             AS fecha_conteo,
           cf.ocurrido_en       AS conteo_en,
           cf.registrado_por_id AS contado_por_id,
           p.nombre::text       AS producto,
           -- Costo promedio del producto base hasta la fecha del conteo,
           -- a centavos con «mitad al par», por su factor si es derivado.
           --   * raíz sin compras: 0, como siempre;
           --   * cadena que no llegó a su raíz (A14): nulo. No se sabe
           --     cuánto vale, y decir Q0.00 sería afirmar que no vale nada.
           CASE WHEN cad.producto_id IS NOT NULL THEN
             round(CASE
                WHEN lot.unidades IS NULL OR lot.unidades = 0 THEN 0
                ELSE sign(lot.centavos)
                     * ( div(abs(lot.centavos), lot.unidades)
                         + CASE
                             WHEN 2 * mod(abs(lot.centavos), lot.unidades) > lot.unidades THEN 1
                             WHEN 2 * mod(abs(lot.centavos), lot.unidades) = lot.unidades
                                  AND mod(div(abs(lot.centavos), lot.unidades), 2) = 1 THEN 1
                             ELSE 0
                           END )
                     / 100
              END * cad.factor, 2)
           END AS costo_unitario
      FROM public.inventario_discrepanciainventario d
      JOIN public.inventario_conteofisico cf ON cf.id = d.conteo_id
      JOIN public.inventario_producto p ON p.id = d.producto_id
      LEFT JOIN raices cad ON cad.producto_id = d.producto_id
      LEFT JOIN LATERAL (
        SELECT sum(l.cantidad)::numeric                 AS unidades,
               sum(l.cantidad * l.costo_unitario) * 100 AS centavos
          FROM public.inventario_lotecompra l
         WHERE l.producto_id = cad.raiz_id
           AND l.fecha <= cf.fecha
      ) lot ON true
  ),
  todo AS (
    -- Ventas y otros registros eliminados; registros editados.
    SELECT CASE
             WHEN c.accion = 'edicion'  THEN 'registro_editado'
             WHEN c.registro = 'venta'  THEN 'venta_eliminada'
             ELSE 'registro_eliminado'
           END                                         AS tipo,
           (c.fecha AT TIME ZONE i.zona)::date         AS dia,
           c.fecha                                     AS momento,
           c.producto                                  AS producto,
           c.cantidad                                  AS cantidad,
           CASE
             WHEN c.accion <> 'eliminacion' THEN NULL
             WHEN c.registro = 'venta' THEN c.cantidad * c.precio
             WHEN c.registro = 'merma' THEN c.cantidad * c.costo
             WHEN c.registro = 'ajuste' AND c.cantidad > 0 THEN c.cantidad * c.costo
           END                                         AS monto,
           u.nombre                                    AS quien,
           c.motivo                                    AS motivo,
           c.detalle                                   AS detalle,
           'correccion:' || c.id                       AS referencia,
           false                                       AS abierto
      FROM correcciones c
     CROSS JOIN reportes.info() i
      LEFT JOIN usuarios u ON u.id = c.realizado_por_id

    UNION ALL
    -- Faltó o sobró en el conteo y nadie lo ha revisado.
    SELECT CASE WHEN d.vigente < 0 THEN 'faltante_sin_revisar' ELSE 'sobrante_sin_revisar' END,
           d.fecha_conteo,
           d.conteo_en,
           d.producto,
           abs(d.vigente),
           abs(d.vigente) * d.costo_unitario,
           u.nombre,
           NULL,
           jsonb_build_object('fecha_conteo', d.fecha_conteo, 'contado', d.contado,
                              'diferencia', d.vigente, 'costo_unitario', d.costo_unitario::text),
           'discrepancia:' || d.id,
           true
      FROM discrepancias d
      LEFT JOIN usuarios u ON u.id = d.contado_por_id
     WHERE d.estado = 'pendiente'
       AND d.vigente <> 0

    UNION ALL
    -- La diferencia cambió porque llegaron registros atrasados.
    SELECT 'revisar_de_nuevo',
           d.fecha_conteo,
           d.conteo_en,
           d.producto,
           abs(d.vigente),
           abs(d.vigente) * d.costo_unitario,
           u.nombre,
           NULL,
           jsonb_build_object('fecha_conteo', d.fecha_conteo, 'contado', d.contado,
                              'diferencia', d.vigente, 'diferencia_original', d.diferencia,
                              'costo_unitario', d.costo_unitario::text),
           'discrepancia:' || d.id,
           true
      FROM discrepancias d
      LEFT JOIN usuarios u ON u.id = d.contado_por_id
     WHERE d.estado = 'pendiente'
       AND d.requiere_revision

    UNION ALL
    -- Un faltante que se revisó y se decidió no contar.
    -- Usa la diferencia VIGENTE: descartar_discrepancia() de Audit App no
    -- borra diferencia_recalculada (resolver_discrepancia() sí).
    SELECT 'faltante_descartado',
           COALESCE((d.resuelta_en AT TIME ZONE i.zona)::date, d.fecha_conteo),
           COALESCE(d.resuelta_en, d.conteo_en),
           d.producto,
           -d.vigente,
           -d.vigente * d.costo_unitario,
           u.nombre,
           NULLIF(d.nota_resolucion, ''),
           jsonb_build_object('fecha_conteo', d.fecha_conteo, 'contado', d.contado,
                              'diferencia', d.diferencia, 'costo_unitario', d.costo_unitario::text),
           'discrepancia:' || d.id,
           false
      FROM discrepancias d
     CROSS JOIN reportes.info() i
      LEFT JOIN usuarios u ON u.id = d.resuelta_por_id
     WHERE d.estado = 'descartada'
       AND d.vigente < 0

    UNION ALL
    -- Un faltante que se confirmó por menos de lo que faltaba.
    SELECT 'faltante_reducido',
           COALESCE((d.resuelta_en AT TIME ZONE i.zona)::date, d.fecha_conteo),
           COALESCE(d.resuelta_en, d.conteo_en),
           d.producto,
           -d.diferencia,
           (-d.diferencia - d.cantidad_confirmada) * d.costo_unitario,
           u.nombre,
           NULLIF(d.nota_resolucion, ''),
           jsonb_build_object('fecha_conteo', d.fecha_conteo, 'contado', d.contado,
                              'diferencia', d.diferencia,
                              'cantidad_confirmada', d.cantidad_confirmada,
                              'costo_unitario', d.costo_unitario::text),
           'discrepancia:' || d.id,
           false
      FROM discrepancias d
     CROSS JOIN reportes.info() i
      LEFT JOIN usuarios u ON u.id = d.resuelta_por_id
     WHERE d.estado = 'resuelta'
       AND d.diferencia < 0
       AND d.cantidad_confirmada >= 0
       AND d.cantidad_confirmada < -d.diferencia

    UNION ALL
    -- Registros hechos con el reloj del equipo adelantado.
    SELECT 'reloj_mal_puesto',
           m.fecha,
           m.creado_en,
           p.nombre::text,
           m.cantidad,
           NULL,
           u.nombre,
           NULL,
           jsonb_build_object('registro',
                              CASE WHEN m.tipo IN ('venta', 'merma', 'ajuste') THEN m.tipo ELSE 'salida' END,
                              'ocurrido_en', m.ocurrido_en, 'creado_en', m.creado_en),
           'movimiento:' || m.id,
           false
      FROM public.inventario_movimientosalida m
      JOIN public.inventario_producto p ON p.id = m.producto_id
      LEFT JOIN usuarios u ON u.id = m.registrado_por_id
     WHERE m.reloj_sospechoso
       AND m.fecha >= para_revisar.desde
       AND m.fecha <= para_revisar.hasta

    UNION ALL
    SELECT 'reloj_mal_puesto',
           l.fecha,
           l.creado_en,
           p.nombre::text,
           l.cantidad,
           NULL,
           u.nombre,
           NULL,
           jsonb_build_object('registro', 'compra',
                              'ocurrido_en', l.ocurrido_en, 'creado_en', l.creado_en),
           'compra:' || l.id,
           false
      FROM public.inventario_lotecompra l
      JOIN public.inventario_producto p ON p.id = l.producto_id
      LEFT JOIN usuarios u ON u.id = l.registrado_por_id
     WHERE l.reloj_sospechoso
       AND l.fecha >= para_revisar.desde
       AND l.fecha <= para_revisar.hasta

    UNION ALL
    SELECT 'reloj_mal_puesto',
           cf.fecha,
           cf.creado_en,
           p.nombre::text,
           cf.cantidad_contada,
           NULL,
           u.nombre,
           NULL,
           jsonb_build_object('registro', 'conteo',
                              'ocurrido_en', cf.ocurrido_en, 'creado_en', cf.creado_en),
           'conteo:' || cf.id,
           false
      FROM public.inventario_conteofisico cf
      JOIN public.inventario_producto p ON p.id = cf.producto_id
      LEFT JOIN usuarios u ON u.id = cf.registrado_por_id
     WHERE cf.reloj_sospechoso
       AND cf.fecha >= para_revisar.desde
       AND cf.fecha <= para_revisar.hasta
  )
  SELECT t.tipo::text,
         t.dia,
         t.momento,
         t.producto::text,
         t.cantidad::integer,
         round(t.monto, 2),
         t.quien::text,
         t.motivo::text,
         t.detalle,
         t.referencia::text,
         t.abierto
    FROM todo t
   -- Los límites se validan antes de leer nada (ver arriba, A18). Esta
   -- condición no mira ninguna fila: Postgres la evalúa una sola vez, al
   -- empezar, y si no se cumple no llega a leer `todo`.
   WHERE pg_size_bytes(
           CASE WHEN CASE
                       WHEN para_revisar.desde IS NULL OR para_revisar.hasta IS NULL THEN false
                       WHEN NOT (isfinite(para_revisar.desde) AND isfinite(para_revisar.hasta)) THEN false
                       WHEN para_revisar.desde > para_revisar.hasta THEN false
                       ELSE para_revisar.hasta - para_revisar.desde <= 365
                     END
                THEN '0'
                ELSE 'reportes, rango de fechas no válido (días finitos, desde <= hasta y 366 días como máximo)'
           END) = 0
     AND (   (t.dia >= para_revisar.desde AND t.dia <= para_revisar.hasta)
          OR (COALESCE(para_revisar.incluir_abiertos, true) AND t.abierto))
   ORDER BY t.dia, t.momento, t.referencia, t.tipo
$cuerpo$;

-- 4.9 corte_datos: hasta qué hora hay datos en el servidor.
--     Lo registrado sin conexión puede llegar tarde: el PDF lo dice.
CREATE OR REPLACE FUNCTION reportes.corte_datos()
RETURNS TABLE (
  ultimo_en_servidor timestamptz,
  ultimo_ocurrido_en timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
ROWS 1
AS $cuerpo$
  SELECT (SELECT max(x.instante)
            FROM (SELECT max(m.creado_en) FROM public.inventario_movimientosalida m
                  UNION ALL
                  SELECT max(l.creado_en) FROM public.inventario_lotecompra l
                  UNION ALL
                  SELECT max(cf.creado_en) FROM public.inventario_conteofisico cf
                  UNION ALL
                  SELECT max(ch.fecha) FROM public.inventario_correccionhistorial ch
                  UNION ALL
                  -- Descartar o confirmar un faltante también es un dato
                  -- del servidor, y sale en «para revisar» (A08).
                  SELECT max(d.resuelta_en) FROM public.inventario_discrepanciainventario d
                 ) AS x(instante)),
         -- Sin los registros con el reloj adelantado: su hora no es de fiar.
         (SELECT max(x.instante)
            FROM (SELECT max(m.ocurrido_en) FROM public.inventario_movimientosalida m
                   WHERE NOT m.reloj_sospechoso
                  UNION ALL
                  SELECT max(l.ocurrido_en) FROM public.inventario_lotecompra l
                   WHERE NOT l.reloj_sospechoso
                  UNION ALL
                  SELECT max(cf.ocurrido_en) FROM public.inventario_conteofisico cf
                   WHERE NOT cf.reloj_sospechoso
                 ) AS x(instante))
$cuerpo$;

-- 4.10 compras (1.2.0, feature 006): una fila por lote de compra que
--      llegó al servidor después de `desde` (creado_en > desde), con lo
--      que había de su producto base justo después de ese lote. Es la
--      referencia del aviso de inventario bajo.
--        existencias_despues =
--            compras del producto base con (ocurrido_en, id) <= los del lote
--          − salidas con ocurrido_en <= el del lote: las propias y las de
--            cada derivado directo × su factor_equivalencia ACTUAL
--      Es la regla de existencias() (4.7) cortada en ese instante. Dos
--      lotes con el mismo ocurrido_en se ordenan por id; una salida con el
--      mismo ocurrido_en que el lote ya está descontada.
--      Como en existencias(), el lote de un derivado no suma a las
--      existencias de su base (Audit App no deja registrarlo). Su fila
--      sale igual, con la cantidad en unidades de la base, y
--      existencias_despues es lo que tenía la base en ese instante.
--      Solo se recorre la historia de los productos base que tienen un
--      lote nuevo: sin lotes nuevos no se lee ni una salida.
CREATE OR REPLACE FUNCTION reportes.compras(desde timestamptz)
RETURNS TABLE (
  lote_id             bigint,
  producto_id         bigint,
  producto_base_id    bigint,
  producto_base       text,
  cantidad_base       bigint,
  ocurrido_en         timestamptz,
  creado_en           timestamptz,
  existencias_despues bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $cuerpo$
  WITH nuevos AS (
    SELECT l.id,
           l.producto_id,
           COALESCE(p.producto_base_id, p.id) AS base_id,
           COALESCE(b.nombre, p.nombre)::text AS base,
           l.cantidad::bigint
             * CASE WHEN p.producto_base_id IS NULL THEN 1 ELSE p.factor_equivalencia END AS cantidad_base,
           l.ocurrido_en,
           l.creado_en,
           -- Falso si su «base» es a su vez un derivado. Audit App no deja
           -- encadenarlos; existencias() no le da existencias a esa base
           -- y aquí tampoco: existencias_despues queda nula.
           b.producto_base_id IS NULL AS base_valida
      FROM public.inventario_lotecompra l
      JOIN public.inventario_producto p ON p.id = l.producto_id
      LEFT JOIN public.inventario_producto b ON b.id = p.producto_base_id
     WHERE l.creado_en > compras.desde
  ),
  bases AS (
    SELECT DISTINCT n.base_id
      FROM nuevos n
     WHERE n.base_valida
  ),
  -- Cada producto base con un lote nuevo y sus derivados directos.
  familia AS (
    SELECT p.id AS producto_id,
           x.base_id,
           p.producto_base_id IS NULL AS es_base,
           CASE WHEN p.producto_base_id IS NULL THEN 1 ELSE p.factor_equivalencia END AS factor
      FROM bases x
      JOIN public.inventario_producto p ON COALESCE(p.producto_base_id, p.id) = x.base_id
  ),
  eventos AS (
    -- Los lotes. Los de un derivado entran con 0: marcan su instante y
    -- no suman.
    SELECT f.base_id,
           l.ocurrido_en,
           1 AS clase,
           l.id,
           CASE WHEN f.es_base THEN l.cantidad::bigint ELSE 0 END AS unidades
      FROM familia f
      JOIN public.inventario_lotecompra l ON l.producto_id = f.producto_id
    UNION ALL
    -- Todas las salidas, con su signo: ventas, mermas y ajustes. Van
    -- antes (clase 0) que un lote del mismo instante.
    SELECT f.base_id,
           m.ocurrido_en,
           0,
           m.id,
           -(m.cantidad::bigint * f.factor)
      FROM familia f
      JOIN public.inventario_movimientosalida m ON m.producto_id = f.producto_id
  ),
  corrido AS (
    SELECT e.clase,
           e.id,
           sum(e.unidades) OVER (PARTITION BY e.base_id
                                 ORDER BY e.ocurrido_en, e.clase, e.id
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS existencias
      FROM eventos e
  )
  SELECT n.id,
         n.producto_id,
         n.base_id,
         n.base,
         n.cantidad_base,
         n.ocurrido_en,
         n.creado_en,
         c.existencias::bigint
    FROM nuevos n
    LEFT JOIN corrido c ON c.clase = 1 AND c.id = n.id
   ORDER BY n.creado_en, n.id
$cuerpo$;

-- ---------------------------------------------------------------------
-- 5. Dueño y permisos de cada función
--    * Nadie las ejecuta por defecto: se le quita EXECUTE a PUBLIC.
--      El lector recibe EXECUTE en db/rol-solo-lectura.sql.
--    * El dueño pasa a ser `reportes_definidor`. Para eso necesita
--      CREATE en el esquema solo mientras dura el cambio.
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION reportes.info()                                         FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.normalizar(text)                               FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.productos()                                    FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.ventas(date, date, timestamptz, timestamptz)   FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.perdidas(date, date, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.resumen_diario(date, date)                     FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.existencias()                                  FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.para_revisar(date, date, boolean)              FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.corte_datos()                                  FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.compras(timestamptz)                           FROM PUBLIC;

GRANT CREATE ON SCHEMA reportes TO reportes_definidor;

ALTER FUNCTION reportes.info()                                         OWNER TO reportes_definidor;
ALTER FUNCTION reportes.normalizar(text)                               OWNER TO reportes_definidor;
ALTER FUNCTION reportes.productos()                                    OWNER TO reportes_definidor;
ALTER FUNCTION reportes.ventas(date, date, timestamptz, timestamptz)   OWNER TO reportes_definidor;
ALTER FUNCTION reportes.perdidas(date, date, timestamptz, timestamptz) OWNER TO reportes_definidor;
ALTER FUNCTION reportes.resumen_diario(date, date)                     OWNER TO reportes_definidor;
ALTER FUNCTION reportes.existencias()                                  OWNER TO reportes_definidor;
ALTER FUNCTION reportes.para_revisar(date, date, boolean)              OWNER TO reportes_definidor;
ALTER FUNCTION reportes.corte_datos()                                  OWNER TO reportes_definidor;
ALTER FUNCTION reportes.compras(timestamptz)                           OWNER TO reportes_definidor;

REVOKE CREATE ON SCHEMA reportes FROM reportes_definidor;

-- Si arriba se borró la existencias() anterior, o las ventas() y
-- perdidas() de dos parámetros, se devuelve EXECUTE a quien lo tenía (el
-- lector). Lo concede el dueño de la función, igual que en
-- db/rol-solo-lectura.sql.
DO $devolver_execute$
DECLARE
  conservar          text := pg_catalog.current_setting('reportes.conservar_execute_existencias', true);
  conservar_ventas   text := pg_catalog.current_setting('reportes.conservar_execute_ventas', true);
  conservar_perdidas text := pg_catalog.current_setting('reportes.conservar_execute_perdidas', true);
BEGIN
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  IF COALESCE(conservar, '') <> '' THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION reportes.existencias() TO ' || conservar;
  END IF;
  IF COALESCE(conservar_ventas, '') <> '' THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION reportes.ventas(date, date, timestamptz, timestamptz) TO ' || conservar_ventas;
  END IF;
  IF COALESCE(conservar_perdidas, '') <> '' THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION reportes.perdidas(date, date, timestamptz, timestamptz) TO ' || conservar_perdidas;
  END IF;
  PERFORM pg_catalog.set_config('reportes.conservar_execute_existencias', '', true);
  PERFORM pg_catalog.set_config('reportes.conservar_execute_ventas', '', true);
  PERFORM pg_catalog.set_config('reportes.conservar_execute_perdidas', '', true);
END
$devolver_execute$;

COMMENT ON FUNCTION reportes.info()                                         IS 'Versión del contrato (semver), zona horaria y hora de corte de jornada. Una fila.';
COMMENT ON FUNCTION reportes.normalizar(text)                               IS 'Minúsculas sin tildes y con espacios simples, para buscar por nombre.';
COMMENT ON FUNCTION reportes.productos()                                    IS 'Catálogo de Audit App con producto base, factor y precio actual.';
COMMENT ON FUNCTION reportes.ventas(date, date, timestamptz, timestamptz)   IS 'Una fila por venta vigente entre dos fechas (inclusive), con importe, costo y unidades base. Opcional: solo las que llegaron al servidor en una ventana.';
COMMENT ON FUNCTION reportes.perdidas(date, date, timestamptz, timestamptz) IS 'Mermas y faltantes confirmados entre dos fechas (inclusive), al costo. Opcional: solo los que llegaron al servidor en una ventana.';
COMMENT ON FUNCTION reportes.resumen_diario(date, date)                     IS 'Por día: vendió, costo, pérdida y ganancia = vendió − costo − pérdida.';
COMMENT ON FUNCTION reportes.existencias()                                  IS 'Existencias por producto con la regla de Producto.stock_teorico(), último conteo físico y si su producto base tiene compras.';
COMMENT ON FUNCTION reportes.para_revisar(date, date, boolean)              IS 'Correcciones, faltantes sin revisar, descartados o reducidos y registros con el reloj mal puesto.';
COMMENT ON FUNCTION reportes.corte_datos()                                  IS 'Hasta qué hora hay datos en el servidor (registros, correcciones y resoluciones de faltantes).';
COMMENT ON FUNCTION reportes.compras(timestamptz)                           IS 'Lotes de compra que llegaron al servidor después de un instante, con las existencias de su producto base justo después de cada uno.';

-- <<< FIN · copia literal de db/reportes.sql, pasos 4 y 5

-- >>> INICIO · copia literal de db/reportes.sql, paso 6
-- ---------------------------------------------------------------------
-- 6. Comprobación final. Si algo no quedó como debe, se deshace todo.
-- ---------------------------------------------------------------------
DO $comprobacion$
DECLARE
  esperadas constant text[] := ARRAY[
    'compras(desde timestamp with time zone)',
    'corte_datos()',
    'existencias()',
    'info()',
    'normalizar(texto text)',
    'para_revisar(desde date, hasta date, incluir_abiertos boolean)',
    'perdidas(desde date, hasta date, llegada_desde timestamp with time zone, llegada_hasta timestamp with time zone)',
    'productos()',
    'resumen_diario(desde date, hasta date)',
    'ventas(desde date, hasta date, llegada_desde timestamp with time zone, llegada_hasta timestamp with time zone)'
  ];
  encontradas text[];
  mal text;
BEGIN
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  SELECT pg_catalog.array_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
                              ORDER BY p.proname)
    INTO encontradas
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'reportes'::regnamespace;
  IF encontradas IS DISTINCT FROM esperadas THEN
    RAISE EXCEPTION 'El esquema reportes no tiene exactamente las funciones del contrato. Hay: %', encontradas;
  END IF;

  SELECT pg_catalog.string_agg(p.proname, ', ' ORDER BY p.proname)
    INTO mal
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'reportes'::regnamespace
     AND NOT (    p.prosecdef
              AND p.provolatile = 's'
              AND p.prosqlbody IS NULL
              AND p.prolang = (SELECT l.oid FROM pg_catalog.pg_language l WHERE l.lanname = 'sql')
              AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
              AND p.proowner = 'reportes_definidor'::regrole
              AND NOT pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE'));
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'Estas funciones no quedaron como exige el contrato (SECURITY DEFINER, STABLE, search_path = pg_catalog, pg_temp, cuerpo en texto, dueño reportes_definidor, sin EXECUTE para PUBLIC): %', mal;
  END IF;

  -- Ninguna función puede depender de una tabla: es lo que evita
  -- bloquear las migraciones de Audit App (D2 = B).
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_proc p ON p.oid = d.objid
     WHERE d.classid = 'pg_catalog.pg_proc'::regclass
       AND d.refclassid = 'pg_catalog.pg_class'::regclass
       AND p.pronamespace = 'reportes'::regnamespace
  ) THEN
    RAISE EXCEPTION 'Alguna función de reportes quedó con una dependencia registrada sobre una tabla.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles r
     WHERE r.rolname = 'reportes_definidor'
       AND (r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb
            OR r.rolreplication OR r.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'reportes_definidor tiene atributos que no debe tener.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members m
     WHERE m.member = 'reportes_definidor'::regrole
  ) THEN
    RAISE EXCEPTION 'reportes_definidor es miembro de otro rol.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_auth_members m
      JOIN pg_catalog.pg_roles r ON r.oid = m.member
     WHERE m.roleid = 'reportes_definidor'::regrole
       AND r.rolname <> current_user
       -- Un superusuario no cuenta: puede actuar como cualquier rol, sea
       -- o no miembro (es el caso del servidor de pruebas de CI).
       AND NOT r.rolsuper
       AND (m.set_option OR m.inherit_option)
  ) THEN
    RAISE EXCEPTION 'Otro rol, además de quien ejecuta (%), puede actuar como reportes_definidor. Este archivo lo ejecuta siempre el mismo rol: el dueño de las tablas de Audit App.', current_user;
  END IF;

  IF pg_catalog.has_schema_privilege('reportes_definidor', 'reportes', 'CREATE') THEN
    RAISE EXCEPTION 'reportes_definidor quedó con CREATE sobre el esquema reportes.';
  END IF;

  -- Si el archivo llegó con otra codificación, las tildes se dañan y
  -- la búsqueda por nombre fallaría en silencio.
  IF reportes.normalizar('ÁÉÍÓÚÜÑ  áéíóúüñ' || pg_catalog.chr(9) || 'Zacapà') IS DISTINCT FROM 'aeiouun aeiouun zacapa' THEN
    RAISE EXCEPTION 'reportes.normalizar() no da lo esperado: este archivo se leyó con una codificación que no es UTF-8.';
  END IF;

  IF (SELECT i.version FROM reportes.info() i) IS DISTINCT FROM '1.3.0' THEN
    RAISE EXCEPTION 'reportes.info() no devuelve la versión 1.3.0.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = 'reportes.existencias()'::regprocedure
                    AND p.proargnames[pg_catalog.cardinality(p.proargnames)] = 'con_compras') THEN
    RAISE EXCEPTION 'reportes.existencias() no termina en la columna con_compras.';
  END IF;

  -- Las diez responden. Con la ruta `pg_catalog, pg_temp`, una tabla sin
  -- `public.` ya habría fallado al crear la función; esto comprueba además
  -- que leen los datos que hay (por ejemplo, todas las correcciones
  -- guardadas pasan por la validación de para_revisar).
  PERFORM 1 FROM reportes.productos();
  PERFORM 1 FROM reportes.existencias();
  PERFORM 1 FROM reportes.ventas(CURRENT_DATE, CURRENT_DATE);
  PERFORM 1 FROM reportes.perdidas(CURRENT_DATE, CURRENT_DATE);
  PERFORM 1 FROM reportes.resumen_diario(CURRENT_DATE, CURRENT_DATE);
  PERFORM 1 FROM reportes.para_revisar(CURRENT_DATE, CURRENT_DATE, true);
  PERFORM 1 FROM reportes.corte_datos();
  -- Con todos los lotes: recorre la historia completa de cada producto.
  PERFORM 1 FROM reportes.compras('-infinity');
  -- La vía del historial: todos los días con movimientos, y ventas y
  -- pérdidas con sus cuatro parámetros (A15). Con la historia entera
  -- también se comprueba que ningún importe desborda (A11).
  PERFORM 1 FROM reportes.resumen_diario('-infinity', 'infinity');
  PERFORM 1 FROM reportes.ventas('-infinity', 'infinity', '-infinity', 'infinity');
  PERFORM 1 FROM reportes.perdidas('-infinity', 'infinity', '-infinity', 'infinity');

  -- Los límites del calendario (A18): en este servidor, un rango que no
  -- cumple se rechaza con SQLSTATE 22023 y no con otro error.
  BEGIN
    PERFORM 1 FROM reportes.para_revisar('-infinity', 'infinity', true);
    RAISE EXCEPTION 'reportes.para_revisar() aceptó un rango sin límites.';
  EXCEPTION
    WHEN invalid_parameter_value THEN NULL;
  END;

  RAISE NOTICE 'reportes % aplicado: % funciones a nombre de reportes_definidor.',
    (SELECT i.version FROM reportes.info() i), pg_catalog.cardinality(encontradas);
END
$comprobacion$;
-- <<< FIN · copia literal de db/reportes.sql, paso 6

-- ---------------------------------------------------------------------
-- 7. Comprobación propia de la migración. Si algo no cuadra, se deshace todo.
-- ---------------------------------------------------------------------
DO $final$
DECLARE
  distintas text;
  mal       text;
  lector_antes constant text := pg_catalog.current_setting('reportes.lector_antes', true);
  lector_ahora text;
BEGIN
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  -- Los diez cuerpos son, byte por byte, los de este archivo. Si el
  -- texto llegó cambiado (otra codificación, un pegado incompleto), se
  -- deshace todo. Cinco de estas huellas son las mismas de la 1.2.0.
  SELECT pg_catalog.string_agg(p.proname, ', ' ORDER BY p.proname)
    INTO distintas
    FROM pg_catalog.pg_proc p
    LEFT JOIN (VALUES
    ('compras', '1b8289458ac993de40e7f899e40b4c33'),
    ('corte_datos', '6bb912e3f0d64aa15d5c6bcd936d9891'),
    ('existencias', 'a0bcaa805b9dfac08fcf6424035ae39b'),
    ('info', 'f5f9870595f39b667c4be94c52a45091'),
    ('normalizar', 'a29dce79e5a8bbcf0bbd8a46516fdb76'),
    ('para_revisar', '766a15d6fd1df62f7dfbfe0a46cbf5cd'),
    ('perdidas', '672fd206c9797288ed23dd88f0587aa5'),
    ('productos', '31b54daa15a0b40e3f586b23f2e5b0e0'),
    ('resumen_diario', 'e9c9e00c614abeedd14cddc5beffc7e7'),
    ('ventas', 'b71f88a4541c95e53fd1f69a415a44f2')
    ) AS e(funcion, huella) ON e.funcion = p.proname
   WHERE p.pronamespace = 'reportes'::regnamespace
     AND pg_catalog.md5(p.prosrc) IS DISTINCT FROM e.huella;
  IF distintas IS NOT NULL THEN
    RAISE EXCEPTION 'El cuerpo de estas funciones no quedó igual al de la versión 1.3.0: %. Se deshace todo.', distintas;
  END IF;

  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc p
       WHERE p.pronamespace = 'reportes'::regnamespace
         AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']) <> 10 THEN
    RAISE EXCEPTION 'No todas las funciones quedaron con search_path = pg_catalog, pg_temp.';
  END IF;

  -- Las dos que se borraron y se volvieron a crear: no queda la firma
  -- anterior y la nueva tiene dueño, ruta y permisos como las demás (el
  -- paso 6 ya lo exige de las diez; aquí se nombra a estas dos).
  IF pg_catalog.to_regprocedure('reportes.ventas(date, date)') IS NOT NULL
     OR pg_catalog.to_regprocedure('reportes.perdidas(date, date)') IS NOT NULL THEN
    RAISE EXCEPTION 'Quedó una ventas() o perdidas() con la firma anterior. Se deshace todo.';
  END IF;
  SELECT pg_catalog.string_agg(p.proname, ', ' ORDER BY p.proname)
    INTO mal
    FROM pg_catalog.pg_proc p
   WHERE p.oid IN ('reportes.ventas(date, date, timestamptz, timestamptz)'::regprocedure,
                   'reportes.perdidas(date, date, timestamptz, timestamptz)'::regprocedure)
     AND NOT (    p.proowner = 'reportes_definidor'::regrole
              AND p.prosecdef
              AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']
              AND p.pronargdefaults = 2
              AND NOT pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE'));
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'Estas funciones no quedaron con el dueño, la ruta, los valores por defecto o los permisos que deben tener: %. Se deshace todo.', mal;
  END IF;

  -- El lector: lo mismo que antes de empezar.
  IF COALESCE(lector_antes, '') = '' THEN
    RAISE EXCEPTION 'No se anotó qué podía ejecutar reportes_lector antes de empezar. Se deshace todo.';
  END IF;
  IF lector_antes <> 'sin rol' THEN
    SELECT pg_catalog.count(*)::text
      INTO lector_ahora
      FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'reportes'::regnamespace
       AND pg_catalog.has_function_privilege('reportes_lector', p.oid, 'EXECUTE');
    IF lector_ahora IS DISTINCT FROM lector_antes THEN
      RAISE EXCEPTION 'reportes_lector podía ejecutar % funciones y ahora %. Se deshace todo.', lector_antes, lector_ahora;
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('reportes.lector_antes', '', true);

  RAISE NOTICE 'Migración a reportes 1.3.0 aplicada. reportes_lector ejecuta % de 10 funciones.',
    COALESCE(lector_ahora, '0 (el rol no existe)');
END
$final$;

COMMIT;


-- =====================================================================
-- COMPROBACIONES (solo lectura). Se pueden ejecutar cuando se quiera.
-- =====================================================================

-- M1. La versión.  Esperado: 1.3.0
SELECT i.version FROM reportes.info() AS i;

-- M2. Las diez funciones.  Esperado en todas: ruta = {search_path=pg_catalog, pg_temp},
--     dueno = reportes_definidor, lector_ejecuta = true, publico_ejecuta = false,
--     y `huella` igual a la lista de la comprobación final de este archivo.
--     `ventas` y `perdidas` salen con cuatro parámetros.
SELECT p.proname                                                    AS funcion,
       pg_catalog.pg_get_function_identity_arguments(p.oid)         AS parametros,
       pg_catalog.md5(p.prosrc)                                     AS huella,
       p.proconfig                                                  AS ruta,
       pg_catalog.pg_get_userbyid(p.proowner)                       AS dueno,
       pg_catalog.has_function_privilege('reportes_lector', p.oid, 'EXECUTE') AS lector_ejecuta,
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')          AS publico_ejecuta
  FROM pg_catalog.pg_proc p
 WHERE p.pronamespace = 'reportes'::regnamespace
 ORDER BY 1;

-- M3. Las dos funciones que cambiaron de parámetros.  Esperado: las dos
--     cuentas de cada una iguales (con dos argumentos y con los cuatro
--     abiertos se lee lo mismo) y sin_firmas_anteriores = true.
SELECT (SELECT pg_catalog.count(*) FROM reportes.ventas('-infinity', 'infinity'))                            AS ventas,
       (SELECT pg_catalog.count(*) FROM reportes.ventas('-infinity', 'infinity', '-infinity', 'infinity'))   AS ventas_con_llegada,
       (SELECT pg_catalog.count(*) FROM reportes.perdidas('-infinity', 'infinity'))                          AS perdidas,
       (SELECT pg_catalog.count(*) FROM reportes.perdidas('-infinity', 'infinity', '-infinity', 'infinity')) AS perdidas_con_llegada,
       pg_catalog.to_regprocedure('reportes.ventas(date, date)') IS NULL
         AND pg_catalog.to_regprocedure('reportes.perdidas(date, date)') IS NULL                            AS sin_firmas_anteriores;

-- M4. Discrepancias que quedaron sin valorar (A14), entre lo abierto y lo
--     del último año.  Esperado: 0. Audit App no deja encadenar derivados;
--     un número mayor que 0 es un producto en un ciclo o a más de 32
--     niveles de su producto base, y hay que mirarlo.
SELECT pg_catalog.count(*) AS discrepancias_sin_valorar
  FROM reportes.para_revisar(CURRENT_DATE - 365, CURRENT_DATE, true) AS r
 WHERE r.referencia LIKE 'discrepancia:%'
   AND r.monto IS NULL;


-- =====================================================================
-- REVERSIÓN (no ejecutar salvo que se quiera volver a la 1.2.0)
--
-- Volver atrás es borrar las ventas() y perdidas() de cuatro parámetros y
-- volver a crear las diez funciones de la 1.2.0, así que va en su propio
-- archivo, con las mismas guardas que este:
--
--   psql "<url del dueño>" -X -v ON_ERROR_STOP=1 -f db/migraciones/1.3.0-reversion.sql
--
-- ANTES de ejecutarlo hay que volver atrás el código: las consultas
-- registros_tardios.sql y confirmadas_despues.sql de esta versión fallan
-- sin las firmas de cuatro parámetros (las usa el PDF diario). Con la
-- 1.2.0 vuelven también sus límites: el tope numeric(14,2), la valoración
-- en Q0.00 pasado el quinto nivel y para_revisar sin validar el rango.
-- =====================================================================
