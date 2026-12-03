-- CONTRATO.md §3.10 · confirmadas_despues.sql (decisión D3 = A)
-- Faltantes confirmados cuyo día de confirmación (en la zona de info())
-- cae entre desde_evento y hasta_evento, y cuya fecha es ANTERIOR a
-- desde_evento: pérdidas que ya están sumadas en un día anterior al del
-- reporte. Se lee perdidas() desde el inicio del historial ('-infinity')
-- hasta el día anterior a desde_evento. Orden confirmado_en ↑.
-- A perdidas() se le pasa además la ventana de llegada (reportes 1.3.0,
-- A15), para que no arme toda la historia: desde la medianoche de la
-- zona del día anterior a desde_evento hasta la del segundo día después
-- de hasta_evento. Lleva un día de margen a cada lado a propósito: el
-- criterio sigue siendo el día de confirmación, que se decide aquí
-- afuera exactamente igual que antes, con cualquier zona horaria.
WITH x AS (
  SELECT p.movimiento_id,
         p.producto_id,
         p.discrepancia_id,
         p.fecha,
         p.fecha_conteo,
         (p.confirmado_en AT TIME ZONE i.zona)::date AS dia_confirmado,
         p.confirmado_en,
         p.producto,
         p.registrado_por,
         p.cantidad,
         p.costo
    FROM reportes.info() AS i
   CROSS JOIN LATERAL reportes.perdidas(
           '-infinity'::date,
           :desde_evento::date - 1,
           (:desde_evento::date - 1)::timestamp AT TIME ZONE i.zona,
           (:hasta_evento::date + 2)::timestamp AT TIME ZONE i.zona
         ) AS p
   WHERE p.origen = 'faltante_confirmado'
)
SELECT x.movimiento_id,
       x.producto_id,
       x.discrepancia_id,
       x.fecha,
       x.fecha_conteo,
       x.dia_confirmado,
       x.confirmado_en,
       x.producto,
       x.registrado_por,
       x.cantidad,
       x.costo,
       round(sum(x.costo) OVER (), 2) AS total_costo
  FROM x
 WHERE x.dia_confirmado >= :desde_evento::date
   AND x.dia_confirmado <= :hasta_evento::date
 ORDER BY x.confirmado_en, x.movimiento_id
