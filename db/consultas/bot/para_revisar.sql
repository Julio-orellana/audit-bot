-- CONTRATO.md §3.19 · recorte de para_revisar.sql para el bot
-- Lo primero de la lista. El total_filas ya es de toda la lista.
SELECT c.*
  FROM consulta AS c
 ORDER BY c.orden
 LIMIT :filas::integer
