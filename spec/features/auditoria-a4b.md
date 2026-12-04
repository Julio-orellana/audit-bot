# Auditoría A4b del bot y del reporte

**Veredicto: corregir antes.** El administrador puede recibir información del negocio sin figurar en la lista de dueños. El cron puede omitir una carga, elegir una referencia equivocada y repetir una alerta ya entregada. Una consulta por el estado de un PDF también puede iniciar otro pedido.

**Revisión del 3 de diciembre de 2026.** Después de `git fetch origin`, el historial de `origin/main` contenía #33 (`c97ef93`), #35 (`38624db`), #36 (`9e6ccd4`), #37 (`1d00185`), #38 (`2320a44`) y #39 (`aa81573`). La rama local `cx/auditoria-a4b` parte de `aa81573e4edf2f06f9f9fbc563713a994fef4117` en una copia separada. A4a se consultó en `046bbcae8186e62bb340c852ce6eaa24bd012045`, donde sí existe `spec/features/005-pdf-a-pedido/auditoria-a4a.md`.

## Hallazgos

Los archivos y líneas de producto corresponden a la revisión auditada. Las rutas abreviadas de pruebas `pdf.test.ts` e `inventario_bajo.test.ts` pertenecen a `bot/pruebas/`. Los casos nuevos documentan el resultado observado. Una prueba verde puede confirmar un defecto.

