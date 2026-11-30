# 003 · Bot de preguntas

| Campo | Valor |
| --- | --- |
| Estado | Borrador para aprobar |
| Fase | 4 |
| Depende de | 001-vistas-reportes (y las fechas compartidas de 002) |

## 1. Objetivo

Los dueños escriben preguntas en el mismo chat de Telegram («¿cuántas cervezas hay?», «¿cuántos Gallos se vendieron esta semana?») y el bot contesta en lenguaje sencillo con cifras **exactas**. Esas cifras salen de las mismas consultas que el PDF. El bot solo consulta: nunca registra, edita ni borra nada.

## 2. Alcance

**Incluye:** mensajes de texto en chats privados autorizados, los comandos `/start` y `/ayuda`, y las seis funciones fijas de §4.

**No incluye:** SQL libre, registrar o corregir datos, grupos, mensajes de voz o imágenes, ni más usuarios que los dos dueños y Julio.

## 3. Cómo responde

- Usa los mismos términos y las mismas palabras prohibidas que el PDF (002 §5).
- Cada respuesta con cifras dice el período en palabras («del lunes 16 al domingo 22 de noviembre»). Si el período incluye hoy o ayer, agrega «datos hasta las 2:15 a. m.».
- **Producto ambiguo:** si la búsqueda da varios productos base (por ejemplo `Gallo` y `Gallo lata`), los muestra por separado o pregunta cuál. Nunca suma productos base distintos.
- **Producto que no existe:** lo dice y sugiere los nombres más parecidos.
- **Pedidos de escritura** («anotá 2 cervezas», «borrá esa venta»): responde «Solo puedo consultar. Para registrar o corregir algo, use Audit App», sin llamar a ninguna función.
- **Respuestas fijas** (sin pasar por el modelo):

  | Situación | Respuesta |
  | --- | --- |
  | Llega un mensaje que no es texto | «Por ahora solo entiendo mensajes de texto» |
  | Se llegó al tope de gasto o de mensajes | «Por hoy ya no puedo contestar más preguntas. Mañana a las 7:00 llega el reporte de siempre» |
  | Falla la base o el modelo | «No pude consultar los datos en este momento. Intente en unos minutos» |

- **Seguimiento:** «¿y la semana pasada?» reutiliza la última consulta del mismo chat si fue hace menos de 15 minutos. Para eso se guardan solo la función y sus parámetros, **nunca el texto**.
- **Aclaraciones:** cuando el bot pregunta «¿cuántos se vendieron o cuántos quedan?», guarda 10 minutos las dos consultas posibles (función y parámetros, **nunca el texto**). Si el siguiente mensaje del chat es corto (4 palabras o menos) y nombra una sola opción («vendidos», «los que quedan») o las dos («los dos», «ambos»), el servidor ejecuta esa consulta sin pasarle el texto al modelo; el modelo redacta con los resultados y la guarda de cifras revisa la respuesta como siempre. Si no coincide, la aclaración se borra y el mensaje va como pregunta nueva. Lo mismo cuando el bot pregunta cuál de varios productos distintos («¿Gallo o Gallo lata?»): guarda de 2 a 4 consultas, una por producto, con el id y el nombre del producto tal como están en el catálogo. La respuesta corta coincide si sus palabras están en el nombre de un solo producto («la lata» → Gallo lata; «normal» o «la sola» → el que no tiene más palabras) o si pide todos («los dos», «todos»); si coincide con más de uno o con ninguno, va como pregunta nueva.

## 4. Funciones fijas (las únicas herramientas del modelo)

| Función | Parámetros | Devuelve |
| --- | --- | --- |
| `buscar_productos` | `texto` | Hasta 10 productos: nombre, categoría, si es derivado y su producto base |
| `existencias` | `producto_ids` **o** `categoria` | Por producto base: existencias del sistema y último conteo (fecha y cantidad). En un derivado: «usa las de X, alcanza para N». |
| `ventas` | `producto_ids` **o** `categoria`, `periodo` | Por producto base: **unidades base** (incluye derivados) con desglose por presentación, importe, total y período resuelto |
| `perdidas` | `periodo` | Total, mermas y faltantes confirmados, con detalle de hasta 10 |
| `resumen` | `periodo` | Vendió, costo, pérdida, ganancia y productos vendidos, más el período anterior equivalente y la diferencia (calculada en SQL) |
| `pendientes_revision` | — | Elementos abiertos y los de los últimos 7 días de `reportes.para_revisar` |

