# 006 · Tareas

## J1 · SQL (Claude Code)
- [x] T1. `reportes.compras(desde)` y `db/consultas/compras_desde.sql` (reportes 1.2.0; detalle en 001 `tasks.md`, T26 a T29).

## O · Worker (Claude Code)
- [x] T2. Copiar spec y plan a `spec/features/006-inventario-bajo/`.
- [x] T3. `bot/src/inventario_bajo.ts`: referencia por carga, los dos avisos, un mensaje por revisión, cursor y estado en KV, aviso fijo a Julio si falla.
- [x] T4. `scheduled()` según `event.cron` y el cron nuevo en `[env.produccion]`. La variable de la copia a Julio se quitó el 3/12/2026: los avisos van solo a `TELEGRAM_CHAT_IDS`.
- [x] T5. Pruebas contra Postgres (`bot/pruebas/inventario_bajo.test.ts`): CA-1 a CA-7, lote atrasado, cursor con microsegundos, dos lotes en una revisión, fallas y destinos.
- [x] T6. `bot/README.md`: a quién le llegan los avisos y cómo cambiar el horario.

## Entrega
- [ ] T7. Julio: desplegar producción y comprobar el primer aviso.
- [x] T8. Sin copia a Julio: la variable ya no existe (3/12/2026).

## Precisiones al construir (3/12/2026)

- **Lote atrasado** (decisión de Julio): un lote que pasó antes que el de referencia y llegó después no cambia la referencia de lote. Suma su cantidad a la referencia. Los avisos enviados no se repiten, salvo que el producto vuelva a quedar por encima del umbral. Si llega en la misma revisión que uno más reciente no se suma: `existencias_despues` ya lo incluye.
- **Estado por producto.** Además de lo del plan §2, `inventario:prod:<base_id>` guarda la hora y la cantidad del lote de referencia, y el último lote que se tomó en cuenta. Con eso, repetir una revisión que falló no suma dos veces un lote.
- **De más del 20 % a 0 entre dos revisiones:** sale solo AGOTADO. El de INVENTARIO BAJO de esa carga ya no sale.
- **Si el aviso no le llega a ningún dueño,** no se guarda nada y la próxima revisión lo manda. Si le llega a unos y a otros no, no se repite a los que ya lo tienen: Julio recibe un texto fijo.
- **No son cargas:** un lote de 0 unidades ni el de una presentación (no suma a su base, `CONTRATO.md` §2.9).

## Correcciones de la auditoría A4b (3/12/2026)

- [x] T9. Una sola lista de destinatarios: los avisos van solo a `TELEGRAM_CHAT_IDS` (hallazgo 01).
- [x] T10. `db/consultas/inventario_bajo.sql`, con su sección en `CONTRATO.md` (§3.20) y sus pruebas (`db/pruebas/test_consultas_inventario_bajo.py`): carga vigente, referencia, porcentaje y nivel (hallazgos 03 y 06).
- [x] T11. Ventana de 24 horas hacia atrás, cuenta por `lote_id` y revisión completa diaria (hallazgo 02). Diseño y límites en `plan.md` §2.4.
- [x] T12. Estado de entrega por carga, umbral y destinatario; reintento solo de lo pendiente; entrega incierta sin duplicar (hallazgo 04).
- [x] T13. Estado en dos claves fijas de KV: 2 lecturas y hasta 2 escrituras por revisión, sin `list` (hallazgo 05).
- [x] T14. El registro lleva evento, duración y causa, por `registrar()`; sin conteos (hallazgo 12).
- [x] T15. La primera revisión toma las cargas de las últimas 24 horas y avisa en esa misma revisión (R2; decisión de Julio, 3/12/2026).

Las precisiones de arriba sobre el estado por producto y sobre a quién no se le repite quedaron reemplazadas por `plan.md` §2.2 a §2.5.