| ID | Severidad | Archivo:línea | Reproducción y resultado | Corrección sugerida |
|---|---|---|---|---|
| A4b-01 | Alta | `bot/src/index.ts:61`, `reporte/aviso_pedido.py:104`, `bot/src/inventario_bajo.ts:142`, `bot/wrangler.toml:81` | El fixture configura dos dueños y un administrador distinto. «El administrador también puede preguntar» en `webhook.test.ts`, el caso «Julio» en `test_a_pedido.py:143` y «los dueños y, con la copia encendida, también Julio» comprueban acceso al bot, documento firmado para el administrador y alerta con existencias. La copia está encendida en la configuración de producción. La spec anterior permitía esa copia en desarrollo y prueba. | Usar `TELEGRAM_CHAT_IDS` como única lista para datos y solicitudes en ambos lenguajes. Reservar el contacto administrativo para fallas técnicas de texto fijo. |
| A4b-02 | Alta | `db/reportes.sql:1211`, `db/consultas/compras_desde.sql:20`, `bot/src/inventario_bajo.ts:90` | En `inventario_bajo.test.ts`, «mismo creado_en» deja visible la segunda carga después de guardar el cursor, con la misma hora y los mismos microsegundos. La consulta devuelve cero filas y el producto queda sin referencia. «id inferior» devuelve la carga en SQL, pero el Worker descarta el ID inferior al máximo ya visto. Queda una referencia de 100 aunque la nueva carga de 50 ya llegó. | Consumir cambios con posición de publicación durable. Si la fuente solo ofrece fechas, reconciliar un solapamiento, deduplicar por identidad y recuperar atrasos que excedan la ventana. Un cursor compuesto por fecha e ID solo resuelve los empates compatibles con su orden. |
| A4b-03 | Alta | `bot/src/inventario_bajo.ts:93`, `bot/src/inventario_bajo.ts:99` | «Mismo milisegundo» crea dos lotes en orden de ID inverso al de ocurrencia, a 100 y 900 µs del segundo. PostgreSQL distingue ambos. JavaScript los convierte al mismo milisegundo y toma como último el lote con referencia 50. La referencia cronológica es 150. Esto cambia cuándo se avisa. | Devolver desde SQL el orden de ocurrencia con sus microsegundos y la referencia resultante. Conservar esa precisión en KV, incluido el desempate por ID cuando el instante sea idéntico. |
| A4b-04 | Alta | `bot/src/inventario_bajo.ts:209`, `bot/src/inventario_bajo.ts:211` | «Fallo de KV después de la entrega» recibe el aviso en el chat simulado, falla al guardar la marca y lo recibe de nuevo al repetir el cron. En el caso existente «si falta un dueño», uno recibe la alerta, el otro queda sin ella y el siguiente cron tampoco la entrega al que faltó. | Guardar un aviso por lote, umbral y destinatario, con estado de entrega. Reintentar solo destinatarios pendientes y distinguir respuestas perdidas de rechazos confirmados. Sin idempotencia en el receptor, documentar cuándo una entrega es incierta. |
| A4b-05 | Media | `bot/src/inventario_bajo.ts:153`, `bot/src/inventario_bajo.ts:211` | «Segunda página» ofrece dos páginas de KV. Solo se revisa el producto de la primera. «Consultas del cron» mide además 1.002 operaciones KV con 500 estados previos que pasan a agotados. El volumen ya supera 1.000 antes de contar envíos. | Paginar hasta `list_complete` y dividir el trabajo en lotes con margen para persistencia y entregas. Medir por separado el costo de releer estados y el de cambiarlos. |
| A4b-06 | Media | `bot/src/inventario_bajo.ts:103`, `bot/src/inventario_bajo.ts:117`, `bot/src/inventario_bajo.ts:195` | Las pruebas de umbral y derivados dan el resultado esperado, pero el Worker suma la carga atrasada a la referencia, compara el 20 % y redondea el porcentaje del mensaje. `compras_desde.sql` devuelve cantidad y existencias, sin el porcentaje comunicado. La ubicación de estos cálculos incumple R1 del encargo. | Exponer en consultas compartidas la referencia vigente, el porcentaje y la clasificación bajo/agotado. Usar TypeScript para el texto y el estado de entrega. |
| A4b-07 | Media | `bot/src/pdf.ts:73`, `bot/src/pdf.ts:151` | El control secuencial sí impone 3/10/1. El modelo local de dos observadores, con las constantes del Worker y una misma lectura previa, termina con **4 por chat, 11 totales y 2 en curso** para un mismo chat. Con chats distintos termina con **11 totales y 1 en curso por chat**. Son resultados posibles si ambas escrituras tienen éxito. La ventana se detalla abajo. | Serializar la decisión y la reserva de los tres cupos en una operación transaccional. Para el tope de todos los chats la autoridad debe ser común. |
| A4b-08 | Media | `bot/src/pdf.ts:151`, `bot/src/index.ts:256` | «KV falla en…» comprueba tres casos, todos con cero despachos. Un fallo de lectura deja cero marcas. Si falla la marca diaria, la otra sobrevive y el estado anuncia un PDF inexistente hasta 300 s. Si falla la marca en curso, la clave diaria cuenta un pedido que nunca salió durante el resto del día de Guatemala. | Reservar ambas marcas de forma atómica, registrar el resultado del despacho y liberar solo la reserva que corresponda. |
| A4b-09 | Media | `bot/src/despachar.ts:117`, `bot/src/pdf.ts:158`, `.github/workflows/pdf-a-pedido.yml:60` | El simulador recibe la primera solicitud y pierde su respuesta. «GitHub acepta el primer pedido…» observa dos solicitudes y una sola marca diaria. Cada ejecución tiene su propio grupo. Si GitHub encoló la primera, ambas pueden generar y enviar el PDF. Se observaron dos solicitudes locales, no dos ejecuciones hospedadas. | Firmar un identificador estable por pedido y deduplicarlo en el receptor antes de entregar. Conservar la identidad entre reintentos aunque cambie la hora de firma. |
| A4b-10 | Media | `bot/src/pedido_pdf.ts:67`, `bot/src/herramientas/index.ts:36`, `bot/src/index.ts:241` | «¿Cuál es el estado de mi PDF?» llega al modelo simulado. Si elige la herramienta ofrecida, se registra un despacho. Las frases de CA-14 sí responden sin llamar al modelo. La frase se probó sin marca en curso. El resultado depende de la elección del modelo simulado. | Reservar las preguntas de estado para el servidor y exigir intención afirmativa de creación antes de ofrecer o ejecutar el despacho. Añadir esta frase al banco. |
| A4b-11 | Baja | `bot/src/pregunta.ts:431`, `bot/src/seguimiento.ts:75` | Con aclaración heredada y KV sano, dos respuestas incomprensibles reciben textos distintos. Si falla la escritura de `insistido`, «pues eso» y «lo de siempre» reciben seguidas la misma pregunta. El código registra la falla y entrega la insistencia de todos modos. | Confirmar la transición del pendiente antes de insistir o usar la salida fija que pide reformular el pedido completo cuando el estado sea incierto. |
| A4b-12 | Media | `bot/src/inventario_bajo.ts:217`, `bot/src/inventario_bajo.ts:228`, `bot/wrangler.toml:56` | El caso de integración «lee los lotes de los casos de referencia» comprueba que el cron emite `lotes=2, productos=2, avisos=0`. La línea permite conocer actividad de inventario aunque se oculte el log de invocación. Se escribe directamente con `console.log`. | Conservar evento, duración y causa cerrada. Retirar del registro los tres conteos comerciales. |
| A4b-13 | Baja | `bot/src/firma.ts:21`, `reporte/firma.py:96` | Los vectores oficiales y las claves ordinarias coinciden. Con U+FEFF o U+0085 en los extremos, el mismo secreto configurado produce distinta referencia y firma, también con las dos listas vacías. La comprobación cruzada de abajo usa 15 combinaciones. | Especificar una única normalización de extremos para ambos lenguajes o validar claves generadas con un alfabeto ASCII común. |
| A4b-14 | Baja | `bot/src/telegram.ts:132`, `bot/src/despachar.ts:147` | Con despacho fallido y un aviso que devuelve HTTP 200 y JSON con `ok: false`, el Worker dice «Ya le avisé a Julio». El receptor Python sí exige `ok: true` desde A4a. En el Worker también se usa este envío para marcar alertas como entregadas. | Comprobar HTTP y el booleano de la respuesta antes de afirmar la entrega, con lectura limitada y error fijo. |
| A4b-15 | Baja | `bot/src/telegram.ts:155`, `bot/src/telegram.ts:204` | La prueba «parar no corta lo que ya salió» deja una petición de escritura en vuelo, detiene el temporizador y luego completa esa petición. Se cumple el límite inicial de 800 ms y se impiden nuevas repeticiones, pero una petición anterior puede terminar después de la respuesta, hasta su plazo de 3 s. | Cancelar peticiones pendientes al iniciar la respuesta y mantener el cierre del temporizador también en falla. Una acción ya recibida por Telegram queda fuera del control del Worker. |
| A4b-16 | Baja | `reporte/textos.py:732`, `reporte/textos.py:771`, `reporte/textos.py:952` | La muestra 9 presenta tres días sin ventas y cuatro asuntos para revisar. El PDF obtiene esos conteos con `len` sobre las filas. Python selecciona los días destacados y la mejor semana a partir de importes devueltos por SQL. El general reutiliza esta lógica. Las ventas y los importes del resumen sí cuadran con SQL. | Incluir en las consultas los conteos y destacados que se imprimen. Dejar el formato y la selección visual en Python. |
| A4b-17 | Baja, condicional | `db/migraciones/1.3.0.sql:334`, `db/migraciones/1.3.0.sql:1349` | El rol canónico conserva sus permisos. En una variante de catálogo con un `EXECUTE WITH GRANT OPTION` previo sobre ventas, la migración termina y restaura solo `EXECUTE`. La reversión tampoco devuelve la delegación original. La prueba local se deshace al terminar. | Rechazar una ACL fuera del contrato antes de sustituir las funciones o conservar sus atributos si se decide admitirla. |

