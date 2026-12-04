# 005 · PDF a pedido desde el bot

Estado: aprobado por Julio el 2/12/2026 («implementémoslo de una vez»). El 3/12/2026 se corrigió con la auditoría A4a (R2, R5, R7 y CA-8 a CA-10) y, después de la primera prueba de Julio, se agregaron el reporte general y las preguntas por el estado (R8, R9 y CA-11 a CA-14). El mismo día, del uso real, el texto para un período sin movimientos (R11 y CA-17).

## Qué hace

Un dueño le pide al bot un PDF con datos concretos de un producto o de una categoría en un período, por ejemplo «mandame un PDF de los gallos de ayer» o «PDF de cervezas de esta semana». El bot confirma en una línea, y en uno o dos minutos llega el PDF a ese mismo chat.

## Alcance

- **Qué se puede pedir:**
  - de 1 a 5 productos, o de 1 a 3 categorías (no las dos cosas a la vez);
  - un período de los que ya entiende el bot (hoy, ayer, un día, esta semana, la semana pasada, este mes, el mes pasado o un rango);
  - el período no pasa de 92 días, no empieza antes del primer día con datos y no incluye un día que todavía no llega (R7).
- **Sin producto ni categoría**, solo a ese chat:
  - un día («mandame el PDF de ayer»): se reenvía el reporte diario de ese día, que ya existe;
  - varios días («dame un pdf con el reporte de la semana pasada»): el reporte general del período (R8).
- **Excel, imágenes, gráficas y otros archivos:** siguen con la respuesta fija «No tengo la capacidad de generar <lo que pidió> con el plan mensual adquirido para este bot.»

## Contenido del PDF (producto o categoría)

Con el mismo estilo del reporte diario (A4, Montserrat y los colores del reporte):

1. **Portada corta:** título («Gallo» o «Cervezas»), período en palabras («ayer, martes 1 de diciembre»), fecha y hora de los datos.
2. **Ventas del período:** unidades e importe totales; por presentación (solo las que tienen ventas), y en una categoría, por producto. Con varias categorías, la que no tuvo ventas lleva su nombre y «Sin ventas registradas», sin cifras.
3. **Ventas por día**, si el período tiene más de un día: barras horizontales sencillas, con los días sin ventas en cero.
4. **Existencias de hoy:** lo que queda de cada producto base y cuánto alcanza para sus presentaciones.
5. **Pérdidas del período** (mermas y faltantes confirmados) de esos productos. Si no hubo, una línea que lo dice.
6. **Pie:** «Datos de Audit App hasta <hora>. Generado a pedido de este chat.»

## Contenido del reporte general (varios días, sin producto ni categoría)

Las mismas secciones del reporte diario, con los datos del período. El título lleva el período en palabras («DEL LUNES 23 AL DOMINGO 29 DE NOVIEMBRE DE 2026»):

1. **Resumen:** lo que vendió, lo que costó, las pérdidas y la ganancia, con la comparación contra los mismos días justo antes. Si ese período anterior empieza antes del primer día con datos, no se compara y el PDF lo dice. Si el período incluye hoy, tampoco: en lugar de la comparación va la línea «Sin comparación: el período incluye hoy, que todavía no termina.» (decisión de Julio, 3/12/2026).
2. **Ventas por día** hasta 31 días; si son más, por semana (de lunes a domingo, recortada al período).
3. **Productos más y menos vendidos** y **ventas por categoría**.
4. **Inventario actual**, **pérdidas** y **para revisar** del período.

## Estilo de los PDF (decisión de Julio, 2/12/2026; vale también para el reporte diario)

