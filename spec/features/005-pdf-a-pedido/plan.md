# 005 · Plan

## 1. Flujo

1. **Bot.** Reconoce la intención «pdf» (por el diccionario, como las intenciones cerradas) y llama a la herramienta nueva `pedir_pdf` con `{producto_ids | categorias, periodo}`.
2. **Servidor.**
   - Valida con las mismas reglas de `ventas` y resuelve el período a fechas.
   - Aplica los topes R3 en el objeto global (003 plan §6).
   - Calcula `destino_ref = base64url(HMAC-SHA256(PDF_FIRMA_SECRETO, chat_id))[:22]`.
   - Pone en `emitido` la hora de ese momento, en UTC (§1.1).
   - Pone en `pedido_id` la identidad del pedido, que sale del chat y del mensaje que lo pidió (§1.1): es la misma si el disparo se reintenta o si el mensaje se retoma.
   - Firma todas las entradas: `firma = HMAC(PDF_FIRMA_SECRETO, entradas ordenadas)`.
   - Dispara `pdf-a-pedido.yml` con workflow_dispatch, con el mismo token que el reporte diario (`despachar.ts`). Solo se reintenta si GitHub contestó que no; sin respuesta (o con un 502 o 504) el pedido queda incierto y no se repite.
   - Responde al chat con el texto fijo «Listo, le preparo el PDF de <qué> de <cuándo>. Le llega en uno o dos minutos.» o «Listo, le preparo el reporte general de <cuándo>. …» El servidor lo redacta con nombres del resultado de la herramienta.
3. **Flujo `pdf-a-pedido.yml`:**
   - entradas: `productos`, `categorias`, `desde`, `hasta`, `emitido`, `destino_ref`, `pedido_id`, `firma`;
   - primer paso, antes del checkout: un script mínimo lee las entradas del evento y comprueba su forma (ids, fechas, hora y los tres textos en base64url). Si alguna no pasa, el flujo termina ahí, en rojo, sin escribirlas en el registro y sin avisarle a nadie (auditoría A4a-02);
   - checkout, Python, `python -m reporte.a_pedido`. Las entradas van en el `env` de los pasos que las usan, nunca en el del trabajo;
   - con `concurrency: pdf-a-pedido-${{ github.run_id }}` (un grupo por pedido, para que GitHub nunca cancele uno; decisión de Julio, 3/12/2026) y `timeout-minutes: 12`. Los pasos suman menos, para que siempre quede tiempo de avisar.
4. **`reporte/a_pedido.py`:**
   - verifica la firma; si no coincide, termina con código 0 sin enviar nada y registra solo «firma inválida»;
   - comprueba que el pedido sea reciente (`emitido`, §1.1); si no, termina con código 0, registra «pedido vencido» y le manda a Julio un aviso fijo; al chat, nada;
   - resuelve `destino_ref` contra `TELEGRAM_CHAT_IDS`, la única lista de chats que reciben datos (decisión de Julio, 3/12/2026; `TELEGRAM_CHAT_ID_ADMIN` recibe solo los avisos fijos de R5); si no coincide ninguno, termina igual;
   - **reclama el pedido en el bot antes de abrir la base** (auditoría A5-13; decisión de Julio, 4/12/2026): `POST /interno/reclamar-pdf` con `INTERNO_SECRETO`, `pedido_id`, `emitido` y un identificador al azar de esta ejecución. El bot lo anota en `EstadoGlobal` en una sola operación y dice que sí solo al primero. Si ya estaba reclamado, termina con código 0, registra «pedido repetido» y no lee la base ni le escribe a nadie. Si el bot no contesta en tres intentos o rechaza el reclamo, no se genera nada: es una falla de R5 (§1.2);
   - si el período tiene un día futuro o empieza antes del primer día con datos, no arma el PDF: le manda al chat el texto fijo de R7 y termina con código 0;
   - si el período no tiene ningún movimiento (`dias_con_datos = 0` en `resumen.sql`, que mira ventas y pérdidas de todos los productos), tampoco lo arma: le manda al chat el texto de R11 con la hora de `corte.sql` (`ultimo_en_servidor`) y termina con código 0. Solo lee esas dos consultas;
   - consulta y arma el PDF; si pasa de 50 MB no lo transmite (R5); si no, lo manda con `sendDocument` a ese chat;
   - si falla, ejecuta R5 y le deja anotado al flujo qué aviso salió y cuál queda pendiente (§1.2).

### 1.1 La firma: formato exacto

El bot y `reporte/firma.py` calculan lo mismo. `HMAC` es HMAC-SHA256, y su resultado se escribe siempre en **base64url sin relleno** (43 caracteres: `A–Z a–z 0–9 - _`, sin `=`).

