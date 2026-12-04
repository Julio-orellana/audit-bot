# 003 · Plan

## 1. Estructura

```
bot/
  wrangler.toml          # Durable Objects, KV, Hyperdrive, regla Text para ../db/consultas/*.sql, nodejs_compat (lo necesita pg)
  src/
    index.ts             # fetch: secreto → update → duplicado → autorización → 200 + waitUntil(procesar)
    pregunta.ts          # una pregunta: modelo + herramientas → guarda de cifras → texto, gasto, última consulta y aclaraciones
    telegram.ts          # sendMessage, sendChatAction, partir mensajes largos
    modelo/              # interfaz común y adaptadores por fetch: openai.ts (Responses API, store:false) y
                         # anthropic.ts (Messages API); conversar.ts: máx. 3 rondas, 15 s por petición, 25 s en total
    herramientas/        # una por función: esquema JSON + ejecución con db/consultas
    fechas.ts            # resolver `periodo` en America/Guatemala (Intl), mismos vectores que Python
    consultas.ts         # carga los .sql y traduce :nombre → $n
    guarda_cifras.ts     # R1: cada cifra, contra los campos de su tipo
    campos.ts            # el tipo de cada campo de los resultados (dinero, cantidad, fecha…): el único lugar
    plantilla.ts         # la respuesta armada solo con los resultados: cuando la guarda bloquea al modelo o se acaba el tiempo
    respuesta_directa.ts # cuándo contesta el servidor con la plantilla, sin otra petición al modelo
    seguimiento.ts       # `ultima:<chat>` en KV (función y parámetros efectivos, 15 min)
    estado.ts            # los dos Durable Objects: `EstadoChat` y `EstadoGlobal` (§6)
    aclaracion.ts        # las opciones de una aclaración (10 min) y sus palabras clave
    topes.ts             # límites, precios del modelo, admisión de mensajes y gasto diario
    textos.ts            # instrucciones del modelo, respuestas fijas e intenciones cerradas
    formato.ts           # dinero, fechas y horas como en el PDF
    registro.ts          # registros sin texto (R5)
  banco/
    preguntas.json       # banco de preguntas con lo esperado
    correr.ts            # `npm run banco`: modelos falsos (CI) o el real (`--modelo=real`); escribe resultados-<modelo>.md
  pruebas/               # vitest + @cloudflare/vitest-pool-workers; auditoria_a2.test.ts: una sección por hallazgo de A2
```

## 2. Flujo de un mensaje

Entre paréntesis, el hallazgo de la auditoría A2 (29/11/2026) que cambió el paso.

1. `POST /telegram`. Se compara `X-Telegram-Bot-Api-Secret-Token` en tiempo constante; si no coincide, 401.
2. El cuerpo se lee con un tope de 128 KB **antes** de interpretarlo: un tamaño declarado mayor se descarta sin leerlo, y al leerlo se cuentan los bytes reales (A2-09). Un update tiene que traer el mensaje completo: `message_id`, un tipo de chat que exista y, si hay texto, de no más de 4096 caracteres (A2-14). Lo que no cumple, 200 sin hacer nada.
3. Si el chat no es privado o no está en `TELEGRAM_CHAT_IDS`, 200 sin hacer nada (solo se registra el hash del chat).
4. 200 inmediato; el resto corre en `ctx.waitUntil`.
5. **Admisión**, en una sola operación atómica del objeto del chat (A2-04, A2-15; §6):
   1. si el update ya se admitió, es un duplicado y no se hace nada. Solo se retoma si quedó sin terminar hace un minuto o más, y una sola vez;
   2. si el cupo del chat ya estaba cerrado y el aviso ya se dio, el mensaje se descarta **sin escribir nada**;
   3. si no, queda anotado y contado. El mensaje que agota el cupo recibe la respuesta fija, una sola vez.

   Antes de esto no se llama a Telegram ni al modelo.