## Lo que está bien

1. Los dos vectores de firma del plan coinciden en Worker y Python. Cambiar un campo firmado invalida el pedido y la vigencia se comprueba antes de abrir la base.
2. Los chats ajenos a las dos listas y los grupos se descartan antes de procesar el mensaje. La consulta reconocida de estado lee exclusivamente la marca del chat solicitante.
3. El reporte general cuadra al centavo por día y por semana, respeta los 92 días inclusivos y omite las cifras comparativas cuando el período incluye hoy.
4. PostgreSQL 18 confirma los cierres de A10, A11, A14, A15 y A18. La instalación canónica revierte a las diez funciones de 1.2.0 y el Worker usa el rol lector en transacciones de solo lectura.
5. Las ocho páginas de las muestras 8 y 9 conservan las cifras legibles. El rojo señala pérdidas, bajas y alertas. El texto extraído está libre de comillas angulares.

## Alcance de las comprobaciones

**Firma, secretos y flujo.** Los vectores de §1.1 cubren productos con categoría vacía y categoría con productos vacíos. Las pruebas adicionales cruzan ambas listas vacías y la serialización de `emitido` vacío. Un campo puede firmarse aun cuando su forma impida despachar o aceptar el pedido. El Worker trunca los milisegundos y firma UTC. Python admite exactamente −2 y +15 minutos de edad según su reloj, y rechaza el instante fuera del límite. Se revisaron la cabecera Bearer, cuerpo, textos y consola de éxito, rechazo y reintento. Los valores testigo de `GITHUB_DISPATCH_TOKEN` y `PDF_FIRMA_SECRETO` quedaron fuera de las salidas. El aviso técnico menciona los *nombres* de las variables. En Actions, el primer paso valida forma, los valores validados se pasan a los pasos consumidores, el permiso del job es `contents: read` y el PDF se transmite en memoria. Los inputs legítimos son IDs de catálogo, fechas, hora, referencia y firma. El resultado se verificó con el YAML y sus pruebas locales. La auditoría no inspeccionó logs de un runner hospedado.

