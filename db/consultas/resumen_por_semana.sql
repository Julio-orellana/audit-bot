-- CONTRATO.md §3.18 · resumen_por_semana.sql
-- Lo que vendió el negocio en cada semana (lunes a domingo) del rango, en
-- orden. La primera y la última se recortan al rango: `desde` y `hasta` son
-- los días que de verdad se suman. Una semana sin ventas sale en cero.
-- Límites del calendario: los mismos de resumen_por_dia.sql (§1.5), con el
-- mismo texto fijo y antes de leer resumen_diario(). `rango` se calcula
-- primero (MATERIALIZED), y de él parten la serie y la función.
-- mejor_semana (auditoría A4b-16) marca la semana que más vendió entre las
-- que tuvieron ventas. Con empate, la más antigua. Es la que el PDF resalta.
WITH rango AS MATERIALIZED (
  SELECT CASE WHEN pg_size_bytes(
                     CASE WHEN CASE
                                 WHEN :desde::date IS NULL OR :hasta::date IS NULL THEN false
                                 WHEN NOT (isfinite(:desde::date) AND isfinite(:hasta::date)) THEN false
                                 WHEN :desde::date > :hasta::date THEN false
                                 ELSE :hasta::date - :desde::date <= 365
                               END
                          THEN '0'
                          ELSE 'reportes, rango de fechas no válido (días finitos, desde <= hasta y 366 días como máximo)'
                     END) = 0
              THEN :hasta::date - :desde::date
         END AS dias
),
dias AS (
  -- El lunes de cada día, con aritmética de fechas: no depende de la zona de la sesión.
  SELECT f.fecha, f.fecha - (EXTRACT(isodow FROM f.fecha)::integer - 1) AS lunes
    FROM rango AS x
   CROSS JOIN LATERAL generate_series(0, x.dias) AS g(n)
   CROSS JOIN LATERAL (SELECT (:desde::date + g.n)::date AS fecha) AS f
),
semanas AS (
  SELECT min(d.fecha)                                    AS desde,
         max(d.fecha)                                    AS hasta,
         round(COALESCE(sum(r.vendio), 0), 2)            AS vendio,
         COALESCE(sum(r.lineas_venta), 0)::bigint        AS lineas_venta
    FROM dias AS d
    LEFT JOIN (rango AS y
               CROSS JOIN LATERAL reportes.resumen_diario(:desde::date, :desde::date + y.dias) AS r)
           ON r.fecha = d.fecha
   GROUP BY d.lunes
)
SELECT s.desde,
       s.hasta,
       s.vendio,
       s.lineas_venta,
       (s.lineas_venta > 0
        AND row_number() OVER (PARTITION BY (s.lineas_venta > 0) ORDER BY s.vendio DESC, s.desde) = 1) AS mejor_semana
  FROM semanas AS s
 ORDER BY s.desde