- **Sin comillas angulares** (« ») en ningún texto del PDF. Los nombres van tal cual, y donde haga falta resaltar algo se usan mayúsculas o negrita.
- **MAYÚSCULAS para lo importante:** títulos de sección, rótulos de cifras clave (VENDIÓ, GANANCIA, PÉRDIDAS, QUEDAN) y avisos. Nunca párrafos enteros.
- **Rojo (#D92D20) solo para situaciones puntuales:** pérdidas (monto y rótulo), faltantes, alertas, cosas para revisar, registros tardíos, las bajas en una comparación (▼) y la ganancia o las existencias en negativo (decisión de Julio, 3/12/2026). Si no hay pérdidas ni alertas, nada va en rojo. El rojo depende de lo que la celda significa y de su valor, nunca del texto de un nombre: un producto cuyo nombre empieza con «−» va del color normal.
- **Las cifras salen completas:** un importe o una cantidad nunca se corta con «…». Si no cabe, su columna se ensancha o la cifra sigue en la línea de abajo; en las tarjetas, baja de tamaño hasta 9 pt.

## Reglas

- **R1. Cifras:** todas salen de las consultas compartidas (`db/consultas`) sobre las funciones de `reportes`. Ninguna cifra la escribe un modelo.
- **R2. Repositorio público:** las entradas del flujo, los registros y los artefactos no llevan nombres de productos, cifras, nombres de personas ni chat ids. El destino viaja como una referencia firmada (HMAC) que solo el flujo puede resolver con un secreto.
  - **Forma de las entradas:** el bot la comprueba antes de disparar. El flujo la comprueba otra vez en su primer paso, antes de descargar el repositorio: si una entrada no tiene la forma esperada (por ejemplo, un nombre donde va un id), termina ahí sin escribirla en el registro y sin avisarle a nadie. Las entradas llegan solo a los pasos que las usan, nunca al entorno de todo el trabajo.
  - **Cuánto vale un pedido:** la firma incluye la hora del pedido (`emitido`). El flujo no atiende un pedido de más de 15 minutos ni uno con la hora más de 2 minutos adelantada: no lee la base ni le escribe al chat, y Julio recibe un aviso fijo, sin nada del pedido. Con una firma inválida no se avisa a nadie. Así, volver a ejecutar un pedido viejo no manda otro PDF. No hay un identificador de un solo uso: dentro de los 15 minutos, el límite son los topes de R3.
  - **Registros de las bibliotecas:** quedan en WARNING o más alto, para que una conexión que falla no deje el servidor en el registro.
- **R3. Topes:** cada chat puede pedir como máximo 3 PDF al día y todos los chats juntos, 10. Al pasarse, el bot lo dice con un texto fijo y no dispara nada. Un pedido que GitHub rechazó no cuenta. Si la respuesta de GitHub se pierde, no se sabe si el pedido salió: no se repite, sigue contando y el dueño recibe «Si en 5 minutos no le llega, pídamelo de nuevo.»
- **R4. Solo los chats autorizados** del bot pueden pedirlo, y el PDF solo va al chat que lo pidió.
- **R5. Fallas:** si el flujo falla, el chat recibe «No pude generar el PDF. Ya le avisé a Julio.» y Julio recibe un aviso fijo, sin datos.
  - **Por destinatario:** el aviso a Julio y el del chat se llevan por separado. Un aviso solo cuenta como enviado si Telegram responde un JSON con `ok: true`. El que no sale se reintenta una vez; si sigue pendiente, lo reintenta el paso de respaldo del flujo, y solo ese.
  - **Si el aviso a Julio no consta,** al chat se le dice «No pude generar el PDF.», sin prometer que Julio ya sabe.
  - **Sin el repositorio:** si falla la descarga del repositorio o Python no arranca, un último paso le manda a Julio el texto fijo con `curl`. El chat no recibe nada en ese caso: sin el código no se puede comprobar la firma ni saber qué chat fue.
  - **PDF demasiado grande:** el tamaño se comprueba antes de enviar. Si pasa del límite de Telegram para un documento (50 MB), no se transmite: el chat recibe «El PDF salió demasiado grande para enviarlo por Telegram. Pruebe con un período más corto. Ya le avisé a Julio.» y Julio, un aviso fijo.
- **R6. Sin efecto en el reporte diario:** es otro flujo, con su propia concurrencia. No toca las marcas `enviado-…` ni la idempotencia del diario.
- **R7. Fechas sin datos** (decisión de Julio, 3/12/2026): un período con un día futuro (en la hora de Guatemala) o que empieza antes del primer día con datos no genera PDF, porque saldría en cero y no se distinguiría de un día sin ventas. El chat recibe el texto fijo «No hay datos para esas fechas. El primer día con datos es el <fecha>.» y Julio no recibe nada: no es una falla. Vale también para el reporte diario reenviado. El primer día con datos es el más antiguo con ventas o pérdidas.
- **R8. Sin producto ni categoría** (decisión de Julio, 3/12/2026): el bot no pregunta de qué. Un día es el reporte diario; varios días, el reporte general. «Todo», «todos los productos», «general», «completo», «de todo» y «el reporte» cuentan como sin producto ni categoría.
  - **Pregunta pendiente de una versión anterior:** la respuesta del dueño se resuelve con ella y su período. Si no se entiende, el bot dice una sola vez «Dígame un producto, una categoría o "todo".» Nunca hace la misma pregunta dos veces seguidas: antes de insistir confirma que quedó guardado y, si no se pudo, pide el pedido completo.
- **R9. Preguntas por un PDF ya pedido** («¿en cuánto tiempo tienes el pdf?», «¿cuál es el estado de mi PDF?», «no me ha llegado»): no son un pedido nuevo. Las contesta el servidor con un texto fijo, según haya o no un PDF en preparación en ese chat. Un PDF cuenta como «en preparación» durante 5 minutos desde que se pidió (decisión de Julio, 3/12/2026). El texto le dice al dueño que, si en esos 5 minutos no le llega, lo pida de nuevo.
- **R10. «En pdf» después de una respuesta** (decisión de Julio, 3/12/2026). «En pdf», «mándamelo en pdf», «pásalo a pdf» o «¿y en pdf?» piden el PDF de la consulta anterior (003 CA-15), con sus productos o categorías y los mismos días. Lo resuelve el servidor, sin el modelo.
  - **Sin consulta anterior**, o si no tenía fecha (un precio), el bot pregunta «¿De qué fecha quiere el PDF?» y la respuesta pide el PDF. Las existencias son de hoy.
- **R11. Período sin movimientos** (del uso real, 3/12/2026): si en el período pedido no hay ningún movimiento registrado (ni una venta ni una pérdida, de ningún producto), no se genera un PDF vacío. El chat recibe el texto fijo «No hay movimientos registrados en ese período todavía. Lo último llegó a las <hora>.», con la hora del último dato que llegó al sistema (`corte_datos`). Si eso último no llegó hoy, se dice también el día («Lo último llegó el miércoles 18 a las 11:48 p. m.»). Julio no recibe nada: no es una falla. Vale para los tres PDF a pedido: de productos, de categorías y sin producto ni categoría. Se mira el período entero: si hubo movimientos y el producto pedido no vendió, su PDF sale y lo dice. El reporte diario de las 7:00 a. m. no cambia: un día sin ventas sigue llegando con su aviso.

## Criterios de aceptación

- **CA-1:** «PDF de gallos de ayer» llega al mismo chat en menos de 3 minutos, con las cifras iguales a las de `ventas` y `existencias` del bot para ese día.
- **CA-2:** con «PDF de cervezas de esta semana», las ventas por día suman el total de la semana, al centavo.
- **CA-3:** las entradas visibles del flujo en GitHub solo muestran ids numéricos, fechas, la hora del pedido, la referencia firmada y la firma.
- **CA-4:** una referencia alterada o de otro secreto hace que el flujo termine sin enviar nada.
- **CA-5:** el cuarto pedido del día en un mismo chat recibe el texto de tope y no dispara el flujo.
- **CA-6:** «mandame un Excel de las ventas» sigue recibiendo la respuesta fija del plan.
- **CA-7:** en el banco, los pedidos de PDF (casos nuevos) eligen bien el producto, la categoría y el período (≥ 95 %).
- **CA-8:** el mismo pedido, con las mismas entradas y la misma firma, ejecutado otra vez 16 minutos después termina sin leer la base y sin enviar el PDF: Julio recibe un aviso fijo y el chat, nada.
- **CA-9:** un PDF de mañana, o de un día anterior al primer día con datos, no llega: el chat recibe el texto fijo de R7. Lo mismo con «mandame el PDF» de ese día.
- **CA-10:** una entrada con otra forma (un nombre en lugar de un id) termina el flujo en su primer paso, y ese texto no aparece en el registro.
- **CA-11:** el reporte general de una semana tiene las cifras de las consultas compartidas para esos días, y las ventas por día suman el total, al centavo. Uno de más de 31 días lleva las ventas por semana. Uno que incluye hoy no lleva comparación y lo dice.
- **CA-12:** «Dame un pdf con el reporte de la semana pasada» dispara el reporte general, sin preguntar de qué producto.
- **CA-13:** con una pregunta pendiente, «Todos los productos» dispara el reporte general de su período; una respuesta que no se entiende recibe la insistencia de R8 una sola vez.
- **CA-14:** con un PDF en preparación, «En cuanto tiempo tienes el pdf» recibe su estado; sin ninguno, el texto que lo dice. En los dos casos no se llama al modelo ni se dispara el flujo.
- **CA-15:** después de «¿cuántos gallos se vendieron esta semana?», «en pdf» dispara el PDF de Gallo de esta semana, sin llamar al modelo. Sin consulta anterior, pregunta la fecha.
- **CA-16:** si GitHub no contesta, hay un solo disparo.
- **CA-17:** un PDF de un período sin ningún movimiento registrado (por ejemplo «PDF de hoy» antes de la primera venta) no llega: el chat recibe el texto de R11 con la hora del último dato. Con un solo día con movimientos en el período, el PDF sí llega.
