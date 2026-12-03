-- =====================================================================
-- audit-bot · db/verificacion/compras_contra_existencias.sql  (reportes 1.2.0)
--
-- Comprueba, con los datos que haya en la base, que `reportes.compras()`
-- cuenta igual que `reportes.existencias()`. Para cada producto base con
-- al menos un lote de compra:
--
--     existencias_despues de su último lote
--   − las salidas posteriores a ese lote (las propias y las de sus
--     derivados × su factor)
--   = existencias de hoy
--
-- Devuelve UNA línea con cuatro números:
--   productos        productos base comparados
--   diferencias      en cuántos no cuadra            (esperado: 0)
--   lotes            lotes que devuelve compras('-infinity')
--   sin_existencias  lotes con existencias_despues nula: su producto
--                    base es a su vez un derivado     (esperado: 0)
-- No muestra nombres ni cifras del negocio, y no escribe nada.
--
-- QUIÉN: el dueño de las tablas de Audit App. Lee
-- `inventario_movimientosalida` directamente para tener una cuenta
-- distinta de la de la función; `reportes_lector` no puede ejecutarlo.
--
-- USO (plan.md §7.2, después de aplicar db/migraciones/1.2.0.sql)
--   psql "<url del dueño>" -X -A -t -f db/verificacion/compras_contra_existencias.sql
-- =====================================================================
WITH lotes AS (
  SELECT c.lote_id, c.producto_base_id, c.ocurrido_en, c.existencias_despues
    FROM reportes.compras('-infinity') AS c
),
ultimo AS (
  SELECT DISTINCT ON (l.producto_base_id)
         l.producto_base_id, l.ocurrido_en, l.existencias_despues
    FROM lotes AS l
   WHERE l.existencias_despues IS NOT NULL
   ORDER BY l.producto_base_id, l.ocurrido_en DESC, l.lote_id DESC
),
posteriores AS (
  SELECT u.producto_base_id,
         sum(m.cantidad::bigint
             * CASE WHEN p.producto_base_id IS NULL THEN 1 ELSE p.factor_equivalencia END) AS unidades
    FROM ultimo AS u
    JOIN public.inventario_producto AS p ON COALESCE(p.producto_base_id, p.id) = u.producto_base_id
    JOIN public.inventario_movimientosalida AS m ON m.producto_id = p.id AND m.ocurrido_en > u.ocurrido_en
   GROUP BY u.producto_base_id
),
comparados AS (
  SELECT u.producto_base_id,
         u.existencias_despues - COALESCE(s.unidades, 0) AS reconstruidas,
         e.existencias
    FROM ultimo AS u
    LEFT JOIN posteriores AS s ON s.producto_base_id = u.producto_base_id
    LEFT JOIN reportes.existencias() AS e ON e.producto_id = u.producto_base_id
)
SELECT pg_catalog.format(
         'productos=%s|diferencias=%s|lotes=%s|sin_existencias=%s',
         (SELECT pg_catalog.count(*) FROM comparados),
         (SELECT pg_catalog.count(*) FROM comparados AS c WHERE c.reconstruidas IS DISTINCT FROM c.existencias),
         (SELECT pg_catalog.count(*) FROM lotes),
         (SELECT pg_catalog.count(*) FROM lotes AS l WHERE l.existencias_despues IS NULL))
