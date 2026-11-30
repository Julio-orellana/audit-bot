-- =====================================================================
-- audit-bot · db/migraciones/1.1.0-reversion.sql
--
-- Devuelve el esquema `reportes` de la versión 1.1.0 a la 1.0.0: las
-- nueve funciones tal como estaban en producción el 25/11/2026
-- (db/reportes.sql del commit 1450781). Deshace db/migraciones/1.1.0.sql.
--
-- NO EJECUTAR salvo que la 1.1.0 dé un problema que no se pueda corregir
-- hacia adelante. Devuelve también lo que la auditoría A1 corrigió: la
-- ruta `pg_catalog, public` (A01), `con_inventario` deducido de las
-- existencias (A05), la cantidad de los conteos editados (A06), etc.
--
-- ANTES: volver al código anterior del PDF y del bot. Las consultas de la
-- 1.1.0 leen `existencias().con_compras`, que aquí deja de existir.
--
-- QUÉ TOCA: lo mismo que la migración y nada más. Reemplaza las nueve
-- funciones (borra y vuelve a crear `existencias()`, y le devuelve
-- EXECUTE a quien lo tenía). No toca roles, membresías, permisos sobre
-- tablas ni nada de `public`. No escribe datos. Todo en una transacción.
--
-- QUIÉN Y CÓMO: el dueño de las tablas de Audit App, el mismo rol que
-- aplicó la migración.
--   psql "<url del dueño>" -X -v ON_ERROR_STOP=1 -f db/migraciones/1.1.0-reversion.sql
-- Se puede repetir: sobre la 1.0.0 deja todo igual.
-- =====================================================================

SET client_encoding = 'UTF8';

BEGIN;

-- Todo o nada. SAVEPOINT solo funciona dentro de una transacción: si una
-- herramienta parte este archivo y manda cada sentencia por separado,
-- falla aquí, antes de cambiar nada.
SAVEPOINT reportes_en_una_sola_transaccion;

-- ---------------------------------------------------------------------
-- 0. De dónde se parte, y la existencias() de la 1.1.0.
-- ---------------------------------------------------------------------
DO $partida$
DECLARE
  esperadas constant text[] := ARRAY[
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
  encontradas text[];
  version   text;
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

  SELECT pg_catalog.array_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
                              ORDER BY p.proname)
    INTO encontradas
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'reportes'::regnamespace;
  IF encontradas IS DISTINCT FROM esperadas THEN
    RAISE EXCEPTION 'El esquema reportes no tiene exactamente las nueve funciones del contrato. Hay: %. No se toca nada.', encontradas;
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

  SELECT i.version INTO version FROM reportes.info() i;
  IF version NOT IN ('1.0.0', '1.1.0') THEN
    RAISE EXCEPTION 'Esta reversión parte de reportes 1.1.0 (o repite la 1.0.0). La base tiene la versión %. No se toca nada.', version;
  END IF;

  -- La marca de esta transacción (solo dura hasta el COMMIT): los pasos
  -- que borran o devuelven permisos comprueban que siguen en ella.
  PERFORM pg_catalog.set_config('reportes.transaccion', pg_catalog.txid_current()::text, true);

  -- Cuántas funciones podía ejecutar el lector antes de empezar: al
  -- terminar deben ser las mismas (la comprobación final lo exige).
  PERFORM pg_catalog.set_config(
    'reportes.lector_antes',
    CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'reportes_lector')
         THEN (SELECT pg_catalog.count(*)::text
                 FROM pg_catalog.pg_proc p
                WHERE p.pronamespace = 'reportes'::regnamespace
                  AND pg_catalog.has_function_privilege('reportes_lector', p.oid, 'EXECUTE'))
         ELSE 'sin rol' END,
    true);
END
$partida$;

-- La existencias() de la 1.1.0 tiene una columna más: no se puede
-- reemplazar, hay que borrarla. Se anota quién tenía EXECUTE para
-- devolvérselo más abajo. Va en su propio bloque, que antes de borrar
-- comprueba que sigue en la transacción del paso 0: sin ella no habría
-- garantía de volver a crearla ni de devolver el permiso.
DO $existencias_nueva$
DECLARE
  conservar text := '';
