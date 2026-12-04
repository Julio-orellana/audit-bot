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
