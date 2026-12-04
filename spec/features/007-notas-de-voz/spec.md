# 007 · Notas de voz

Estado: decisiones de Julio del 3/12/2026. Depende de 003 (bot de preguntas).

## Qué hace

El dueño puede preguntar con una nota de voz. El bot le muestra lo que entendió y no consulta nada hasta que él lo confirma:

1. Llega la nota y el bot contesta `Entendí: "¿cuánta Quetza queda?"` con dos botones: **✅ Correcto** y **✏️ Corregir**.
2. **Correcto:** el bot contesta la pregunta, igual que si la hubieran escrito.
3. **Corregir:** el bot le manda el texto para copiarlo. El dueño lo corrige y lo envía, y ese mensaje es una pregunta escrita normal.

El bot no responde con voz.

## Reglas

- **R1. Qué recibe.** Mensajes `voice` y `audio` de un chat de `TELEGRAM_CHAT_IDS`, de hasta 60 segundos y 5 MB. Más largo: texto fijo, sin descargar el audio. Más pesado, con un formato que la transcripción no acepta o con una ruta que no es la de un archivo de Telegram: tampoco se descarga.
- **R2. Topes.** La nota cuenta como un mensaje del chat (por día y por minuto). Tocar un botón no cuenta otra vez. El audio se cobra del presupuesto diario, con su precio por minuto en `PRECIO_AUDIO_USD_MIN`, y cada petición a la transcripción sale con un minuto reservado. Se cobra la duración más larga que se conoce, la declarada o la que informa el proveedor; si no se sabe si cobró, cuenta el minuto entero (decisión de Julio, 4/12/2026). La pregunta confirmada reserva su gasto aparte, como cualquiera.
- **R3. Transcripción.** OpenAI `gpt-transcribe`, en español, con palabras clave: los nombres de productos y categorías del catálogo, los apodos y abreviaturas del diccionario de sinónimos ("Quetza", "chelas", "cubetazos") y las palabras de los pedidos ("PDF", "ayer", "antier", "quincena").
- **R4. Texto pendiente.** Se guarda en el Durable Object del chat, con un id al azar. Vence a los 10 minutos y se usa una sola vez: dos toques casi simultáneos ejecutan la pregunta una vez.
- **R5. Botones ajenos.** Un botón tocado en un chat no autorizado, o que es de una nota de otro chat, no hace nada: ni respuesta, ni consulta.
- **R6. Privacidad.** Ni el audio ni el texto salen en los registros. El audio no se guarda. El texto vive solo en el objeto del chat y se borra al usarlo o al vencer.
- **R7. Lo demás no cambia.** Las preguntas escritas, sus topes y el PDF siguen igual.

## Textos

| Situación | Texto |
| --- | --- |
| Lo que entendió | `Entendí: "<texto>"` |
| Botones | `✅ Correcto` · `✏️ Corregir` |
| Corregir | `<texto>` y, en otro renglón, `Cópielo, corríjalo y envíemelo.`, con el botón `📋 Copiar` |
| Más de 60 segundos | `La nota de voz es muy larga. Mándeme una de menos de un minuto.` |
| La transcripción falla o sale vacía | `No le entendí la nota de voz. ¿Me la manda otra vez o me lo escribe?` |
| Ya se usó Correcto (notificación breve) | `Ya la estoy respondiendo.` |
| Ya se usó Corregir (notificación breve) | `Cópielo, corríjalo y envíemelo.` |
| Botón de hace 10 minutos o más (notificación breve) | `Esa nota ya venció. Mándemela otra vez.` |
| Otro mensaje que no es texto ni voz (cambia el de 003) | `Por ahora solo entiendo mensajes de texto y notas de voz` |

Si lo transcrito pasa de 1000 caracteres, sale el texto de 003 para una pregunta muy larga.

## Criterios de aceptación

| # | Criterio | Cómo se mide |
| --- | --- | --- |
| CA-1 | Una nota de un dueño recibe `Entendí: …` con los dos botones, y hasta ahí no hay ninguna petición al modelo de preguntas | `vitest` |
| CA-2 | Con 61 segundos: texto fijo, sin descargar ni transcribir | `vitest` |
| CA-3 | Transcripción vacía, error HTTP, sin red o sin descarga: texto fijo | `vitest` |
| CA-4 | Correcto quita los botones y contesta lo mismo que la pregunta escrita | `vitest` |
| CA-5 | Corregir quita los botones y manda el texto copiable; no se consulta nada | `vitest` |
| CA-6 | A los 10 minutos, aviso de que venció; ya usado, el aviso del botón que se usó. Ninguna consulta | `vitest` |
| CA-7 | Dos toques simultáneos: una sola ejecución | `vitest` |
| CA-8 | Chat no autorizado, o botón de otro chat: cero peticiones | `vitest` |
| CA-9 | La nota gasta un mensaje del cupo y su costo queda en el gasto del día. Sin presupuesto, no se transcribe | `vitest` |
| CA-10 | En los registros no aparece el texto, el audio, su id ni el token | `vitest` capturando la consola |
| CA-11 | `callback_data` ocupa 64 bytes o menos | `vitest` |
| CA-12 | El banco de voz pasa con el transcriptor falso; con el real lo corre Julio | `vitest` y `npm run banco:voz` |
