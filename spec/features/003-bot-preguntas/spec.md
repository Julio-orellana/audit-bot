# 003 · Bot de preguntas

| Campo | Valor |
| --- | --- |
| Estado | Borrador para aprobar |
| Fase | 4 |
| Depende de | 001-vistas-reportes (y las fechas compartidas de 002) |

## 1. Objetivo

Los dueños escriben preguntas en el mismo chat de Telegram («¿cuántas cervezas hay?», «¿cuántos Gallos se vendieron esta semana?») y el bot contesta en lenguaje sencillo con cifras **exactas**. Esas cifras salen de las mismas consultas que el PDF. El bot solo consulta: nunca registra, edita ni borra nada.

## 2. Alcance

**Incluye:** mensajes de texto en chats privados autorizados (y notas de voz, desde 007), los comandos `/start` y `/ayuda`, y las seis funciones fijas de §4.

**No incluye:** SQL libre, registrar o corregir datos, grupos, imágenes, ni más usuarios que los dos dueños y Julio.

## 3. Cómo responde

- Usa los mismos términos y las mismas palabras prohibidas que el PDF (002 §5).
- **Estilo (2/12/2026).** La primera línea es la respuesta, con su cifra («Ayer se vendieron 115 Gallo.»). Como máximo 4 renglones, salvo las listas que pidió el dueño; el desglose, solo con lo mayor que cero. Para separar datos en un renglón se usa « | ».
- **Trato:** siempre de usted («Ayer vendió Q575 y ganó Q146 (antes de gastos fijos).»), en plantillas, textos fijos y lo que redacta el modelo. Junto a la ganancia va siempre «(antes de gastos fijos)».
- **Ganancia de un producto o una categoría** (4/12/2026). Es lo vendido menos lo que costó lo vendido: «Hoy, las cervezas y los cubetazos vendieron Q410 y dejaron Q120 de ganancia (antes de gastos fijos).» La del negocio (`resumen`) resta además las pérdidas. Las pérdidas no se reparten por producto ni por categoría: solo si el período tiene pérdidas de lo que se preguntó, un renglón lo dice («No resta las pérdidas de esos productos.»). Una venta sin costo registrado no entra en la ganancia, y se dice cuántas son; si ninguna lo tiene, se dice que no se puede saber.
- Cada respuesta con cifras dice el período con palabras cortas («hoy», «ayer», «el lunes 30», «esta semana»), sin el año si es el actual. Solo si el período incluye hoy agrega «Datos hasta las 7:30 p. m.».
- **Un día sin ninguna venta ni pérdida** no sale en ceros (decisión de Julio, 3/12/2026). Si es hoy: «Todavía no hay ventas de hoy registradas en Audit App. Lo último llegó a las 9:05 p. m.», con la hora de `corte_datos` y su día si no es hoy. Si ya pasó: «No hay movimientos registrados el lunes 16.» Lo escribe el servidor, aunque el modelo haya redactado otra cosa.
- **Pedidos de archivos** (PDF, Excel, archivo, imagen o gráfica): «No tengo la capacidad de generar PDF con el plan mensual adquirido para este bot.», con el nombre de lo que pidió, sin datos y sin llamar a ninguna función ni al modelo.
- **Producto ambiguo:** si la búsqueda da varios productos base (por ejemplo `Gallo` y `Gallo lata`), los muestra por separado o pregunta cuál. Nunca suma productos base distintos.
- **Producto o categoría que no existe:** lo dice y sugiere los nombres del catálogo que de verdad se parezcan, hasta 3 (si es uno solo, uno): "No encuentro ese nombre. ¿Quiso decir Gallo, Gallo litro o Gallo lata?". El dueño contesta con el nombre, o con "sí" si es uno solo. Si la pregunta no dice qué consultar (o es de precio), se le pide la pregunta completa.
- **Pedidos de escritura** («anotá 2 cervezas», «borrá esa venta»): responde «Solo puedo consultar. Para registrar o corregir algo, use Audit App», sin llamar a ninguna función.
- **Sin consulta, el texto es del servidor** (auditoría A2-16). El texto que redacta el modelo solo se envía si ejecutó alguna función. Si no ejecutó ninguna, el modelo solo puede elegir una **intención cerrada** y el dueño recibe el texto fijo que le corresponde: saludo, agradecimiento, ayuda, pedido de escritura, «eso no lo registra Audit App», «no tengo ese dato», «solo puedo consultar los datos del bar» o aclaración. Cualquier otra cosa que el modelo redacte sin haber consultado se cambia por una respuesta fija que pide escribir la pregunta completa: así no sale ninguna afirmación sobre el negocio («ya no hay existencias») que no venga de una consulta. Tampoco redacta si **todas** las consultas dieron error: el texto sale del código del error.
- **Respuestas fijas** (texto del servidor):

  | Situación | Respuesta |
  | --- | --- |
  | Llega un mensaje que no es texto ni voz | «Por ahora solo entiendo mensajes de texto y notas de voz» |
  | Llega un texto de más de 1000 caracteres (A2-09) | «Ese mensaje es muy largo. Escríbame la pregunta en pocas palabras…» |
  | Se llegó al tope de gasto o de mensajes | «Por hoy ya no puedo contestar más preguntas. Mañana a las 6:47 llega el reporte de siempre» |
  | Falla la base o el modelo | «No pude consultar los datos en este momento. Intente en unos minutos» |
  | El modelo redactó sin consultar nada, o pidió aclarar sin opciones (A2-16) | «No me quedó claro qué necesita. Escríbame la pregunta completa, por ejemplo…» |