**Ventana de los topes.** Dentro del mismo proceso, desde la decisión basada en `list/get` hasta que ambas escrituras son visibles hay un intervalo sin exclusión mutua. Dos lecturas que coincidan en ese intervalo pueden tomar la misma decisión aun con almacenamiento sin retardo de réplica. El modelo examina el caso de dos observadores y un cupo restante. Entre ubicaciones, Cloudflare documenta que un cambio puede tardar **60 segundos o más**, también al reemplazar una ausencia almacenada en caché. Ese dato corresponde a la visibilidad de claves KV. El retardo de `list` y la probabilidad de colisión en esta cuenta no se midieron. Para el mismo chat, KV también limita las escrituras a la misma clave a una por segundo, de modo que una de ellas puede fallar y producir A4b-08. Chats distintos escriben marcas en curso distintas. Los 300 segundos son el vencimiento de la marca, no la duración de la carrera. La inspección del código y el modelo de dos observadores sustentan el exceso posible. La auditoría no midió simultaneidad regional en producción. [Consistencia de KV](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/kv/concepts/how-kv-works.mdx) · [Límites de KV](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/kv/platform/limits.mdx)

**Estado y conversación.** Con el TTL solicitado por el código y un reloj de KV simulado, a los 299 s el dueño obtiene su propio estado y a los 300 s recibe el texto de ausencia. Un segundo dueño obtiene ese texto aunque el primero tenga una marca con nombres. Una marca antigua con valor `1` recibe la respuesta genérica. El indicador refleja la reserva de cinco minutos y no consulta el progreso de Actions. Con el pendiente anterior, «todo», «general» y «Todos los productos» conservan el período sin consultar al modelo. El estado reconocido se resuelve antes de ofrecer herramientas. Con una falla de KV al leer el estado, la captura exterior de `index.ts:256` usa la falla fija. «Escribiendo…» espera al primer envío o al temporizador de 800 ms, lo que ocurra antes. Las repeticiones cada 4 s van a `waitUntil`; el temporizador se detiene antes del envío final y en la captura de errores. `escribiendo_estado` solo toma `ok`, `tope`, `error` o `http_<status>`; la línea añade el HMAC corto del chat y la duración.