BEGIN
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.oid = 'reportes.existencias()'::regprocedure
                AND 'con_compras' = ANY (p.proargnames)) THEN
    SELECT COALESCE(pg_catalog.string_agg(pg_catalog.quote_ident(r.rolname), ', ' ORDER BY r.rolname), '')
      INTO conservar
      FROM pg_catalog.pg_proc p
     CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a
      JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
     WHERE p.oid = 'reportes.existencias()'::regprocedure
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> p.proowner;
    DROP FUNCTION reportes.existencias();
  END IF;
  PERFORM pg_catalog.set_config('reportes.conservar_execute_existencias', conservar, true);
END
$existencias_nueva$;

-- >>> INICIO · copia literal de db/reportes.sql 1.0.0 (commit 1450781), pasos 4 y 5
-- ---------------------------------------------------------------------
-- 4. Las funciones (contrato 1.0.0)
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
SET search_path = pg_catalog, public
ROWS 1
AS $cuerpo$
  SELECT '1.0.0'::text,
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
SET search_path = pg_catalog, public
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
SET search_path = pg_catalog, public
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
CREATE OR REPLACE FUNCTION reportes.ventas(desde date, hasta date)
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
SET search_path = pg_catalog, public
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
         COALESCE(m.cantidad * m.precio_venta_unitario, 0)::numeric(14,2),
         m.costo_unitario_snapshot,
         (m.cantidad * m.costo_unitario_snapshot)::numeric(14,2),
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
$cuerpo$;

