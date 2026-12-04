# 008 · Modo aprendizaje

Estado: decisiones de Julio del 4/12/2026. Depende de 003 (bot), 004 (chat de administrador) y 007 (notas de voz).

## Qué hace

Durante la semana de prueba, y con permiso de los dueños, el bot guarda las preguntas que salieron mal o que no pudo contestar. Julio las recibe y mejora el bot con frases reales. Es la única excepción a la regla de no guardar el texto de las conversaciones, y se apaga sola.

## Reglas

- **R1. Encendido.** Con `APRENDIZAJE_HASTA` (una fecha, `AAAA-MM-DD`) y el secreto `APRENDIZAJE_SECRETO`. Se guarda hasta la medianoche de Guatemala con que termina ese día. Con la variable vacía, con una fecha que no existe (30 de febrero) o sin el secreto, está apagado.
- **R2. Vencimiento.** Cada entrada se borra sola a los 7 días de guardarse y, como máximo, al terminar el segundo día después de `APRENDIZAJE_HASTA`.
- **R3. Qué se guarda.** Una entrada por caso, y solo estos:

  | Caso | Qué entra |
  | --- | --- |
  | No la entendió | La respuesta empezó con "No me quedó claro", "No entendí", "No conozco", "No encontré" o "No encuentro", o le pidió de qué producto quería el PDF |
  | No tengo ese dato | La respuesta fue "No tengo ese dato…" o su equivalente, "Eso no lo registra Audit App…": el bot entendió la pregunta y no tuvo con qué contestarla (ajuste de Julio, 4/12/2026) |
  | Aclaración sin resolver | El bot preguntó "¿vendidos o los que quedan?" o "¿de cuál?" y el dueño no eligió |
  | Nombre sugerido que no eligió | El bot preguntó "¿Quiso decir…?" y el dueño no eligió |
  | Error | El dueño recibió el texto de falla |
  | Nota de voz corregida | Tocó Corregir: lo transcrito y la siguiente pregunta que envió, si llegó en 10 minutos |
  | Repetida con otras palabras | La misma pregunta, escrita de otra forma en menos de 60 segundos: las dos |

- **R4. De cada entrada:** fecha y hora, un identificador corto del dueño (6 caracteres del HMAC de su chat), el texto de la pregunta, las herramientas con los parámetros que eligió el bot, y el caso. Si el dueño volvió a preguntar, también esa segunda pregunta.
- **R5. Nunca:** la respuesta del bot, los nombres que sugirió, las cifras de la base, el audio ni el chat id.
- **R6. La última pregunta, 60 segundos.** Para reconocer una repetida hay que recordar la anterior, aunque se haya contestado bien. Queda cifrada 60 segundos y se borra; no sale en la copia.
- **R7. Dónde.** Cifrado en el Durable Object global, 500 entradas como máximo (se descartan las más viejas). Nada en KV ni en los registros.
- **R8. Copia para Julio.** Un archivo de texto por Telegram, agrupado por caso: solo, a las 6:47 a. m. del día **después** de `APRENDIZAJE_HASTA`, para que traiga el último día completo (ajuste de Julio, 4/12/2026), y cuando escriba `/aprendizaje`, que sigue sirviendo hasta que termina el segundo día después de la fecha (R2). Sin entradas, un texto corto.
- **R9. Borrar.** `/aprendizaje borrar` borra todo al momento, después de confirmar con un botón.
- **R10. Quién.** La copia y los comandos son solo para el chat de `TELEGRAM_CHAT_ID_ADMIN`, que además tiene que estar en `TELEGRAM_CHAT_IDS`.
- **R11. Aviso a los dueños.** Mientras está encendido, el saludo (`/start`) y la ayuda terminan con la línea de abajo.
- **R12. Lo demás no cambia.** Ni las respuestas ni los topes. Si guardar falla, el dueño no lo nota.

## Textos

| Situación | Texto |
| --- | --- |
| Saludo y ayuda, encendido | `Durante la prueba, guardo las preguntas que no entendí o que no pude contestar, para mejorar. Se borran solas en 7 días.` |
| Con el archivo | `Preguntas guardadas: <n>. Borre este archivo cuando termine: no se borra solo.` |
| Sin entradas | `No hay preguntas guardadas.` y, en otro renglón, `El modo aprendizaje está encendido hasta el <día>.` o `El modo aprendizaje está apagado.` |
| El archivo no salió | `No pude enviarle el archivo. Escriba /aprendizaje otra vez.` |
| `/aprendizaje borrar` | `¿Borro todas las preguntas guardadas?`, con `🗑️ Borrar todo` y `Cancelar` |
| Después de tocar | `Listo, borré todas las preguntas guardadas.` o `No borré nada.` |

## Criterios de aceptación

Todos con `vitest`.

| # | Criterio |
| --- | --- |
| CA-1 | Cada caso de R3 deja una entrada con los datos de R4 y nada más. Una pregunta bien contestada no deja ninguna |
| CA-2 | Una aclaración o una sugerencia que el dueño sí eligió no queda guardada |
| CA-3 | Apagado, sin secreto o después de la fecha, no se guarda nada |
| CA-4 | A los 7 días, o al terminar el segundo día después de la fecha, no queda nada. La pregunta anterior se borra al minuto |
| CA-5 | Con 501 entradas quedan 500, sin la más vieja |
| CA-6 | Lo guardado no contiene el texto, la herramienta ni el chat en claro, y sin el secreto no se lee |
| CA-7 | El comando y los botones solo funcionan en el chat de administrador, y solo si está en la lista |
| CA-8 | Borrar pide confirmación y no deja nada |
| CA-9 | Ni los registros ni KV contienen el texto |
| CA-10 | La copia sale sola el día después de la fecha, con lo del último día, y ningún otro. `/aprendizaje` la manda hasta que termina el segundo día después |
| CA-11 | El aviso a los dueños sale solo mientras está encendido |
