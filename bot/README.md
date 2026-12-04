# Bot de preguntas (`bot/`)

Worker de Cloudflare que atiende a los dueños por Telegram: recibe la pregunta, se la pasa al modelo con 6 herramientas de solo lectura (y una más, `pedir_pdf`, si pide un PDF), revisa cada cifra de la respuesta contra los resultados (guarda de cifras) y contesta. La spec está en `spec/features/003-bot-preguntas/`.

## Cómo está armado

| Archivo | Qué hace |
| --- | --- |
| `src/index.ts` | Webhook: secreto, tope de bytes del cuerpo, lista blanca, 200 inmediato, admisión (duplicados y topes), reserva del gasto y entrega con plazo |
| `src/pregunta.ts` | Una pregunta de punta a punta: búsqueda previa → modelo → herramientas → intención cerrada o guarda → texto. Si las pistas del diccionario ya dicen qué producto buscar (y no es ambiguo), el servidor lo busca antes de llamar al modelo y le pasa el resultado |
| `src/modelo/` | Interfaz común y los adaptadores de OpenAI (Responses API) y Anthropic (Messages API); rondas y tiempos límite en `conversar.ts` |
| `src/herramientas/` | Las 6 funciones fijas, con esquema estricto (`db/consultas/CONTRATO.md` §4), y `pedir_pdf` (005), que resuelve qué PDF se pide y no da cifras |
| `src/guarda_cifras.ts` y `src/plantilla.ts` | Ningún número sale sin respaldo; si falta, se envía la plantilla armada con los resultados |
| `src/respuesta_directa.ts` | Cuándo contesta el servidor con la plantilla, sin la segunda petición al modelo: una sola consulta clara y una pregunta que el diccionario entiende entera |
| `src/campos.ts` | El tipo de cada campo de los resultados (dinero, cantidad, fecha…). Una columna nueva se clasifica aquí: sin tipo no respalda nada y `pruebas/campos.test.ts` falla |
| `src/aclaracion.ts` | Las opciones de una aclaración («¿vendidos o los que quedan?»), validadas como se van a ejecutar, y las palabras clave con que el dueño elige una |
| `src/sugerencias.ts` | Un producto o una categoría que no existe: hasta 3 nombres parecidos, como aclaración |
| `src/textos.ts` | Respuestas fijas, intenciones cerradas (lo único que el modelo puede elegir sin consultar) e instrucciones del modelo |
| `src/seguimiento.ts` | La última consulta del chat en KV: solo parámetros efectivos, sin texto |
| `src/estado.ts` | Los dos Durable Objects: mensajes admitidos, aclaraciones, gasto y PDF pedidos, con operaciones atómicas (003 plan §6) |
| `src/topes.ts` | Los límites y los precios del modelo; mensajes por chat y gasto del día, con reserva antes de llamar al modelo |
| `src/registro.ts` | Registros sin texto: evento, función y códigos son listas cerradas. Es lo único que escribe en la consola: el despacho, «escribiendo…», la revisión del inventario y el diagnóstico de versión de la base pasan por `registrar()` |
| `src/destinatarios.ts` | La única lista de chats que reciben datos del negocio (`TELEGRAM_CHAT_IDS`): respuestas, PDF y avisos de inventario. `TELEGRAM_CHAT_ID_ADMIN` recibe solo avisos técnicos de texto fijo |
| `src/despachar.ts` | Cron Trigger de producción (6:47 a. m.): lanza el flujo del reporte diario en PDF en GitHub (abajo, «Reporte diario a la hora») |
| `src/inventario_bajo.ts` | Cron Trigger de producción: avisa a los dueños cuando un producto llega al 20 % de su última carga o se agota. Las cuentas son de `db/consultas/inventario_bajo.sql`; aquí, el texto y el estado de entrega (abajo, «Aviso de inventario bajo») |
| `src/pdf.ts` y `src/firma.ts` | PDF a pedido (005): topes, firma y disparo de `pdf-a-pedido.yml` (abajo, «PDF a pedido») |
| `src/catalogo/` | Apodos (004): propuesta, aprobación con botones, uso y respaldo (abajo, «Apodos») |
| `src/voz.ts` y `src/transcripcion.ts` | Notas de voz (007): transcripción, confirmación con botones y corrección (abajo, «Notas de voz») |
| `src/aprendizaje.ts` | Modo aprendizaje (008): guarda cifradas las preguntas que salieron mal, durante la prueba (abajo, «Modo aprendizaje») |
| `banco/` | Banco de preguntas para elegir el modelo, y banco de voz |

## Pruebas

```bash
cd bot
npm ci --ignore-scripts
npm run typecheck
npm test
```

Ninguna prueba llama a una API real: el proveedor del modelo, Telegram y GitHub están simulados (`pruebas/utiles.ts`), y las claves de `vitest.config.ts` son inventadas. Las pruebas corren con el entorno `produccion` de `wrangler.toml`.