**Ampliaciones del banco (25/11/2026), parte del contrato:** ver `banco-preguntas.md` §10 (ranking de ventas, orden por existencias, varias categorías, precio, regla de período por defecto y diccionario de sinónimos).

**`periodo`:** el modelo elige un tipo (`hoy`, `ayer`, `esta_semana`, `semana_pasada`, `fin_de_semana`, `dia_semana`, `quincena`, `este_mes`, `mes_pasado`, `mes`, `ultimos_n_dias`, `dia` o `rango`). Para `dia` y `rango` solo extrae día, mes y año opcional de lo que escribió el dueño. **El servidor** calcula las fechas exactas en `America/Guatemala`: semanas de lunes a domingo, año actual si no se dice. Rechaza rangos al revés, futuros o de más de 366 días.

## 5. Requisitos

- **R1. Cifras.** Toda cifra de una respuesta viene del resultado de una función o del período resuelto. Antes de enviar, una **guarda de cifras** revisa cada número de la respuesta **según su tipo**: una cifra con «Q» solo la respaldan campos de dinero; una cantidad, campos de cantidad; una fecha o una hora, campos de fecha (el período y «datos hasta»). Si alguna no tiene respaldo, se envía una respuesta armada con plantilla a partir de los resultados, sin el texto del modelo.
- **R2. Seguridad.**
  - Se rechazan los webhooks sin el encabezado `X-Telegram-Bot-Api-Secret-Token` correcto.
  - Solo se atienden los chats de `TELEGRAM_CHAT_IDS`. A los demás no se les responde nada y no se consulta nada.
  - La base se lee con el rol `reportes_lector` vía Hyperdrive.
  - El proveedor del modelo es configurable (`MODELO_PROVEEDOR` = `openai` | `anthropic`, `MODELO_ID`); se elige con el banco entre `gpt-6-luna` y Haiku 5.5. Con OpenAI van con `store: false`. Siempre con herramientas de esquema estricto, tope de tokens de salida y tiempo límite.
- **R3. Respuesta inmediata.** El Worker responde 200 a Telegram antes de procesar (`ctx.waitUntil`). Todo el proceso dura menos de 25 s, y cada petición al modelo, menos de 15 s. Si se acaba el tiempo:
  - **con datos de alguna función que no sea `buscar_productos`**, se responde con la plantilla armada con esos resultados (la de R1), con el período y «datos hasta». Su última línea es fija: «Esto es lo que alcancé a consultar; puede faltar información.» Se registra `fuera_de_tiempo_plantilla`;
  - **sin ningún resultado, o solo con resultados de `buscar_productos`**, se envía la respuesta fija de falla: una lista de productos sola no contesta la pregunta.
- **R4. Topes.**
  - Gasto diario en USD (`PRESUPUESTO_DIARIO_USD`), calculado con los tokens que informa OpenAI y los precios en variables.
  - Mensajes por chat por día y por minuto.
  - Los dos topes se reinician a medianoche de Guatemala.
- **R5. Registros técnicos** solo con: hash del chat, función llamada, duración, tokens, costo y código de error. **Nunca** el texto de la pregunta ni de la respuesta.
- **R6. Duplicados.** Un mismo `update_id` se procesa una sola vez.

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
| CA-9 | Con el tope de gasto en 0.001 USD, después de pasarlo no hay más llamadas a OpenAI ese día y sí la respuesta fija; al día siguiente vuelve a responder | `vitest` con reloj simulado |
| CA-10 | Al pasar el límite de mensajes por chat se envía la respuesta fija | `vitest` |
| CA-11 | En una conversación completa, los registros no contienen el texto de la pregunta, el de la respuesta ni ningún token | `vitest` capturando la consola |
| CA-12 | Del mensaje a la respuesta, p95 < 12 s en el banco | Script del banco |
| CA-13 | Tiempo de CPU por solicitud dentro de los 10 ms del plan gratuito; si el p99 lo pasa, queda documentada la decisión de pasar al plan de US$5 | Analíticas de Workers durante el banco |
| CA-14 | Las respuestas de más de 4096 caracteres se parten; ninguna falla por largo | `vitest` |
| CA-15 | Los 3 seguimientos del banco («¿y la semana pasada?») se resuelven con la consulta anterior | Banco |
