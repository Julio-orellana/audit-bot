# 003 · Plan

## 1. Estructura

```
bot/
  wrangler.toml          # Hyperdrive, KV, regla Text para ../db/consultas/*.sql, nodejs_compat (lo necesita pg)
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
    seguimiento.ts       # `ultima:<chat>` en KV (función y parámetros, 15 min)
    aclaracion.ts        # `aclaracion:<chat>` en KV (las opciones de una aclaración, 10 min) y sus palabras clave
    topes.ts             # gasto diario y mensajes por chat (KV)
    textos.ts            # instrucciones del modelo y respuestas fijas
    formato.ts           # dinero, fechas y horas como en el PDF
    registro.ts          # registros sin texto (R5)
  banco/
    preguntas.json       # banco de preguntas con lo esperado
    correr.ts            # `npm run banco`: modelos falsos (CI) o el real (`--modelo=real`); escribe resultados-<modelo>.md
  pruebas/               # vitest + @cloudflare/vitest-pool-workers
```

## 2. Flujo de un mensaje

1. `POST /telegram`. Se compara `X-Telegram-Bot-Api-Secret-Token` en tiempo constante; si no coincide, 401.
2. Si el `update_id` ya está en KV, 200 sin hacer nada. Si no, se guarda (TTL 24 h).
3. Si el chat no está en `TELEGRAM_CHAT_IDS`, 200 sin hacer nada (solo se registra el hash del chat).
4. 200 inmediato; el resto corre en `ctx.waitUntil`.
5. Topes: mensajes del chat y gasto del día. Si se pasó alguno, respuesta fija.
6. `sendChatAction: typing`.
7. Modelo con las 6 herramientas. Hasta 3 rondas de llamadas, que pueden ser en paralelo. 15 s máximo por llamada y 25 s en total.
   - **Antes de llamar al modelo** se mira si hay una aclaración pendiente (`aclaracion:<chat>`, §6). Si el mensaje tiene 4 palabras o menos y nombra una sola opción (o «los dos», «todos»), el servidor ejecuta esa llamada y el modelo recibe solo los resultados, con las herramientas cerradas: el texto del dueño no se le pasa. Si no coincide, la aclaración se borra y el mensaje sigue como pregunta nueva.
   - **Si el modelo pide una aclaración**, agrega al final de su texto un bloque `<opciones>` con la llamada de cada opción. El servidor lo quita del texto, lo valida y lo guarda (§6).
   - **Fuera de tiempo** (15 s de una petición o 25 s en total): si alguna herramienta que no sea `buscar_productos` ya respondió con datos, se envía la plantilla de `plantilla.ts` con esos resultados —con su período, «datos hasta» aunque el período sea viejo, y el aviso de §5— y se registra `fuera_de_tiempo_plantilla`. Vale también para lo que alcanzó a responder en una ronda a medias. Sin ningún resultado con datos, o solo con resultados de `buscar_productos`, la respuesta fija de falla.
8. Guarda de cifras (R1).
9. Envío de la respuesta, partida si pasa de 4096 caracteres.
10. Se suma el costo (tokens de `usage` × precios) en KV y se escribe el registro técnico.

Límite de la plataforma: Cloudflare cancela lo que sigue pendiente en `waitUntil` a los 30 segundos de haber respondido. Por eso el presupuesto total es de 25 s.

## 3. Instrucciones del modelo (`textos.ts`)

- Fecha y hora actuales en Guatemala, calculadas por el servidor.
- Las definiciones de CONTEXTO §4 y las palabras prohibidas.
- Reglas:
  - Solo cifras de los resultados de las herramientas; no sumar, restar ni calcular porcentajes.
  - Si una cifra no está en los resultados, decir que no se tiene ese dato.
  - No sumar productos base distintos.
  - Ante un pedido de escritura, la respuesta fija.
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
- La pregunta del dueño respalda por valor, con cualquier tipo: repetirle un número que él escribió no es inventar.
- Si alguna cifra no tiene respaldo, se registra `cifra_sin_respaldo` (sin el texto) y se responde con una plantilla armada con los resultados de las herramientas.
- La misma plantilla responde cuando se acaba el tiempo (§2, paso 7), con dos diferencias: si solo hay resultados de `buscar_productos` no sale (va la respuesta fija de falla), y su última línea es fija: «Esto es lo que alcancé a consultar; puede faltar información.» La plantilla de la guarda no lleva ese aviso.

