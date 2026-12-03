# 001 · Tareas

Marca `[x]` al terminar. Entre paréntesis, el criterio de aceptación que cubre cada tarea.

## Antes de escribir SQL

- [x] T0. Leer `models.py` y las migraciones 0001–0016 y confirmar tablas y columnas (`plan.md` §1).
- [ ] T1. Julio confirma que `~/Desktop/audit-app` es la copia vigente y decide qué hacer con `audit-app 2`.
- [x] T2. (25/11: D1 = A provisional, D2 = B, D3 = A) Julio decide D1, D2 y D3 (`plan.md` §2). Si D2 = B, actualizar CONTEXTO §4.6 y `tech-stack.md`.
- [ ] T3. Preguntar a los dueños cómo cuentan «el día» cuando el bar cierra después de medianoche (alimenta D1).
- [ ] T4. Julio genera `pg_dump --schema-only --no-owner --no-privileges` de Neon → `db/fixtures/esquema_audit_app.sql`. Comprobar que no tenga ningún `COPY` ni `INSERT`.

## Construcción (local, sin Neon)

- [x] T5. Base de pruebas local (Postgres 16 en Docker o en el servicio de CI) cargada con `esquema_audit_app.sql`. **Cambio:** Postgres 18, como Neon; la arma `db/pruebas/conftest.py`.
- [x] T6. `db/fixtures/casos_referencia.sql` con los 9 casos de `spec.md` §6.
- [x] T7. `db/reportes.sql` versión 1.0.0 (vistas o funciones, según D2) con el contrato de `plan.md` §3.
- [x] T8. `pruebas/test_vistas.py`: idempotencia, casos de referencia, cuadre diario y columnas prohibidas (CA-1, CA-5, CA-6, CA-7). **Cambio:** están en `db/pruebas/test_reportes_*.py` (la carpeta `pruebas/` es de Codex) y cubren además CA-2, CA-8, CA-11 y el ensayo local de CA-3, CA-4 y la reversión.
- [x] T9. `db/consultas/*.sql` y el traductor de parámetros de Python, con pruebas. **Hecho (28/11):** las 15 consultas de `CONTRATO.md` §3 y el traductor en `reporte/consultas.py`. Pruebas en `reporte/pruebas/test_consultas.py` (sin base) y `db/pruebas/test_consultas_*.py` (columnas y tipos del contrato, casos de referencia y reglas). **Pendiente:** el `EXPLAIN (ANALYZE)` de las consultas nuevas en la rama (CA-9). **Resuelto (29/11, A05):** `con_inventario` de `existencias.sql` ya no se reconstruye; sale de `existencias().con_compras` (contrato 1.1.0).
- [x] T10. `db/verificacion/huella.sql` (CA-2) y `db/verificacion/comparar_con_audit_app.py` (CA-3, CA-4), con la comprobación de rama esperada y la sesión de solo lectura. **Cambio:** se agrega `db/verificacion/permisos_fuera_de_reportes.sql`.

## En Neon

- [x] T11. Crear la rama `respaldo-pre-reportes-AAAAMMDD` desde `main` (CA-10). **Hecho (25/11):** `respaldo-pre-reportes-20261125`.
- [x] T12. Crear la rama `prueba-reportes` y en ella: huella → `reportes.sql` ×2 → huella (CA-1, CA-2). **Hecho (25/11):** se aplicó una vez en la rama (la doble aplicación la cubre CI); huella antes = después en los 5 catálogos y md5 de los 9 cuerpos = archivo.
- [x] T13. Ejecutar la comparación de `plan.md` §5 con `audit-app 2`: 0 diferencias (CA-3, CA-4). **Hecho (25/11):** 104 productos; día, semana, mes e historial con 0 diferencias. El script se corrigió para reconocer el backend propio `inventario.db_backend`.
- [ ] T14. Ejecutar `db/rol-solo-lectura.sql` en la rama y probar como `reportes_lector` (CA-8). **Avance (25/11):** ejecutado; EXECUTE en las 9 funciones, nada fuera de `reportes`. Falta conectarse como el lector (cuando Julio ponga la contraseña).
- [x] T15. `EXPLAIN (ANALYZE)` de cada consulta sobre 31 días (CA-9). **Hecho (25/11, rama):** entre 1 y 5 ms (`resumen_diario` 4.8, `para_revisar` 3.6, `ventas` 2.9, `existencias` 1.2).
- [ ] T16. Ensayo de migración de `plan.md` §7.3 (CA-11).
- [ ] T17. Ensayo de reversión y huella otra vez idéntica (CA-10).
- [ ] T18. Producción: `reportes.sql` → `rol-solo-lectura.sql` → huella y prueba como lector. **Avance (25/11, con OK de Julio):** aplicado; huella antes = después, md5 de los 9 cuerpos = archivo, 0 dependencias sobre tablas, migración sigue en 0016. Falta la prueba como lector.
- [ ] T19. Borrar `prueba-reportes`; anotar fecha, versión y resultados en `spec/features/001-vistas-reportes/resultados.md`.
- [x] T20. No aplica (D2 = B). Si D2 = A: agregar al `DESARROLLO.md` de Audit App el paso «antes de publicar una versión con migraciones: `DROP SCHEMA reportes CASCADE`, actualizar, volver a aplicar `reportes.sql`».

