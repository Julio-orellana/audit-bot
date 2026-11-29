-- CONTRATO.md §3.3 · resumen.sql
-- Totales de un rango de fechas (inclusivo). Siempre una fila, con
-- ceros si no hubo movimientos. Solo suma lo que da resumen_diario().
SELECT :desde::date                                    AS desde,
       :hasta::date                                    AS hasta,
       COALESCE(sum(r.vendio), 0)::numeric(14,2)            AS vendio,
       COALESCE(sum(r.productos_vendidos), 0)::bigint       AS productos_vendidos,
       COALESCE(sum(r.costo), 0)::numeric(14,2)             AS costo,
       COALESCE(sum(r.perdida_mermas), 0)::numeric(14,2)    AS perdida_mermas,
       COALESCE(sum(r.perdida_faltantes), 0)::numeric(14,2) AS perdida_faltantes,
       COALESCE(sum(r.perdida), 0)::numeric(14,2)           AS perdida,
       COALESCE(sum(r.ganancia), 0)::numeric(14,2)          AS ganancia,
       COALESCE(sum(r.lineas_venta), 0)::bigint             AS lineas_venta,
       count(r.fecha)::integer                              AS dias_con_datos
  FROM reportes.resumen_diario(:desde::date, :hasta::date) AS r
