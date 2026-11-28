-- CONTRATO.md §3.2 · corte.sql
-- Hasta qué hora hay datos en el servidor. Una fila.
SELECT c.ultimo_en_servidor,
       c.ultimo_ocurrido_en,
       i.zona
  FROM reportes.corte_datos() AS c
 CROSS JOIN reportes.info() AS i