`pruebas/auditoria_a2.test.ts` tiene una sección por hallazgo corregido de la auditoría de seguridad A2 (abajo).

Las pruebas que ejecutan herramientas necesitan un Postgres local con los casos de referencia. Sin él se saltan; en la CI son obligatorias.

```bash
# Solo contra un Postgres local, nunca contra Neon.
createdb audit_bot_pruebas
bot/pruebas/preparar_base.sh postgresql://<usuario>@127.0.0.1:5432/audit_bot_pruebas
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgres://reportes_lector:sin-clave@127.0.0.1:5432/audit_bot_pruebas
npm test
```

## Entornos

`wrangler.toml` tiene dos. Wrangler **no hereda** variables ni bindings entre entornos, así que producción repite todo.

| | Desarrollo (por defecto) | Producción (`--env produccion`) |
| --- | --- | --- |
| Worker | `aylupita-reportes-bot` | `aylupita-reportes-bot-produccion` |
| `MODELO_ID` | `gpt-6.2-sol` | `gpt-6-luna` |
| Precios (USD por millón de tokens) | 2.00 de entrada / 10.00 de salida | 0.10 / 0.50 |
| `PRESUPUESTO_DIARIO_USD` | 10.00 | 0.50 |
| Mensajes por chat | 200 al día, 20 por minuto | 40 al día, 6 por minuto |
| Bot de Telegram | el de prueba | `@AyLupitaReportesBot` |
| Durable Objects, KV y Hyperdrive | los suyos | los suyos |

Cada entorno tiene sus propios Durable Objects (el gasto y los topes de las pruebas no se mezclan con los reales), su propio KV, su propio Hyperdrive y sus propios secretos.

### Preparar un entorno (una sola vez)

Antes, `npm ci --ignore-scripts` (instala el wrangler del lockfile). Los pasos son los mismos; para producción se agrega `--env produccion` a cada comando. Los ids que devuelven los dos primeros reemplazan los marcadores `MARCADOR_ID_…` de `wrangler.toml`.

```bash
cd bot

# 1. KV para la última consulta y los avisos de inventario. Los Durable Objects los crea el despliegue.
npx --no-install wrangler kv namespace create ESTADO                      # [--env produccion]

# 2. Hyperdrive con el rol reportes_lector y la caché de consultas DESACTIVADA
#    (para que «datos hasta» sea real). La cadena de conexión se escribe solo en la terminal.
npx --no-install wrangler hyperdrive create aylupita-lector --connection-string="postgres://reportes_lector:…" --caching-disabled

# 3. Secretos. Nunca van en wrangler.toml ni en el repositorio.
for secreto in TELEGRAM_BOT_TOKEN TELEGRAM_WEBHOOK_SECRET TELEGRAM_CHAT_IDS TELEGRAM_CHAT_ID_ADMIN OPENAI_API_KEY INTERNO_SECRETO; do
  npx --no-install wrangler secret put "$secreto"                         # [--env produccion]
done
```

Con `MODELO_PROVEEDOR = "anthropic"` el secreto es `ANTHROPIC_API_KEY` en lugar de `OPENAI_API_KEY`.

Wrangler está fijado con versión exacta en `package.json` y en el lockfile (auditoría A2-13). Por eso los comandos llevan `npx --no-install`: usan el que instaló `npm ci` y, si falta, fallan en lugar de bajar otra versión. Para actualizarlo se cambia la versión en `package.json` y se regenera el lockfile en un PR. Antes de usar un comando por primera vez, confirme sus opciones con `--help`: cambian entre versiones.

### Desplegar

```bash
npx --no-install wrangler deploy                      # desarrollo
npx --no-install wrangler deploy --env produccion     # producción
```

#### La migración de los Durable Objects

`wrangler.toml` declara las clases `EstadoChat` y `EstadoGlobal` en `[[migrations]]`, con almacenamiento SQLite. No hay que crear nada en el panel: `wrangler deploy` la aplica la primera vez, en cada entorno.

1. Si ya tiene preparado el entorno de desarrollo, despliéguelo primero y pregúntele algo al bot de prueba.
2. Despliegue producción, de preferencia con el bar cerrado. Los contadores de mensajes, el gasto y los PDF de ese día empiezan en cero.
3. Mire los registros: no debe haber `"codigo_error"` con `estado`, `inesperado` ni `precio_modelo`.

- Tiene que ser `wrangler deploy`: `wrangler versions upload` no aplica migraciones.
- Las claves viejas de KV vencen solas en 3 días. No hay que borrarlas.
- Una migración ya desplegada no se edita. Para otra clase se agrega otro `[[migrations]]` con su `tag`.
- **Para volver atrás**, despliegue una corrección que siga exportando las dos clases. No cuente con `wrangler rollback` a una versión anterior a la migración.

