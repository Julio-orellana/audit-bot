-- CONTRATO.md §3.11 · existencias.sql
-- Cuánto hay según el sistema (regla de stock_teorico, en existencias())
-- y el último conteo físico de su producto base.
--   Filtro: sin producto_ids ni categoria_ids (los dos nulos), todos los
--   productos. Con alguno, los que estén en cualquiera de las dos listas.
--   Una lista vacía no es «sin lista»: no coincide con nada.
--   orden nulo   = base y derivados, orden categoria, producto.
--   orden 'menos' o 'mas' = solo productos base, activos y con inventario,
--   por existencias ↑ o ↓ (desempate producto, producto_id).
--
-- con_inventario. El contrato lo define como «su producto base tiene al
-- menos una compra registrada», pero ninguna función de reportes expone
-- las compras (duda abierta en el PR de 001-T9). Mientras tanto se
-- reconstruye con la misma regla de existencias(), que es
--   existencias = compras − salidas (ventas, pérdidas y sobrantes)
-- así que existencias + ventas + pérdidas de toda la historia, en
-- unidades base, es compras + sobrantes confirmados. Es mayor que 0
-- exactamente cuando hubo compras, salvo un producto SIN compras que
-- tenga un sobrante confirmado (un conteo que encontró de más): ese caso
-- sale como con_inventario = verdadero.
WITH catalogo AS (
  SELECT p.producto_id,
         p.categoria_id,
         p.producto_base,
         p.factor
    FROM reportes.productos() AS p
),
inventario AS (
  SELECT e.producto_id,
         e.producto,
         e.categoria,
         e.activo,
         e.es_derivado,
         e.producto_base_id,
         e.existencias,
         e.alcanza_para,
         e.ultimo_conteo_fecha,
         e.ultimo_conteo_cantidad,
         e.ultimo_conteo_ocurrido_en
    FROM reportes.existencias() AS e
),
vendido AS (
  SELECT v.producto_base_id,
         sum(v.unidades_base)::bigint AS unidades
    FROM reportes.ventas('-infinity'::date, 'infinity'::date) AS v
   GROUP BY v.producto_base_id
),
perdido AS (
  SELECT p.producto_base_id,
         sum(p.cantidad::bigint * c.factor)::bigint AS unidades
    FROM reportes.perdidas('-infinity'::date, 'infinity'::date) AS p
    JOIN catalogo AS c ON c.producto_id = p.producto_id
   GROUP BY p.producto_base_id
),
bases AS (
  SELECT i.producto_id,
         i.existencias,
         i.ultimo_conteo_fecha,
         i.ultimo_conteo_cantidad,
         i.ultimo_conteo_ocurrido_en,
         (i.existencias + COALESCE(v.unidades, 0) + COALESCE(p.unidades, 0)) > 0 AS con_inventario
    FROM inventario AS i
    LEFT JOIN vendido AS v ON v.producto_base_id = i.producto_id
    LEFT JOIN perdido AS p ON p.producto_base_id = i.producto_id
   WHERE NOT i.es_derivado
),
filas AS (
  SELECT i.producto_id,
         i.producto_base_id,
         i.producto,
         i.categoria,
         c.producto_base,
         i.activo,
         i.es_derivado,
         c.factor,
         COALESCE(b.con_inventario, false) AS con_inventario,
         i.existencias,
         b.existencias                     AS existencias_base,
         i.alcanza_para,
         b.ultimo_conteo_fecha,
         b.ultimo_conteo_cantidad,
         b.ultimo_conteo_ocurrido_en
    FROM inventario AS i
    JOIN catalogo AS c ON c.producto_id = i.producto_id
    LEFT JOIN bases AS b ON b.producto_id = i.producto_base_id
   WHERE (    (:producto_ids::bigint[] IS NULL AND :categoria_ids::bigint[] IS NULL)
           OR i.producto_id = ANY (:producto_ids::bigint[])
           OR c.categoria_id = ANY (:categoria_ids::bigint[]))
     AND (   :orden::text IS NULL
          OR (NOT i.es_derivado AND i.activo AND COALESCE(b.con_inventario, false)))
)
SELECT f.producto_id,
       f.producto_base_id,
       f.producto,
       f.categoria,
       f.producto_base,
       f.activo,
       f.es_derivado,
       f.factor,
       f.con_inventario,
       f.existencias,
       f.existencias_base,
       f.alcanza_para,
       f.ultimo_conteo_fecha,
       f.ultimo_conteo_cantidad,
       f.ultimo_conteo_ocurrido_en,
       (COALESCE(sum(f.existencias) FILTER (WHERE NOT f.es_derivado) OVER (), 0))::bigint AS total_existencias,
       (count(*) OVER ())::bigint                                                         AS total_filas
  FROM filas AS f
 ORDER BY CASE :orden::text WHEN 'menos' THEN f.existencias WHEN 'mas' THEN -f.existencias END,
          CASE WHEN :orden::text IS NULL THEN f.categoria END,
          f.producto,
          f.producto_id
 LIMIT :limite::integer
