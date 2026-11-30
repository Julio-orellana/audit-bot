# 003 · Tareas

Marca `[x]` al terminar. Entre paréntesis, el criterio que cubre cada tarea.

## Preparación (fase 0)

- [ ] T1. Crear el proyecto de OpenAI con límite de gasto mensual y una clave restringida a ese proyecto.
- [ ] T2. Pedir a los dueños su lista de preguntas (para el banco).
- [ ] T3. Obtener los chat id de los dos dueños con `getUpdates`, antes de configurar el webhook.

## Construcción

- [x] T4. `fechas.ts` con los vectores compartidos `pruebas/fechas.json` (CA-7). Hecha por Codex en el PR #1.
- [x] T5. `consultas.ts`: carga de los `.sql` y traductor de parámetros, con pruebas.
- [x] T6. Las 6 herramientas con esquemas estrictos y límite de 20 filas. Las conecta al modelo `pregunta.ts` (T9 a T12).
- [x] T7. `index.ts`: secreto, duplicados, autorización, 200 inmediato (CA-1, CA-2, CA-3).
- [x] T8. `topes.ts` con KV: gasto diario y mensajes por chat (CA-9, CA-10). El costo real se suma con `sumarGasto` desde T9.
- [x] T9. `modelo/`: interfaz común y dos adaptadores por `fetch` —OpenAI (Responses API, `store: false`) y Anthropic (Messages API)—, elegidos con `MODELO_PROVEEDOR` y `MODELO_ID`. Herramientas con esquema estricto, hasta 3 rondas con llamadas en paralelo, 15 s por petición y 25 s en total, y costo con `usage` × precios. **Cambio:** `modelo/` en lugar de `openai.ts` (spec R2 pide los dos proveedores). Conectado en `index.ts` y `pregunta.ts` con `sendChatAction`, Hyperdrive, partición y registro con tokens y costo. Fuera de tiempo con datos en mano (no solo de `buscar_productos`): la plantilla con su aviso, no la falla fija (spec R3).
- [x] T10. `guarda_cifras.ts` (CA-5): extrae y normaliza todos los números de la respuesta (también en palabras) y los busca en los resultados y en la pregunta; si falta uno, registra `cifra_sin_respaldo` y responde con `plantilla.ts`, armada solo con los resultados. Desde el PR de `cc/003-modelo-2`, cada cifra se busca solo en los campos de su tipo (`campos.ts`, plan §5).
- [x] T11. `textos.ts`: instrucciones y respuestas fijas; pedidos de escritura (CA-6). Incluye las pistas del diccionario por pregunta y la limpieza de palabras prohibidas y de markdown antes de enviar.
- [x] T12. Seguimiento con `ultima:<chat>` (CA-15): solo función y parámetros, 15 minutos (`seguimiento.ts`). Aclaraciones con `aclaracion:<chat>`: las opciones como llamadas, 10 minutos (`aclaracion.ts`, plan §6).
- [x] T13. `registro.ts` y prueba de que no hay texto en los registros (CA-11).
- [x] T14. Partir mensajes largos (CA-14).

## Configuración y prueba

- [ ] T15. Configuración de Hyperdrive con el rol lector y la caché desactivada; namespace KV `ESTADO`; secretos.
- [ ] T16. Desplegar en un Worker de prueba con un bot de Telegram de prueba.
- [x] T17. `banco/preguntas.json` con ≥ 30 preguntas y lo esperado (CA-4). Son 84 casos del banco núcleo (~80 de `banco-preguntas.md`), con `esquema.json`, `catalogo.json` sintético, `sinonimos.ts` y el ejecutor `npm run banco`. Con `--modelo=real` y `--modelo-id` usa el adaptador verdadero (`bot/README.md`); la CI sigue con los modelos falsos.
- [ ] T18. Correr el banco con `gpt-6-luna` y, si hace falta, con `gpt-6.1-terra`; elegir y registrar (CA-4, CA-5, CA-12, CA-13).
- [ ] T19. Prueba cruzada: el resumen de «ayer» contra el PDF (CA-8).
- [ ] T20. Producción: `setWebhook` con `secret_token`, primero solo con el chat de Julio y después con los dueños.
- [ ] T21. Una semana de monitoreo: `getWebhookInfo`, gasto diario y errores; registrar en `resultados.md`.

## Sprint 2

- [ ] T22. La semana antepasada como período propio (decisión de Julio, 30/11). Hoy no hay un tipo para ella sola: `resumen(semana_pasada)` la trae en `periodo_anterior`, y las demás consultas no pueden pedirla. Toca `periodo` (CONTRATO §4.2), `fechas.ts` con sus vectores, los esquemas de las herramientas, `sinonimos.ts` y el banco (`banco-preguntas.md` §3).
