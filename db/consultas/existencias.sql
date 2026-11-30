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
-- con_inventario es la columna `con_compras` de reportes.existencias()
-- (contrato 1.1.0): el producto base tiene al menos un lote de compra con
-- cantidad mayor que 0. Lo mira la función directamente en los lotes,
-- también para los derivados. Aquí ya no se deduce de las existencias
-- ni se recorre el historial de ventas y pérdidas (auditoría A1, A05).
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
         e.ultimo_conteo_ocurrido_en,
         e.con_compras
    FROM reportes.existencias() AS e
),
bases AS (
  SELECT i.producto_id,
         i.existencias,
         i.ultimo_conteo_fecha,
         i.ultimo_conteo_cantidad,
         i.ultimo_conteo_ocurrido_en
    FROM inventario AS i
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
         i.con_compras       AS con_inventario,
         i.existencias,
         b.existencias       AS existencias_base,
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
          OR (NOT i.es_derivado AND i.activo AND i.con_compras))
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
