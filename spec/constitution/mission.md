# Misión

Dar a los dueños de un bar que usa **Audit App** una forma simple de saber, desde el teléfono, cómo le fue al negocio y qué deben revisar.

## Qué entrega

1. **Reporte diario en PDF** por Telegram a las 7:00 a. m., sobre el día anterior: ganancia del día, pérdida del día, lo que más se vendió, lo que se perdió y lo que hay que revisar. Los lunes, además, el resumen de la semana; el día 1, el del mes.
2. **Bot de preguntas** en el mismo chat: existencias, ventas por producto o categoría en un rango de fechas, pérdidas y resúmenes.

## Principios que no se negocian

- **Solo lectura.** Nunca se escribe en la base de Audit App, salvo las funciones del esquema `reportes`, con respaldo previo.
- **Números exactos.** Toda cifra sale de SQL. El modelo de IA interpreta preguntas y redacta respuestas; nunca calcula.
- **Lenguaje sencillo**, con las definiciones acordadas de ganancia y pérdida (ver `CONTEXTO.md` §4).
- **Sin comillas angulares** (regla de Julio, 3/12/2026). Ningún texto que vea el usuario lleva los signos U+00AB y U+00BB: ni las respuestas del bot, ni los botones, ni los avisos y las alertas, ni los mensajes al administrador, ni el PDF. Donde hagan falta comillas se usan las rectas (`"`).
  - Los textos fijos se escriben así desde el código.
  - Lo que no escribe el código (un nombre o un motivo escrito en Audit App, o lo que redacte el modelo) pasa por una última protección al enviar por Telegram, que las cambia por comillas rectas: `comillasRectas` en `bot/src/telegram.ts` y `rectas` en `reporte/comillas.py`. En el PDF se quitan (`reporte/textos.py`, 005).
  - La regla es de lo que se le muestra a alguien: los comentarios del código pueden usarlas.
- **Un solo origen de los números.** El PDF y el bot leen las mismas vistas.
- **Privacidad.** Solo los chats autorizados de los dueños. Sin texto de conversaciones en los registros técnicos. No se guarda el texto de las conversaciones, con dos excepciones: una nota de voz mientras el dueño la confirma (007) y, durante la prueba y con permiso de los dueños, el modo aprendizaje (008), que guarda cifradas las preguntas que salieron mal y las borra a los 7 días.
- **Costo de operación casi cero.** Planes gratuitos donde alcancen y tope de gasto en OpenAI.

## Fuera de alcance

Registrar o editar datos desde el bot, WhatsApp, comparación con el POS del bar, contabilidad completa (sueldos, alquiler, servicios) y cuentas para más usuarios que los dos dueños.