### Configurar el webhook

Después del primer despliegue se configura el webhook de ese bot (003 plan §7), con los chat id ya obtenidos con `getUpdates`:

```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  --data-urlencode "url=https://<worker>.<cuenta>.workers.dev/telegram" \
  --data-urlencode "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  --data-urlencode 'allowed_updates=["message","callback_query"]' \
  --data-urlencode "drop_pending_updates=true"
```

`callback_query` son los botones de las notas de voz y de los apodos. **Si el webhook ya estaba configurado**, se actualiza con el mismo comando sin `drop_pending_updates` (para no perder mensajes en camino) y siempre con `secret_token`. Después se comprueba:

```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo" | jq .result.allowed_updates
```

Orden para pasar a producción: medir el modelo con el banco (abajo), desplegar producción solo con el chat de Julio en `TELEGRAM_CHAT_IDS` y, cuando responda bien, agregar a los dueños.

Para cambiar de modelo se editan `MODELO_ID` y los dos precios del entorno, y se despliega: el costo de cada pregunta se calcula con esos precios. Si el modelo no está en `PRECIOS` (`src/topes.ts`), se agrega ahí con los suyos.

`MODELO_ESFUERZO` (opcional, solo con OpenAI) baja el esfuerzo de razonamiento del modelo. Antes de ponerlo en `wrangler.toml` se mide con `npm run banco -- --modelo=real --esfuerzo=low`: tiene que cumplir `banco-preguntas.md` §8.

### Ver los registros en el panel de Cloudflare

Producción guarda sus registros en Workers Logs (`[env.produccion.observability]` en `wrangler.toml`), así que no hace falta tener `wrangler tail` corriendo cuando algo pasa:

1. En el panel de Cloudflare, abra **Workers & Pages**.
2. Elija **aylupita-reportes-bot-produccion**.
3. Abra **Observability**.

Ahí se filtra por texto o por campo: `escribiendo_estado`, `"evento":"error"`, `inventario_fallido`… Son las mismas líneas de `wrangler tail`, sin texto de los dueños ni cifras. Cloudflare las guarda como máximo 7 días. Las peticiones no se guardan (`invocation_logs = false`): llevan el secreto del webhook en un encabezado. El entorno de desarrollo no guarda registros.

### Ver cuánto tarda cada fase

```bash
npx --no-install wrangler tail --env produccion --format json | jq -r '.logs[].message[]'
```

Cada pregunta deja una línea `"evento":"mensaje"`, sin texto, con sus milisegundos: `ms_admision` (Durable Object), `ms_busqueda_previa`, `ms_modelo` (uno por petición), `ms_herramientas` (uno por consulta), `ms_guarda`, `ms_envio` (Telegram) y `duracion_ms`, hasta quedar enviada la respuesta. En Workers el reloj solo avanza con la red: lo que es puro cálculo, como la guarda, marca 0.

### Verificar «escribiendo…»

Antes de llamar al modelo, el Worker manda `sendChatAction` y espera su respuesta como mucho 800 ms; después lo repite cada 4 s, sin esperarlo, hasta enviar. Cada pregunta que llega al modelo deja una línea sobre ese primer envío, sin texto:

```bash
npx --no-install wrangler tail --env produccion --format json | jq --unbuffered -r '.logs[].message[] | select(contains("\"escribiendo\""))'
```

Con `tail` corriendo, mande al bot una pregunta (un comando como `/ayuda` no muestra «escribiendo…»):

```json
{"evento":"escribiendo","chat":"0123456789abcdef","escribiendo_ms":180,"escribiendo_estado":"ok"}
```

| `escribiendo_estado` | Qué pasó | Qué revisar |
| --- | --- | --- |
| `ok` | Telegram aceptó la acción | El Worker hizo su parte. Si no se ve, mirar el chat abierto en otro dispositivo o app de Telegram mientras se hace una pregunta que tarde |
| `http_<código>` | Telegram la rechazó | El código: 400 (petición o chat), 401 (token), 403 (bot bloqueado), 429 (demasiadas peticiones) |
| `error` | La petición falló sin respuesta | Red entre Cloudflare y Telegram |
| `tope` | No contestó en 800 ms; la consulta siguió sin esperarla | Si se repite, Telegram está respondiendo lento. La petición sigue en camino (hasta 3 s), así que puede verse igual |

Si una pregunta no deja ninguna línea `escribiendo`, el Worker desplegado no es este (`wrangler deployments list --env produccion`) o el mensaje no llegó al modelo (comando, pedido de archivo, tope). `escribiendo_ms` cuenta dentro de `duracion_ms`, no dentro de `ms_admision`.

## Reporte diario a la hora (Cron Trigger, 002)

