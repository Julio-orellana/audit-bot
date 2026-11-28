-- CONTRATO.md §3.12 · para_revisar.sql
-- Lo que cae entre desde y hasta MÁS todo lo que sigue abierto, sin
-- importar su día. El PDF diario pasa el mismo día en los dos, y el bot
-- los últimos 7 días.
--   prioridad 1 borrados y cambios · 2 descartados y reducidos ·
--             3 faltantes y sobrantes sin revisar · 4 revisar de nuevo ·
--             5 reloj mal puesto
--   orden     prioridad, monto ↓ (nulos al final), momento ↓, y luego
--             referencia y tipo, para que no cambie entre ejecuciones.
WITH elementos AS (
  SELECT r.tipo,
         r.dia,
         r.momento,
         r.producto,
         r.cantidad,
         r.monto,
         r.quien,
         r.motivo,
         r.detalle,
         r.referencia,
         r.abierto,
         CASE r.tipo
           WHEN 'venta_eliminada'      THEN 1
           WHEN 'registro_eliminado'   THEN 1
           WHEN 'registro_editado'     THEN 1
           WHEN 'faltante_descartado'  THEN 2
           WHEN 'faltante_reducido'    THEN 2
           WHEN 'faltante_sin_revisar' THEN 3
           WHEN 'sobrante_sin_revisar' THEN 3
           WHEN 'revisar_de_nuevo'     THEN 4
           WHEN 'reloj_mal_puesto'     THEN 5
         END AS prioridad
    FROM reportes.para_revisar(:desde::date, :hasta::date, true) AS r
),
ordenados AS (
  SELECT e.tipo, e.dia, e.momento, e.producto, e.cantidad, e.monto, e.quien,
         e.motivo, e.detalle, e.referencia, e.abierto, e.prioridad,
         row_number() OVER (
           ORDER BY e.prioridad NULLS LAST,
                    e.monto DESC NULLS LAST,
                    e.momento DESC,
                    e.referencia,
                    e.tipo
         ) AS orden,
         count(*) OVER () AS total_filas
    FROM elementos AS e
)
SELECT o.tipo,
       o.dia,
       o.momento,
       o.producto,
       o.cantidad,
       o.monto,
       o.quien,
       o.motivo,
       o.detalle,
       o.referencia,
       o.abierto,
       o.prioridad::integer   AS prioridad,
       o.orden::bigint        AS orden,
       o.total_filas::bigint  AS total_filas
  FROM ordenados AS o
 ORDER BY o.orden
