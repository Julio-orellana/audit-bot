-- CONTRATO.md §3.15 · registros_tardios.sql (002 spec §3.7 y CA-14)
-- Ventas y mermas con fecha ANTERIOR a antes_de que llegaron al servidor
-- (creado_en) dentro de [desde_registro, hasta_registro): se registraron
-- después de que salió el reporte de su día. Se leen ventas() y
-- perdidas() desde el inicio del historial ('-infinity') hasta el día
-- anterior a antes_de. De perdidas() solo las mermas: los faltantes
-- confirmados después ya los cubre confirmadas_despues.sql. En una merma,
-- confirmado_en es el creado_en del movimiento.
-- La ventana de llegada se pasa también a las dos funciones (reportes
-- 1.3.0, A15), que la aplican en la tabla antes de armar las filas: así
-- no se trae toda la historia para quedarse con lo de un día. El filtro
-- de aquí afuera es el mismo de siempre y decide igual que antes.
-- Una fila por tipo, fecha y registrado_por. Orden monto ↓, luego fecha,
-- tipo y registrado_por.
WITH atrasados AS (
  SELECT 'venta'::text   AS tipo,
         v.fecha,
         v.registrado_por,
         v.cantidad,
         v.importe       AS monto,
         v.creado_en
    FROM reportes.ventas('-infinity'::date, :antes_de::date - 1,
                         :desde_registro::timestamptz, :hasta_registro::timestamptz) AS v
   WHERE v.creado_en >= :desde_registro::timestamptz
     AND v.creado_en <  :hasta_registro::timestamptz
  UNION ALL
  SELECT 'merma'::text,
         p.fecha,
         p.registrado_por,
         p.cantidad,
         p.costo,
         p.confirmado_en
    FROM reportes.perdidas('-infinity'::date, :antes_de::date - 1,
                           :desde_registro::timestamptz, :hasta_registro::timestamptz) AS p
   WHERE p.origen = 'merma'
     AND p.confirmado_en >= :desde_registro::timestamptz
     AND p.confirmado_en <  :hasta_registro::timestamptz
)
SELECT a.tipo,
       a.fecha,
       a.registrado_por,
       count(*)::bigint              AS registros,
       sum(a.cantidad)::bigint       AS cantidad,
       round(sum(a.monto), 2)        AS monto,
       min(a.creado_en)              AS primero,
       max(a.creado_en)              AS ultimo
  FROM atrasados AS a
 GROUP BY a.tipo, a.fecha, a.registrado_por
 ORDER BY monto DESC, a.fecha, a.tipo, a.registrado_por