- **Seguimiento:** «¿y la semana pasada?» reutiliza la última consulta del mismo chat si fue hace menos de 15 minutos. Para eso se guardan solo la función y sus parámetros **efectivos** —los que el servidor validó y usó: ids, período, valores enumerados y categorías con el nombre del catálogo—, **nunca el texto** (A2-03). De una búsqueda de productos se guardan los ids que encontró, no lo que se buscó.
- **Aclaraciones:** la pregunta de una aclaración con opciones la escribe el servidor, no el modelo (A2-16), a partir de las mismas opciones que guarda; cada opción se valida antes igual que se va a ejecutar, y las opciones tienen que hablar de lo mismo (A2-07). La aclaración queda activa solo cuando su pregunta se le entregó al dueño y no llegó otro mensaje del chat mientras tanto (A2-08). Cuando el bot pregunta «¿cuántos se vendieron o cuántos quedan?», guarda 10 minutos las dos consultas posibles (función y parámetros, **nunca el texto**). Si el siguiente mensaje del chat es corto (4 palabras o menos) y nombra una sola opción («vendidos», «los que quedan») o las dos («los dos», «ambos»), el servidor ejecuta esa consulta sin pasarle el texto al modelo; el modelo redacta con los resultados y la guarda de cifras revisa la respuesta como siempre. Si no coincide, la aclaración se borra y el mensaje va como pregunta nueva. Lo mismo cuando el bot pregunta cuál de varios productos distintos («¿Gallo o Gallo lata?»): guarda de 2 a 4 consultas, una por producto, con el id y el nombre del producto tal como están en el catálogo. La respuesta corta coincide si sus palabras están en el nombre de un solo producto («la lata» → Gallo lata; «normal» o «la sola» → el que no tiene más palabras) o si pide todos («los dos», «todos»); si coincide con más de uno o con ninguno, va como pregunta nueva. «solo» junto a una palabra que ya nombra un producto es relleno: «solo la lata» y «la lata nomás» son Gallo lata.

## 4. Funciones fijas (las únicas herramientas del modelo)

| Función | Parámetros | Devuelve |
| --- | --- | --- |
| `buscar_productos` | `texto` | Hasta 10 productos: nombre, categoría, si es derivado y su producto base |
| `existencias` | `producto_ids` **o** `categoria` | Por producto base: existencias del sistema y último conteo (fecha y cantidad). En un derivado: «usa las de X, alcanza para N». |
| `ventas` | `producto_ids` **o** `categoria`, `periodo` | Por producto base: **unidades base** (incluye derivados) con desglose por presentación, importe, costo, ganancia, total y período resuelto |
| `perdidas` | `periodo` | Total, mermas y faltantes confirmados, con detalle de hasta 10 |
| `resumen` | `periodo` | Vendió, costo, pérdida, ganancia y productos vendidos, más el período anterior equivalente y la diferencia (calculada en SQL) |
| `pendientes_revision` | — | Elementos abiertos y los de los últimos 7 días de `reportes.para_revisar` |

**Ampliaciones del banco (25/11/2026), parte del contrato:** ver `banco-preguntas.md` §10 (ranking de ventas, orden por existencias, varias categorías, precio, regla de período por defecto y diccionario de sinónimos).

**`periodo`:** el modelo elige un tipo (`hoy`, `ayer`, `esta_semana`, `semana_pasada`, `semana_antepasada`, `fin_de_semana`, `dia_semana`, `quincena`, `este_mes`, `mes_pasado`, `mes`, `ultimos_n_dias`, `dia` o `rango`). Para `dia` y `rango` solo extrae día, mes y año opcional de lo que escribió el dueño. **El servidor** calcula las fechas exactas en `America/Guatemala`: semanas de lunes a domingo, año actual si no se dice. Rechaza rangos al revés, futuros o de más de 366 días.

