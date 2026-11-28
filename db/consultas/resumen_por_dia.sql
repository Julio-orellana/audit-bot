-- CONTRATO.md §3.5 · resumen_por_dia.sql
-- Una fila por cada día calendario del rango, en orden de fecha. Un día
-- sin ventas ni pérdidas sale con con_datos = falso y todo en cero.
-- Los días se generan con aritmética de fechas (date + entero), así no
-- dependen de la zona horaria de la sesión.
WITH dias AS (
  SELECT (:desde::date + n)::date AS fecha
    FROM generate_series(0, :hasta::date - :desde::date) AS g(n)
)
SELECT d.fecha,
       (r.fecha IS NOT NULL)                         AS con_datos,
       COALESCE(r.vendio, 0)::numeric(14,2)            AS vendio,
       COALESCE(r.costo, 0)::numeric(14,2)             AS costo,
       COALESCE(r.perdida_mermas, 0)::numeric(14,2)    AS perdida_mermas,
       COALESCE(r.perdida_faltantes, 0)::numeric(14,2) AS perdida_faltantes,
       COALESCE(r.perdida, 0)::numeric(14,2)           AS perdida,
       COALESCE(r.ganancia, 0)::numeric(14,2)          AS ganancia,
       COALESCE(r.productos_vendidos, 0)::bigint       AS productos_vendidos,
       COALESCE(r.lineas_venta, 0)::bigint             AS lineas_venta
  FROM dias AS d
  LEFT JOIN reportes.resumen_diario(:desde::date, :hasta::date) AS r
         ON r.fecha = d.fecha
 ORDER BY d.fecha