## 6. Estado en KV (un namespace, `ESTADO`)

| Clave | Contenido | TTL |
| --- | --- | --- |
| `upd:<update_id>` | 1 | 24 h |
| `gasto:<AAAA-MM-DD>` | USD acumulados | 3 días |
| `msj:<hash chat>:<AAAA-MM-DD>` | contador | 2 días |
| `ultima:<hash chat>` | función y parámetros de la última consulta, **sin texto** | 15 min |
| `aclaracion:<hash chat>` | las opciones de una aclaración (2; o de 2 a 4 entre productos), cada una como herramienta y parámetros, y entre productos su id y su nombre del catálogo, **sin texto del dueño** | 10 min |

Unas 5 escrituras por mensaje (la de `ultima:` solo si hubo consulta), muy por debajo del límite diario de escrituras del plan gratuito de KV con dos usuarios. Que KV tarde en propagar no importa a esta escala: en el peor caso el tope se pasa por una pregunta.

**Qué guarda `ultima:`** (aprobado por Julio, 29/11/2026; `seguimiento.ts`):

- El valor es `{ "en": <milisegundos>, "consultas": [{ "funcion", "parametros" }] }`. Nunca la pregunta, la respuesta ni los resultados.
- Se guardan las consultas **con datos** de la última ronda que las tuvo (pueden ser varias en paralelo), como máximo 4, con los parámetros tal como los mandó el modelo: ids, nombres de categoría, el período y valores enumerados. Una consulta que dio error no se guarda.
- `buscar_productos` solo se guarda si fue lo único que se consultó (una pregunta de precio) y encontró productos. De ella se guarda `texto_buscado`, el texto ya normalizado por el servidor, no lo que escribió el modelo ni el dueño.
- Si en la pregunta no se consultó nada (un saludo, una aclaración), lo guardado no se toca: la consulta anterior sigue valiendo hasta que venza.
- Se guarda también cuando la respuesta fue la plantilla (guarda de cifras o fuera de tiempo) y cuando el servidor ejecutó la opción de una aclaración. No se guarda si la pregunta terminó en la respuesta fija de falla.
- La edad se comprueba al leer (`en`), porque KV puede tardar en vencer una clave. Un valor de más de 4000 caracteres no se guarda, y algo mal guardado cuenta como nada.

**Qué guarda `aclaracion:`** (`aclaracion.ts`):

- El valor es `{ "en": <milisegundos>, "opciones": [{ "herramienta", "parametros" }, { "herramienta", "parametros" }] }`: una opción de `ventas` y una de `existencias`. En una aclaración entre productos (abajo), cada opción lleva además `producto_id` y `nombre`. Nunca el texto del dueño ni el de la respuesta.
- **Formato del modelo.** Al final de su mensaje: `<opciones>[{"herramienta":"ventas","parametros":{…}},{"herramienta":"existencias","parametros":{…}}]</opciones>`. El servidor quita el bloque siempre (también si está mal o sin cerrar) y solo guarda si: es una lista JSON de exactamente dos opciones; cada una tiene solo `herramienta` y `parametros`; las herramientas son distintas y tienen palabras clave; y `parametros` cumple el esquema estricto de esa herramienta (CONTRATO §4.3: todas las propiedades y ninguna de más). Los nombres de categoría se cambian por los del catálogo (`categorias.sql`); si uno no existe, no se guarda. Así en KV solo quedan ids, números, valores enumerados y nombres del catálogo.
- Se guarda solo si la pregunta del modelo es lo que de verdad se le envió al dueño (si la guarda de cifras la bloqueó, no).
- **Palabras clave**, fijas en el código (no se guardan). Una palabra del mensaje coincide si empieza con una de ellas, sin tildes ni mayúsculas:

  | Opción | Palabras clave |
  | --- | --- |
  | `ventas` | `vend`, `venta`, `salier`, `salio` |
  | `existencias` | `qued`, `hay`, `bodega`, `existencia`, `inventario` |
  | todas | `los dos`, `las dos`, `ambos`, `ambas` (solo con 2 opciones), `los tres`, `las tres` (con 3), `los cuatro`, `las cuatro` (con 4), `todos`, `todas` |

