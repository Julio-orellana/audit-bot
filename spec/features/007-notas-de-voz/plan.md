# 007 · Plan

## 1. Piezas

| Archivo | Qué hace |
| --- | --- |
| `bot/src/transcripcion.ts` | Las palabras clave y la petición a OpenAI. Sin nada del Worker: también lo usa el banco con Node |
| `bot/src/voz.ts` | La nota (tope, reserva, descarga, transcripción, botones) y qué pasa al tocar un botón |
| `bot/src/estado.ts` | Tabla `voz` en `EstadoChat`: `guardarVoz`, `tomarVoz` y la alarma que borra lo vencido |
| `bot/src/telegram.ts` | Los tipos de la nota y del botón, `getFile`, `answerCallbackQuery` y `editMessageReplyMarkup` |
| `bot/src/index.ts` | Recibe `callback_query`. Contestar una pregunta queda en una función que usan el mensaje escrito y el botón Correcto |
| `bot/banco/voz.ts`, `voz_evaluar.ts` y `voz.json` | `npm run banco:voz` |

## 2. La petición a OpenAI (documentación leída el 3/12/2026)

`POST https://api.openai.com/v1/audio/transcriptions`, `multipart/form-data`:

| Campo | Valor |
| --- | --- |
| `model` | `gpt-transcribe` |
| `file` | El audio, con un nombre que lleve su extensión. Telegram manda `.oga`, que no está en la lista de formatos: se envía como `.ogg`, que sí |
| `languages[]` | `es`. Reemplaza a `language`, que no se manda con este modelo |
| `keywords[]` | Una por campo, en un renglón y sin `<` ni `>` (si traen uno, la API rechaza la petición entera) |

- No se manda `prompt`: con un audio vacío, el modelo podría devolver ese texto como si lo hubiera oído.
- La documentación no dice cuántas palabras clave acepta. Si contesta 400, se repite una vez sin ellas.
- Precio: US$0.0045 por minuto. Según la documentación, este endpoint no guarda el audio ni lo usa para entrenar.

## 3. Flujo

1. **Admisión** de 003 sin cambios: duplicados y cupo del chat.
2. Más de 60 s → texto fijo.
3. **Reserva** de un minuto de audio, que es la nota más larga que se acepta. Si no queda presupuesto para un minuto entero, el texto del tope. Cada petición a la transcripción lleva la suya (auditoría A5-03): la que se repite sin palabras clave reserva otro minuto antes de salir, y sin saldo no sale. Al terminar:
   - si contestó, se cobra la duración más larga conocida: la que declaró Telegram o la que informa OpenAI. Lo que pase del minuto reservado va en un cargo aparte (`…-exceso`) y deja la línea `uso_sobre_reserva` en el registro, sin cifras;
   - si OpenAI dijo que no la procesó (un 4xx), la reserva se suelta;
   - si no se sabe (un 5xx, se cortó la conexión, se acabó el tiempo o la respuesta no se entiende), se queda el minuto.
4. A la vez: `getFile` y la descarga, y el catálogo. El tamaño (5 MB como máximo) se comprueba antes de pedir el cuerpo (auditoría A5-01): el que trae el update, el que informa `getFile` y el `Content-Length` de la descarga; al leer se siguen contando los bytes. La extensión se valida con la ruta de `getFile`, antes de descargar; solo se descargan rutas con la forma `carpeta/archivo.ext`, y ni `getFile` ni la descarga siguen redirecciones (auditoría A5-02). Los nombres del catálogo salen de `existencias.sql`, que ya existe, y se guardan 24 horas en KV (`voz:catalogo`): una consulta a Neon al día como mucho. Si la base no contesta en 3 s, van solo los apodos.
5. Transcripción, guardar el texto pendiente y enviar `Entendí: …`.
6. **Botón.** `callback_data` es `voz:<ok|no>:<id>:<hash del chat>`, 40 bytes. Con otro hash no se hace nada. `tomarVoz` lee y borra el texto en una operación atómica y anota el update del botón, sin día ni minuto: así no gasta cupo, no se procesa dos veces y las aclaraciones saben qué mensaje fue el último.
7. **Correcto** sigue por la misma función que una pregunta escrita. **Corregir** manda el texto.

Los plazos son los de 003: 25 s para el trabajo y 29 s para enviar, desde que llegó cada update.

## 4. Decisiones

- **Copiar un texto largo.** `copy_text` acepta 256 caracteres, unos 20 segundos hablando. Si el texto es más largo no lleva botón: va en letra de código, que en el teléfono se copia al tocarlo.
- **Los avisos de usado y de vencido** salen como notificación breve de Telegram (`answerCallbackQuery`), no como otro mensaje del chat. Para distinguirlos, el id de una nota usada queda, con el botón que se tocó y sin su texto, hasta que vence.
- **Texto en el Durable Object.** 003 no guarda texto de la conversación. Esta es la única excepción, y dura 10 minutos: una alarma del objeto lo borra aunque nadie vuelva a escribir.
- **Sin migración.** La tabla se crea en el constructor de una clase que ya existe.

## 5. Riesgos

| Riesgo | Qué se hace |
| --- | --- |
| Las palabras clave hacen aparecer productos que nadie dijo | El dueño confirma antes de consultar. El banco se puede correr con y sin ellas (`--sin-pistas`) |
| El webhook no pide `callback_query` | Los botones no hacen nada. El comando está en `bot/README.md` |
| Un dueño toca dos veces seguidas | Una sola ejecución; el segundo toque ve el aviso del botón que se usó |
| `MODELO_PROVEEDOR = anthropic` sin `OPENAI_API_KEY` | Las notas reciben el texto de que no se entendió, y queda `modelo_config` en los registros |