**Cron y costo.** El horario configurado abarca 10:05, 13:05 y cada hora de 16:05 a 02:05 de Guatemala. Al iniciar sin cursor se ejecutan un GET y un PUT de KV y **cero consultas SQL**. Con cursor existente y sin lotes nuevos, instrumentamos las llamadas a las consultas compartidas usando estados KV sintéticos y productos del fixture en PostgreSQL 18. En la variante estable los productos tienen marca armada para que el cron lea sus existencias y están inactivos para el envío. La variante de 500 activos los lleva a agotados. Los GET de la tabla incluyen el cursor.

| Productos con estado | Consultas de negocio | GET KV | LIST KV | PUT KV |
|---:|---|---:|---:|---:|
| 0 | 1 · `compras_desde` | 1 | 1 | 0 |
| 50 | 2 · `compras_desde` y `existencias` | 51 | 1 | 0 |
| 500 | 2 · las mismas consultas | 501 | 1 | 0 |
| 500 que pasan a agotados | 2 · las mismas consultas | 501 | 1 | 500 |

Cuando hay un lote nuevo se añade el PUT del cursor al completar la revisión. Si todos ya estaban marcados agotados y no hay atrasados, se omite `existencias`. En la conexión real de `abrirLector` se añaden la comprobación de `current_user` y la lectura de `info` una vez por conexión. Al contar también BEGIN y COMMIT, el recorrido secuencial del código da **5 sentencias con 0** y **8 con 50 o 500**; el ensayo contó consultas de negocio y operaciones KV, no paquetes de red ni facturación. En la última fila, las 1.002 operaciones KV solicitadas exceden por sí solas el límite documentado por invocación. La paginación predeterminada de `list` es de hasta 1.000 claves y una página parcial también puede estar vacía. [Límites de operaciones](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/kv/platform/limits.mdx) · [Paginación de claves](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/kv/api/list-keys.mdx)

**Exactitud de las alertas.** El fixture de 10 unidades más una carga de 100 dispara en 22 y espera en 23. Una venta de una presentación con factor 6 descuenta las unidades de su base en SQL. En una revisión completa se marca cada cruce, la repetición normal queda silenciada y con 0 aparece AGOTADO. Los lotes de igual hora visibles juntos salen ordenados por `creado_en,lote_id` en SQL. El cursor conserva los microsegundos de *llegada* como texto. Esto cubre un problema distinto de la precisión de *ocurrencia* en A4b-03. Las cargas antiguas en ocurrencia con llegada posterior e ID creciente pasan las pruebas de suma y rearme. A4b-02 identifica los órdenes de visibilidad que siguen perdiendo datos.

**Reporte general y estilo.** Con movimientos que incluyen centavos, se compararon ambas series de SQL con una consulta separada de `resumen` en rangos de 2, 7, 31, 32 y 92 días. La prueba del PDF de noviembre comprueba también la comparación con el 2–31 de octubre, 30 días completos. El gráfico usa días hasta 31 inclusive y semanas recortadas al rango a partir de 32. Hoy y el minuto anterior a medianoche de Guatemala suprimen la comparación. Un período anterior incompleto lleva la explicación y un pedido que empieza antes del primer dato, o termina en el futuro, queda sin documento. 93 días y fechas invertidas pasan al manejo de error previsto. Renderizamos las cuatro páginas de cada muestra y examinamos los fragmentos de texto con su color. En la 8 el rojo aparece en pérdidas, flecha de baja y revisión. En la 9 aparece en pérdidas y revisión. Las páginas de ventas de ambas tienen cero fragmentos de texto rojos. Los importes y nombres observados en estas muestras pertenecen a fixtures.

