-- CONTRATO.md §3.5 · resumen_por_dia.sql
-- Una fila por cada día calendario del rango, en orden de fecha. Un día
-- sin ventas ni pérdidas sale con con_datos = falso y todo en cero.
-- Los días se generan con aritmética de fechas (date + entero), así no
-- dependen de la zona horaria de la sesión.
-- Límites del calendario (A18). Los dos tienen que ser días de verdad (ni
-- nulos ni infinitos), con desde <= hasta y como mucho 366 días contando
-- los dos. Si no, falla con SQLSTATE 22023 antes de restar las fechas, de
-- generar la serie y de leer resumen_diario(). El mensaje lleva un texto
-- fijo, nunca los valores. En SQL no existe RAISE, así que el error lo da
-- pg_size_bytes(), que rechaza con ese SQLSTATE un texto que no es un
-- tamaño (con un rango válido recibe '0'). La serie y la función parten
-- de `rango`, que se calcula primero (MATERIALIZED).
-- Destacados (auditoría A4b-16). Lo que el PDF dice de estos días sale de
-- aquí, no de una cuenta de quien lo dibuja.
--   sin_ventas       el día no tuvo ninguna venta (lineas_venta = 0).
--   dias_sin_ventas  cuántos días del rango están así. Igual en cada fila.
--   mejor_dia        el día que más vendió entre los que tuvieron ventas.
--   peor_dia         el que menos vendió entre esos, si fueron dos o más.
-- Con empate gana el día más antiguo. Si todos vendieron lo mismo, el
-- mismo día es el mejor y el peor.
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
  SELECT (:desde::date + n)::date AS fecha
    FROM rango AS x
   CROSS JOIN LATERAL generate_series(0, x.dias) AS g(n)
),
filas AS (
  SELECT d.fecha,
         (r.fecha IS NOT NULL)                           AS con_datos,
         round(COALESCE(r.vendio, 0), 2)                 AS vendio,
         round(COALESCE(r.costo, 0), 2)                  AS costo,
         round(COALESCE(r.perdida_mermas, 0), 2)         AS perdida_mermas,
         round(COALESCE(r.perdida_faltantes, 0), 2)      AS perdida_faltantes,
         round(COALESCE(r.perdida, 0), 2)                AS perdida,
         round(COALESCE(r.ganancia, 0), 2)               AS ganancia,
         COALESCE(r.productos_vendidos, 0)::bigint       AS productos_vendidos,
         COALESCE(r.lineas_venta, 0)::bigint             AS lineas_venta
    FROM dias AS d
    LEFT JOIN (rango AS y
               CROSS JOIN LATERAL reportes.resumen_diario(:desde::date, :desde::date + y.dias) AS r)
           ON r.fecha = d.fecha
)
SELECT f.fecha,
       f.con_datos,
       f.vendio,
       f.costo,
       f.perdida_mermas,
       f.perdida_faltantes,
       f.perdida,
       f.ganancia,
       f.productos_vendidos,
       f.lineas_venta,
       (f.lineas_venta > 0
        AND row_number() OVER (PARTITION BY (f.lineas_venta > 0) ORDER BY f.vendio DESC, f.fecha) = 1) AS mejor_dia,
       (f.lineas_venta > 0
        AND count(*) FILTER (WHERE f.lineas_venta > 0) OVER () > 1
        AND row_number() OVER (PARTITION BY (f.lineas_venta > 0) ORDER BY f.vendio, f.fecha) = 1)      AS peor_dia,
       (f.lineas_venta = 0)                                                                             AS sin_ventas,
       (count(*) FILTER (WHERE f.lineas_venta = 0) OVER ())::bigint                                    AS dias_sin_ventas
  FROM filas AS f
 ORDER BY f.fecha
