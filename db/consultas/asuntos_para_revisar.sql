-- CONTRATO.md §3.21 · asuntos_para_revisar.sql (auditoría A4b-16)
-- Cuántos asuntos tiene PARA REVISAR en el PDF de un período. Es el número
-- que el PDF escribe en el título de esa sección, en la página 1 y en el
-- mensaje de Telegram. Quien lo dibuja no lo cuenta por su lado.
-- Una fila con una columna. Se arma con las dos mismas fuentes del PDF.
--   Los elementos de para_revisar.sql, con los mismos desde y hasta. Cada
--   uno es un asunto, salvo los registros con la hora mal puesta
--   (reloj_mal_puesto), que el PDF junta en una sola frase y cuentan 1.
--   Los grupos de registros_tardios.sql, con sus mismos tres parámetros.
--   Cada grupo de tipo, fecha y persona es un asunto.
-- Los límites del calendario son los de para_revisar() (§1.5).
WITH revisar AS (
  SELECT r.tipo
    FROM reportes.para_revisar(:desde::date, :hasta::date, true) AS r
),
atrasados AS (
  SELECT 'venta'::text   AS tipo,
         v.fecha,
         v.registrado_por
    FROM reportes.ventas('-infinity'::date, :antes_de::date - 1,
                         :desde_registro::timestamptz, :hasta_registro::timestamptz) AS v
   WHERE v.creado_en >= :desde_registro::timestamptz
     AND v.creado_en <  :hasta_registro::timestamptz
  UNION ALL
  SELECT 'merma'::text,
         p.fecha,
         p.registrado_por
    FROM reportes.perdidas('-infinity'::date, :antes_de::date - 1,
                           :desde_registro::timestamptz, :hasta_registro::timestamptz) AS p
   WHERE p.origen = 'merma'
     AND p.confirmado_en >= :desde_registro::timestamptz
     AND p.confirmado_en <  :hasta_registro::timestamptz
),
grupos AS (
  SELECT a.tipo,
         a.fecha,
         a.registrado_por
    FROM atrasados AS a
   GROUP BY a.tipo, a.fecha, a.registrado_por
)
SELECT ((SELECT count(r.tipo) FROM revisar AS r WHERE r.tipo <> 'reloj_mal_puesto')
        + (SELECT count(DISTINCT r.tipo) FROM revisar AS r WHERE r.tipo = 'reloj_mal_puesto')
        + (SELECT count(g.tipo) FROM grupos AS g))::bigint AS asuntos
