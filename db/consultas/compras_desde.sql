-- CONTRATO.md §3.17 · compras_desde.sql (contrato 1.2.0, feature 006)
-- Los lotes de compra que llegaron al servidor después de `desde`, con
-- lo que había de su producto base justo después de cada uno:
-- existencias_despues, la referencia del aviso de inventario bajo.
-- La cuenta la hace reportes.compras() con la regla de existencias().
--   Orden: creado_en ↑ y, para desempatar, lote_id ↑. La última fila de
--   cada producto base es la de su lote que llegó de último al servidor.
--   siguiente_desde es el creado_en de la fila como texto, con sus
--   microsegundos, para pasarlo tal cual como `desde` en la revisión
--   siguiente. Un Date de JavaScript solo guarda milisegundos: con él,
--   el mismo lote volvería a salir.
SELECT c.lote_id,
       c.producto_id,
       c.producto_base_id,
       c.producto_base,
       c.cantidad_base,
       c.ocurrido_en,
       c.creado_en,
       c.existencias_despues,
       (to_jsonb(c.creado_en) #>> '{}') AS siguiente_desde
  FROM reportes.compras(:desde::timestamptz) AS c
 ORDER BY c.creado_en, c.lote_id