GitHub atrasa los horarios de `.github/workflows/reporte-diario.yml` hasta un día entero. El Worker de **producción** tiene un Cron Trigger a las 12:47 UTC (6:47 a. m. en Guatemala, `[env.produccion.triggers]` de `wrangler.toml`) que le pide a GitHub correr ese flujo con `workflow_dispatch`, `ref: main`, `tipo: auto` y `destino: duenos` (`src/despachar.ts`). Desarrollo no tiene Cron Trigger. Los horarios de GitHub se quedan de respaldo: el flujo no envía dos veces el mismo reporte y, sin fecha, revisa también los dos días anteriores.

Si GitHub no contesta 204, el Worker espera 30 s y lo intenta otra vez; si tampoco, le manda a Julio (`TELEGRAM_CHAT_ID_ADMIN`) un texto fijo. El registro solo lleva el evento, el intento y el código de estado: nunca el token ni lo que contestó GitHub.

### Crear el token (una vez al año)

1. En GitHub, con la cuenta dueña del repositorio: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Nombre: `aylupita-reportes-bot (Cron Trigger)`. **Expiration:** 1 año (custom, la fecha de hoy + 365 días). Anote la fecha en su calendario para renovarlo antes.
3. **Resource owner:** `Julio-orellana`. **Repository access:** *Only select repositories* → solo `audit-bot`.
4. **Permissions → Repository permissions → Actions: Read and write.** Nada más (GitHub agrega solo *Metadata: Read*, que es obligatorio).
5. **Generate token** y cópielo: GitHub no lo vuelve a mostrar.

### Cargarlo en el Worker de producción

```bash
cd bot
npx --no-install wrangler secret put GITHUB_DISPATCH_TOKEN --env produccion   # pega el token cuando lo pida
npx --no-install wrangler deploy --env produccion                             # sube el Cron Trigger
```

El token se escribe solo en la terminal, cuando wrangler lo pide: nunca en un archivo, en `.dev.vars` ni en un comando. Para comprobar que funciona: al día siguiente, en la pestaña **Actions** del repositorio debe aparecer una ejecución de «Reporte diario» con el evento `workflow_dispatch` hacia las 12:47 UTC (la del horario de GitHub, si llega, termina sin enviar nada). Los registros del Worker se ven con `npx --no-install wrangler tail --env produccion`. Al renovar el token se repite `wrangler secret put` con el nuevo; no hace falta desplegar otra vez.

## Aviso de inventario bajo (006)

El Worker de **producción** revisa el inventario a las 10:05 a. m., a la 1:05 p. m. y cada hora de 4:05 p. m. a 2:05 a. m. de Guatemala. Por cada carga de un producto manda, una sola vez cada uno, los avisos INVENTARIO BAJO (queda el 20 % o menos de lo que había justo después de la carga) y AGOTADO. No pasa por el modelo ni escribe en la base. Las cuentas (la referencia, el porcentaje y si está bajo o agotado) las hace la consulta `db/consultas/inventario_bajo.sql`; el Worker escribe el texto y lleva el estado de entrega. El estado vive en dos claves de KV, `inventario:estado` e `inventario:envio`: cada revisión hace 2 lecturas y, como mucho, 2 escrituras, haya los productos que haya. Las reglas y el diseño están en `spec/features/006-inventario-bajo/` (`plan.md` §2).

La primera revisión después de desplegar toma las cargas de las últimas 24 horas y avisa en ese momento de lo que ya esté bajo o agotado; de las cargas más viejas no hay avisos. Como no sabe qué avisos de ese día ya había mandado la versión anterior, alguno puede llegar una vez más. La primera revisión de cada día es completa: vuelve a calcular todas las referencias y recupera cualquier carga que se hubiera hecho visible con más de un día de atraso. Necesita `reportes` 1.2.0 en la base.

Las claves de la versión anterior (`inventario:cursor` e `inventario:prod:<id>`) ya no se leen. Si quedaron en KV no estorban; se pueden borrar con `npx --no-install wrangler kv key delete --binding ESTADO --env produccion --remote "inventario:cursor"` (y lo mismo con cada `inventario:prod:<id>` que muestre `wrangler kv key list --prefix inventario:prod:`).

**A quién le llegan.** Solo a los chats de `TELEGRAM_CHAT_IDS`, la misma lista que puede preguntarle al bot y pedir un PDF. `TELEGRAM_CHAT_ID_ADMIN` no recibe copia: a ese chat le llegan solo los avisos de falla, con un texto fijo. Para que Julio reciba los avisos de inventario, su chat va también en `TELEGRAM_CHAT_IDS`.

**Cambiar el horario.** Edite la segunda línea de `crons` en `[env.produccion.triggers]` y despliegue. Las horas van en UTC: la de Guatemala más 6. No hay que tocar el código.

