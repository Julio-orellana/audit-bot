-- CONTRATO.md §3.19 · recorte de ventas_por_categoria.sql para el bot
-- Los productos que más vendieron, y el primero de cada categoría aunque
-- quede fuera: en su fila van los categoria_* de la suya.
SELECT c.*
  FROM consulta AS c
 WHERE c.producto_id IN (
         SELECT t.producto_id
           FROM consulta AS t
          ORDER BY t.importe DESC, t.producto, t.producto_id
          LIMIT :filas::integer)
    OR c.producto_id IN (
         SELECT DISTINCT ON (t.categoria_id) t.producto_id
           FROM consulta AS t
          ORDER BY t.categoria_id, t.importe DESC, t.producto, t.producto_id)
 ORDER BY c.importe DESC, c.producto, c.producto_id
