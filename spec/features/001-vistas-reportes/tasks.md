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
- [x] T9. `db/consultas/*.sql` y el traductor de parámetros de Python, con pruebas. **Hecho (28/11):** las 15 consultas de `CONTRATO.md` §3 y el traductor en `reporte/consultas.py`. Pruebas en `reporte/pruebas/test_consultas.py` (sin base) y `db/pruebas/test_consultas_*.py` (columnas y tipos del contrato, casos de referencia y reglas). **Pendiente:** `con_inventario` de `existencias.sql` se reconstruye porque ninguna función expone las compras (duda en el PR); el `EXPLAIN (ANALYZE)` de las consultas nuevas en la rama (CA-9).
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
