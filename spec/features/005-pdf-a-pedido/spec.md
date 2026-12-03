# 005 · PDF a pedido desde el bot

Estado: aprobado por Julio el 2/12/2026 («implementémoslo de una vez»).

## Qué hace

Un dueño le pide al bot un PDF con datos concretos de un producto o de una categoría en un período, por ejemplo «mandame un PDF de los gallos de ayer» o «PDF de cervezas de esta semana». El bot confirma en una línea, y en uno o dos minutos llega el PDF a ese mismo chat.

## Alcance

- **Qué se puede pedir:**
  - de 1 a 5 productos, o de 1 a 3 categorías (no las dos cosas a la vez);
  - un período de los que ya entiende el bot (hoy, ayer, un día, esta semana, la semana pasada, este mes, el mes pasado o un rango);
  - el período no pasa de 92 días ni empieza antes del primer día con datos.
- **Sin producto ni categoría** («mandame el PDF de ayer»), se reenvía el reporte diario de ese día, que ya existe, solo a ese chat.
- **Excel, imágenes, gráficas y otros archivos:** siguen con la respuesta fija «No tengo la capacidad de generar <lo que pidió> con el plan mensual adquirido para este bot.»

## Contenido del PDF (producto o categoría)

Con el mismo estilo del reporte diario (A4, Montserrat y los colores del reporte):

1. **Portada corta:** título («Gallo» o «Cervezas»), período en palabras («ayer, martes 1 de diciembre»), fecha y hora de los datos.
2. **Ventas del período:** unidades e importe totales; por presentación (solo las que tienen ventas), y en una categoría, por producto.
3. **Ventas por día**, si el período tiene más de un día: barras horizontales sencillas, con los días sin ventas en cero.
4. **Existencias de hoy:** lo que queda de cada producto base y cuánto alcanza para sus presentaciones.
5. **Pérdidas del período** (mermas y faltantes confirmados) de esos productos. Si no hubo, una línea que lo dice.
6. **Pie:** «Datos de Audit App hasta <hora>. Generado a pedido de este chat.»

## Estilo de los PDF (decisión de Julio, 2/12/2026; vale también para el reporte diario)

- **Sin comillas angulares** (« ») en ningún texto del PDF. Los nombres van tal cual, y donde haga falta resaltar algo se usan mayúsculas o negrita.
- **MAYÚSCULAS para lo importante:** títulos de sección, rótulos de cifras clave (VENDIÓ, GANANCIA, PÉRDIDAS, QUEDAN) y avisos. Nunca párrafos enteros.
- **Rojo (#D92D20) solo para situaciones puntuales:** pérdidas (monto y rótulo), faltantes, alertas, cosas para revisar, registros tardíos, las bajas en una comparación (▼) y la ganancia o las existencias en negativo (decisión de Julio, 3/12/2026). Si no hay pérdidas ni alertas, nada va en rojo.

## Reglas

- **R1. Cifras:** todas salen de las consultas compartidas (`db/consultas`) sobre las funciones de `reportes`. Ninguna cifra la escribe un modelo.
- **R2. Repositorio público:** las entradas del flujo, los registros y los artefactos no llevan nombres de productos, cifras, nombres de personas ni chat ids. El destino viaja como una referencia firmada (HMAC) que solo el flujo puede resolver con un secreto.
- **R3. Topes:** cada chat puede pedir como máximo 3 PDF al día y todos los chats juntos, 10. Al pasarse, el bot lo dice con un texto fijo y no dispara nada.
- **R4. Solo los chats autorizados** del bot pueden pedirlo, y el PDF solo va al chat que lo pidió.
- **R5. Fallas:** si el flujo falla, el chat recibe «No pude generar el PDF. Ya le avisé a Julio.» y Julio recibe un aviso fijo, sin datos.
- **R6. Sin efecto en el reporte diario:** es otro flujo, con su propia concurrencia. No toca las marcas `enviado-…` ni la idempotencia del diario.

## Criterios de aceptación

- **CA-1:** «PDF de gallos de ayer» llega al mismo chat en menos de 3 minutos, con las cifras iguales a las de `ventas` y `existencias` del bot para ese día.
- **CA-2:** con «PDF de cervezas de esta semana», las ventas por día suman el total de la semana, al centavo.
- **CA-3:** las entradas visibles del flujo en GitHub solo muestran ids numéricos, fechas, tipo y la referencia firmada.
- **CA-4:** una referencia alterada o de otro secreto hace que el flujo termine sin enviar nada.
- **CA-5:** el cuarto pedido del día en un mismo chat recibe el texto de tope y no dispara el flujo.
- **CA-6:** «mandame un Excel de las ventas» sigue recibiendo la respuesta fija del plan.
- **CA-7:** en el banco, los pedidos de PDF (casos nuevos) eligen bien el producto, la categoría y el período (≥ 95 %).