6. Los comandos, los mensajes que no son texto y los textos de más de 1000 caracteres (A2-09) reciben un texto fijo, sin modelo.
7. **Reserva del gasto** (A2-05): se reserva para esta pregunta lo que queda del presupuesto del día, hasta la cota de una pregunta (§6). Sin saldo, respuesta fija y no se llama al modelo.
8. `sendChatAction: typing`, repetido cada 4 s hasta enviar la respuesta. Nadie lo espera: si falla o tarda, la respuesta sale igual. Un pedido de archivos recibe antes su frase fija (paso 6).
9. Modelo con las 6 herramientas. Hasta 3 rondas de llamadas, que pueden ser en paralelo. 15 s máximo por llamada y 25 s en total.
   - **Antes de cada petición** se comprueba que lo reservado alcance para su entrada —por su cota: los bytes de lo que se envía— y el tope de tokens de salida se baja a lo que queda. Si no alcanza para una respuesta mínima (512 tokens), la petición no se hace (A2-05).
   - **Antes de llamar al modelo** se mira si hay una aclaración pendiente (§6). Si el mensaje tiene 4 palabras o menos y nombra una sola opción (o «los dos», «todos»), el servidor ejecuta esa llamada y el modelo recibe solo los resultados, con las herramientas cerradas: el texto del dueño no se le pasa. Si no coincide, la aclaración se borra y el mensaje sigue como pregunta nueva.
   - **Si el modelo pide una aclaración**, escribe la clave `ACLARAR` y un bloque `<opciones>` con la llamada de cada opción. El servidor quita el bloque, lo valida (§6) y **escribe él la pregunta** a partir de esas opciones (A2-16).
   - **Fuera de tiempo** (15 s de una petición o 25 s en total) **o sin saldo a media pregunta**: si alguna herramienta que no sea `buscar_productos` ya respondió con datos, se envía la plantilla de `plantilla.ts` con esos resultados —con su período y el aviso de §5— y se registra `fuera_de_tiempo_plantilla`. Vale también para lo que alcanzó a responder en una ronda a medias. Sin ningún resultado con datos, o solo con resultados de `buscar_productos`, la respuesta fija de falla (o la del tope, si fue por saldo).
   - **Respuesta directa (2/12/2026).** Después de una ronda, si hubo una sola consulta clara y el diccionario entiende todas las palabras de la pregunta, el servidor contesta con `plantilla.ts` y no hace otra petición al modelo. Comparaciones, varias consultas, errores o palabras desconocidas las redacta el modelo. La guarda revisa también la plantilla; si no la aprueba, redacta el modelo.
   - **Consultas juntas:** las que esperan a la vez comparten una transacción READ ONLY, y el resultado no espera el COMMIT.
10. **Qué texto sale** (A2-16):
    - si el modelo eligió una **intención cerrada** (`SALUDO`, `GRACIAS`, `AYUDA`, `SOLO_CONSULTA`, `NO_REGISTRADO`, `SIN_DATO`, `SOLO_DATOS`, `NO_DISPONIBLE`, `ACLARAR`), el texto fijo del servidor para esa intención. Una clave nunca se envía tal cual;
    - si **no se ejecutó ninguna herramienta** y el modelo redactó otra cosa, su texto no se envía: sale la respuesta fija que pide escribir la pregunta completa y se registra `respuesta_sin_consulta`;
    - si **todas las consultas dieron error**, el texto sale del código del error («Solo tengo datos hasta hoy»); si ese error no tiene texto propio, el de la intención cerrada que eligió el modelo o la respuesta fija que pide escribir la pregunta completa. `buscar_productos` es un paso intermedio: solo cuenta si no se consultó nada más;
    - si alguna consulta respondió, el texto del modelo pasa a la guarda de cifras.
11. Guarda de cifras (R1), sobre **el mismo texto que se va a enviar**: se limpia una sola vez (markdown y palabras prohibidas) y ese valor es el que se revisa y el que sale (A2-02).
12. Se cambia la reserva por el costo real (tokens de `usage` × precios) y se guarda la última consulta (§6), sin retrasar el envío.
13. Envío de la respuesta, partida si pasa de 4096 caracteres. Cada `sendMessage` espera como mucho lo que queda del plazo de entrega —29 s desde que llegó el mensaje— y nunca más de 10 s; sin tiempo, no se envía (A2-11).
14. Si la respuesta era una aclaración, se activa **solo si Telegram la aceptó** y no llegó otro mensaje del chat mientras tanto (A2-08). Después, el registro técnico: `funcion` sale de una lista cerrada (A2-06).

