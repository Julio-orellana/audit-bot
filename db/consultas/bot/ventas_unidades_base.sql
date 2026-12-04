-- CONTRATO.md §3.19 · recorte de ventas_unidades_base.sql para el bot
-- Las primeras filas del desglose y, aunque queden fuera, la de cada base
-- (ahí van sus base_*) y las de los productos que se pidieron.
-- total_filas es cuántas tenía el desglose completo.
SELECT c.*,
       (SELECT count(*) FROM consulta AS t)::bigint AS total_filas
  FROM consulta AS c
 WHERE NOT c.es_derivado
    OR c.producto_id = ANY (:producto_ids::bigint[])
    OR c.producto_id IN (
         SELECT t.producto_id
           FROM consulta AS t
          ORDER BY t.producto_base, t.producto_base_id, t.es_derivado, t.producto, t.producto_id
          LIMIT :filas::integer)
 ORDER BY c.producto_base, c.producto_base_id, c.es_derivado, c.producto, c.producto_id
