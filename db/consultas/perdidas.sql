-- CONTRATO.md §3.9 · perdidas.sql
-- Una fila por merma o faltante confirmado del rango, al costo. Orden
-- costo ↓, movimiento_id ↑. Sin filas = no hubo pérdidas. Los total_*
-- van en cada fila para que quien recorte el detalle no tenga que sumar.
SELECT p.movimiento_id,
       p.producto_id,
       p.discrepancia_id,
       p.fecha,
       p.fecha_conteo,
       p.origen,
       p.producto,
       p.motivo,
       p.registrado_por,
       p.cantidad,
       p.costo_unitario,
       p.costo,
       p.confirmado_en,
       round(COALESCE(sum(p.costo) FILTER (WHERE p.origen = 'merma') OVER (), 0), 2)                      AS total_mermas,
       round(COALESCE(sum(p.costo) FILTER (WHERE p.origen = 'faltante_confirmado') OVER (), 0), 2)        AS total_faltantes,
       round(sum(p.costo) OVER (), 2)                                                                     AS total_perdida,
       (count(*) OVER ())::bigint                                                                         AS total_filas
  FROM reportes.perdidas(:desde::date, :hasta::date) AS p
 ORDER BY p.costo DESC, p.movimiento_id
