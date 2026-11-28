-- CONTRATO.md §3.4 · resumen_comparado.sql
-- El período pedido contra el anterior que calcula quien llama. Siempre
-- una fila. La diferencia y el porcentaje salen de aquí: ningún cliente
-- los calcula. Porcentaje = round(100 × dif ÷ abs(anterior)), mitad
-- hacia afuera (round() de numeric), y nulo si el anterior vale 0.
WITH actual AS (
  SELECT COALESCE(sum(r.vendio), 0)::numeric(14,2)            AS vendio,
         COALESCE(sum(r.productos_vendidos), 0)::bigint       AS productos_vendidos,
         COALESCE(sum(r.costo), 0)::numeric(14,2)             AS costo,
         COALESCE(sum(r.perdida_mermas), 0)::numeric(14,2)    AS perdida_mermas,
         COALESCE(sum(r.perdida_faltantes), 0)::numeric(14,2) AS perdida_faltantes,
         COALESCE(sum(r.perdida), 0)::numeric(14,2)           AS perdida,
         COALESCE(sum(r.ganancia), 0)::numeric(14,2)          AS ganancia,
         COALESCE(sum(r.lineas_venta), 0)::bigint             AS lineas_venta,
         count(r.fecha)::integer                              AS dias_con_datos
    FROM reportes.resumen_diario(:desde::date, :hasta::date) AS r
),
anterior AS (
  SELECT COALESCE(sum(r.vendio), 0)::numeric(14,2)            AS vendio,
         COALESCE(sum(r.productos_vendidos), 0)::bigint       AS productos_vendidos,
         COALESCE(sum(r.costo), 0)::numeric(14,2)             AS costo,
         COALESCE(sum(r.perdida), 0)::numeric(14,2)           AS perdida,
         COALESCE(sum(r.ganancia), 0)::numeric(14,2)          AS ganancia,
         count(r.fecha)::integer                              AS dias_con_datos
    FROM reportes.resumen_diario(:desde_ant::date, :hasta_ant::date) AS r
)
SELECT :desde::date     AS desde,
       :hasta::date     AS hasta,
       :desde_ant::date AS desde_ant,
       :hasta_ant::date AS hasta_ant,

       a.vendio,
       b.vendio                                   AS vendio_ant,
       (a.vendio - b.vendio)::numeric(14,2)       AS vendio_dif,
       round(100 * (a.vendio - b.vendio) / NULLIF(abs(b.vendio), 0))::integer AS vendio_pct,

       a.productos_vendidos,
       b.productos_vendidos                                  AS productos_vendidos_ant,
       (a.productos_vendidos - b.productos_vendidos)::bigint AS productos_vendidos_dif,
       round(100 * (a.productos_vendidos - b.productos_vendidos)::numeric
             / NULLIF(abs(b.productos_vendidos), 0))::integer AS productos_vendidos_pct,

       a.costo,
       b.costo                                    AS costo_ant,
       (a.costo - b.costo)::numeric(14,2)         AS costo_dif,
       round(100 * (a.costo - b.costo) / NULLIF(abs(b.costo), 0))::integer AS costo_pct,

       a.perdida,
       b.perdida                                  AS perdida_ant,
       (a.perdida - b.perdida)::numeric(14,2)     AS perdida_dif,
       round(100 * (a.perdida - b.perdida) / NULLIF(abs(b.perdida), 0))::integer AS perdida_pct,

       a.ganancia,
       b.ganancia                                 AS ganancia_ant,
       (a.ganancia - b.ganancia)::numeric(14,2)   AS ganancia_dif,
       round(100 * (a.ganancia - b.ganancia) / NULLIF(abs(b.ganancia), 0))::integer AS ganancia_pct,

       a.perdida_mermas,
       a.perdida_faltantes,
       a.lineas_venta,
       a.dias_con_datos,
       b.dias_con_datos AS dias_con_datos_ant
  FROM actual AS a
 CROSS JOIN anterior AS b