-- 4.5 perdidas: mermas y faltantes confirmados, al costo.
--     El faltante confirmado se toma SOLO del ajuste (cantidad > 0),
--     nunca también de la discrepancia: así no se cuenta dos veces.
--     Un sobrante (ajuste con cantidad < 0) no entra, igual que en
--     services._perdida_por_ajuste_faltante().
CREATE OR REPLACE FUNCTION reportes.perdidas(desde date, hasta date)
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
SET search_path = pg_catalog, public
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
         (m.cantidad * m.costo_unitario_snapshot)::numeric(14,2),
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
SET search_path = pg_catalog, public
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
         COALESCE(v.vendio, 0)::numeric(14,2),
         COALESCE(v.productos_vendidos, 0)::bigint,
         COALESCE(v.costo, 0)::numeric(14,2),
         COALESCE(p.mermas, 0)::numeric(14,2),
         COALESCE(p.faltantes, 0)::numeric(14,2),
         (COALESCE(p.mermas, 0) + COALESCE(p.faltantes, 0))::numeric(14,2),
         (COALESCE(v.vendio, 0) - COALESCE(v.costo, 0)
            - COALESCE(p.mermas, 0) - COALESCE(p.faltantes, 0))::numeric(14,2),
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
--     Por eso se usa floor() sobre numeric y no la división entera de
--     Postgres, que con negativos redondea hacia cero.
--     Un factor 0 daría división por cero en Audit App; aquí da nulo.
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
  ultimo_conteo_ocurrido_en timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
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
    SELECT d.id,
           floor(a.valor / NULLIF(d.factor_equivalencia, 0))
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
         u.ocurrido_en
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
SET search_path = pg_catalog, public
AS $cuerpo$
  WITH RECURSIVE
  -- Lo único que se copia de los datos guardados en una corrección.
  claves AS (
    SELECT k.clave
      FROM unnest(ARRAY[
             'tipo', 'fecha', 'cantidad', 'precio_venta_unitario',
             'costo_unitario_snapshot', 'producto_nombre', 'registrado_por_username'
           ]) AS k(clave)
  ),
  usuarios AS (
    SELECT u.id,
           COALESCE(NULLIF(btrim(u.first_name || ' ' || u.last_name), ''), u.username)::text AS nombre
      FROM public.auth_user u
  ),
  -- Cada producto con su producto base final y el factor acumulado.
  -- `nivel` pone un tope de profundidad: un ciclo en los datos (A → B → A)
  -- nunca hace que la recursión siga sin fin. Audit App no deja encadenar
  -- derivados, así que en datos válidos el nivel máximo es 1.
  cadena AS (
    SELECT p.id AS producto_id, p.id AS raiz_id, 1::numeric AS factor, 0 AS nivel
      FROM public.inventario_producto p
     WHERE p.producto_base_id IS NULL
    UNION ALL
    SELECT d.id, c.raiz_id, c.factor * d.factor_equivalencia, c.nivel + 1
      FROM cadena c
      JOIN public.inventario_producto d ON d.producto_base_id = c.producto_id
     WHERE c.nivel < 5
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
           j.antes ->> 'producto_nombre' AS producto,
           jsonb_build_object('registro', x.registro, 'antes', w.antes)
             || CASE WHEN ch.accion = 'edicion'
                     THEN jsonb_build_object('despues', w.despues, 'cambios', w.cambios)
                     ELSE '{}'::jsonb
                END AS detalle
      FROM public.inventario_correccionhistorial ch
     CROSS JOIN LATERAL (
       SELECT CASE WHEN jsonb_typeof(ch.datos_anteriores) = 'object'
                   THEN ch.datos_anteriores ELSE '{}'::jsonb END AS antes,
              CASE WHEN jsonb_typeof(ch.datos_nuevos) = 'object'
                   THEN ch.datos_nuevos ELSE '{}'::jsonb END AS despues
     ) j
     CROSS JOIN LATERAL (
       SELECT CASE ch.tipo_registro
                WHEN 'MovimientoSalida' THEN
                  CASE WHEN j.antes ->> 'tipo' IN ('venta', 'merma', 'ajuste')
                       THEN j.antes ->> 'tipo' ELSE 'salida' END
                WHEN 'LoteCompra'   THEN 'compra'
                WHEN 'ConteoFisico' THEN 'conteo'
                ELSE 'otro'
              END AS registro,
              -- Solo se convierte lo que de verdad es un número: un dato
              -- raro en una corrección no debe tumbar el reporte.
              CASE WHEN j.antes ->> 'cantidad' ~ '^-?[0-9]{1,9}$'
                   THEN (j.antes ->> 'cantidad')::integer END AS cantidad,
              CASE WHEN j.antes ->> 'precio_venta_unitario' ~ '^-?[0-9]{1,8}([.][0-9]{1,4})?$'
                   THEN (j.antes ->> 'precio_venta_unitario')::numeric END AS precio,
              CASE WHEN j.antes ->> 'costo_unitario_snapshot' ~ '^-?[0-9]{1,8}([.][0-9]{1,4})?$'
                   THEN (j.antes ->> 'costo_unitario_snapshot')::numeric END AS costo
     ) x
     CROSS JOIN LATERAL (
       SELECT COALESCE((SELECT jsonb_object_agg(e.key, e.value)
                          FROM jsonb_each(j.antes) e
                         WHERE e.key IN (SELECT k.clave FROM claves k)), '{}'::jsonb) AS antes,
              COALESCE((SELECT jsonb_object_agg(e.key, e.value)
                          FROM jsonb_each(j.despues) e
                         WHERE e.key IN (SELECT k.clave FROM claves k)), '{}'::jsonb) AS despues,
              COALESCE((SELECT jsonb_agg(k.clave ORDER BY k.clave)
                          FROM claves k
                         WHERE (j.antes -> k.clave) IS DISTINCT FROM (j.despues -> k.clave)),
                       '[]'::jsonb) AS cambios
     ) w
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
           (CASE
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
            END * COALESCE(cad.factor, 1))::numeric(14,2) AS costo_unitario
      FROM public.inventario_discrepanciainventario d
      JOIN public.inventario_conteofisico cf ON cf.id = d.conteo_id
      JOIN public.inventario_producto p ON p.id = d.producto_id
      LEFT JOIN cadena cad ON cad.producto_id = d.producto_id
      LEFT JOIN LATERAL (
        SELECT sum(l.cantidad)::numeric                 AS unidades,
               sum(l.cantidad * l.costo_unitario) * 100 AS centavos
          FROM public.inventario_lotecompra l
         WHERE l.producto_id = COALESCE(cad.raiz_id, d.producto_id)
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
         t.monto::numeric(14,2),
         t.quien::text,
         t.motivo::text,
         t.detalle,
         t.referencia::text,
         t.abierto
    FROM todo t
   WHERE (t.dia >= para_revisar.desde AND t.dia <= para_revisar.hasta)
      OR (COALESCE(para_revisar.incluir_abiertos, true) AND t.abierto)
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
SET search_path = pg_catalog, public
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

-- ---------------------------------------------------------------------
-- 5. Dueño y permisos de cada función
--    * Nadie las ejecuta por defecto: se le quita EXECUTE a PUBLIC.
--      El lector recibe EXECUTE en db/rol-solo-lectura.sql.
--    * El dueño pasa a ser `reportes_definidor`. Para eso necesita
--      CREATE en el esquema solo mientras dura el cambio.
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION reportes.info()                               FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.normalizar(text)                     FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.productos()                          FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.ventas(date, date)                   FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.perdidas(date, date)                 FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.resumen_diario(date, date)           FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.existencias()                        FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.para_revisar(date, date, boolean)    FROM PUBLIC;
REVOKE ALL ON FUNCTION reportes.corte_datos()                        FROM PUBLIC;

GRANT CREATE ON SCHEMA reportes TO reportes_definidor;

ALTER FUNCTION reportes.info()                            OWNER TO reportes_definidor;
ALTER FUNCTION reportes.normalizar(text)                  OWNER TO reportes_definidor;
ALTER FUNCTION reportes.productos()                       OWNER TO reportes_definidor;
ALTER FUNCTION reportes.ventas(date, date)                OWNER TO reportes_definidor;
ALTER FUNCTION reportes.perdidas(date, date)              OWNER TO reportes_definidor;
ALTER FUNCTION reportes.resumen_diario(date, date)        OWNER TO reportes_definidor;
ALTER FUNCTION reportes.existencias()                     OWNER TO reportes_definidor;
ALTER FUNCTION reportes.para_revisar(date, date, boolean) OWNER TO reportes_definidor;
ALTER FUNCTION reportes.corte_datos()                     OWNER TO reportes_definidor;

REVOKE CREATE ON SCHEMA reportes FROM reportes_definidor;

COMMENT ON FUNCTION reportes.info()                            IS 'Versión del contrato (semver), zona horaria y hora de corte de jornada. Una fila.';
COMMENT ON FUNCTION reportes.normalizar(text)                  IS 'Minúsculas sin tildes y con espacios simples, para buscar por nombre.';
COMMENT ON FUNCTION reportes.productos()                       IS 'Catálogo de Audit App con producto base, factor y precio actual.';
COMMENT ON FUNCTION reportes.ventas(date, date)                IS 'Una fila por venta vigente entre dos fechas (inclusive), con importe, costo y unidades base.';
COMMENT ON FUNCTION reportes.perdidas(date, date)              IS 'Mermas y faltantes confirmados entre dos fechas (inclusive), al costo.';
COMMENT ON FUNCTION reportes.resumen_diario(date, date)        IS 'Por día: vendió, costo, pérdida y ganancia = vendió − costo − pérdida.';
COMMENT ON FUNCTION reportes.existencias()                     IS 'Existencias por producto con la regla de Producto.stock_teorico() y último conteo físico.';
COMMENT ON FUNCTION reportes.para_revisar(date, date, boolean) IS 'Correcciones, faltantes sin revisar, descartados o reducidos y registros con el reloj mal puesto.';
COMMENT ON FUNCTION reportes.corte_datos()                     IS 'Hasta qué hora hay datos en el servidor.';

-- <<< FIN · copia literal de db/reportes.sql 1.0.0, pasos 4 y 5

-- Se devuelve EXECUTE sobre existencias() a quien lo tenía.
DO $devolver_execute$
DECLARE
  conservar text := pg_catalog.current_setting('reportes.conservar_execute_existencias', true);
BEGIN
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  IF COALESCE(conservar, '') <> '' THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION reportes.existencias() TO ' || conservar;
  END IF;
  PERFORM pg_catalog.set_config('reportes.conservar_execute_existencias', '', true);
END
$devolver_execute$;

-- >>> INICIO · copia literal de db/reportes.sql 1.0.0 (commit 1450781), paso 6
-- ---------------------------------------------------------------------
-- 6. Comprobación final. Si algo no quedó como debe, se deshace todo.
-- ---------------------------------------------------------------------
DO $comprobacion$
DECLARE
  esperadas constant text[] := ARRAY[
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
  encontradas text[];
  mal text;
BEGIN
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
              AND p.proconfig = ARRAY['search_path=pg_catalog, public']
              AND p.proowner = 'reportes_definidor'::regrole
              AND NOT pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE'));
  IF mal IS NOT NULL THEN
    RAISE EXCEPTION 'Estas funciones no quedaron como exige el contrato (SECURITY DEFINER, STABLE, search_path fijo, cuerpo en texto, dueño reportes_definidor, sin EXECUTE para PUBLIC): %', mal;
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

  RAISE NOTICE 'reportes % aplicado: % funciones a nombre de reportes_definidor.',
    (SELECT i.version FROM reportes.info() i), pg_catalog.cardinality(encontradas);
END
$comprobacion$;
-- <<< FIN · copia literal de db/reportes.sql 1.0.0, paso 6

-- ---------------------------------------------------------------------
-- 7. Comprobación propia de la reversión. Si algo no cuadra, se deshace todo.
-- ---------------------------------------------------------------------
DO $final$
DECLARE
  distintas text;
  lector_antes constant text := pg_catalog.current_setting('reportes.lector_antes', true);
  lector_ahora text;
BEGIN
  IF pg_catalog.current_setting('reportes.transaccion', true) IS DISTINCT FROM pg_catalog.txid_current()::text THEN
    RAISE EXCEPTION 'Este archivo se ejecuta entero y dentro de una sola transacción (de BEGIN a COMMIT). Aquí llegó partido en sentencias sueltas. No se sigue: vuelve a ejecutarlo completo.';
  END IF;

  -- Los nueve cuerpos son, byte por byte, los de este archivo. Si el
  -- texto llegó cambiado (otra codificación, un pegado incompleto), se
  -- deshace todo.
  SELECT pg_catalog.string_agg(p.proname, ', ' ORDER BY p.proname)
    INTO distintas
    FROM pg_catalog.pg_proc p
    LEFT JOIN (VALUES
    ('corte_datos', 'd5864f90ebb32f2f38931778638f1816'),
    ('existencias', '844779e0bbfa0e2dac2464a04bb44ded'),
    ('info', '34b99c14713bccd61770dc4817993455'),
    ('normalizar', 'a29dce79e5a8bbcf0bbd8a46516fdb76'),
    ('para_revisar', '61e54df61256886ee8a80b6b9a1994f1'),
    ('perdidas', '893004cc8f74f207fe7311b6d1367c34'),
    ('productos', '31b54daa15a0b40e3f586b23f2e5b0e0'),
    ('resumen_diario', '402c0a388841df44621727f95a1b9b22'),
    ('ventas', 'f2872a0608890b853c811f1904ab3b51')
    ) AS e(funcion, huella) ON e.funcion = p.proname
   WHERE p.pronamespace = 'reportes'::regnamespace
     AND pg_catalog.md5(p.prosrc) IS DISTINCT FROM e.huella;
  IF distintas IS NOT NULL THEN
    RAISE EXCEPTION 'El cuerpo de estas funciones no quedó igual al de la versión 1.0.0: %. Se deshace todo.', distintas;
  END IF;

  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc p
       WHERE p.pronamespace = 'reportes'::regnamespace
         AND p.proconfig = ARRAY['search_path=pg_catalog, public']) <> 9 THEN
    RAISE EXCEPTION 'No todas las funciones quedaron con search_path = pg_catalog, public.';
  END IF;

  -- El lector ejecuta las mismas funciones que antes de empezar.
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

  RAISE NOTICE 'Reversión a reportes 1.0.0 aplicada. reportes_lector ejecuta % de 9 funciones.',
    COALESCE(lector_ahora, '0 (el rol no existe o no tenía permisos)');
END
$final$;

COMMIT;


-- =====================================================================
-- COMPROBACIONES (solo lectura). Se pueden ejecutar cuando se quiera.
-- =====================================================================

-- M1. La versión.  Esperado: 1.0.0
SELECT i.version FROM reportes.info() AS i;

-- M2. Las nueve funciones.  Esperado en todas: ruta = {search_path=pg_catalog, public},
--     dueno = reportes_definidor, lector_ejecuta = true, publico_ejecuta = false,
--     y `huella` igual a la lista de la comprobación final de este archivo.
SELECT p.proname                                                    AS funcion,
       pg_catalog.md5(p.prosrc)                                     AS huella,
       p.proconfig                                                  AS ruta,
       pg_catalog.pg_get_userbyid(p.proowner)                       AS dueno,
       pg_catalog.has_function_privilege('reportes_lector', p.oid, 'EXECUTE') AS lector_ejecuta,
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')          AS publico_ejecuta
  FROM pg_catalog.pg_proc p
 WHERE p.pronamespace = 'reportes'::regnamespace
 ORDER BY 1;