- **Secreto:** el texto de `PDF_FIRMA_SECRETO` en UTF-8, normalizado igual en los dos lenguajes (auditoría A4b-13) y de 32 caracteres o más. Se usa como texto: aunque parezca hexadecimal, no se decodifica.
  - De los extremos se recortan **solo** el espacio ASCII (U+0020) y los saltos de línea (U+000A y U+000D). No se usa `trim()` de JavaScript ni `strip()` de Python: recortan caracteres distintos y, con uno de esos en un extremo, el mismo secreto daba dos firmas.
  - Si después de recortar queda en un extremo un control (también el tabulador), un espacio que no es el ASCII o un carácter que no se ve (U+00A0, U+0085, U+FEFF, los de ancho cero…), el secreto **no se acepta**: no se adivina. La lista de códigos es la misma en `bot/src/firma.ts` y en `reporte/firma.py`. Tampoco se acepta un texto que no sea UTF-8 válido.
  - El flujo se detiene antes de comprobar la firma, con el motivo en el registro y sin el valor. El Worker no tiene arranque: lo comprueba en el primer pedido, que falla con el aviso fijo a Julio y sin llamar a GitHub.
  - `pruebas/firma_secreto.json` tiene los casos, con los 15 pares de la auditoría: lo leen `bot/pruebas/firma.test.ts` y `reporte/pruebas/test_firma.py`, y los dos tienen que dar la misma referencia y la misma firma, o rechazar la misma clave.
