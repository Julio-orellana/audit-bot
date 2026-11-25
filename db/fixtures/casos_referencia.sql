-- =====================================================================
-- audit-bot · db/fixtures/casos_referencia.sql
--
-- Los 9 casos de referencia de spec/features/001-vistas-reportes/spec.md §6.
-- Datos INVENTADOS. Sirven para las pruebas de 001, 002 y 003.
--
-- SOLO para la base de pruebas local o la de CI, después de
-- db/fixtures/esquema_audit_app.sql. Nunca en Neon: el archivo se
-- detiene si la base ya tiene productos.
--
-- Día D   = miércoles 18 de noviembre de 2026
-- Día D−1 = martes 17 de noviembre de 2026
-- Las horas van con -06 (America/Guatemala).
--
-- Así pasó el día D con `Gallo` (empieza con 100 botellas):
--   10:00  conteo: hay 102, el sistema decía 100  → sobran 2   (caso 8)
--   10:10  se confirma el sobrante con un ajuste de −2          → 102
--   19:05  venta de 10 Gallo                        (caso 1)    →  92
--   20:15  venta de 2 Cubetazo gallo (6 c/u)        (caso 2)    →  80
--   20:40  merma de 4 Gallo, «quebradas»            (caso 3)    →  76
--   21:00  conteo: hay 70, el sistema decía 76     → faltan 6   (caso 4)
--   21:10  se confirma el faltante con un ajuste de +6          →  70
--   23:30  conteo: hay 67, el sistema decía 70     → faltan 3   (caso 5, sin revisar)
-- Y con `Gallo lata` (empieza con 24):
--   21:30  venta de 5, con el reloj del equipo adelantado (caso 7) → 19
--   23:35  conteo: hay 18, el sistema decía 19     → falta 1    (caso 9, descartado a las 23:50)
-- Además: a las 22:00 se vendieron 3 `Michelada` (Q105) y a las 23:48
-- un admin borró esa venta (caso 6). La fila ya no existe; queda la corrección.
--
-- TOTALES ESPERADOS DEL DÍA D
--   vendió Q575 · productos vendidos 17 · costo Q309 · pérdida Q120 ·
--   ganancia Q146 · unidades base de Gallo vendidas 22
-- EXISTENCIAS AL CIERRE DE D
--   Gallo 70 · Cubetazo gallo alcanza para 11 · Gallo lata 19
-- PARA REVISAR (día D): 4 elementos (casos 5, 6, 7 y 9)
-- =====================================================================

BEGIN;

DO $guarda$
BEGIN
  IF EXISTS (SELECT 1 FROM public.inventario_producto)
     OR EXISTS (SELECT 1 FROM public.auth_user) THEN
    RAISE EXCEPTION 'casos_referencia.sql solo se carga en una base de pruebas vacía. Esta base ya tiene datos: no se cambia nada.';
  END IF;
END
$guarda$;

-- ---------------------------------------------------------------------
-- Usuarios. `password` no es una contraseña real: con ese valor Django
-- no deja entrar. `mesero1` no tiene nombre ni apellido a propósito: en
-- los reportes debe salir su usuario.
-- ---------------------------------------------------------------------
INSERT INTO public.auth_user
  (id, password, last_login, is_superuser, username, first_name, last_name, email, is_staff, is_active, date_joined)
VALUES
  (1, '!sin-acceso', NULL, false, 'ana',     'Ana',    'López', '', false, true, '2026-01-05 09:00:00-06'),
  (2, '!sin-acceso', NULL, false, 'mesero1', '',       '',      '', false, true, '2026-01-05 09:00:00-06'),
  (3, '!sin-acceso', NULL, false, 'carlos',  'Carlos', 'Pérez', '', false, true, '2026-01-05 09:00:00-06');

INSERT INTO public.inventario_categoria (id, nombre, activo) VALUES
  (1, 'Cervezas',   true),
  (2, 'Cubetazos',  true),
  (3, 'Preparadas', true);

INSERT INTO public.inventario_producto
  (id, nombre, precio_venta_actual, activo, creado_en, categoria_id, producto_base_id, factor_equivalencia)