**Si algo falla,** Julio recibe un texto fijo y el motivo queda en los registros (`npx --no-install wrangler tail --env produccion`) como `"evento":"inventario_fallido"`, con un código y sin cifras. La próxima revisión retoma desde donde quedó.

**Si un aviso no le llega a alguien.** Cada aviso se lleva por carga, umbral y destinatario. Si Telegram lo rechaza para un chat (por ejemplo, porque bloqueó al bot), se reintenta en cada revisión solo para ese chat, y Julio recibe un texto fijo la primera vez. Si no se puede saber si llegó (la respuesta de Telegram se perdió), no se repite, para no mandarlo dos veces, y Julio también lo sabe. En los registros sale como `"evento":"inventario_revisado"` con `"codigo_error":"aviso_pendiente"` o `"aviso_incierto"`.

## Notas de voz (007)

El dueño manda una nota de hasta 60 segundos, el bot contesta `Entendí: "…"` y espera:

- **✅ Correcto:** contesta la pregunta, igual que si la hubieran escrito.
- **✏️ Corregir:** manda el texto para copiarlo, corregirlo y enviarlo.

Los botones valen 10 minutos y una sola vez. Hasta que el dueño toca Correcto no se consulta nada. El audio no se guarda; el texto vive en el Durable Object del chat y se borra al usarlo o al vencer. Ninguno de los dos sale en los registros.

**Costo.** `gpt-transcribe` cuesta US$0.0045 por minuto (`PRECIO_AUDIO_USD_MIN`): una nota de 20 segundos, US$0.0015; 10 al día, unos US$0.45 al mes. La pregunta confirmada cuesta aparte, como cualquiera. Las dos cosas cuentan en `PRESUPUESTO_DIARIO_USD`, y la nota gasta un mensaje del cupo.

**Si algo falla:**

| Qué se ve | Qué revisar |
| --- | --- |
| Los botones no hacen nada | El webhook no pide `callback_query` («Configurar el webhook») |
| Siempre «No le entendí la nota de voz…» | Los registros, en la línea con `"funcion":"voz_no_entendida"`: `modelo_config` es que falta `OPENAI_API_KEY` (hace falta aunque el modelo sea de Anthropic); `modelo_http`, que OpenAI la rechazó (el código va en `http`); `telegram_red`, que no se pudo descargar el audio |
| Entiende mal los nombres | Correr el banco de voz y agregar el apodo en `src/sinonimos.ts`. Los nombres del catálogo se renuevan cada 24 horas |

**Banco de voz** (`banco-preguntas.md` §11). Sin opciones usa un transcriptor falso. El real necesita una Mac con `ffmpeg`, porque genera los audios con una voz sintética:

```bash
npm run banco:voz
read -s OPENAI_API_KEY && export OPENAI_API_KEY
npm run banco:voz -- --modelo=real
npm run banco:voz -- --modelo=real --sin-pistas    # para ver cuánto ayudan las palabras clave
```

## PDF a pedido (005)

«PDF de gallos de ayer» → el bot confirma en una línea y el flujo `pdf-a-pedido.yml` de GitHub le manda el PDF a ese mismo chat en uno o dos minutos.

- **Qué se puede pedir:** de 1 a 5 productos, o de 1 a 3 categorías, hasta 92 días. Sin producto ni categoría, un día es el reporte diario de ese día y varios días son el reporte general del período. El bot no pregunta de qué. «Todo», «todos los productos», «general», «completo» y «el reporte» cuentan como sin producto ni categoría (`src/pedido_pdf.ts`).
- **Preguntas por un PDF ya pedido** («¿ya está mi pdf?», «no me ha llegado»): las contesta el servidor con un texto fijo, sin modelo y sin pedir otro. El estado sale del último pedido guardado: qué PDF es y a qué hora se pidió.
- **El modelo solo dice qué se pide.** `pedir_pdf` se le ofrece solo si el dueño pidió un PDF. El servidor valida, revisa los topes, firma y dispara una vez por mensaje, y todos los textos son fijos.
- **Topes:** 3 por chat al día, 10 entre todos y 1 en preparación por chat, que se libera a los 5 minutos. No cuentan los que GitHub rechazó. Dos pedidos en el mismo instante no pasan de ningún tope.
- **Lo que ve GitHub** (el repositorio es público): ids, fechas, la hora del pedido, la referencia del chat, la identidad del pedido y la firma. Nunca nombres ni el chat id.
- **Un pedido, una vez.** Antes de leer la base, el flujo le pide al bot que anote la identidad del pedido (`POST /interno/reclamar-pdf`, con `INTERNO_SECRETO`). Si ya estaba anotada, termina sin enviar nada: volver a ejecutar el mismo pedido en GitHub no manda otro PDF. Si el bot no contesta, el PDF no se genera, y Julio y el chat reciben el aviso de falla.
- **Si GitHub rechaza el pedido**, se reintenta una vez; si tampoco, Julio recibe un aviso fijo, el chat lo sabe y ese pedido no cuenta.
- **Si la respuesta de GitHub se pierde**, no se reintenta: el pedido pudo salir y llegarían dos PDF. Sigue contando y el dueño recibe «Si en 5 minutos no le llega, pídamelo de nuevo.» En los registros queda `pdf_incierto`.
- **«En pdf» después de una respuesta** («mándamelo en pdf», «¿y en pdf?») pide el PDF de la consulta anterior, sin modelo. Sin consulta anterior, el bot pregunta de qué fecha.
- **Si el período no tiene movimientos** (por ejemplo «PDF de hoy» antes de la primera venta), el flujo no manda un PDF vacío: el chat recibe «No hay movimientos registrados en ese período todavía. Lo último llegó a las <hora>.» Eso lo decide y lo contesta `reporte/a_pedido.py`; el bot confirma el pedido igual.

