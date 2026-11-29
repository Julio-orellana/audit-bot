-- CONTRATO.md §3.6 · ventas_por_producto.sql
-- Lo más vendido (orden 'mas') o lo menos vendido (orden 'menos'), por
-- producto tal como se vendió: un cubetazo es un cubetazo.
--   mas   = productos con al menos una venta en el rango
--           orden importe ↓, cantidad ↓, producto ↑
--   menos = productos activos, también los que no vendieron nada
--           orden importe ↑, cantidad ↑, producto ↑
-- El último desempate es producto_id, para que el orden no cambie entre
-- una ejecución y otra. Los total_* se calculan antes del límite, y un
-- límite nulo no recorta (LIMIT NULL de Postgres).
WITH vendido AS (
  SELECT v.producto_id,
         sum(v.cantidad)::bigint        AS cantidad,
         sum(v.unidades_base)::bigint   AS unidades_base,
         sum(v.importe)::numeric(14,2)  AS importe,
         sum(v.costo)::numeric(14,2)    AS costo
    FROM reportes.ventas(:desde::date, :hasta::date) AS v
   GROUP BY v.producto_id
),
candidatos AS (
  SELECT p.producto_id,
         p.nombre                               AS producto,
         p.categoria,
         p.activo,
         p.es_derivado,
         p.producto_base_id,
         p.producto_base,
         p.factor,
         COALESCE(x.cantidad, 0)::bigint        AS cantidad,
         COALESCE(x.unidades_base, 0)::bigint   AS unidades_base,
         COALESCE(x.importe, 0)::numeric(14,2)  AS importe,
         COALESCE(x.costo, 0)::numeric(14,2)    AS costo
    FROM reportes.productos() AS p
    LEFT JOIN vendido AS x ON x.producto_id = p.producto_id
   WHERE CASE :orden::text
           WHEN 'mas'   THEN x.producto_id IS NOT NULL
           WHEN 'menos' THEN p.activo
         END
),
ordenados AS (
  SELECT c.producto_id, c.producto, c.categoria, c.activo, c.es_derivado,
         c.producto_base_id, c.producto_base, c.factor,
         c.cantidad, c.unidades_base, c.importe, c.costo,
         row_number() OVER (
           ORDER BY CASE WHEN :orden::text = 'mas' THEN -c.importe  ELSE c.importe  END,
                    CASE WHEN :orden::text = 'mas' THEN -c.cantidad ELSE c.cantidad END,
                    c.producto,
                    c.producto_id
         )                                          AS puesto,
         count(*) OVER ()                           AS total_productos,
         sum(c.cantidad) OVER ()                    AS total_cantidad,
         sum(c.importe) OVER ()                     AS total_importe
    FROM candidatos AS c
)
SELECT o.puesto::bigint                AS puesto,
       o.producto_id,
       o.producto,
       o.categoria,
       o.activo,
       o.es_derivado,
       o.producto_base_id,
       o.producto_base,
       o.factor,
       o.cantidad,
       o.unidades_base,
       o.importe,
       o.costo,
       o.total_productos::bigint       AS total_productos,
       o.total_cantidad::bigint        AS total_cantidad,
       o.total_importe::numeric(14,2)  AS total_importe
  FROM ordenados AS o
 ORDER BY o.puesto
 LIMIT :limite::integer
