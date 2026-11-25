# Misión

Dar a los dueños de un bar que usa **Audit App** una forma simple de saber, desde el teléfono, cómo le fue al negocio y qué deben revisar.

## Qué entrega

1. **Reporte diario en PDF** por Telegram a las 7:00 a. m., sobre el día anterior: ganancia del día, pérdida del día, lo que más se vendió, lo que se perdió y lo que hay que revisar. Los lunes, además, el resumen de la semana; el día 1, el del mes.
2. **Bot de preguntas** en el mismo chat: existencias, ventas por producto o categoría en un rango de fechas, pérdidas y resúmenes.

## Principios que no se negocian

- **Solo lectura.** Nunca se escribe en la base de Audit App, salvo las funciones del esquema `reportes`, con respaldo previo.
- **Números exactos.** Toda cifra sale de SQL. El modelo de IA interpreta preguntas y redacta respuestas; nunca calcula.
- **Lenguaje sencillo**, con las definiciones acordadas de ganancia y pérdida (ver `CONTEXTO.md` §4).
- **Un solo origen de los números.** El PDF y el bot leen las mismas vistas.
- **Privacidad.** Solo los chats autorizados de los dueños. Sin texto de conversaciones en los registros técnicos.
- **Costo de operación casi cero.** Planes gratuitos donde alcancen y tope de gasto en OpenAI.

## Fuera de alcance

Registrar o editar datos desde el bot, WhatsApp, comparación con el POS del bar, contabilidad completa (sueldos, alquiler, servicios) y cuentas para más usuarios que los dos dueños.
