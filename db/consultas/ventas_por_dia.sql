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
-- mejor_dia (auditoría A4b-16) marca el día que más vendió, si vendió algo.
-- Con empate, el más antiguo. Es el que el PDF resalta.
-- Los días se generan con aritmética de fechas (date + entero), así no
-- dependen de la zona horaria de la sesión.
-- Límites del calendario (001 T43), los mismos de resumen_por_dia.sql
-- (CONTRATO §1.5). Los dos tienen que ser días de verdad (ni nulos ni
-- infinitos), con desde <= hasta y como mucho 366 días contando los dos.
-- Si no, falla con SQLSTATE 22023 antes de restar las fechas, de generar
-- la serie y de leer tablas. El mensaje lleva un texto fijo, nunca los
-- valores. El error lo da pg_size_bytes(), que rechaza con ese SQLSTATE
-- un texto que no es un tamaño (con un rango válido recibe '0'). La serie
-- y las funciones parten de `rango`, que se calcula primero
-- (MATERIALIZED). ventas() y productos() van juntas en una subconsulta
-- LATERAL que OFFSET 0 mantiene entera: así ninguna de las dos lee nada
-- antes de que `rango` dé su fila.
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
vendido AS (
  SELECT s.fecha,
         sum(s.cantidad)::bigint        AS cantidad,
         sum(s.unidades_base)::bigint   AS unidades_base,
         round(sum(s.importe), 2)       AS importe
    FROM rango AS y
   CROSS JOIN LATERAL (
          SELECT v.fecha, v.cantidad, v.unidades_base, v.importe
            FROM reportes.ventas(:desde::date, :desde::date + y.dias) AS v
            JOIN reportes.productos() AS p ON p.producto_id = v.producto_id
           WHERE v.producto_base_id = ANY (:producto_base_ids::bigint[])
              OR p.categoria_id = ANY (:categoria_ids::bigint[])
          OFFSET 0
         ) AS s
   GROUP BY s.fecha
),
filas AS (
  SELECT d.fecha,
         COALESCE(x.cantidad, 0)::bigint                              AS cantidad,
         COALESCE(x.unidades_base, 0)::bigint                         AS unidades_base,
         round(COALESCE(x.importe, 0), 2)                             AS importe,
         (COALESCE(sum(x.cantidad) OVER (), 0))::bigint               AS total_cantidad,
         (COALESCE(sum(x.unidades_base) OVER (), 0))::bigint          AS total_unidades_base,
         round(COALESCE(sum(x.importe) OVER (), 0), 2)                AS total_importe
    FROM dias AS d
    LEFT JOIN vendido AS x ON x.fecha = d.fecha
)
SELECT f.fecha,
       f.cantidad,
       f.unidades_base,
       f.importe,
       f.total_cantidad,
       f.total_unidades_base,
       f.total_importe,
       (f.importe > 0 AND row_number() OVER (ORDER BY f.importe DESC, f.fecha) = 1) AS mejor_dia
  FROM filas AS f
 ORDER BY f.fecha
