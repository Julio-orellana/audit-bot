-- CONTRATO.md §3.8 · ventas_por_categoria.sql
-- Ventas por producto dentro de una o más categorías. La categoría es la
-- del producto TAL COMO SE VENDIÓ: por eso «cervezas» pide Cervezas y
-- Cubetazos. Una fila por producto con ventas en el rango, orden
-- importe ↓, producto ↑ (y producto_id para desempatar). Sin filas = no
-- se vendió nada. Los categoria_* son de cada categoría y los total_*
-- de todas las pedidas, los dos antes del límite.
WITH vendido AS (
  SELECT v.producto_id,
         sum(v.cantidad)::bigint        AS cantidad,
         sum(v.unidades_base)::bigint   AS unidades_base,
         round(sum(v.importe), 2)       AS importe
    FROM reportes.ventas(:desde::date, :hasta::date) AS v
   GROUP BY v.producto_id
),
filas AS (
  SELECT p.categoria_id,
         p.categoria,
         p.producto_id,
         p.producto_base_id,
         p.nombre        AS producto,
         p.producto_base,
         p.es_derivado,
         p.factor,
         x.cantidad,
         x.unidades_base,
         x.importe
    FROM vendido AS x
    JOIN reportes.productos() AS p ON p.producto_id = x.producto_id
   WHERE p.categoria_id = ANY (:categoria_ids::bigint[])
)
SELECT f.categoria_id,
       f.categoria,
       f.producto_id,
       f.producto_base_id,
       f.producto,
       f.producto_base,
       f.es_derivado,
       f.factor,
       f.cantidad,
       f.unidades_base,
       f.importe,
       (sum(f.cantidad) OVER (PARTITION BY f.categoria_id))::bigint             AS categoria_cantidad,
       (sum(f.unidades_base) OVER (PARTITION BY f.categoria_id))::bigint        AS categoria_unidades_base,
       round(sum(f.importe) OVER (PARTITION BY f.categoria_id), 2)              AS categoria_importe,
       (sum(f.cantidad) OVER ())::bigint                                        AS total_cantidad,
       (sum(f.unidades_base) OVER ())::bigint                                   AS total_unidades_base,
       (count(*) OVER ())::bigint                                               AS total_productos,
       round(sum(f.importe) OVER (), 2)                                         AS total_importe
  FROM filas AS f
 ORDER BY f.importe DESC, f.producto, f.producto_id
 LIMIT :limite::integer