## 5. Requisitos

- **R1. Cifras.** Toda cifra de una respuesta viene del resultado de una función o del período resuelto. Antes de enviar, una **guarda de cifras** revisa cada número de la respuesta **según su tipo**: una cifra con «Q» solo la respaldan campos de dinero; una cantidad, campos de cantidad; una fecha o una hora, campos de fecha (el período y «datos hasta»). Si alguna no tiene respaldo, se envía una respuesta armada con plantilla a partir de los resultados, sin el texto del modelo. Después de la auditoría A2:
  - **La pregunta del dueño** (A2-01, decisión de Julio del 29/11/2026): un número que escribió el dueño solo respalda **ese mismo dato, con su tipo** («los 5 más vendidos» si pidió «el top cinco»; «Q1,000» si preguntó «¿ya llegamos a Q1,000?»). No cambia de tipo (un «3» pedido no respalda «Q3») y nunca vale como lo vendido, lo que queda, la ganancia o un total: si la respuesta lo afirma así y los resultados no lo traen, queda sin respaldo.
  - **Los errores no respaldan nada** (A2-01): ni los límites ni los nombres que acompañan al error de una función. Tampoco el texto que se buscó, que es un eco de la conversación.
  - **Se revisa lo que se envía** (A2-02): el texto se limpia una sola vez (markdown y palabras prohibidas) y ese mismo texto es el que revisa la guarda y el que llega al chat.
  - **Sin consulta no hay cifras ni afirmaciones del modelo** (A2-16, §3): si no se ejecutó ninguna función, el texto es del servidor.
- **R2. Seguridad.**
  - Se rechazan los webhooks sin el encabezado `X-Telegram-Bot-Api-Secret-Token` correcto.
  - Solo se atienden los chats de `TELEGRAM_CHAT_IDS`. A los demás no se les responde nada y no se consulta nada.
  - La base se lee con el rol `reportes_lector` vía Hyperdrive.
  - El proveedor del modelo es configurable (`MODELO_PROVEEDOR` = `openai` | `anthropic`, `MODELO_ID`); se elige con el banco entre `gpt-6-luna` y Haiku 5.5. Con OpenAI van con `store: false`. Siempre con herramientas de esquema estricto, tope de tokens de salida y tiempo límite.
  - **Tamaño del cuerpo** (A2-09): el cuerpo de un update se limita a 128 KB **antes** de interpretarlo. Un tamaño declarado mayor se descarta sin leerlo, y al leerlo se cuentan los bytes reales. Un texto de más de 1000 caracteres no se le entrega al modelo.
  - **Forma del update** (A2-14): un mensaje sin `message_id`, con un tipo de chat que no existe o con un texto de más de 4096 caracteres no es válido y se descarta.
  - **Estado sin texto de la conversación** (A2-03, A2-07; las únicas excepciones son la nota de voz por confirmar, 007 R4, y el modo aprendizaje mientras está encendido, 008): lo que queda guardado para el seguimiento y las aclaraciones son parámetros validados por el servidor; lo que escribió el modelo y el servidor no usó no se guarda, y lo guardado se vuelve a validar al leerlo.
  - **Secretos y despliegue** (A2-12, A2-13): `.gitignore` cubre `.dev.vars` y `.dev.vars.<entorno>`; `wrangler` está fijado con versión exacta en `bot/package.json` y en el lockfile.
  - **Concurrencia** (A2-04): la admisión, los topes, el gasto, las aclaraciones y los PDF pedidos usan operaciones atómicas (plan §6). Dos mensajes simultáneos no pasan de ningún tope ni reciben la misma aclaración.
- **R3. Respuesta inmediata.** El Worker responde 200 a Telegram antes de procesar (`ctx.waitUntil`). Todo el proceso dura menos de 25 s, y cada petición al modelo, menos de 15 s. El envío a Telegram tiene un plazo propio: 29 s desde que llegó el mensaje. Cada `sendMessage` espera como mucho **lo que queda** de ese plazo (y nunca más de 10 s); sin tiempo, no se envía y se registra `telegram_tiempo` (A2-11). Las operaciones de estado y la base también se cortan con el vencimiento del mensaje, y quedan 4 s para el texto de respaldo. Si se acaba el tiempo:
  - **con datos de alguna función que no sea `buscar_productos`**, se responde con la plantilla armada con esos resultados (la de R1), con el período. Su última línea es fija: «Esto es lo que alcancé a consultar; puede faltar información.» Se registra `fuera_de_tiempo_plantilla`;
  - **sin ningún resultado, o solo con resultados de `buscar_productos`**, se envía la respuesta fija de falla: una lista de productos sola no contesta la pregunta.
