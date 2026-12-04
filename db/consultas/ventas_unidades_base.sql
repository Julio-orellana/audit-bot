-- CONTRATO.md §3.7 · ventas_unidades_base.sql
-- Ventas de uno o más productos BASE, en unidades base, con el desglose
-- por presentación. Por cada base pedido que exista: una fila para el
-- propio base y una por cada derivado activo o con ventas en el rango,
-- aunque su cantidad sea 0. El id de un derivado no devuelve nada.
-- Nunca se suman productos base distintos: los base_* son de cada base.
-- ganancia = importe − costo de lo vendido con costo registrado: una línea
-- sin costo (nulo) no entra y se cuenta en lineas_sin_costo. Es nula si
-- ninguna línea vendida lo tiene, y 0.00 sin ventas. Las pérdidas no se
-- restan aquí: la ganancia del negocio es la de resumen.sql.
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
         round(sum(v.importe), 2)       AS importe,
         round(sum(v.costo), 2)         AS costo,
         round(sum(v.importe - v.costo), 2)                    AS ganancia,
         (count(*) FILTER (WHERE v.costo IS NULL))::bigint     AS lineas_sin_costo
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
         round(COALESCE(x.importe, 0), 2)       AS importe,
         round(COALESCE(x.costo, 0), 2)         AS costo,
         x.ganancia,
         COALESCE(x.lineas_sin_costo, 0)        AS lineas_sin_costo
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
       round(sum(s.importe) OVER (PARTITION BY s.producto_base_id), 2)           AS base_importe,
       s.costo,
       CASE WHEN s.lineas_sin_costo = 0 THEN round(COALESCE(s.ganancia, 0), 2)
            ELSE s.ganancia END                                                   AS ganancia,
       s.lineas_sin_costo,
       round(sum(s.costo) OVER (PARTITION BY s.producto_base_id), 2)             AS base_costo,
       CASE WHEN sum(s.lineas_sin_costo) OVER (PARTITION BY s.producto_base_id) = 0
            THEN round(COALESCE(sum(s.ganancia) OVER (PARTITION BY s.producto_base_id), 0), 2)
            ELSE round(sum(s.ganancia) OVER (PARTITION BY s.producto_base_id), 2)
       END                                                                       AS base_ganancia,
       (sum(s.lineas_sin_costo) OVER (PARTITION BY s.producto_base_id))::bigint  AS base_lineas_sin_costo
  FROM presentaciones AS s
 ORDER BY s.producto_base, s.producto_base_id, s.es_derivado, s.producto, s.producto_id
