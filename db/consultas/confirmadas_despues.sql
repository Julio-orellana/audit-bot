-- CONTRATO.md §3.10 · confirmadas_despues.sql (decisión D3 = A)
-- Faltantes confirmados cuyo día de confirmación (en la zona de info())
-- cae entre desde_evento y hasta_evento, y cuya fecha es ANTERIOR a
-- desde_evento: pérdidas que ya están sumadas en un día anterior al del
-- reporte. Se lee perdidas() desde el inicio del historial ('-infinity')
-- hasta el día anterior a desde_evento. Orden confirmado_en ↑.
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
    FROM reportes.perdidas('-infinity'::date, :desde_evento::date - 1) AS p
   CROSS JOIN reportes.info() AS i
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
       (sum(x.costo) OVER ())::numeric(14,2) AS total_costo
  FROM x
 WHERE x.dia_confirmado >= :desde_evento::date
   AND x.dia_confirmado <= :hasta_evento::date
 ORDER BY x.confirmado_en, x.movimiento_id