### Cargar el secreto de la firma

`PDF_FIRMA_SECRETO` tiene que ser **el mismo valor** en el Worker y en GitHub, de 32 caracteres o más. GitHub no deja leer un secreto ya guardado: si no tiene el valor a mano, cree uno nuevo y cárguelo en los dos sitios.

Los dos lados lo normalizan igual (`src/firma.ts` y `reporte/firma.py`): de los extremos se recortan solo espacios y saltos de línea. Si queda otro carácter que no se ve en un extremo (un tabulador, un espacio duro, la marca U+FEFF de un archivo de texto), ninguno de los dos lo acepta: el bot no llama a GitHub y Julio recibe el aviso. Un valor de `openssl rand -hex 32` nunca tiene ese problema.

```bash
cd bot
openssl rand -hex 32                                                       # solo si hace falta uno nuevo
gh secret set PDF_FIRMA_SECRETO                                            # lo pide en la terminal
npx --no-install wrangler secret put PDF_FIRMA_SECRETO --env produccion    # el mismo valor
npx --no-install wrangler deploy --env produccion
```

Usa también `GITHUB_DISPATCH_TOKEN`, el mismo del reporte diario. Sin alguno de los dos, el bot no llama a GitHub y Julio recibe el aviso. Con valores distintos no hay aviso: el flujo termina sin enviar nada y el PDF no llega.

El flujo del PDF usa además `BOT_INTERNO_URL` e `INTERNO_SECRETO`, los mismos secretos de GitHub que el flujo diario (abajo, «Apodos»): con ellos reclama el pedido en el bot. Sin ellos, todos los pedidos terminan en el aviso de falla.

El bot y el flujo se despliegan juntos: la firma lleva la identidad del pedido desde el 4/12/2026, y un bot anterior no la manda. Después de fusionar un cambio de la firma, despliegue el Worker enseguida.

## Apodos (004)

Todos los días, el flujo diario llama a `POST /interno/proponer` con los ids de los productos que esperan apodos, si hay. Julio recibe una propuesta de apodos por cada uno y, aparte, las palabras que el bot no encontró 2 veces o más (5 por día como mucho). Si no hay nada, el bot no escribe ni gasta. Un producto que no salió por una falla pasajera se vuelve a pedir en la revisión siguiente, hasta 5 veces. Detalles: `spec/features/004-catalogo-vivo/plan.md` §1.2 y §1.3.

**Aprobar.** Nada se aprueba solo. Funciona solo en el chat de `TELEGRAM_CHAT_ID_ADMIN`, que además tiene que estar en `TELEGRAM_CHAT_IDS`:

| Julio toca o escribe | Qué pasa |
| --- | --- |
| Aprobar | Se guardan los apodos sin advertencia; los demás llegan en otro mensaje para elegirlos |
| Elegir | Marca o desmarca cada apodo y toca Guardar |
| `agregar: <apodo>` | Suma un apodo a la propuesta en la que está eligiendo |
| Rechazar | Se archiva sin guardar nada |
| Un producto, en una palabra no encontrada | La palabra queda como apodo de ese producto |
| `quitar: <apodo>` | Borra un apodo aprobado, en cualquier momento |

El bot usa el cambio desde la siguiente pregunta, sin desplegar. Una propuesta sin respuesta se recuerda a los 3 días y se archiva a los 7: desde entonces sus botones ya no guardan nada. Un apodo es de un solo producto: si ya lo tiene otro, no se guarda y Julio lo lee en la respuesta.

**Respaldo.** Antes de cada cambio, la versión anterior queda en KV 90 días. Los lunes, Julio recibe el JSON completo por Telegram. Para volver a una versión:

