-- CONTRATO.md §3.16 · ventas_por_dia.sql
-- Ventas de cada día de uno o más productos BASE, o de una o más
-- categorías. Una fila por cada día calendario del rango, en orden de
-- fecha. Un día sin ventas sale en cero.
--   producto_base_ids: todas las presentaciones de esos bases, como en
--   ventas_unidades_base.sql. El id de un derivado no coincide con nada.
--   categoria_ids: la categoría del producto TAL COMO SE VENDIÓ, como en
--   ventas_por_categoria.sql.
-- Se pasa una de las dos listas y la otra nula. Los total_* son de todo el
-- rango y van en cada fila: cuadran al centavo con esas dos consultas.
-- Los días se generan con aritmética de fechas (date + entero), así no
-- dependen de la zona horaria de la sesión.
WITH dias AS (
  SELECT (:desde::date + n)::date AS fecha
    FROM generate_series(0, :hasta::date - :desde::date) AS g(n)
),
vendido AS (
  SELECT v.fecha,
         sum(v.cantidad)::bigint        AS cantidad,
         sum(v.unidades_base)::bigint   AS unidades_base,
         round(sum(v.importe), 2)       AS importe
    FROM reportes.ventas(:desde::date, :hasta::date) AS v
    JOIN reportes.productos() AS p ON p.producto_id = v.producto_id
   WHERE v.producto_base_id = ANY (:producto_base_ids::bigint[])
      OR p.categoria_id = ANY (:categoria_ids::bigint[])
   GROUP BY v.fecha
)
SELECT d.fecha,
       COALESCE(x.cantidad, 0)::bigint                              AS cantidad,
       COALESCE(x.unidades_base, 0)::bigint                         AS unidades_base,
       round(COALESCE(x.importe, 0), 2)                             AS importe,
       (COALESCE(sum(x.cantidad) OVER (), 0))::bigint               AS total_cantidad,
       (COALESCE(sum(x.unidades_base) OVER (), 0))::bigint          AS total_unidades_base,
       round(COALESCE(sum(x.importe) OVER (), 0), 2)                AS total_importe
  FROM dias AS d
  LEFT JOIN vendido AS x ON x.fecha = d.fecha
 ORDER BY d.fecha
