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
- [x] T10. `guarda_cifras.ts` (CA-5): extrae y normaliza todos los números de la respuesta (también en palabras) y los busca en los resultados y en la pregunta; si falta uno, registra `cifra_sin_respaldo` y responde con `plantilla.ts`, armada solo con los resultados. Desde el PR de `cc/003-modelo-2`, cada cifra se busca solo en los campos de su tipo (`campos.ts`, plan §5). Desde T22 (A2-01), la pregunta solo respalda el mismo dato con su tipo.
- [x] T11. `textos.ts`: instrucciones y respuestas fijas; pedidos de escritura (CA-6). Incluye las pistas del diccionario por pregunta y la limpieza de palabras prohibidas y de markdown antes de enviar.
- [x] T12. Seguimiento con `ultima:<chat>` (CA-15): solo función y parámetros, 15 minutos (`seguimiento.ts`). Aclaraciones con `aclaracion:<chat>`: las opciones como llamadas, 10 minutos (`aclaracion.ts`, plan §6). Desde T22: parámetros efectivos (A2-03), opciones ejecutables (A2-07), activación tras la entrega (A2-08) y pregunta escrita por el servidor (A2-16).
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

## Auditoría de seguridad A2 (29/11/2026)

Se auditó el Worker antes de abrirlo a los dueños: 16 hallazgos, A2-01 a A2-16. El informe se publica después de corregir. Decisiones de Julio del 29/11/2026.

- [x] T22. Corregir los hallazgos decididos, cada uno con sus pruebas en `bot/pruebas/auditoria_a2.test.ts`:
  - [x] A2-01. Guarda de cifras: un número de la pregunta solo respalda ese mismo dato, con su tipo; los metadatos de un error no respaldan nada (spec R1, plan §5).
  - [x] A2-02. La guarda revisa exactamente el texto que se envía.
  - [x] A2-03. El seguimiento guarda solo parámetros efectivos y validados; lo anterior se descarta al leer (plan §6).
  - [x] A2-05. Reserva del gasto antes de llamar al modelo, un cargo por pregunta y costo desconocido por su cota (spec R4, plan §6).
  - [x] A2-06. `funcion` del registro es una lista cerrada (spec R5).
  - [x] A2-07. Una opción de aclaración se valida como se va a ejecutar, y las opciones hablan de lo mismo.
  - [x] A2-08. Una aclaración queda activa solo después de entregarse.
  - [x] A2-09. Tope de bytes del cuerpo antes de interpretarlo, y de caracteres de lo que va al modelo.
  - [x] A2-11. Lo básico: el envío a Telegram usa el tiempo que queda del plazo, no 10 s nuevos (spec R3).
  - [x] A2-12. `.gitignore` cubre los secretos locales por entorno.
  - [x] A2-13. `wrangler` fijado con versión exacta; el README usa el instalado.
  - [x] A2-14. El validador del update exige el mensaje completo.
  - [x] A2-15. Con el cupo agotado, un mensaje descartado no escribe en KV.
  - [x] A2-16. Sin ninguna herramienta ejecutada, el texto es del servidor: intenciones cerradas y respuesta fija (spec §3).
  - [x] A2-04, mitigación sin Durable Objects: admisión en el orden más seguro, cargos que no se pisan, y el riesgo residual escrito en plan §6 con sus pruebas.
- [ ] T23. **Sprint 2 · A2-04 con Durable Objects.** Admisión, contadores y cargos con operaciones atómicas: el update como clave idempotente, distinguir un trabajo admitido de uno terminado y consumir una aclaración una sola vez. Al hacerlo, cambiar las pruebas «riesgo residual documentado» de `auditoria_a2.test.ts`.
- [ ] T24. **Sprint 2 · A2-10.** Acotar en SQL el detalle que hoy se recorta en el Worker (pérdidas, ventas por categoría, presentaciones por base, pendientes), sin perder los totales. Cambia consultas compartidas con el PDF: se hace junto con `db/` y `reporte/`.
- [ ] T25. **Sprint 2 · lo que quedó fuera de «lo básico».** De A2-11: llevar el vencimiento también a las operaciones de KV y a la base, y reanudar una entrega de varios trozos. De A2-05: comprobar al arrancar que los precios son los del modelo elegido. De A2-16: decidir si una respuesta con todas las herramientas en error también pasa a texto del servidor por código.
- [ ] T26. **Sprint 2 · la semana antepasada como período propio** (decisión de Julio, 30/11). Hoy no hay un tipo para ella sola: `resumen(semana_pasada)` la trae en `periodo_anterior`, y las demás consultas no pueden pedirla. Toca `periodo` (CONTRATO §4.2), `fechas.ts` con sus vectores, los esquemas de las herramientas, `sinonimos.ts` y el banco (`banco-preguntas.md` §3).
