# 003 · Tareas

Marca `[x]` al terminar. Entre paréntesis, el criterio que cubre cada tarea.

## Preparación (fase 0)

- [ ] T1. Crear el proyecto de OpenAI con límite de gasto mensual y una clave restringida a ese proyecto.
- [ ] T2. Pedir a los dueños su lista de preguntas (para el banco).
- [ ] T3. Obtener los chat id de los dos dueños con `getUpdates`, antes de configurar el webhook.
  - [x] El de Julio. Evidencia: 002 `tasks.md`, T2 (25/11/2026).
  - [ ] Los de los dueños.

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
  - [x] KV, Hyperdrive y secretos de producción. Evidencia: los ids en `bot/wrangler.toml` (commit `be9bb67`) y 4 PDF pedidos al bot, con firma válida, en las ejecuciones de `pdf-a-pedido.yml` del 3 y 4/12/2026.
  - [ ] Comprobar el rol lector y la caché desactivada: se configuran en Cloudflare y en el repositorio no constan.
- [ ] T16. Desplegar en un Worker de prueba con un bot de Telegram de prueba.
- [x] T17. `banco/preguntas.json` con ≥ 30 preguntas y lo esperado (CA-4). Son 84 casos del banco núcleo (~80 de `banco-preguntas.md`), con `esquema.json`, `catalogo.json` sintético, `sinonimos.ts` y el ejecutor `npm run banco`. Con `--modelo=real` y `--modelo-id` usa el adaptador verdadero (`bot/README.md`); la CI sigue con los modelos falsos.
- [x] T18. Correr el banco con `gpt-6-luna` y, si hace falta, con `gpt-6.1-terra`; elegir y registrar (CA-4, CA-5, CA-12, CA-13). Evidencia: PR #28 (núcleo 84/84 y completo 178/181, cumple §8) y `MODELO_ID = "gpt-6-luna"` en producción (`bot/wrangler.toml`). CA-12 y CA-13 no constan en ese PR.
- [ ] T19. Prueba cruzada: el resumen de «ayer» contra el PDF (CA-8).
- [ ] T20. Producción: `setWebhook` con `secret_token`, primero solo con el chat de Julio y después con los dueños.
  - [x] Con el chat de Julio. Evidencia: las mismas 4 ejecuciones de `pdf-a-pedido.yml` (T15); `TELEGRAM_CHAT_IDS` tiene solo su chat (002 T2).
  - [ ] Con los dueños.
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
- [x] T23. **Sprint 2 · A2-04 con Durable Objects** (3/12/2026). Admisión, contadores, gasto, aclaraciones y topes del PDF con operaciones atómicas (`estado.ts`, plan §6). Las pruebas del riesgo residual ahora comprueban que ya no pasa.
- [x] T24. **Sprint 2 · A2-10** (3/12/2026). El detalle se recorta en Postgres con `db/consultas/bot/`, sin cambiar las consultas que usa el PDF (CONTRATO §3.19).
- [x] T25. **Sprint 2 · lo que quedó fuera de «lo básico»** (3/12/2026). A2-11: un vencimiento por mensaje que llega al estado, a la base y al envío. A2-05: los precios se comprueban contra los del modelo. A2-16: con todas las consultas en error, el texto es del servidor. Queda sin hacer reanudar una entrega de varios trozos que se cortó a la mitad.
- [x] T26. **La semana antepasada como período propio** (decisión de Julio, 30/11; hecha el 4/12/2026): `semana_antepasada` en `periodo` (CONTRATO §4.2), `fechas.ts` con sus vectores (`pruebas/fechas_bot.json`), los esquemas, `sinonimos.ts` y el banco (`V05-d` y `V12-e`). Comparar contra ella («¿más que la semana antepasada?») sigue siendo `resumen(semana_pasada)`.
- [x] T27. **Un día sin movimientos** (uso real, 3/12/2026): lo dice el servidor en lugar de las cifras en cero (spec §3).
- [x] T28. **Ganancia por producto y por categoría** (uso real, 4/12/2026): `ventas` la devuelve calculada en SQL, la plantilla la contesta y «¿cuánto se ganó con esas?» sigue la consulta anterior (spec §3, CONTRATO §6 cambio 24).
