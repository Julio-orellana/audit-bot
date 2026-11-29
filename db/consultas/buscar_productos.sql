-- CONTRATO.md §3.13 · buscar_productos.sql
-- Coincide un producto cuando TODAS las palabras del texto normalizado
-- están dentro de su nombre_busqueda, en cualquier orden (con strpos,
-- nunca con LIKE). El texto se vuelve a normalizar aquí: hacerlo dos
-- veces no cambia nada. Texto vacío o nulo = sin resultados.
--   exacta   el nombre es igual al texto
--   prefijo  el nombre empieza con el texto
--   palabra  cada palabra del texto es una palabra completa del nombre
--   contiene todo lo demás que coincide
-- Hasta 10 filas: coincidencia, activos antes que inactivos, nombre (y
-- producto_id para desempatar).
WITH buscado AS (
  SELECT t.texto,
         string_to_array(t.texto, ' ') AS palabras
    FROM (SELECT reportes.normalizar(:texto::text) AS texto) AS t
   WHERE t.texto <> ''
),
encontrados AS (
  SELECT p.producto_id,
         p.categoria_id,
         p.producto_base_id,
         p.nombre,
         p.categoria,
         p.producto_base,
         p.activo,
         p.es_derivado,
         p.factor,
         p.precio_venta_actual,
         CASE
           WHEN p.nombre_busqueda = b.texto              THEN 1
           WHEN starts_with(p.nombre_busqueda, b.texto) THEN 2
           WHEN b.palabras <@ string_to_array(p.nombre_busqueda, ' ') THEN 3
           ELSE 4
         END AS rango
    FROM reportes.productos() AS p
   CROSS JOIN buscado AS b
   WHERE NOT EXISTS (
           SELECT 1
             FROM unnest(b.palabras) AS w(palabra)
            WHERE strpos(p.nombre_busqueda, w.palabra) = 0
         )
)
SELECT e.producto_id,
       e.categoria_id,
       e.producto_base_id,
       e.nombre,
       e.categoria,
       e.producto_base,
       e.activo,
       e.es_derivado,
       e.factor,
       e.precio_venta_actual,
       CASE e.rango
         WHEN 1 THEN 'exacta'
         WHEN 2 THEN 'prefijo'
         WHEN 3 THEN 'palabra'
         ELSE 'contiene'
       END::text AS coincidencia
  FROM encontrados AS e
 ORDER BY e.rango, e.activo DESC, e.nombre, e.producto_id
 LIMIT 10