## Auditoría A1 (29/11/2026) · contrato 1.1.0

Informe: `auditoria-a1.md`. Decisiones de Julio del 29/11/2026. Entre paréntesis, dónde quedó cada cosa.

### Corregido en el PR de `cc/001-correcciones-a1`

- [x] **A01** (alta). Las nueve funciones con `SET search_path = pg_catalog, pg_temp`; comprobación final de `reportes.sql`, `CONTRATO.md` §2 y CA-8 ajustados (`db/reportes.sql`, `test_reportes_ca8_seguridad.py`, `test_reportes_auditoria_a1.py`).
- [x] **A02** (media). El lector conserva, por PUBLIC, poder crear objetos grandes. `rol-solo-lectura.sql` lo avisa (paso 4.9, V8) y no lo toca; la propuesta para cerrarlo es la parte B de `db/endurecer-public.sql`, **sin aplicar: la decide Julio**. En Neon probablemente no se puede (hace falta ser superusuario).
- [x] **A03** (media). `rol-solo-lectura.sql` se detiene si el lector tiene membresías, atributos, objetos propios o permisos que no le tocan (paso 4).
- [x] **A04** (baja). Sin permisos por defecto para objetos futuros; `EXECUTE` por la firma de cada función. Volver a ejecutar el archivo quita los dos que dejó la versión anterior.
- [x] **A05** (media). `existencias()` agrega `con_compras`; `existencias.sql` la usa también para los derivados. La prueba que estaba como fallo esperado pasa. Cierra el pendiente de T9.
- [x] **A06** (alta). En las correcciones de un conteo, `cantidad_contada` se lee como `cantidad` en los dos lados (edición 8 → 5 y eliminación).
- [x] **A07** (media). Cada clave del detalle de una corrección solo admite su clase de valor; lo compuesto sale nulo y el resto se conserva.
- [x] **A08** (media). `corte_datos().ultimo_en_servidor` cuenta `resuelta_en`. `CONTRATO.md` §2.8.
- [x] **A09** (alta). **No se corrige en SQL** (no hay columnas para distinguir el recálculo de la decisión de la persona). Cambia la frase del PDF en `reporte/textos.py`: «En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo se confirmaron 2. Lo cerró Ana López.» La frase del bot la cambió otra sesión (PR #21, `bot/src/plantilla.ts`).
- [x] **A12** (baja). Conversión segura a `integer`: se valida el rango, no solo los dígitos.
- [x] **A13** (baja). «Alcanza para» con cociente entero exacto (`div` y `mod`), igual que el `//` de Python.
- [x] **A19** (baja). El encabezado de `rol-solo-lectura.sql` ya no promete que el lector solo entra a esta base; lo avisa (paso 4.9, V8). Cerrarlo es por base y lo explica la parte C de `db/endurecer-public.sql`.
- [x] `db/migraciones/1.1.0.sql` y `db/migraciones/1.1.0-reversion.sql`, con sus pruebas (`test_reportes_migracion.py`). Orden de aplicación en `plan.md` §7.1.

### Para después (no entran en 1.1.0)

- [ ] **A10** (baja). Un porcentaje de `resumen_comparado.sql` fuera de `integer` hace fallar la consulta entera. Falta acordar cómo se informa un porcentaje extremo.
- [ ] **A11** (baja). Importes que caben en las columnas de Audit App pueden desbordar `numeric(14,2)` en ventas, pérdidas, resumen y correcciones.
- [ ] **A14** (baja). Una discrepancia a más de cinco niveles de derivados se valora en Q0.00 aunque su producto base tenga compras.
- [ ] **A15** (media). `registros_tardios.sql` y `confirmadas_despues.sql` leen toda la historia para una ventana corta. (La parte de `existencias.sql` quedó resuelta con A05.)
- [ ] **A16** (nota). Una lectura abierta retiene un bloqueo que hace esperar a algunas migraciones: precisar la garantía de D2 y el tiempo de espera del migrador.
- [ ] **A17** (nota). La versión de `info()` no detecta por sí sola una migración incompatible de Audit App: separar en la documentación versión del contrato y compatibilidad del esquema.
- [ ] **A18** (nota). `resumen_por_dia.sql` acepta más de 366 días y falla con fechas infinitas: validar los parámetros del calendario.

### En Neon (lo hace Claude en el chat; Julio repite la comparación)

- [ ] T21. Rama de prueba: huella → `db/migraciones/1.1.0.sql` → huella → `db/rol-solo-lectura.sql` (`plan.md` §7.1, pasos 1 a 6 y 8).
- [ ] T22. Julio: comparación con Audit App sobre la rama, 0 diferencias (CA-3, CA-4; §7.1, paso 7).
- [ ] T23. Producción: lo mismo, con el OK de Julio (§7.1, paso 9). **Antes de fusionar el PR.**
- [ ] T24. Fusionar el PR, publicar el bot y borrar la rama de prueba (§7.1, pasos 10 y 11).
- [ ] T25. Julio decide sobre `db/endurecer-public.sql` (parte A, parte B o ninguna).

## Reportes 1.2.0 (3/12/2026) · función `compras` para el aviso de inventario bajo (006)

Sesión J1. Lo pide el plan de 006 §1. Orden de aplicación en `plan.md` §7.2.

### Hecho en el PR de `cc/001-sql-120`

- [x] T26. `reportes.compras(desde timestamptz)` en `db/reportes.sql`: una fila por lote con `creado_en > desde`, con `existencias_despues` según la regla de `existencias()` cortada en el instante del lote (empates de `ocurrido_en` por `id`; el lote de un derivado va en unidades de su base y no suma). `info()` dice 1.2.0. Las otras ocho funciones no cambian ni una letra. `CONTRATO.md` §2.9.
- [x] T27. `db/consultas/compras_desde.sql`, con `siguiente_desde` (el cursor en texto, sin perder microsegundos). `CONTRATO.md` §3.17 y cambio n.º 16.
- [x] T28. `db/migraciones/1.2.0.sql` y `db/migraciones/1.2.0-reversion.sql`, con el modelo de la 1.1.0: una transacción que comprueba que llegó entera, paso 0 con los md5 de la 1.1.0, comprobación final con los de la 1.2.0, y el lector conserva lo suyo y gana `compras`. `db/rol-solo-lectura.sql` da `EXECUTE` en las diez.
- [x] T29. Pruebas en `db/pruebas`: `test_reportes_compras.py` (la función, la consulta y `db/verificacion/compras_contra_existencias.sql`) y `test_reportes_migracion_1_2_0.py` (migración desde la 1.1.0, reversión, reaplicación, huella de Audit App y los diez cuerpos contra `reportes.sql`). `test_reportes_migracion.py` (1.1.0) parte ahora de la reversión de la 1.2.0.

### Pendiente en otras sesiones (J1 no podía tocar `reporte/` ni `bot/`)

- [ ] **T30. Comprobación de versión menor (duda 7 de la sesión D; plan de 006 §1, «D-7»).** Hoy `reporte/datos.py` (`abrir()`) y `bot/src/consultas.ts` (`base_version_incompatible`) solo comprueban la versión **mayor** de `reportes.info()`. Falta que cada pieza declare la versión menor mínima que necesitan sus consultas y que, si la base es de la misma versión mayor pero de una menor más vieja, se detenga antes de leer con este texto exacto, donde X es la versión de la base e Y la que pide el código:

  > la base está en reportes X; este código necesita Y

  Ejemplo: «la base está en reportes 1.1.0; este código necesita 1.2.0».
  - Una base con una menor **más nueva** que la pedida sigue pasando (`CONTRATO.md` §5: el código anterior funciona con la base nueva).
  - `reporte/` necesita hoy 1.1.0 (`existencias.sql` lee `con_compras`); `bot/` necesitará 1.2.0 cuando la revisión de inventario use `compras_desde.sql`.
  - Con sus pruebas en `reporte/pruebas/` y `bot/pruebas/`, y un renglón en `CONTRATO.md` §5, que hoy dice «Las piezas solo comprueban la versión mayor».
  - [x] Parte de `bot/` (sesión O, 3/12/2026): `VERSION_NECESARIA` en `bot/src/consultas.ts`, hoy 1.2.0.
  - [ ] Parte de `reporte/` y el renglón de `CONTRATO.md` §5.
- [ ] T31. Columnas de `compras_desde.sql` y `ventas_por_dia.sql`.
  - [x] Sesión del Worker de 006 (3/12/2026): `compras_desde` en `bot/src/consultas.ts`; en `bot/src/campos.ts`, `lote_id` y `siguiente_desde` (`interno`) y `cantidad_base` y `existencias_despues` (`cantidad`). Las siete de `ventas_por_dia.sql` ya tenían su tipo; `bot/pruebas/campos.test.ts` comprueba las dos listas.
  - [ ] Pasar a tablas las listas de columnas de `CONTRATO.md` §2.9, §3.16 y §3.17 (esa sesión no podía tocar `db/`).

### En Neon (lo hace Claude en el chat; Julio repite la comparación)

- [ ] T32. Rama de prueba: huella → `db/migraciones/1.2.0.sql` → huella → comprobaciones → `db/rol-solo-lectura.sql` (`plan.md` §7.2, pasos 1 a 6 y 8).
- [ ] T33. Julio: comparación con Audit App sobre la rama, 0 diferencias (§7.2, paso 7).
- [ ] T34. Producción: lo mismo, con el OK de Julio (§7.2, paso 9).
- [ ] T35. Fusionar el PR y borrar la rama de prueba (§7.2, pasos 10 y 11).
