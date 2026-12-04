# 006 · Aviso automático de inventario bajo

Estado: aprobado por Julio el 2/12/2026.

## Qué hace

Cuando se registra en Audit App una carga de inventario (un lote de compra) de un producto, el bot toma como referencia **lo que hay justo después de esa carga**, que es lo que había más lo cargado. Desde ahí avisa a los dueños dos veces, una sola vez cada una por carga:

1. **INVENTARIO BAJO:** cuando lo que queda llega al 20 % de la referencia o menos. Ejemplo: quedaban 10 y se cargan 100, así que la referencia es 110 y avisa al llegar a 22 o menos.
2. **AGOTADO:** cuando llega a 0 o menos.

Con cada carga nueva del mismo producto se vuelve a tomar la referencia y los dos avisos quedan listos otra vez.

Ejemplo: había 0 y se cargan 100, así que la referencia es 100 y el umbral, 20. Quedaban 22, se venden 6 y quedan 16: en la siguiente revisión llega el aviso «INVENTARIO BAJO: Gallo. Quedan 16 de 100 (16 %). Recomiendo comprar más.»

## Decisiones de Julio (2/12/2026)

- **Referencia:** lo que hay después de la carga, no solo lo cargado.
- **Frecuencia:** el bar abre a las 10:00 a. m. y cierra a la 1:00 a. m., todos los días. Esquema mixto (decisión de Julio): cada hora de 4:05 p. m. a 2:05 a. m., que son las horas de más venta y en las que la base suele estar despierta; en la mañana, a las 10:05 a. m. y a la 1:05 p. m. Son 13 revisiones al día. Fuera de ese horario no consulta Neon.
- **Segundo aviso** cuando se agota.
- **Destino:** solo los chats de `TELEGRAM_CHAT_IDS`, la única lista de destinatarios de datos del negocio (decisión de Julio, 3/12/2026). `TELEGRAM_CHAT_ID_ADMIN` no recibe copia de los avisos: le llegan las fallas de la revisión, con un texto fijo y sin datos. Para recibir los avisos, el chat de Julio va también en `TELEGRAM_CHAT_IDS`. Ya no existe la variable de la copia.

## Reglas

- **R1.** Se cuenta por **producto base**: las presentaciones (michelada, cubetazo…) descuentan de su base, igual que `existencias()`.
- **R2.** Cuentan las cargas registradas desde **24 horas antes** de la primera revisión (decisión de Julio, 3/12/2026; antes, solo las posteriores). La primera revisión las lee y avisa en ese momento de lo que ya esté bajo o agotado. De las cargas más viejas no hay avisos.
- **R3.** Cada aviso sale una sola vez por carga y por destinatario, aunque la revisión siga encontrando el producto bajo. Si Telegram lo rechaza para alguien, se reintenta solo para él.
- **R4.** Las cifras del aviso salen de `reportes` y las escribe el servidor con una plantilla, sin modelo. La referencia, el porcentaje y si el producto está bajo o agotado los calcula la consulta compartida `inventario_bajo.sql` (`CONTRATO.md` §3.20); el Worker solo escribe el texto y lleva la cuenta de las entregas.
- **R5.** Productos inactivos: sin avisos.
- **R6.** Estilo: sin comillas angulares, MAYÚSCULAS en el rótulo (INVENTARIO BAJO, AGOTADO) y un renglón por producto. Si en la misma revisión hay varios productos, van en un solo mensaje.
- **R7.** La base no recibe escrituras: se lee con `reportes_lector`, y el estado (referencia, avisos enviados, cursor) vive en KV.

## Limitación conocida

- Si se edita en Audit App la cantidad de una carga que el bot ya revisó, la referencia se corrige en la revisión completa siguiente (una al día) o, si la carga es de las últimas 24 horas, en la revisión siguiente. Hasta el 3/12/2026 se corregía solo con la siguiente carga del producto.
- Una carga que se hace visible más de 24 horas después de registrada arma su aviso en la revisión completa siguiente: como mucho, un día después (`plan.md` §2.4).
- Si no se puede confirmar que un aviso llegó, no se repite, para no mandarlo dos veces: Julio recibe un texto fijo (`plan.md` §2.5).

## Mensajes

- «⚠️ INVENTARIO BAJO\nGallo: quedan 16 de 100 (16 %).\nRecomiendo comprar más mercancía.»
- «⛔ AGOTADO\nGallo: ya no quedan unidades (se cargaron 100 el lunes 30).\nRecomiendo comprar más mercancía.»

## Criterios de aceptación

- **CA-1:** 0 → carga de 100 → ventas hasta 16 → un solo aviso de INVENTARIO BAJO con «quedan 16 de 100 (16 %)».
- **CA-2:** 10 → carga de 100 → el umbral es 22.
- **CA-3:** al llegar a 0, un solo aviso de AGOTADO.
- **CA-4:** una carga nueva re-arma los dos avisos con la referencia nueva.
- **CA-5:** fuera del horario no hay consultas a Neon.
- **CA-6:** las presentaciones descuentan de su base (R1).
- **CA-7:** sin escrituras en la base (R7) y sin cifras en los registros.