Límite de la plataforma: Cloudflare cancela lo que sigue pendiente en `waitUntil` a los 30 segundos de haber respondido. Por eso el presupuesto total es de 25 s y el plazo de entrega, de 29 s.

**Un vencimiento por mensaje (A2-11).** Los dos plazos son instantes fijos desde que llegó el mensaje, y llegan a cada operación:

- **hasta los 25 s:** la admisión, la reserva, la aclaración, la última consulta, la conexión a la base, sus consultas y el modelo. Una operación de estado espera como mucho lo que queda, y nunca más de 5 s. Si quedan menos de 14 s, la consulta SQL recibe ese tiempo, más un segundo, como `statement_timeout`;
- **hasta los 29 s:** el envío. Los 4 s de diferencia son el margen para el texto de respaldo.

## 3. Instrucciones del modelo (`textos.ts`)

- Fecha y hora actuales en Guatemala, calculadas por el servidor.
- Las definiciones de CONTEXTO §4 y las palabras prohibidas.
- Reglas:
  - Solo cifras de los resultados de las herramientas; no sumar, restar ni calcular porcentajes.
  - Si una cifra no está en los resultados, decir que no se tiene ese dato.
  - No sumar productos base distintos.
  - Ante un pedido de escritura, la clave `SOLO_CONSULTA` (el texto fijo lo pone el servidor).
  - Sin llamar a ninguna herramienta, el modelo no redacta: escribe solo una clave de las intenciones cerradas de §2, paso 10 (A2-16).
  - «¿cómo va la venta?», «¿cuánto llevamos?» y «¿cómo vamos?» sin producto ni fecha son `hoy`, con ese ejemplo en la lista (pedido del diccionario, PR #19).
- Formato: frases cortas, sin tablas ni markdown, dinero como en el PDF y como máximo unos 600 caracteres.

## 4. Herramientas

- Esquemas JSON con `strict: true` y `additionalProperties: false`. Los campos opcionales van como requeridos con `null` permitido, como exige el modo estricto.
- `periodo` tiene un `tipo` enumerado, más `dia` y `rango` con `{dia, mes, anio | null}`. `fechas.ts` lo resuelve y valida (spec §4).
- Cada herramienta devuelve como máximo 20 filas y siempre incluye `periodo_resuelto` y `datos_hasta`, para que la guarda de cifras y el texto tengan con qué respaldarse.
- `buscar_productos` normaliza el texto igual que `nombre_busqueda` (minúsculas, sin tildes, y quita la «s» final de plurales simples: «gallos» → «gallo»).
- `resumen` usa `resumen_comparado.sql`, que devuelve el período, el anterior y la diferencia ya calculada en SQL.
- **Cualquier id de `buscar_productos` (29/11/2026).** `ventas` y `existencias` aceptan en `producto_ids` el id de un producto base o el de una presentación, y el modelo no tiene que distinguirlos: las instrucciones solo dicen «use los ids que devolvió buscar_productos». `ventas` lleva cada id a su producto base, sin repetidos, y lo avisa en `ajustes` (`presentacion_cambiada_por_su_base`) si alguno era una presentación; `existencias` de una presentación ya traía las existencias de su base y para cuántas alcanza (CONTRATO §4.4 y §4.5). Motivo: en el banco núcleo, `gpt-6-luna` (20 veces más barato que `gpt-6.2-sol`) fallaba casi siempre por mandar ids de presentaciones donde se esperaba el base. El banco compara los ids ya llevados a su base (`compararLlamada`).

## 5. Guarda de cifras

- Se extraen de la respuesta todas las cifras, cada una con su tipo: dinero (con «Q» o «quetzales»), cantidades, porcentajes, «N días», fechas y horas.
- Se normalizan (comas, `Q`, decimales) y cada una se busca **solo en los campos de su tipo** de los resultados de esa conversación:

  | Cifra de la respuesta | La respaldan |
  | --- | --- |
  | Dinero | Campos de dinero (`numeric` del contrato) |
  | Cantidad | Campos de cantidad |
  | Porcentaje | Campos de porcentaje |
  | Fecha u hora | Campos de fecha: el período resuelto, `datos_hasta` y las fechas de las filas (último conteo, día de un elemento para revisar). Una fecha se compara entera: día, mes y año |
  | «N días» | Los días que abarca un período resuelto, o un campo de cantidad |

- El tipo de cada campo está en un solo lugar, `bot/src/campos.ts`, armado con las columnas de CONTRATO §2 y §3 y las claves de las seis herramientas (§4.3). **Un campo sin tipo no respalda nada**, y `pruebas/campos.test.ts` falla si una columna del contrato o una clave de un resultado queda sin clasificar.
- Los textos de la base (nombres, motivos, etiquetas) respaldan las cifras que traen escritas, con el tipo con que están escritas.
- Los ids y las posiciones no respaldan nada: ni el `puesto` del ranking de ventas ni el `orden` y la `prioridad` de «Para revisar» (son 1, 2, 3… y respaldarían cualquier cantidad pequeña). «Los 5 más vendidos» lo respalda el `limite` que el ranking de ventas devuelve (el que aplicó el servidor: 5 si el modelo no pidió otro) o un total de filas (`total_productos`, `total_filas`) que valga 5. El número de una lista al empezar el renglón no se revisa: ordena, no es una cifra del negocio.
- **La pregunta del dueño** (A2-01, decisión de Julio del 29/11/2026). Un número que escribió el dueño solo respalda **ese mismo dato, con su tipo**:

  | En la pregunta | Respalda | No respalda |
  | --- | --- | --- |
  | «dame el top cinco» | «los 5 más vendidos» | «Q5», «se vendieron 5» |
  | «¿ya llegamos a Q1,000?» | «todavía no llega a Q1,000» | «1,000 cervezas», «ya vendió Q1,000» |
  | «¿y hace 400 días?» | «hace 400 días» | «se vendieron 400» |
  | «el 15 de noviembre» | «el 15 de noviembre» | «15 cervezas» |

  - El tipo no cambia: un «3» pedido no respalda «Q3». Las dos excepciones son de fechas y nunca de importes: un número suelto de la pregunta («¿y el 15?») puede ser el día o el año de una fecha, o los días de «los últimos 7».
  - **Nunca vale como dato del negocio.** Si la respuesta da la cifra como lo vendido, lo que queda, la ganancia, lo perdido o un total («se vendieron 40», «quedan 40», «Q300 de ganancia») y los resultados no la traen, queda sin respaldo aunque el dueño la haya escrito. Lo decide `afirmaUnDato`, que mira las palabras pegadas a la cifra dentro de su frase: es una red para las formas directas, no un lector de frases. «Los 5 más vendidos» no es una afirmación: ahí el 5 dice cuántos renglones hay.
- **Los errores no respaldan nada** (A2-01). El resultado de una herramienta que dio error no se lee: sus límites («de 1 a 20») y los nombres que repite son de la validación. Tampoco respalda `texto_buscado`, que es un eco de lo que se buscó. Cuando todo lo consultado dio error y la guarda bloquea, la plantilla da el mensaje fijo de ese error.
- **Se revisa lo que se envía** (A2-02): la guarda recibe el texto ya limpio, el mismo que sale a Telegram.
- **Sin ninguna herramienta ejecutada** la guarda no llega a correr: el texto es del servidor (§2, paso 10; A2-16).
- Lo que la guarda sigue sin hacer: comprobar que una cifra de los **resultados** esté junto al concepto correcto (que «Q146» sea la ganancia y no el costo). Eso lo miden las instrucciones y el banco.
- Si alguna cifra no tiene respaldo, se registra `cifra_sin_respaldo` (sin el texto) y se responde con una plantilla armada con los resultados de las herramientas.
- La misma plantilla responde cuando se acaba el tiempo (§2, paso 7), con dos diferencias: si solo hay resultados de `buscar_productos` no sale (va la respuesta fija de falla), y su última línea es fija: «Esto es lo que alcancé a consultar; puede faltar información.» La plantilla de la guarda no lleva ese aviso.

## 6. Estado: Durable Objects y KV

**Lo que necesita exclusión vive en dos clases de Durable Object** con almacenamiento SQLite (`estado.ts`; A2-04, T23). Un objeto atiende una operación a la vez, y cada método lee, decide y escribe sin esperar nada en medio: dos llamadas simultáneas nunca se mezclan.

| Objeto | Qué guarda | Operaciones atómicas |
| --- | --- | --- |
| `EstadoChat`, uno por chat (su nombre es el hash del chat) | Los mensajes admitidos: `update_id`, día, minuto, intento y qué se sabe de su respuesta | `admitir`: una sola vez por `update_id`, y cuenta el mensaje en el día y en el minuto. `terminar`: anota si la entrega quedó confirmada, rechazada o incierta |
| | La aclaración pendiente | `guardarAclaracion`: solo si ese sigue siendo el último mensaje del chat. `tomarAclaracion`: la lee y la borra; de dos mensajes simultáneos la recibe uno |
| `EstadoGlobal`, uno solo | Un cargo de gasto por pregunta, en millonésimas de USD, y las reservas que todavía nadie confirmó | `reservar`: aparta lo que queda del presupuesto. `confirmar`: quien la pidió la recibió. `cargar`: cambia la reserva por el costo real |
| | Los PDF pedidos (005): chat, nombres del catálogo, fechas y hora | `anotarPdf`: comprueba los tres topes y anota. `soltarPdf`: GitHub lo rechazó; suelta solo ese intento. `pdfEnCurso`: lo que lee «¿ya está mi PDF?» |
| | Los pedidos de PDF que el flujo ya reclamó (005 plan §1.1) | `reclamarPdf`: `true` solo para el primero que llega con ese `pedido_id` |

- **Por qué dos clases.** Los topes de un chat no dependen de los demás, y así un chat no espera a otro. El presupuesto y los 10 PDF diarios son de todos: necesitan un solo lugar.
- **Admitido no es terminado.** Cloudflare corta el trabajo a los 30 s. Si Telegram vuelve a entregar un update que quedó sin terminar hace un minuto o más, se retoma una vez, sin gastar cupo de nuevo; el segundo intento lleva su propio cargo. Uno terminado no se contesta otra vez.
- **Entrega confirmada, rechazada o incierta** (auditoría A5-07; decisión de Julio, 4/12/2026). Al empezar a enviar la respuesta, el mensaje queda con entrega incierta, y ya no se retoma. Después se anota lo que contestó Telegram: confirmada si la recibió; rechazada si contestó que no la entregó y nada de ella llegó al chat. Solo un mensaje con la entrega rechazada se retoma si Telegram lo vuelve a entregar, y una sola vez. Lo incierto (la respuesta de Telegram se perdió, o el mensaje iba en varios trozos y alguno sí llegó) no se reenvía.
- **Un efecto que llega tarde no se aplica** (auditoría A5-08). El Worker espera cada operación de estado 5 s como mucho, o lo que quede del mensaje. Dejar de esperar no la detiene, así que las operaciones que cambian algo llevan al objeto el instante en que vence la espera, y el objeto no aplica nada pasado ese instante: ni admite el mensaje, ni gasta la aclaración o la nota de voz, ni anota la reserva. Una reserva de gasto que sí se anotó pero cuya respuesta se perdió queda sin confirmar: si nadie la confirma ni la liquida en un minuto, deja de contar y se borra.
- **Nunca se guarda** el id de un chat ni texto de la conversación, salvo lo transcrito de una nota de voz, 10 minutos como mucho (007 plan §4), y lo que guarda cifrado el modo aprendizaje (008). Lo vencido se borra al escribir: los mensajes a las 24 h, los cargos a los 2 días y los PDF al día siguiente.
- **Si un objeto falla** o no contesta a tiempo en la admisión o en la reserva, no se llama al modelo: el dueño recibe la respuesta fija de falla y se registra `inesperado`. En las demás operaciones se registra `estado` y la respuesta sale igual.

**En KV (`ESTADO`)** queda lo que no necesita exclusión:

| Clave | Contenido | TTL |
| --- | --- | --- |
| `ultima:<hash chat>` | función y parámetros **efectivos** de la última consulta, **sin texto** (A2-03) | 15 min |
| `inventario:cursor` e `inventario:prod:<id>` | avisos de inventario (006): los escribe un solo cron | 006 |

Las claves `upd:`, `msj:`, `min:`, `gasto:`, `aclaracion:`, `pdf:` y `pdf_en_curso:` ya no se leen ni se escriben. No se borran a mano: todas tienen TTL, y la última vence a los 3 días del despliegue.

**El gasto del día** (A2-05; `topes.ts`):

- **Un cargo por pregunta.** El gasto del día es la suma de sus cargos. Los simultáneos se suman, y repetir uno no lo cuenta dos veces.
- **Reserva.** Al admitir la pregunta se anota como cargo `min(saldo, cota de una pregunta)`. La cota es de 4 peticiones (3 rondas y la final) a 30 000 tokens de entrada y el tope de salida cada una: unos US$0.02 con los precios de producción.
- **Dentro de la pregunta**, cada petición se comprueba contra lo reservado (§2, paso 9). La cota de entrada son los bytes de lo que se envía: un token nunca ocupa menos de un byte, así que el proveedor no puede contar más. Suele ser 3 o 4 veces más que lo real: el bot deja de contestar un poco antes de agotar el presupuesto, nunca después.
- **Liquidación.** Al terminar, el cargo pasa a ser el costo real. Si esa escritura falla, se queda la reserva ya confirmada, que es mayor. Una petición cuyo costo no se conoce (se cortó por tiempo, falló la red, o la respuesta vino sin `usage`) se cobra por su cota, no por cero. Un error HTTP del proveedor no cobra tokens: ese sí cuenta cero.
- **Los precios son los del modelo.** `topes.ts` tiene la tabla de precios (`PRECIOS`). Si `MODELO_ID` no está en ella, o los precios de `wrangler.toml` no son los suyos, se registra `precio_modelo` y el gasto se cuenta con el precio más alto que se conozca, entre la tabla y lo configurado. Se comprueba en cada mensaje, porque un Worker no tiene un arranque propio.
- Un precio en 0 no se acepta: se usa el de por defecto y se registra `config_invalida`.

**Qué guarda `ultima:`** (aprobado por Julio, 29/11/2026; corregido por A2-03; `seguimiento.ts`):

- El valor es `{ "v": 2, "en": <milisegundos>, "consultas": [{ "funcion", "parametros" }] }`. Nunca la pregunta, la respuesta ni los resultados.
- Se guardan las consultas **con datos** de la última ronda que las tuvo (pueden ser varias en paralelo), como máximo 4. Una consulta que dio error no se guarda.
- **Solo parámetros efectivos**: los que el servidor validó y usó. Son ids de producto, el período (números y valores enumerados), `orden` y `limite`, y las categorías **con el nombre del catálogo** que trae el resultado, no como las escribió el modelo. Un parámetro que el servidor ignoró (una categoría junto a `producto_ids`, un `limite` sin `orden`) queda en `null`, y uno que la herramienta no tiene no se guarda. Cada herramienta dice cuáles son los suyos (`efectivos`).
- `buscar_productos` solo se guarda si fue lo único que se consultó (una pregunta de precio) y encontró productos. De ella se guardan **los ids de los productos encontrados**, nunca el texto buscado (lo escribe el modelo con palabras del dueño).
- Si en la pregunta no se consultó nada (un saludo, una aclaración), lo guardado no se toca: la consulta anterior sigue valiendo hasta que venza.
- Se guarda también cuando la respuesta fue la plantilla (guarda de cifras o fuera de tiempo) y cuando el servidor ejecutó la opción de una aclaración. No se guarda si la pregunta terminó en la respuesta fija de falla.
- **Al leer se aplica el mismo contrato**: cada consulta se valida entera (función de las 6, esquema estricto, ids válidos); la que no cumple se descarta, y un valor sin `"v": 2` —el formato anterior a la corrección, que podía traer texto— cuenta como nada.
- La edad se comprueba al leer (`en`), porque KV puede tardar en vencer una clave. Un valor de más de 4000 caracteres no se guarda.

**Qué guarda una aclaración** (`aclaracion.ts`, en el objeto del chat):

- El valor es `{ "en": <milisegundos>, "opciones": [{ "herramienta", "parametros" }, { "herramienta", "parametros" }] }`: una opción de `ventas` y una de `existencias`. En una aclaración entre productos (abajo), cada opción lleva además `producto_id` y `nombre`. Nunca el texto del dueño ni el de la respuesta.
- **Formato del modelo.** Al final de su mensaje: `<opciones>[{"herramienta":"ventas","parametros":{…}},{"herramienta":"existencias","parametros":{…}}]</opciones>`. El servidor quita el bloque siempre (también si está mal o sin cerrar) y solo guarda si: es una lista JSON de exactamente dos opciones; cada una tiene solo `herramienta` y `parametros`; las herramientas son distintas y tienen palabras clave; y `parametros` cumple el esquema estricto de esa herramienta (CONTRATO §4.3: todas las propiedades y ninguna de más). Los nombres de categoría se cambian por los del catálogo (`categorias.sql`); si uno no existe, no se guarda. Así solo quedan guardados ids, números, valores enumerados y nombres del catálogo.
- **Cada opción se valida como se va a ejecutar** (A2-07). Pasa por la misma preparación sin efectos que usa la herramienta (`preparar`: ids, límite y período): una llamada que iba a fallar —un id que no es válido, un período futuro— no se guarda. Lo que el servidor ignoraría queda en `null`. Y las opciones tienen que hablar de lo mismo: en «vendido o lo que queda», las dos de los mismos productos, o las dos por categoría; entre productos, lo mismo en todo (período, orden) salvo el producto.
- **La pregunta la escribe el servidor** (A2-16) a partir de las opciones ya validadas: una frase fija para «vendido o lo que queda» y, entre productos, «¿De cuál: Gallo o Gallo lata?» con los nombres del catálogo. Del texto del modelo no sale nada. Si el modelo ya consultó datos (algo más que `buscar_productos`), su texto es una respuesta: el bloque se ignora.
- **Se activa solo después de entregarse** (A2-08): `index.ts` la guarda cuando Telegram aceptó la pregunta, y solo si mientras se contestaba no llegó otro mensaje del chat. Si no, se registra `aclaracion_no_entregada`.
- **Palabras clave**, fijas en el código (no se guardan). Una palabra del mensaje coincide si empieza con una de ellas, sin tildes ni mayúsculas:

  | Opción | Palabras clave |
  | --- | --- |
  | `ventas` | `vend`, `venta`, `salier`, `salio` |
  | `existencias` | `qued`, `hay`, `bodega`, `existencia`, `inventario` |
  | todas | `los dos`, `las dos`, `ambos`, `ambas` (solo con 2 opciones), `los tres`, `las tres` (con 3), `los cuatro`, `las cuatro` (con 4), `todos`, `todas` |

- **Cuándo coincide** el siguiente mensaje: tiene 4 palabras o menos; sus palabras clave son de una sola opción (o es una frase de «las dos», sin nombrar ninguna); y fuera de ellas solo lleva palabras de relleno («los», «que», «se», «cuántos»…). Si dice algo más («vendidos ayer», «los de corona», «no»), no coincide: una palabra de más puede cambiar lo que se pide, y eso lo tiene que leer el modelo.
- **Aclaración entre productos** (29/11/2026). Cuando el modelo pregunta cuál de varios productos distintos («¿Gallo o Gallo lata?»), el bloque lleva de 2 a 4 opciones `{ "herramienta", "parametros", "producto_id" }`. Se guarda solo si: todas son de la misma herramienta (`ventas` o `existencias`) y de productos distintos; cada una pide solo su producto (`producto_ids` = `[producto_id]`, `categorias` nulo) y cumple el esquema estricto; y cada `producto_id` salió en los resultados de `buscar_productos` de **esa** conversación. El servidor le agrega a cada opción `nombre`: el nombre de ese resultado, normalizado (§1.3 del contrato, palabras de `a-z0-9` separadas por un espacio). Es un dato del catálogo; el modelo no lo manda y el texto del dueño nunca se guarda.
- **Lo que no existe** (4/12/2026, `sugerencias.ts`). Si ninguna búsqueda encontró nada y no se consultó ningún dato, el servidor compara lo buscado con los nombres activos del catálogo (pares de letras) y ofrece hasta 3, solo los que llegan al parecido mínimo (0.6), como una aclaración entre productos. Una opción también puede ser una categoría (`categoria` en lugar de `producto_id`). La consulta que se guarda, ventas o existencias, y su período salen de la pregunta, no del modelo.
- **Cuándo coincide** entre productos: 4 palabras o menos; fuera del relleno (el de arriba más «un», «una», «ese»…) y de las palabras clave de la herramienta («la lata que queda»), todas las palabras están, enteras y sin la «s» final, en el nombre de **una sola** opción («lata» → Gallo lata). «normal», «sola», «solo», «sencillo» o «regular» eligen la opción cuyo nombre está contenido en el de todas las demás (Gallo frente a Gallo lata); si una de esas palabras es parte de un nombre, cuenta como nombre. **«solo» y «sola» junto a otra palabra que ya nombra una sola opción son relleno** («solo la lata», «la lata sola» → Gallo lata), igual que «nomás» y «solamente» («la lata nomás»); por sí solas («solo», «la sola»), o junto a un nombre que no distingue («solo gallo»), siguen eligiendo la normal (pedido de Julio sobre el PR #21). Una frase de «todas» elige todas si no dice nada más. Si coincide con más de una opción («gallo») o con ninguna («corona», «la lata normal»), va como pregunta nueva.
- Leerla la gasta: se borra al llegar el siguiente mensaje de texto del chat, coincida o no. Los comandos y los mensajes que no son texto no la tocan.

## 7. Configuración

- **Hyperdrive:** cadena de conexión del rol `reportes_lector`, con la **caché de consultas desactivada** para que «datos hasta» sea real. Un cliente `pg` por mensaje, cerrado al terminar.
- **Webhook:** `setWebhook` con `secret_token`, `allowed_updates: ["message", "callback_query"]` (los botones de 007) y `drop_pending_updates: true`. Los chat id de los dueños se obtienen con `getUpdates` **antes** de configurar el webhook, porque con el webhook activo `getUpdates` deja de funcionar.
- **Secretos** (los de `tech-stack.md` más estos, que son nuevos):
  - `PRECIO_ENTRADA_USD_MTOK` y `PRECIO_SALIDA_USD_MTOK`
  - `LIMITE_MENSAJES_DIA` (sugerido 40) y `LIMITE_MENSAJES_MINUTO` (sugerido 6)
  - el namespace KV `ESTADO` y los Durable Objects `CHATS` y `GLOBAL` (no son secretos)
- **OpenAI:** proyecto propio con límite de gasto mensual, clave restringida a ese proyecto y `OPENAI_MODEL=gpt-6-luna` para empezar.

## 8. Elección del modelo

1. Armar `banco/preguntas.json` con la lista de los dueños más casos de Julio: existencias, ventas por producto, categoría y período, derivados (cubetazos), ambiguos (Gallo y Gallo lata), pérdidas, resumen, pendientes, 5 pedidos de escritura, 3 seguimientos y fechas difíciles.
2. Correr el banco con `gpt-6-luna` sobre la base de pruebas cargada con los casos de 001.
3. Si no cumple CA-4 o CA-5, correrlo con `gpt-6.1-terra`.
4. Registrar la elección, la tasa de aciertos y el costo por pregunta en `bot/banco/resultados-<modelo>.md`.

## 9. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| El modelo confunde productos | `buscar_productos` siempre primero; ambigüedad → preguntar; banco con casos de nombres parecidos; el servidor acepta el id de una presentación o el de su base (§4) |
| El modelo calcula o inventa | Instrucciones, funciones que ya traen las diferencias y guarda de cifras |
| Pasar los 30 s de `waitUntil` | Presupuesto de 25 s, máximo 3 rondas y tiempos límite por llamada |
| CPU por encima de 10 ms | Resultados de 20 filas como máximo; medir en el banco (CA-13); plan de US$5 si hace falta |
| Neon dormido: primera consulta lenta | Un reintento de conexión dentro del presupuesto de tiempo |
| Un mensaje intenta cambiar las reglas del bot | No hay ninguna herramienta que escriba ni SQL libre; sin consulta el texto es del servidor (A2-16) y con consulta lo limita la guarda de cifras |
| Mensajes o preguntas simultáneas (A2-04) | Operaciones atómicas en Durable Objects (§6) |
| Una consulta trae muchas filas antes de recortar (A2-10) | El recorte se hace en Postgres (`db/consultas/bot/`, CONTRATO §3.19) |
