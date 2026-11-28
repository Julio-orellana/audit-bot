-- CONTRATO.md §3.7 · ventas_unidades_base.sql
-- Ventas de uno o más productos BASE, en unidades base, con el desglose
-- por presentación. Por cada base pedido que exista: una fila para el
-- propio base y una por cada derivado activo o con ventas en el rango,
-- aunque su cantidad sea 0. El id de un derivado no devuelve nada.
-- Nunca se suman productos base distintos: los base_* son de cada base.
WITH bases AS (
  SELECT p.producto_id
    FROM reportes.productos() AS p
   WHERE NOT p.es_derivado
     AND p.producto_id = ANY (:producto_base_ids::bigint[])
),
vendido AS (
  SELECT v.producto_id,
         sum(v.cantidad)::bigint        AS cantidad,
         sum(v.unidades_base)::bigint   AS unidades_base,
         sum(v.importe)::numeric(14,2)  AS importe
    FROM reportes.ventas(:desde::date, :hasta::date) AS v
   WHERE v.producto_base_id IN (SELECT b.producto_id FROM bases AS b)
   GROUP BY v.producto_id
),
presentaciones AS (
  SELECT p.producto_base_id,
         p.producto_base,
         p.producto_id,
         p.nombre                               AS producto,
         p.es_derivado,
         p.factor,
         COALESCE(x.cantidad, 0)::bigint        AS cantidad,
         COALESCE(x.unidades_base, 0)::bigint   AS unidades_base,
         COALESCE(x.importe, 0)::numeric(14,2)  AS importe
    FROM reportes.productos() AS p
    LEFT JOIN vendido AS x ON x.producto_id = p.producto_id
   WHERE p.producto_base_id IN (SELECT b.producto_id FROM bases AS b)
     AND (NOT p.es_derivado OR p.activo OR x.producto_id IS NOT NULL)
)
SELECT s.producto_base_id,
       s.producto_base,
       s.producto_id,
       s.producto,
       s.es_derivado,
       s.factor,
       s.cantidad,
       s.unidades_base,
       s.importe,
       (sum(s.unidades_base) OVER (PARTITION BY s.producto_base_id))::bigint     AS base_unidades,
       (sum(s.importe) OVER (PARTITION BY s.producto_base_id))::numeric(14,2)    AS base_importe
  FROM presentaciones AS s
 ORDER BY s.producto_base, s.producto_base_id, s.es_derivado, s.producto, s.producto_id
