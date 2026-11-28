-- CONTRATO.md §3.1 · info.sql
-- Versión del contrato, zona y hora de corte de jornada. Una fila.
-- Cada pieza lee esto antes de trabajar y se detiene si la versión
-- mayor no es la que espera (001 R6).
SELECT i.version,
       i.zona,
       i.hora_corte_jornada
  FROM reportes.info() AS i
