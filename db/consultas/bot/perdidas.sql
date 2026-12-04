-- CONTRATO.md §3.19 · recorte de perdidas.sql para el bot
-- Las pérdidas más caras. Los total_* ya son de todo el rango.
SELECT c.*
  FROM consulta AS c
 ORDER BY c.costo DESC, c.movimiento_id
 LIMIT :filas::integer