- **`destino_ref`** = los primeros 22 caracteres de `HMAC(secreto, chat_id)`. El `chat_id` va como texto decimal, con su `-` si es un grupo.
- **`emitido`** = la hora en que el bot firma el pedido, en UTC, ISO 8601 al segundo y con `Z`: `AAAA-MM-DDTHH:MM:SSZ` (20 caracteres). Sin milisegundos y sin `+00:00`. En JavaScript: `new Date().toISOString().slice(0, 19) + "Z"`.
- **`pedido_id`** = los primeros 22 caracteres de `HMAC(secreto, "pedido:" + chat_id + ":" + update_id)`, con el `update_id` del mensaje (o del toque de botón) que pidió el PDF, en decimal. Es la identidad estable del pedido (auditoría A5-13): la misma en cada intento de disparo y si el mensaje se retoma, y distinta para cada mensaje. Solo la calcula el bot; para el flujo es un valor opaco de 22 caracteres en base64url que va firmado.
- **`firma`** = `HMAC(secreto, mensaje)` completo. El mensaje tiene las siete entradas en orden alfabético, una por línea como `clave=valor`, unidas con `\n` y sin salto al final. Las vacías también van (`categorias=`). `firma` no se firma a sí misma.
- **Valores:** `productos` y `categorias` son ids numéricos separados por comas, sin espacios. `desde` y `hasta` son `AAAA-MM-DD`. Se firma el mismo texto que se manda en `inputs`, sin cambiarle nada.
- **Qué se acepta:** de 1 a 5 productos o de 1 a 3 categorías, nunca las dos cosas, y hasta 92 días. Las dos listas vacías con `desde` = `hasta` piden el reporte diario de ese día; con varios días, el reporte general del período (spec R8). La firma y las entradas son las mismas.
- **Cuánto vale un pedido** (auditoría A4a-01; decisión de Julio, 3/12/2026): el flujo compara `emitido` con su propio reloj y no atiende un pedido de **más de 15 minutos**, ni uno con la hora **más de 2 minutos en el futuro**. Tampoco uno con `emitido` en otro formato. En los tres casos termina con código 0, sin leer la base y sin escribirle al chat. Si está vencido o adelantado, Julio recibe un aviso fijo (decisión de A4a, #38); con otro formato o con una firma inválida, nadie.
- **Un pedido, una vez** (auditoría A5-13; decisión de Julio, 4/12/2026): dentro de esos 15 minutos, el flujo reclama `pedido_id` en el bot antes de leer la base, y solo el primero que lo reclama sigue. El bot guarda el reclamo 30 minutos desde `emitido`, hasta que la firma ya no sirve ni para el aviso de respaldo. Volver a ejecutar el mismo pedido firmado no envía un segundo PDF.
- **El aviso de respaldo** (R5) corre al final del flujo, cuando el pedido ya se aceptó: admite hasta 15 minutos más los 12 que puede durar el flujo.

Vectores de prueba (datos inventados). Los comprueba `reporte/pruebas/test_firma.py`, y el bot debe dar lo mismo:

| | Vector 1: dos productos, un día | Vector 2: una categoría, tres días, un grupo |
| --- | --- | --- |
| secreto | `secreto-de-prueba-0123456789abcdef` | el mismo |
| chat_id | `123456789` | `-1001234567890` |
| `productos` | `12,34` | (vacío) |
| `categorias` | (vacío) | `7` |
| `desde` | `2026-12-01` | `2026-11-30` |
| `hasta` | `2026-12-01` | `2026-12-02` |
| `emitido` | `2026-12-02T15:04:05Z` | `2026-12-03T03:59:58Z` |
| update_id | `1001` | `1002` |
| **`destino_ref`** | `FdL4GEfE_VWdFFYjvuYHxx` | `fnkwuHDOtWWVfGevgH36Sn` |
| **`pedido_id`** | `MndWi0nRp-XSxsibyT3vpk` | `iF_4MPGs9_vj8PB3M5ra5i` |
| **`firma`** | `P0ofRZF3TQBo3WjLmQfvSoYMnMNBKx11SEOYapToy9Y` | `wYO4h8H9-tmrNuwlUXssHkjgw4WY2m1dmyK-Ja0XaxM` |

Las firmas cambiaron el 4/12/2026, al entrar `pedido_id` en el mensaje: un bot y un flujo de versiones distintas no se entienden (todo pedido termina en «firma inválida»), así que se despliegan juntos.

El mensaje del vector 1, tal como se firma:

```text
categorias=
desde=2026-12-01
destino_ref=FdL4GEfE_VWdFFYjvuYHxx
emitido=2026-12-02T15:04:05Z
hasta=2026-12-01
pedido_id=MndWi0nRp-XSxsibyT3vpk
productos=12,34
```

Con el vector 1, el flujo acepta el pedido desde las 15:02:05 hasta las 15:19:05 UTC del 2/12/2026, las dos incluidas. El vector 2 se firmó el 2/12 a las 21:59:58 de Guatemala: `emitido` va en UTC y por eso ya dice día 3.

### 1.2 Los avisos de falla (R5), paso por paso

Cada aviso se lleva por destinatario (auditoría A4a-04 y A4a-06): `enviado` solo si Telegram respondió un JSON con `ok: true`; si no, `pendiente` después de un reintento.

1. **`Generar y enviar`** (`reporte/a_pedido.py`) avisa él mismo si falla, y escribe en `GITHUB_OUTPUT`: `aviso_julio`, `aviso_chat` (`enviado`, `pendiente` o `sin-chat` si falta el secreto y no se sabe qué chat fue) y `avisos` (`completos` o `pendientes`).
2. **`Avisar si falló`** (`reporte/aviso_pedido.py`, solo la biblioteca estándar) corre si el flujo falló y `avisos` no es `completos`: porque algo falló antes de Python (instalación, tiempo límite) o porque quedó un aviso pendiente. Vuelve a comprobar la firma y reintenta **solo** lo que no consta como enviado. Escribe las mismas tres salidas; con una firma inválida o un pedido vencido escribe `no-corresponde` y no le avisa a nadie (del pedido vencido ya avisó el paso 1).
3. **`Avisar a Julio sin Python`** (auditoría A4a-05) corre si el flujo falló y a Julio no le consta ningún aviso, por ejemplo si falló el checkout y el paso 2 no encontró su módulo. Es `curl` con el texto fijo, solo para Julio; no usa el repositorio ni las entradas.

Si las entradas no pasaron el primer paso del flujo, ninguno de los tres corre.

## 2. Consultas

- Se reusan `ventas_unidades_base.sql`, `ventas_por_categoria.sql`, `existencias.sql` y `perdidas.sql`.
- **El primer día con datos** (R7) no es una cifra del PDF sino un límite de lo que se puede pedir: `reporte/datos.py` lo lee con `min(fecha)` sobre `reportes.resumen_diario()`, el mismo criterio de `con_datos` en `resumen_por_dia.sql`. Si el bot llega a necesitarlo, pasa a ser una consulta de `db/consultas/` con su sección en el CONTRATO.
- **El reporte general** usa las consultas del diario (`resumen_comparado.sql`, `resumen_por_dia.sql`, `ventas_por_producto.sql`…) y una nueva para más de 31 días: `resumen_por_semana.sql` (CONTRATO §3.18).
- **Nueva:** `ventas_por_dia.sql`, con `:desde`, `:hasta`, `:producto_base_ids` o `:categoria_ids`. Da una fila por día calendario con unidades e importe, sobre `reportes.ventas()`. Es solo un archivo de consulta: no cambia la base ni la versión de `reportes`. Va en CONTRATO §3 con su número de cambio.

### 2.1 Cómo decide el bot (spec R8 a R10)

1. **¿Pregunta por un PDF ya pedido?** (`preguntaPorSuPdf`, en `bot/src/pedido_pdf.ts`.) Lo contesta el servidor con la marca `pdf_en_curso:<hash chat>`, que guarda qué PDF es y a qué hora se pidió, y vence a los 5 minutos. Algunas frases («¿a qué hora llega el PDF?») solo cuentan si hay uno en preparación; si no, son por el reporte de cada mañana.
2. **¿Pide en PDF lo anterior?** (`pideLoAnteriorEnPdf` y `pdfDeLoAnterior`.) El servidor llama a `pedir_pdf` con los parámetros de `ultima:`. Los días se resuelven con la hora de esa consulta: «ayer» no cambia al pasar la medianoche.
3. **¿Hay un PDF pendiente y contestó justo lo que falta** («todo», o una fecha)**?** El servidor lo pide, sin el modelo. Cualquier otra respuesta va al modelo con el pendiente. Si es solo un producto o una categoría («de cervezas»), lleva las mismas pistas que «PDF de cervezas» (`respondeDeQue`). Los únicos pendientes nuevos son los que preguntan la fecha.
4. **Lo demás** va al modelo, que llama a `pedir_pdf`; se le ofrece solo si el mensaje pide un PDF, no si pregunta por uno. Si el mensaje dice «todo», «general» o parecido y no nombra nada más, el servidor descarta los productos y categorías que el modelo haya puesto.

## 3. Secretos nuevos

- `PDF_FIRMA_SECRETO`, el mismo valor en el Worker (wrangler secret) y en GitHub Actions (gh secret set).
- El Worker reusa `GITHUB_DISPATCH_TOKEN`, que ya tiene Actions: write en el repositorio.

## 4. Riesgos

- **Entradas del flujo visibles** (repositorio público): por eso van solo ids, fechas y referencias firmadas (R2).
- **Abuso:** topes R3, y nada más que chats autorizados (R4).
- **Varios pedidos seguidos del mismo chat:** el flujo no los limita ni los cancela. El límite de uno en curso por chat lo pone el bot (decisión de Julio, 3/12/2026).
- **Fallas fuera de Python** (instalación o tiempo límite): las avisa el paso «Avisar si falló» (`reporte/aviso_pedido.py`), que solo usa la biblioteca estándar y vuelve a comprobar la firma. Si ni ese paso puede (falló el checkout), «Avisar a Julio sin Python» le escribe a Julio con `curl` (§1.2).
- **Un pedido repetido:** volver a ejecutar un pedido viejo desde GitHub no manda nada, porque la hora del pedido va firmada y vence a los 15 minutos (§1.1). Dentro de esos 15 minutos tampoco: el flujo reclama `pedido_id` en el bot antes de leer la base, y el segundo que llega termina sin enviar nada (auditoría A5-13).
- **El bot no contesta el reclamo:** sin saber si el pedido es repetido, el flujo no genera el PDF. Julio y el chat reciben los avisos fijos de R5 y el usuario lo vuelve a pedir. El flujo necesita `BOT_INTERNO_URL` e `INTERNO_SECRETO`, los mismos secretos del flujo diario; sin ellos, todos los pedidos terminan así.
- **Relojes:** el flujo compara `emitido` con el reloj del equipo de GitHub. Si el bot fuera más de 2 minutos adelantado, o GitHub tardara más de 15 minutos en arrancar el flujo, el pedido termina en «pedido vencido», en verde: Julio recibe un aviso fijo, el chat no recibe nada y el usuario lo vuelve a pedir.
- **Una entrada con otra forma:** el flujo termina en rojo en su primer paso y no le avisa a nadie por Telegram. Solo puede pasar con un disparo a mano o con un error del bot, que valida antes de disparar.
- **`PDF_FIRMA_SECRETO` distinto en el Worker y en GitHub:** todos los pedidos terminan en «firma inválida», en verde y sin avisar a nadie (CA-4). Si no llega ningún PDF, es lo primero que hay que revisar.
- **Retrasos de GitHub:** workflow_dispatch suele arrancar enseguida, a diferencia de schedule. Si a los 5 minutos no llegó, el usuario puede volver a pedirlo (si el primero solo venía atrasado, le llegan los dos); el tope cuenta solo los envíos que sí salieron.

## 5. Orden

- **H1** (reporte/, flujo, consulta y spec) va en paralelo con G.
- **H2** (bot) va después de G y H1.
- Después, la auditoría **A4** (Codex) y las correcciones.