```bash
npx --no-install wrangler kv key list --binding ESTADO --env produccion --remote --prefix "sinonimos:respaldo:"
npx --no-install wrangler kv key get --binding ESTADO --env produccion --remote "sinonimos:respaldo:<fecha>:<identificador>" > /tmp/apodos.json
npx --no-install wrangler kv key put --binding ESTADO --env produccion --remote "sinonimos:aprobados" --path /tmp/apodos.json
```

Cada clave trae la fecha y un identificador: copie el nombre entero de la lista. El archivo de los lunes sirve igual en el último comando. El bot lo toma en unos minutos.

### Configurar la propuesta

`INTERNO_SECRETO` tiene que ser **el mismo valor** en el Worker y en GitHub. `BOT_INTERNO_URL` es la dirección completa, con `https://` y `/interno/proponer`; va como secreto porque el registro de Actions es público. Los usan el flujo diario (apodos) y el del PDF a pedido, que saca de esa dirección la de `/interno/reclamar-pdf`.

```bash
openssl rand -hex 32                                                       # el valor, para los dos sitios
npx --no-install wrangler secret put INTERNO_SECRETO --env produccion      # lo pide en la terminal
gh secret set INTERNO_SECRETO                                              # el mismo valor
gh secret set BOT_INTERNO_URL                                              # https://…/interno/proponer
```

Sin esos dos secretos en GitHub, el flujo no llama al bot y no avisa nada. El modelo es `gpt-6.1-terra`; para cambiarlo se define `MODELO_PROPUESTA` en `wrangler.toml`. Usa `OPENAI_API_KEY`.

## Modo aprendizaje (008)

Durante la semana de prueba, y con permiso de los dueños, el bot guarda cifradas las preguntas que salieron mal o que no pudo contestar ("No tengo ese dato"). Nunca guarda sus respuestas. Qué entra y qué no: `spec/features/008-modo-aprendizaje/spec.md`.

**Encenderlo.** Sin el secreto o sin la fecha, está apagado. También con una fecha que no existe:

```bash
openssl rand -hex 32                                                         # el valor del secreto
npx --no-install wrangler secret put APRENDIZAJE_SECRETO --env produccion    # lo pide en la terminal
# En wrangler.toml, [env.produccion.vars]: APRENDIZAJE_HASTA = "AAAA-MM-DD", el último día de la prueba
npx --no-install wrangler deploy --env produccion
```

Para comprobarlo, escriba `/aprendizaje` desde el chat de administrador: dice hasta qué día está encendido. El saludo y la ayuda llevan el aviso para los dueños.

**Leer la copia.** Llega sola a las 6:47 a. m. del día **después** de `APRENDIZAJE_HASTA`, con el último día completo, y cuando escriba `/aprendizaje`. Si la automática no llega, pídala con `/aprendizaje` ese día o el siguiente: después ya no queda nada. Funciona solo en el chat de `TELEGRAM_CHAT_ID_ADMIN`, que además tiene que estar en `TELEGRAM_CHAT_IDS`. Esas frases son de los dueños: no van al repositorio tal cual.

**Borrar.** Cada entrada se borra sola a los 7 días y, como máximo, al terminar el segundo día después de la fecha. `/aprendizaje borrar` borra todo al momento.

**Apagarlo.** Se apaga solo después de la fecha. Al terminar la prueba, o para apagarlo antes:

1. Borre el secreto: `npx --no-install wrangler secret delete APRENDIZAJE_SECRETO --env produccion`. Cloudflare guarda 30 días de historial de los Durable Objects; sin el secreto, lo que quede ahí no se puede leer.
2. Borre del chat de Telegram los archivos que recibió: no se borran solos.
3. Deje `APRENDIZAJE_HASTA = ""` en el siguiente despliegue.

## Seguridad: auditoría A2 (29/11/2026)

Lo que se corrigió antes de abrir el bot a los dueños. El detalle de cada regla está en `spec/features/003-bot-preguntas/` (spec R1 a R6; plan §2, §5 y §6).