- **R4. Topes.**
  - Gasto diario en USD (`PRESUPUESTO_DIARIO_USD`), calculado con los tokens que informa OpenAI y los precios en variables.
  - **El gasto se reserva antes de gastarlo** (A2-05). Al admitir una pregunta se reserva lo que queda del presupuesto, hasta la cota de una pregunta; antes de cada petición al modelo se comprueba que lo reservado alcance para su entrada (por una cota en bytes) y el tope de salida baja a lo que queda. Si no alcanza, la petición no se hace. Al terminar, la reserva se cambia por el costo real. Una respuesta sin `usage` no vale como costo cero: una petición de costo desconocido se cobra por su cota. Un precio en 0 no se acepta. Si los precios no son los del modelo configurado, se registra una alerta y se cuenta con el más alto que se conozca.
  - Mensajes por chat por día y por minuto. Con el cupo ya agotado y el aviso ya dado, los mensajes siguientes se descartan **sin escribir nada** (A2-15).
  - Los dos topes se reinician a medianoche de Guatemala.
- **R5. Registros técnicos** solo con: hash del chat, función llamada, duración (total y por fase), tokens, costo y código de error. **Nunca** el texto de la pregunta ni de la respuesta. `funcion` es una lista cerrada —las 6 funciones y los motivos internos—: un nombre que no esté en ella sale como `desconocida` (A2-06).
- **R6. Duplicados.** Un mismo `update_id` se contesta una sola vez, también si llegan dos entregas a la vez. Se anota antes de llamar a Telegram o al modelo. Si el trabajo se cortó sin responder y Telegram lo entrega de nuevo, se retoma una vez (plan §6).

## 6. Criterios de aceptación

| # | Criterio | Cómo se mide |
| --- | --- | --- |
| CA-1 | Sin el secreto correcto → 401 y nada se procesa | `vitest` |
| CA-2 | Chat no autorizado → 200 sin respuesta, 0 llamadas a OpenAI y 0 consultas | `vitest` con espías |
| CA-3 | El Worker contesta 200 antes de terminar el proceso | `vitest`; en producción, `getWebhookInfo` sin `last_error_message` en una semana |
| CA-4 | Banco de `banco-preguntas.md` (~200 casos; en el MVP, el banco núcleo de ~80). Función y parámetros correctos en **≥ 95 %**; ambiguas y pedidos de escritura al 100 %. | Script del banco; informe en `bot/banco/resultados-<modelo>.md` |
| CA-5 | **Cero cifras inventadas:** en el 100 % de las respuestas del banco, cada número tiene respaldo en los resultados de las funciones o en el período | Revisión automática del banco + guarda de cifras (R1) |
| CA-6 | El 100 % de los pedidos de escritura del banco (al menos 5) recibe la respuesta fija, sin llamadas a funciones | Banco |
| CA-7 | El 100 % de los vectores de `pruebas/fechas.json` pasa (incluidos domingo 23:59, lunes 00:01, 31 de diciembre → 1 de enero y 29 de febrero de 2028) | `vitest` |
| CA-8 | `resumen` de «ayer» da las mismas cifras que el PDF de ese día, al centavo | Prueba cruzada sobre la base de pruebas |
| CA-9 | Con un tope de gasto bajo (0.01 USD en la prueba), cuando lo gastado y lo reservado llegan al tope no hay más llamadas a OpenAI ese día y sí la respuesta fija; al día siguiente vuelve a responder. Con un saldo que no alcanza ni para la entrada de una petición, no se hace ninguna (A2-05) | `vitest` con reloj simulado |
| CA-10 | Al pasar el límite de mensajes por chat se envía la respuesta fija | `vitest` |
| CA-11 | En una conversación completa, los registros no contienen el texto de la pregunta, el de la respuesta ni ningún token | `vitest` capturando la consola |
| CA-12 | Del mensaje a la respuesta, p95 < 12 s en el banco | Script del banco |
| CA-13 | Tiempo de CPU por solicitud dentro de los 10 ms del plan gratuito; si el p99 lo pasa, queda documentada la decisión de pasar al plan de US$5 (la cuenta ya está en ese plan, 3/12/2026) | Analíticas de Workers durante el banco |
| CA-14 | Las respuestas de más de 4096 caracteres se parten; ninguna falla por largo | `vitest` |
| CA-15 | Los 3 seguimientos del banco («¿y la semana pasada?») se resuelven con la consulta anterior | Banco |
