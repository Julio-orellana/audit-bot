# 006 · Plan

## 1. Datos (SQL 1.2.0, sesión J1)

Función nueva `reportes.compras(desde timestamptz)`:
- `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp` y cuerpo en texto, como las demás;
- una fila por lote de compra con `creado_en > desde`.

| Columna | Qué es |
| --- | --- |
| `lote_id` | |
| `producto_id`, `producto_base_id`, `producto_base` | |
| `cantidad_base` | La cantidad del lote, en unidades de su base |
| `ocurrido_en`, `creado_en` | |
| `existencias_despues` | Existencias de la base justo después del lote: todas las compras con (`ocurrido_en`, `id`) ≤ las del lote, menos todas las salidas con `ocurrido_en` ≤ el `ocurrido_en` del lote, con la regla de `existencias()` |

Va con su consulta compartida `db/consultas/compras_desde.sql`, el EXECUTE para `reportes_lector`, la migración `db/migraciones/1.2.0.sql` con su reversión, y la comprobación de versión menor (D-7). Claude la aplica en la rama de prueba y en producción.

## 2. Revisión (Worker, sesión O)

- **Cron:** `5 16,19,22-23,0-8 * * *` (UTC), que en Guatemala es 10:05 a. m., 1:05 p. m. y cada hora de 4:05 p. m. a 2:05 a. m. Va en `[env.produccion.triggers]`, junto al `47 12 * * *` del reporte. `scheduled()` distingue por `event.cron`: el del reporte despacha el flujo y el de alertas revisa el inventario. Si cambia el horario, solo se edita esta línea.
- **KV:**
  - `inventario:cursor`: el último `creado_en` revisado;
  - `inventario:prod:<base_id>`: `{lote_id, referencia, avisado20, avisado0}`.
- **En cada revisión:**
  1. `compras(cursor)`: por cada base con un lote nuevo, `referencia = existencias_despues` del último lote, y los avisos se vuelven a armar.
  2. `existencias.sql` de las bases armadas.
  3. Avisa si `existencias × 5 ≤ referencia` (20 %) o si `existencias ≤ 0`.
  4. Un mensaje por revisión a `TELEGRAM_CHAT_IDS` y, si `ALERTAS_COPIA_ADMIN = "true"` (por defecto, en esta fase), también a `TELEGRAM_CHAT_ID_ADMIN`, sin repetir un mismo chat.
  5. Guarda el estado.
- **Primera ejecución:** el cursor arranca en la hora actual (R2).
- **Falla:** aviso fijo a `TELEGRAM_CHAT_ID_ADMIN`; el cursor no avanza.