**PostgreSQL 1.3.0.** En el catálogo instalado por el proyecto, tres ciclos de migración y reversión conservaron las definiciones, propietarios, ACL del esquema y funciones, membresías y huella externa. Las diez funciones revertidas coinciden con los cuerpos publicados en la migración 1.2.0, idéntica en Git antes y después de #37. Las firmas de dos parámetros vuelven y las de cuatro desaparecen. Se comprobaron porcentajes fuera de `integer` (A10), importes grandes y centavos (A11), cadenas de derivados y ciclos (A14), ventanas de llegada (A15) y calendarios inválidos o mayores que 366 días (A18). En la medición opcional con **200.006 movimientos**, ambas consultas produjeron las mismas seis filas antes y después. Para registros tardíos, las filas armadas por la función bajaron de 191.531 a 15. Para confirmaciones posteriores bajaron de 38.307 a 79. A4b-17 describe una ACL preexistente diferente de la canónica. El lector sigue sin acceso a las tablas de negocio y cada transacción del bot usa `READ ONLY`. Las escrituras SQL de los ensayos pertenecen al preparador del fixture.

**Workers Logs.** Con `enabled = true`, `head_sampling_rate = 1` e `invocation_logs = false`, se suprime el registro automático de invocación que describe petición, respuesta y metadatos asociados. Siguen habilitados los mensajes personalizados, errores y excepciones no capturadas. El muestreo configurado selecciona el 100 % de las invocaciones elegibles; el proveedor documenta hasta siete días de retención. Para comprobarlo se consultó la documentación oficial alojada en GitHub. Los contenidos de una cuenta concreta no se observaron. [Documentación de Workers Logs](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/workers/observability/logs/workers-logs.mdx)

`registrar()` reconstruye el objeto con claves permitidas. Los llamadores revisados le pasan métricas técnicas, códigos y el HMAC del chat. Las pruebas con valores testigo y valores extra no encontraron importes del negocio, nombres, el ID en claro ni valores de secretos en esa función. **Sí registra cifras técnicas** como tokens, costo del modelo, HTTP y duración. La distinción entre métricas técnicas y cifras comerciales se basa en 003 R5, que exige esas métricas. Si «ni cifras» se aplica también a la telemetría, `bot/src/pregunta.ts:376` y `bot/src/registro.ts:137` ya incumplen el criterio literal. Además del cron, escriben directamente en consola el despacho, la acción de escritura y el diagnóstico de versión de base. Este último interpola `reportes.info().version` con una versión menor antigua (`bot/src/consultas.ts:285`); la función oficial devuelve una versión fija. El filtro de `registrar()` no alcanza esas líneas ni las excepciones del runtime.

**Regresión de A4a.** Las suites verifican el vencimiento y el aviso fijo a Julio (01), la validación antes de checkout y la separación del entorno de los pasos (02), el primer día con datos y fechas futuras (03), avisos por destinatario, respaldo sin checkout y confirmación JSON (04–06), categorías sin ventas (07), límite de 50 MB antes de transmitir (08), importes largos (09), color semántico (10) y loggers de bibliotecas en WARNING incluso si un socket local falla (11). La vigencia elegida de 15 minutos admite reutilización dentro de ese intervalo según la decisión de A4a. A4b-09 documenta el efecto nuevo del reintento automático del emisor. A4b-14 corresponde al cliente TypeScript.

## Reproducción local

**Resultado de la corrida final.** Vitest, 1.535 pruebas aprobadas en 24 archivos. El único caso omitido es el aviso que corre exclusivamente cuando falta PostgreSQL. Pytest, 1.666 aprobadas y tres omitidas que regeneran archivos de muestra. TypeScript pasó con `--noEmit`. En total, **3.201 pruebas aprobadas**.