| Hallazgo | Qué hace ahora el Worker | Dónde |
| --- | --- | --- |
| A2-01 | Un número de la pregunta solo respalda ese mismo dato, con su tipo; los errores no respaldan nada | `guarda_cifras.ts`, `campos.ts` |
| A2-02 | La guarda revisa exactamente el texto que se envía | `pregunta.ts` |
| A2-03 | El seguimiento guarda solo parámetros efectivos y validados | `seguimiento.ts`, `herramientas/` |
| A2-04 | Un update se contesta una vez y los topes son exactos, también con mensajes simultáneos | `estado.ts` |
| A2-05 | El gasto de una pregunta se reserva antes de llamar al modelo; un costo desconocido no cuenta cero; los precios tienen que ser los del modelo | `topes.ts`, `modelo/` |
| A2-06 | `funcion` del registro es una lista cerrada | `registro.ts` |
| A2-07 | Una opción de aclaración se valida como se va a ejecutar | `aclaracion.ts` |
| A2-08 | Una aclaración queda activa solo después de entregarse | `index.ts` |
| A2-09 | El cuerpo se limita a 128 KB antes de interpretarlo; un texto de más de 1000 caracteres no va al modelo | `index.ts` |
| A2-10 | El detalle se recorta en Postgres, no en el Worker | `db/consultas/bot/`, `consultas.ts` |
| A2-11 | Un vencimiento por mensaje para el estado, la base, el modelo y el envío | `index.ts`, `estado.ts`, `consultas.ts`, `telegram.ts` |
| A2-12 | `.gitignore` cubre `.dev.vars.<entorno>` | `.gitignore` |
| A2-13 | `wrangler` fijado con versión exacta | `package.json` |
| A2-14 | El validador del update exige el mensaje completo | `telegram.ts` |
| A2-15 | Con el cupo agotado, un mensaje descartado no escribe nada | `estado.ts` |
| A2-16 | Sin ninguna consulta que haya respondido, el texto es del servidor | `pregunta.ts`, `textos.ts` |

Al cambiar de modelo: los dos precios del entorno tienen que ser los de ese modelo, porque con ellos se calcula la reserva y el costo. Si no lo son, el Worker registra `precio_modelo` y cuenta con el precio más alto que conozca: el presupuesto se agota antes. Un precio en 0 no se acepta.

## Banco de preguntas

```bash
npm run banco                          # modelo falso que contesta lo esperado, conjunto núcleo: 85/85
npm run banco -- --conjunto=completo   # el banco entero: 191/191
npm run banco -- --modelo=errado       # modelo falso que se equivoca: termina con código 1
```

Con el modelo real (003-T18). Gasta dinero del proveedor y nunca corre en la CI:

```bash
export OPENAI_API_KEY=…             # solo en esta terminal; nunca en un archivo del repositorio
npm run banco -- --modelo=real                            # el modelo de desarrollo (gpt-6.2-sol)
npm run banco -- --modelo=real --modelo-id=gpt-6-luna     # el de producción
npm run banco -- --modelo=real --modelo-id=gpt-6.1-terra --precio-entrada=1 --precio-salida=5
```

| Opción | Para qué |
| --- | --- |
| `--conjunto=nucleo\|completo` | Qué casos correr (`banco-preguntas.md` §8). Por defecto, `nucleo`. Vale también con los modelos falsos |
| `--modelo-id=<id>` | Qué modelo medir. Por defecto, el `MODELO_ID` de desarrollo |
| `--proveedor=openai\|anthropic` | Por defecto, el `MODELO_PROVEEDOR` de desarrollo. Con `anthropic` la clave es `ANTHROPIC_API_KEY` |
| `--esfuerzo=none\|low\|medium\|high\|xhigh\|max` | El esfuerzo de razonamiento (OpenAI). Sin la opción decide el proveedor |
| `--precio-entrada`, `--precio-salida` | USD por millón de tokens, para el costo. Si el modelo es el de algún entorno de `wrangler.toml`, se toman de ahí |
| `--salida=<ruta>` | Dónde escribir el informe. Por defecto, `banco/resultados-<modelo>.md` (con `completo`, `resultados-<modelo>-completo.md`) |
| `--en-seco` | Sin clave ni red: comprueba que todo carga y arma la primera petición |
| `--seguir-si-falla` | Si el proveedor falla en un caso y reintentar no sirve (un 400, por ejemplo), el caso cuenta como fallado y el banco sigue. Sin la opción, se detiene |

El informe dice el modelo usado, los aciertos por criterio de `banco-preguntas.md` §8, el tiempo p95, los tokens y el costo por pregunta. Usa el catálogo sintético de `banco/catalogo.json`: no lleva datos del negocio. Mide qué herramienta y qué parámetros elige el modelo; la redacción y la guarda de cifras (CA-5) se prueban aparte. Como el Worker, hace la búsqueda previa con las pistas antes de la primera ronda y le devuelve al modelo el error de una categoría que no existe, para que la corrija.

Para diagnosticar, el informe dice qué hizo el modelo en cada caso que falló: el tipo de salida (llamada, aclaración con `<opciones>`, una clave como `SIN_DATO`, o texto libre), las herramientas que pidió, los argumentos de la última llamada y los primeros 160 caracteres de su texto. Con el modelo real, también cuántos elementos de cada tipo devolvió el proveedor (`function_call`, `reasoning`…). Una falla del proveedor nombra el caso, la ronda, los campos `type`, `code` y `param` del error y la forma de lo enviado (solo los tipos de cada elemento); nunca el texto del error ni el de la entrada. Ningún informe va al repositorio (`.gitignore`): el del modelo real trae texto del modelo.
