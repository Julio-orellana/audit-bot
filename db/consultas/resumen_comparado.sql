-- CONTRATO.md §3.4 · resumen_comparado.sql
-- El período pedido contra el anterior que calcula quien llama. Siempre
-- una fila. La diferencia y el porcentaje salen de aquí: ningún cliente
-- los calcula. Porcentaje = round(100 × dif ÷ abs(anterior)), mitad
-- hacia afuera (round() de numeric). Es nulo, «no comparable», si el
-- anterior vale 0 o si el porcentaje no cabe en integer (A10): en los dos
-- casos los importes de los dos períodos y la diferencia salen completos.
WITH actual AS (
  SELECT round(COALESCE(sum(r.vendio), 0), 2)                 AS vendio,
         COALESCE(sum(r.productos_vendidos), 0)::bigint       AS productos_vendidos,
         round(COALESCE(sum(r.costo), 0), 2)                  AS costo,
         round(COALESCE(sum(r.perdida_mermas), 0), 2)         AS perdida_mermas,
         round(COALESCE(sum(r.perdida_faltantes), 0), 2)      AS perdida_faltantes,
         round(COALESCE(sum(r.perdida), 0), 2)                AS perdida,
         round(COALESCE(sum(r.ganancia), 0), 2)               AS ganancia,
         COALESCE(sum(r.lineas_venta), 0)::bigint             AS lineas_venta,
         count(r.fecha)::integer                              AS dias_con_datos
    FROM reportes.resumen_diario(:desde::date, :hasta::date) AS r
),
anterior AS (
  SELECT round(COALESCE(sum(r.vendio), 0), 2)                 AS vendio,
         COALESCE(sum(r.productos_vendidos), 0)::bigint       AS productos_vendidos,
         round(COALESCE(sum(r.costo), 0), 2)                  AS costo,
         round(COALESCE(sum(r.perdida), 0), 2)                AS perdida,
         round(COALESCE(sum(r.ganancia), 0), 2)               AS ganancia,
         count(r.fecha)::integer                              AS dias_con_datos
    FROM reportes.resumen_diario(:desde_ant::date, :hasta_ant::date) AS r
),
-- Cada porcentaje como numeric entero, todavía sin pasar a integer.
porcentajes AS (
  SELECT round(100 * (a.vendio - b.vendio) / NULLIF(abs(b.vendio), 0))     AS vendio,
         round(100 * (a.productos_vendidos - b.productos_vendidos)::numeric
               / NULLIF(abs(b.productos_vendidos), 0))                     AS productos_vendidos,
         round(100 * (a.costo - b.costo) / NULLIF(abs(b.costo), 0))        AS costo,
         round(100 * (a.perdida - b.perdida) / NULLIF(abs(b.perdida), 0))  AS perdida,
         round(100 * (a.ganancia - b.ganancia) / NULLIF(abs(b.ganancia), 0)) AS ganancia
    FROM actual AS a
   CROSS JOIN anterior AS b
)
SELECT :desde::date     AS desde,
       :hasta::date     AS hasta,
       :desde_ant::date AS desde_ant,
       :hasta_ant::date AS hasta_ant,

       a.vendio,
       b.vendio                                   AS vendio_ant,
       round(a.vendio - b.vendio, 2)              AS vendio_dif,
       -- El CASE va primero: solo se convierte lo que cabe en integer.
       CASE WHEN p.vendio BETWEEN -2147483648 AND 2147483647
            THEN p.vendio::integer END            AS vendio_pct,

       a.productos_vendidos,
       b.productos_vendidos                                  AS productos_vendidos_ant,
       (a.productos_vendidos - b.productos_vendidos)::bigint AS productos_vendidos_dif,
       CASE WHEN p.productos_vendidos BETWEEN -2147483648 AND 2147483647
            THEN p.productos_vendidos::integer END           AS productos_vendidos_pct,

       a.costo,
       b.costo                                    AS costo_ant,
       round(a.costo - b.costo, 2)                AS costo_dif,
       CASE WHEN p.costo BETWEEN -2147483648 AND 2147483647
            THEN p.costo::integer END             AS costo_pct,

       a.perdida,
       b.perdida                                  AS perdida_ant,
       round(a.perdida - b.perdida, 2)            AS perdida_dif,
       CASE WHEN p.perdida BETWEEN -2147483648 AND 2147483647
            THEN p.perdida::integer END           AS perdida_pct,

       a.ganancia,
       b.ganancia                                 AS ganancia_ant,
       round(a.ganancia - b.ganancia, 2)          AS ganancia_dif,
       CASE WHEN p.ganancia BETWEEN -2147483648 AND 2147483647
            THEN p.ganancia::integer END          AS ganancia_pct,

       a.perdida_mermas,
       a.perdida_faltantes,
       a.lineas_venta,
       a.dias_con_datos,
       b.dias_con_datos AS dias_con_datos_ant
  FROM actual AS a
 CROSS JOIN anterior AS b
 CROSS JOIN porcentajes AS p