Ejecutado con Node 24.22.1, Vitest 5.1.0 en workerd local, Python 3.12, pytest 8.4.2, PostgreSQL 18.7 y Poppler. El bot, el flujo y los destinos de mensajes se ejercitaron con fixtures y transportes simulados. La documentación de la plataforma se consultó en el repositorio público del proveedor en GitHub. Los tiempos de propagación y entrega del servicio real quedaron fuera del ensayo.

Con las dependencias fijadas en `bot/package-lock.json`, `reporte/requirements.txt` y `.github/ci/requirements.txt` disponibles, desde la raíz se pueden repetir los ensayos en un **contenedor nuevo y exclusivo**. La suite de base crea y elimina una base y roles. Las claves siguientes son valores de fixture. Los dos grupos de pruebas se ejecutan en serie.

```sh
set -eu
contenedor=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=fixture_a4b postgres:18)
trap 'docker stop "$contenedor" >/dev/null' EXIT
puerto=$(docker port "$contenedor" 5432/tcp | cut -d: -f2)
export PRUEBAS_ADMIN_URL="postgresql://postgres:fixture_a4b@127.0.0.1:$puerto/postgres"
until psql -XqAt "$PRUEBAS_ADMIN_URL" -c 'select 1' >/dev/null 2>&1; do sleep 1; done
export PRUEBAS_CONSERVAR=1 TZ=America/Guatemala MEDIR_A15=1
python -m pytest -q -rs reporte/pruebas db/pruebas
psql -X -v ON_ERROR_STOP=1 "$PRUEBAS_ADMIN_URL" -c "ALTER ROLE reportes_lector PASSWORD 'fixture_lector'"
export PRUEBAS_BASE_ADMIN="postgres://postgres:fixture_a4b@127.0.0.1:$puerto/reportes_pruebas"
export CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="postgres://reportes_lector:fixture_lector@127.0.0.1:$puerto/reportes_pruebas"
(cd bot && export WRANGLER_SEND_METRICS=false && npm run typecheck && npm test -- --maxWorkers 3)
```

Para repetir el contraste de firma entre los dos lenguajes con Node 24 en PATH, desde la raíz:

```python
import json
import subprocess
from reporte import firma

js = """
import { readFileSync } from 'node:fs';
import { firmar, referencia, secretoDeFirma } from './bot/src/firma.ts';
const { key, fields } = JSON.parse(readFileSync(0, 'utf8'));
const k = secretoDeFirma(key);
console.log(JSON.stringify([await referencia(k,-123),await firmar(k,fields)]));
"""
for borde, igual in [("",True),(" \n",True),("\u00a0",True),("\ufeff",False),("\u0085",False)]:
    key = borde + "🟦"*32 + borde
    for productos,categorias,emitido in [("","",""),("1,2","","2026-12-02T15:04:05Z"),("","7","2026-12-03T03:59:58Z")]:
        fields = dict(productos=productos,categorias=categorias,desde="2026-11-18",hasta="2026-11-19",
                      destino_ref="x"*22,emitido=emitido)
        valor = json.dumps(dict(key=key,fields=fields))
        worker = json.loads(subprocess.check_output(["node","--input-type=module","-e",js],input=valor,text=True))
        k = firma.secreto_de({firma.SECRETO_ENV:key})
        py = [firma.referencia(k,"-123"), firma.firmar(k,fields)]
        assert [a==b for a,b in zip(worker,py)] == [igual,igual]
print("15 pares comprobados: 9 coinciden, 6 difieren en la normalización del secreto.")
```

Para inspeccionar las muestras versionadas con Poppler, desde la raíz:

```sh
vistas=$(mktemp -d)
for n in 8 9; do
  for pdf in reporte/muestras/muestra-"$n"-*.pdf; do
    pdftoppm -png -scale-to 1100 "$pdf" "$vistas/$n"
    pdftohtml -q -xml -i -stdout "$pdf" > "$vistas/$n.xml"
    pdftotext -layout "$pdf" "$vistas/$n.txt"
  done
done
```