VALUES
  (1, 'Gallo',          20.00,  true, '2026-01-05 09:00:00-06', 1, NULL, 1),
  (2, 'Gallo lata',     15.00,  true, '2026-01-05 09:00:00-06', 1, NULL, 1),
  (3, 'Cubetazo gallo', 150.00, true, '2026-01-05 09:00:00-06', 2, 1,    6),
  (4, 'Michelada',      35.00,  true, '2026-01-05 09:00:00-06', 3, NULL, 1);

-- ---------------------------------------------------------------------
-- Compras del día D−1
-- ---------------------------------------------------------------------
INSERT INTO public.inventario_lotecompra
  (id, fecha, cantidad, costo_unitario, proveedor, notas, creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
VALUES
  (1, '2026-11-17', 100, 12.00, 'Distribuidora de ejemplo', NULL, '2026-11-17 15:00:05-06', 1, 1,
   '00000000-0000-4000-8000-0000000000c1', '2026-11-17 15:00:00-06', false),
  (2, '2026-11-17', 24,  9.00,  'Distribuidora de ejemplo', NULL, '2026-11-17 15:02:05-06', 1, 2,
   '00000000-0000-4000-8000-0000000000c2', '2026-11-17 15:02:00-06', false);

-- ---------------------------------------------------------------------
-- Salidas del día D (ventas, merma y ajustes confirmados)
-- La venta 7 (3 Michelada) no está: se eliminó (caso 6).
-- ---------------------------------------------------------------------
INSERT INTO public.inventario_movimientosalida
  (id, fecha, tipo, cantidad, precio_venta_unitario, costo_unitario_snapshot, motivo,
   creado_en, registrado_por_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
VALUES
  -- Caso 8: sobrante de 2 Gallo confirmado. Lleva la fecha y la hora DEL CONTEO;
  -- `creado_en` es cuando se confirmó.
  (1, '2026-11-18', 'ajuste', -2, NULL, 12.00,
   'Ajuste confirmado por revisión de la discrepancia #1 (conteo físico #1)',
   '2026-11-18 10:10:00-06', 3, 1, '00000000-0000-4000-8000-0000000000a1', '2026-11-18 10:00:00-06', false),
  -- Caso 1: venta de 10 Gallo a Q20 (costo Q12).
  (2, '2026-11-18', 'venta', 10, 20.00, 12.00, NULL,
   '2026-11-18 19:05:02-06', 2, 1, '00000000-0000-4000-8000-0000000000a2', '2026-11-18 19:05:00-06', false),
  -- Caso 2: venta de 2 Cubetazo gallo a Q150 (costo del paquete Q72 = 6 × Q12).
  (3, '2026-11-18', 'venta', 2, 150.00, 72.00, NULL,
   '2026-11-18 20:15:02-06', 2, 3, '00000000-0000-4000-8000-0000000000a3', '2026-11-18 20:15:00-06', false),
  -- Caso 3: merma de 4 Gallo.
  (4, '2026-11-18', 'merma', 4, NULL, 12.00, 'quebradas',
   '2026-11-18 20:40:02-06', 1, 1, '00000000-0000-4000-8000-0000000000a4', '2026-11-18 20:40:00-06', false),
  -- Caso 4: faltante de 6 Gallo confirmado.
  (5, '2026-11-18', 'ajuste', 6, NULL, 12.00,
   'Ajuste confirmado por revisión de la discrepancia #2 (conteo físico #2)',
   '2026-11-18 21:10:00-06', 3, 1, '00000000-0000-4000-8000-0000000000a5', '2026-11-18 21:00:00-06', false),
  -- Caso 7: venta de 5 Gallo lata a Q15 (costo Q9) con el reloj del equipo adelantado:
  -- el equipo dijo 23:45 y el servidor la recibió a las 21:30.
  (6, '2026-11-18', 'venta', 5, 15.00, 9.00, NULL,
   '2026-11-18 21:30:00-06', 2, 2, '00000000-0000-4000-8000-0000000000a6', '2026-11-18 23:45:00-06', true);

-- ---------------------------------------------------------------------
-- Conteos físicos del día D
-- ---------------------------------------------------------------------
INSERT INTO public.inventario_conteofisico
  (id, fecha, cantidad_contada, notas, creado_en, registrado_por_id, ajuste_generado_id, producto_id, uuid, ocurrido_en, reloj_sospechoso)
VALUES
  (1, '2026-11-18', 102, NULL, '2026-11-18 10:00:03-06', 3, 1,    1, '00000000-0000-4000-8000-0000000000f1', '2026-11-18 10:00:00-06', false),
  (2, '2026-11-18', 70,  NULL, '2026-11-18 21:00:03-06', 3, 5,    1, '00000000-0000-4000-8000-0000000000f2', '2026-11-18 21:00:00-06', false),
  (3, '2026-11-18', 67,  NULL, '2026-11-18 23:30:03-06', 3, NULL, 1, '00000000-0000-4000-8000-0000000000f3', '2026-11-18 23:30:00-06', false),
  (4, '2026-11-18', 18,  NULL, '2026-11-18 23:35:03-06', 3, NULL, 2, '00000000-0000-4000-8000-0000000000f4', '2026-11-18 23:35:00-06', false);

-- ---------------------------------------------------------------------
-- Diferencias de esos conteos
-- ---------------------------------------------------------------------
INSERT INTO public.inventario_discrepanciainventario
  (id, contado, teorico_al_conteo, diferencia, estado, requiere_revision, teorico_recalculado,
   diferencia_recalculada, motivo_revision, cantidad_confirmada, nota_resolucion, resuelta_en,
   creado_en, ajuste_id, conteo_id, producto_id, resuelta_por_id)
VALUES
  -- Caso 8: sobrante de 2, resuelto con ajuste −2.
  (1, 102, 100, 2,  'resuelta',   false, NULL, NULL, '', -2,   '',
   '2026-11-18 10:10:00-06', '2026-11-18 10:00:03-06', 1,    1, 1, 3),
  -- Caso 4: faltante de 6, resuelto con ajuste +6.
  (2, 70,  76,  -6, 'resuelta',   false, NULL, NULL, '', 6,    '',
   '2026-11-18 21:10:00-06', '2026-11-18 21:00:03-06', 5,    2, 1, 3),
  -- Caso 5: faltante de 3, todavía sin revisar.
  (3, 67,  70,  -3, 'pendiente',  false, NULL, NULL, '', NULL, '',
   NULL,                     '2026-11-18 23:30:03-06', NULL, 3, 1, NULL),
  -- Caso 9: faltante de 1 Gallo lata, descartado.
  (4, 18,  19,  -1, 'descartada', false, NULL, NULL, '', 0,    'Se contó mal: sí estaban las 19.',
   '2026-11-18 23:50:00-06', '2026-11-18 23:35:03-06', NULL, 4, 2, 1);

-- ---------------------------------------------------------------------
-- Caso 6: la venta 7 (3 Michelada a Q35 = Q105) eliminada por Ana a las
-- 23:48. `datos_anteriores` tiene la forma de services.snapshot_registro().
-- Ojo: en UTC esa hora ya es el día 19; el reporte la cuenta en el 18.
-- ---------------------------------------------------------------------
INSERT INTO public.inventario_correccionhistorial
  (id, tipo_registro, registro_id, accion, datos_anteriores, datos_nuevos, motivo, fecha, realizado_por_id)
VALUES
  (1, 'MovimientoSalida', 7, 'eliminacion',
   '{
      "id": 7,
      "ocurrido_en": "2026-11-19T04:00:00+00:00",
      "reloj_sospechoso": false,
      "uuid": "00000000-0000-4000-8000-0000000000a7",
      "producto": 4,
      "fecha": "2026-11-18",
      "tipo": "venta",
      "cantidad": 3,
      "precio_venta_unitario": "35.00",
      "costo_unitario_snapshot": "0.00",
      "motivo": null,
      "registrado_por": 2,
      "creado_en": "2026-11-19T04:00:02+00:00",
      "producto_nombre": "Michelada",
      "registrado_por_username": "mesero1"
    }'::jsonb,
   NULL, 'Se registró dos veces.', '2026-11-18 23:48:00-06', 1);

COMMIT;
