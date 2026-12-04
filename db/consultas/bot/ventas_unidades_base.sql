-- CONTRATO.md §3.19 · recorte de ventas_unidades_base.sql para el bot
-- Las primeras filas del desglose y, aunque queden fuera, la de cada base
-- (ahí van sus base_*) y las de los productos que se pidieron.
-- total_filas es cuántas tenía el desglose completo. con_perdidas y
-- base_con_perdidas: si en el período hubo mermas o faltantes confirmados
-- de esa presentación o de su base. La ganancia no las resta.
SELECT c.*,
       (SELECT count(*) FROM consulta AS t)::bigint AS total_filas,
       c.producto_id IN (
         SELECT d.producto_id
           FROM reportes.perdidas(:desde::date, :hasta::date) AS d)           AS con_perdidas,
       c.producto_base_id IN (
         SELECT d.producto_base_id
           FROM reportes.perdidas(:desde::date, :hasta::date) AS d)           AS base_con_perdidas
  FROM consulta AS c
 WHERE NOT c.es_derivado
    OR c.producto_id = ANY (:producto_ids::bigint[])
    OR c.producto_id IN (
         SELECT t.producto_id
           FROM consulta AS t
          ORDER BY t.producto_base, t.producto_base_id, t.es_derivado, t.producto, t.producto_id
          LIMIT :filas::integer)
 ORDER BY c.producto_base, c.producto_base_id, c.es_derivado, c.producto, c.producto_id
