-- CONTRATO.md §3.20 · inventario_bajo.sql (feature 006, auditoría A4b)
-- Lo que necesita el aviso de inventario bajo, ya calculado: por cada
-- producto base con una carga vigente, su referencia (lo que había justo
-- después de esa carga), lo que queda, el porcentaje y el nivel
-- (agotado, bajo o normal). Quien la usa solo escribe el texto y lleva
-- la cuenta de qué aviso le llegó a quién.
--
-- La base no guarda nada del aviso (006 R7). Lo que se recuerda entre
-- revisiones entra por parámetros y sale por columnas:
--   inicio    desde cuándo cuentan las cargas (006 R2).
--   cursor    el creado_en más reciente ya leído. Sale en la columna
--             cursor, como texto con sus microsegundos.
--   completa  verdadero = revisión completa. Lee todas las cargas desde
--             inicio y vuelve a calcular cada referencia. Falso = solo
--             las cargas de la ventana.
--   estado    jsonb, una lista con la carga vigente de cada producto que
--             ya se sigue (producto_id, lote_id, ocurrido, cargado y
--             referencia), tal como salió de esta consulta.
--   vistos    los lotes de la ventana que ya se tomaron en cuenta. Salen
--             en la columna vistos.
--
-- Ventana. Se leen los lotes con creado_en posterior a cursor menos 24
-- horas, y nunca anteriores a inicio. El solapamiento es a propósito. Un
-- lote puede hacerse visible después de que el cursor ya pasó por su
-- creado_en, por ejemplo con la misma hora que el último leído, o si su
-- transacción terminó tarde. Como vuelven a salir los mismos lotes,
-- cuentan una sola vez por su lote_id (vistos), no por su hora.
--
-- Carga vigente de un producto. Es su carga más reciente por el momento
-- en que ocurrió, con el lote_id para desempatar. El orden lo decide
-- Postgres con los microsegundos de ocurrido_en. Cuenta como carga el
-- lote de un producto base con cantidad mayor que 0. El de una
-- presentación no suma a su base (§2.9).
--
-- Referencia.
--   Si la carga vigente está entre los lotes leídos, es su
--   existencias_despues de reportes.compras(), calculada ahora. Ya
--   incluye lo que ocurrió antes y llegó después.
--   Si quedó fuera de la ventana, es la referencia guardada en estado
--   más la cantidad de cada carga atrasada que no estaba en vistos. Una
--   carga atrasada ocurrió antes que la vigente y llegó después.
--   En la revisión completa no se usa la guardada. Todas se calculan de
--   nuevo, y así entra también lo que llegó con más atraso que la ventana.
--
-- rearmar es verdadero cuando la referencia de la misma carga creció y el
-- producto quedó en nivel normal. Los avisos de esa carga vuelven a
-- estar listos.
--
-- Orden producto y producto_id. Sin filas si no hay ningún producto con
-- carga vigente.
WITH parametros AS MATERIALIZED (
  SELECT :inicio::timestamptz AS inicio,
         :cursor::timestamptz AS cursor,
         COALESCE(:completa::boolean, false) AS completa,
         CASE WHEN COALESCE(:completa::boolean, false) THEN :inicio::timestamptz
              ELSE GREATEST(:inicio::timestamptz, :cursor::timestamptz - interval '24 hours')
         END AS desde
),
lotes AS MATERIALIZED (
  SELECT c.lote_id,
         c.producto_id,
         c.producto_base_id,
         c.cantidad_base,
         c.ocurrido_en,
         c.creado_en,
         c.existencias_despues
    FROM parametros AS x
   CROSS JOIN LATERAL reportes.compras(x.desde) AS c
),
limites AS MATERIALIZED (
  SELECT GREATEST(x.cursor, COALESCE((SELECT max(l.creado_en) FROM lotes AS l), x.cursor)) AS cursor
    FROM parametros AS x
),
cargas AS (
  SELECT l.lote_id,
         l.producto_id,
         l.cantidad_base,
         l.ocurrido_en,
         l.existencias_despues
    FROM lotes AS l
   WHERE l.producto_id = l.producto_base_id
     AND l.cantidad_base > 0
     AND l.existencias_despues IS NOT NULL
),
guardado AS MATERIALIZED (
  SELECT g.producto_id,
         g.lote_id,
         g.ocurrido,
         g.cargado,
         g.referencia
    FROM jsonb_to_recordset(COALESCE(:estado::jsonb, '[]'::jsonb))
           AS g(producto_id bigint, lote_id bigint, ocurrido timestamptz, cargado bigint, referencia bigint)
   WHERE g.producto_id IS NOT NULL
     AND g.lote_id IS NOT NULL
     AND g.ocurrido IS NOT NULL
     AND g.referencia IS NOT NULL
),
candidatas AS (
  SELECT c.producto_id,
         c.lote_id,
         c.ocurrido_en      AS ocurrido,
         c.cantidad_base    AS cargado,
         c.existencias_despues AS referencia,
         true               AS leida
    FROM cargas AS c
  UNION ALL
  -- La carga guardada compite solo si quedó fuera de lo leído. Si el lote
  -- se leyó, manda lo que dice la base ahora.
  SELECT g.producto_id,
         g.lote_id,
         g.ocurrido,
         g.cargado,
         g.referencia,
         false
    FROM guardado AS g
   CROSS JOIN parametros AS x
   WHERE NOT x.completa
     AND NOT EXISTS (SELECT 1 FROM lotes AS l WHERE l.lote_id = g.lote_id)
),
vigente AS (
  SELECT DISTINCT ON (k.producto_id)
         k.producto_id,
         k.lote_id,
         k.ocurrido,
         k.cargado,
         k.referencia,
         k.leida
    FROM candidatas AS k
   ORDER BY k.producto_id, k.ocurrido DESC, k.lote_id DESC
),
atrasadas AS (
  SELECT c.producto_id,
         sum(c.cantidad_base) AS unidades
    FROM cargas AS c
   WHERE NOT (c.lote_id = ANY (COALESCE(:vistos::bigint[], '{}'::bigint[])))
   GROUP BY c.producto_id
),
referencias AS (
  SELECT v.producto_id,
         v.lote_id,
         v.ocurrido,
         v.cargado,
         CASE WHEN v.leida THEN v.referencia
              ELSE v.referencia + COALESCE(a.unidades, 0)
         END AS referencia
    FROM vigente AS v
    LEFT JOIN atrasadas AS a ON a.producto_id = v.producto_id
),
niveles AS (
  SELECT r.producto_id,
         e.producto,
         e.activo,
         r.lote_id,
         r.ocurrido,
         r.cargado,
         r.referencia,
         e.existencias,
         CASE WHEN e.existencias <= 0 THEN 'agotado'
              WHEN e.existencias::numeric * 5 <= r.referencia THEN 'bajo'
              ELSE 'normal'
         END AS nivel
    FROM referencias AS r
    JOIN reportes.existencias() AS e ON e.producto_id = r.producto_id
   WHERE NOT e.es_derivado
     AND e.existencias IS NOT NULL
)
SELECT n.producto_id,
       n.producto,
       n.activo,
       n.lote_id,
       (to_jsonb(n.ocurrido) #>> '{}')                                       AS lote_ocurrido,
       n.cargado::bigint                                                     AS cargado,
       (n.ocurrido AT TIME ZONE (SELECT i.zona FROM reportes.info() AS i))::date AS cargado_dia,
       n.referencia::bigint                                                  AS referencia,
       n.existencias::bigint                                                 AS existencias,
       CASE WHEN n.referencia > 0
             AND round(n.existencias::numeric * 100 / n.referencia) BETWEEN -2147483648 AND 2147483647
            THEN round(n.existencias::numeric * 100 / n.referencia)::integer
       END                                                                   AS porcentaje,
       n.nivel::text                                                         AS nivel,
       COALESCE(g.lote_id = n.lote_id AND n.referencia > g.referencia AND n.nivel = 'normal', false) AS rearmar,
       (to_jsonb(m.cursor) #>> '{}')                                         AS cursor,
       ARRAY(SELECT l.lote_id
               FROM lotes AS l
              WHERE l.creado_en > m.cursor - interval '24 hours'
              ORDER BY l.lote_id)::bigint[]                                  AS vistos
  FROM niveles AS n
 CROSS JOIN limites AS m
  LEFT JOIN guardado AS g ON g.producto_id = n.producto_id
 ORDER BY n.producto, n.producto_id
