# 008 · Plan

## 1. Piezas

| Archivo | Qué hace |
| --- | --- |
| `bot/src/aprendizaje.ts` | Cuándo está encendido, qué caso es, cifrado, la copia, los comandos y los botones |
| `bot/src/estado.ts` | Tabla `aprendizaje` en `EstadoGlobal` y la alarma que borra lo vencido |
| `bot/src/pregunta.ts` | Devuelve, además, las herramientas con sus parámetros y si el mensaje eligió una opción |
| `bot/src/index.ts` y `bot/src/voz.ts` | Llaman a `aprendizaje.ts` después de contestar |

## 2. Dónde y cómo se guarda

- Cada entrada es una fila con el hash del chat, cuándo vence, si es un caso o solo la pregunta anterior, y el contenido **cifrado con AES-GCM**. El Worker cifra y descifra; al objeto solo le llegan bytes.
- La clave sale de `APRENDIZAJE_SECRETO` (32 caracteres o más) con HKDF-SHA256.
- **Sin migración:** la tabla se crea en el constructor de una clase que ya existe.
- **Vencimiento.** La hora de borrado se calcula al guardar. Una alarma del objeto borra lo vencido aunque nadie escriba, al guardar otra entrada se borra lo vencido que quede, y al leer se ignora.

## 3. Cómo se decide el caso

- "No la entendió", "No tengo ese dato" y las sugerencias se reconocen por el texto fijo que recibió el dueño: así `pregunta.ts` casi no cambia. Una prueba ata esos textos a su caso.
- La aclaración se guarda **al preguntar** y se borra si el dueño elige. Así también queda la que nadie contestó.
- **La misma pregunta con otras palabras:** comparte la mitad de las palabras o más y no cambia de producto, de período ni de lo que se pide, según el diccionario y lo que el bot consultó. "¿Y Corona?" después de "¿cuántos Gallos hay?" es otra pregunta.
- **Eligió escribiendo la pregunta completa:** si en 10 minutos repite la pregunta de una aclaración o una sugerencia y el bot la contesta, cuenta como elegida. Los nombres sugeridos no se guardan, así que no se puede comprobar cuál fue.

## 4. Riesgos

| Riesgo | Qué se hace |
| --- | --- |
| Cloudflare puede [restaurar un Durable Object](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) a cualquier momento de los últimos 30 días: lo borrado sigue en ese historial, cifrado | Al terminar la prueba se borra `APRENDIZAJE_SECRETO`. Sin la clave no se puede leer |
| El archivo que recibe Julio queda en su chat de Telegram | El mensaje le pide borrarlo. Un bot no puede borrarlo pasadas 48 horas |
| La copia automática no sale (el cron falla, o Telegram no la recibe) | Sale una sola vez, a las 6:47 a. m. del día después de la fecha. Quedan ese día y el siguiente para pedirla con `/aprendizaje` |
| Una fecha mal escrita en `APRENDIZAJE_HASTA` | Si no es `AAAA-MM-DD` o el día no existe, el modo queda apagado: no se corre a otro día |
| Se cambia el secreto a media prueba | Lo guardado antes ya no se lee y vence solo |
| Dos preguntas a la vez del mismo dueño | Se puede perder una repetida. Ninguna respuesta cambia |