- **Cuándo coincide** el siguiente mensaje: tiene 4 palabras o menos; sus palabras clave son de una sola opción (o es una frase de «las dos», sin nombrar ninguna); y fuera de ellas solo lleva palabras de relleno («los», «que», «se», «cuántos»…). Si dice algo más («vendidos ayer», «los de corona», «no»), no coincide: una palabra de más puede cambiar lo que se pide, y eso lo tiene que leer el modelo.
- **Aclaración entre productos** (29/11/2026). Cuando el modelo pregunta cuál de varios productos distintos («¿Gallo o Gallo lata?»), el bloque lleva de 2 a 4 opciones `{ "herramienta", "parametros", "producto_id" }`. Se guarda solo si: todas son de la misma herramienta (`ventas` o `existencias`) y de productos distintos; cada una pide solo su producto (`producto_ids` = `[producto_id]`, `categorias` nulo) y cumple el esquema estricto; y cada `producto_id` salió en los resultados de `buscar_productos` de **esa** conversación. El servidor le agrega a cada opción `nombre`: el nombre de ese resultado, normalizado (§1.3 del contrato, palabras de `a-z0-9` separadas por un espacio). Es un dato del catálogo; el modelo no lo manda y el texto del dueño nunca se guarda.
- **Cuándo coincide** entre productos: 4 palabras o menos; fuera del relleno (el de arriba más «un», «una», «ese»…) y de las palabras clave de la herramienta («la lata que queda»), todas las palabras están, enteras y sin la «s» final, en el nombre de **una sola** opción («lata» → Gallo lata). «normal», «sola», «solo», «sencillo» o «regular» eligen la opción cuyo nombre está contenido en el de todas las demás (Gallo frente a Gallo lata); si una de esas palabras es parte de un nombre, cuenta como nombre. Una frase de «todas» elige todas si no dice nada más. Si coincide con más de una opción («gallo») o con ninguna («corona», «la lata normal»), va como pregunta nueva.
- Leerla la gasta: se borra al llegar el siguiente mensaje de texto del chat, coincida o no. Los comandos y los mensajes que no son texto no la tocan. Una lectura más por pregunta; la escritura y el borrado, solo cuando hay aclaración.

## 7. Configuración

- **Hyperdrive:** cadena de conexión del rol `reportes_lector`, con la **caché de consultas desactivada** para que «datos hasta» sea real. Un cliente `pg` por mensaje, cerrado al terminar.
- **Webhook:** `setWebhook` con `secret_token`, `allowed_updates: ["message"]` y `drop_pending_updates: true`. Los chat id de los dueños se obtienen con `getUpdates` **antes** de configurar el webhook, porque con el webhook activo `getUpdates` deja de funcionar.
- **Secretos** (los de `tech-stack.md` más estos, que son nuevos):
  - `PRECIO_ENTRADA_USD_MTOK` y `PRECIO_SALIDA_USD_MTOK`
  - `LIMITE_MENSAJES_DIA` (sugerido 40) y `LIMITE_MENSAJES_MINUTO` (sugerido 6)
  - el namespace KV `ESTADO`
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
| Un mensaje intenta cambiar las reglas del bot | No hay ninguna herramienta que escriba ni SQL libre; lo peor posible es una respuesta equivocada, y la guarda de cifras la limita |
