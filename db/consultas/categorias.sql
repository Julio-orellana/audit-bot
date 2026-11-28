-- CONTRATO.md §3.14 · categorias.sql
-- Una fila por categoría con al menos un producto, orden categoria
-- (y categoria_id para desempatar). Sirve para pasar del nombre que da
-- el dueño a categoria_ids.
SELECT p.categoria_id,
       p.categoria,
       reportes.normalizar(p.categoria)               AS categoria_busqueda,
       count(*)::bigint                               AS productos,
       (count(*) FILTER (WHERE p.activo))::bigint     AS productos_activos
  FROM reportes.productos() AS p
 GROUP BY p.categoria_id, p.categoria
 ORDER BY p.categoria, p.categoria_id
