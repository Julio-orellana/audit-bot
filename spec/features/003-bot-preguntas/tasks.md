# 003 · Tareas

Marca `[x]` al terminar. Entre paréntesis, el criterio que cubre cada tarea.

## Preparación (fase 0)

- [ ] T1. Crear el proyecto de OpenAI con límite de gasto mensual y una clave restringida a ese proyecto.
- [ ] T2. Pedir a los dueños su lista de preguntas (para el banco).
- [ ] T3. Obtener los chat id de los dos dueños con `getUpdates`, antes de configurar el webhook.

## Construcción

- [x] T4. `fechas.ts` con los vectores compartidos `pruebas/fechas.json` (CA-7). Hecha por Codex en el PR #1.
- [x] T5. `consultas.ts`: carga de los `.sql` y traductor de parámetros, con pruebas.
- [x] T6. Las 6 herramientas con esquemas estrictos y límite de 20 filas. Todavía no se conectan al modelo (T9 a T12).
- [x] T7. `index.ts`: secreto, duplicados, autorización, 200 inmediato (CA-1, CA-2, CA-3).
- [x] T8. `topes.ts` con KV: gasto diario y mensajes por chat (CA-9, CA-10). La suma del costo real se conecta en T9 (`sumarGasto`); hasta entonces el gasto queda en 0.
- [ ] T9. `openai.ts`: Responses API, `store: false`, máximo 3 rondas, tiempos límite y presupuesto de 25 s.
- [ ] T10. `guarda_cifras.ts` (CA-5).
- [ ] T11. `textos.ts`: instrucciones y respuestas fijas; pedidos de escritura (CA-6).
- [ ] T12. Seguimiento con `ultima:<chat>` (CA-15).
- [x] T13. `registro.ts` y prueba de que no hay texto en los registros (CA-11).
- [x] T14. Partir mensajes largos (CA-14).

## Configuración y prueba

- [ ] T15. Configuración de Hyperdrive con el rol lector y la caché desactivada; namespace KV `ESTADO`; secretos.
- [ ] T16. Desplegar en un Worker de prueba con un bot de Telegram de prueba.
- [x] T17. `banco/preguntas.json` con ≥ 30 preguntas y lo esperado (CA-4). Son 84 casos del banco núcleo (~80 de `banco-preguntas.md`), con `esquema.json`, `catalogo.json` sintético, `sinonimos.ts` y el ejecutor `npm run banco` (por ahora con modelos falsos; el adaptador real viene después).
- [ ] T18. Correr el banco con `gpt-6-luna` y, si hace falta, con `gpt-6.1-terra`; elegir y registrar (CA-4, CA-5, CA-12, CA-13).
- [ ] T19. Prueba cruzada: el resumen de «ayer» contra el PDF (CA-8).
- [ ] T20. Producción: `setWebhook` con `secret_token`, primero solo con el chat de Julio y después con los dueños.
- [ ] T21. Una semana de monitoreo: `getWebhookInfo`, gasto diario y errores; registrar en `resultados.md`.
