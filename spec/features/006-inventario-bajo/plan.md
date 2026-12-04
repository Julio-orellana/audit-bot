# 006 · Plan

## 1. Datos (SQL 1.2.0, sesión J1)

Función nueva `reportes.compras(desde timestamptz)`:
- `SECURITY DEFINER`, `search_path = pg_catalog, pg_temp` y cuerpo en texto, como las demás;
- una fila por lote de compra con `creado_en > desde`.

| Columna | Qué es |
| --- | --- |
| `lote_id` | |
| `producto_id`, `producto_base_id`, `producto_base` | |
| `cantidad_base` | La cantidad del lote, en unidades de su base |
| `ocurrido_en`, `creado_en` | |
| `existencias_despues` | Existencias de la base justo después del lote: todas las compras con (`ocurrido_en`, `id`) ≤ las del lote, menos todas las salidas con `ocurrido_en` ≤ el `ocurrido_en` del lote, con la regla de `existencias()` |

Va con su consulta compartida `db/consultas/compras_desde.sql`, el EXECUTE para `reportes_lector`, la migración `db/migraciones/1.2.0.sql` con su reversión, y la comprobación de versión menor (D-7). Claude la aplica en la rama de prueba y en producción.

## 2. Revisión (Worker)

Rediseñada el 3/12/2026 con los hallazgos de la auditoría A4b (02 a 06 y 12). Lo que había antes: un cursor solo por `creado_en`, una clave de KV por producto y las cuentas en TypeScript.

- **Cron:** `5 16,19,22-23,0-8 * * *` (UTC), que en Guatemala es 10:05 a. m., 1:05 p. m. y cada hora de 4:05 p. m. a 2:05 a. m. Va en `[env.produccion.triggers]`, junto al `47 12 * * *` del reporte. `scheduled()` distingue por `event.cron`: el del reporte despacha el flujo y el de alertas revisa el inventario. Si cambia el horario, solo se edita esta línea.

### 2.1 Quién hace qué

| Pieza | Qué hace |
| --- | --- |
| `db/consultas/inventario_bajo.sql` (CONTRATO §3.20) | Todas las cuentas: qué carga es la vigente de cada producto (orden por `ocurrido_en` con microsegundos), su referencia, lo que queda, el porcentaje, el nivel (`agotado`, `bajo`, `normal`) y si los avisos se vuelven a armar. También el cursor nuevo y los lotes vistos |
| `bot/src/inventario_bajo.ts` | Le pasa a la consulta lo que recuerda, escribe el texto con la plantilla y lleva el estado de entrega: qué aviso le llegó a quién. No ordena, no suma, no compara con el 20 % ni redondea |
| KV | Lo que se recuerda entre revisiones. La base no recibe escrituras (R7) |

### 2.2 Estado en KV: dos claves fijas

- **`inventario:estado`**, un solo JSON:
  - `inicio`: 24 horas antes de la primera revisión. Solo cuentan las cargas con `creado_en` posterior (R2). No cambia.
  - `cursor`: el `creado_en` más reciente ya leído, como texto de SQL con microsegundos.
  - `vistos`: los `lote_id` de la ventana que ya se tomaron en cuenta.
  - `completa`: el día de Guatemala de la última revisión completa.
  - `tanda`: la última tanda de envíos cuyo resultado quedó guardado.
  - `productos`: por producto base, su carga vigente (`lote_id`, `lote_ocurrido` como texto de SQL, `cargado`, `referencia`) y `entregas`: por umbral (`bajo`, `agotado`) y por destinatario (el hash del chat, nunca su id), `entregado`, `pendiente` o `incierta`.
- **`inventario:envio`**: la tanda que se va a enviar (qué avisos, a qué destinatarios), escrita **antes** de enviar.

Ninguna hora de un lote pasa por un `Date` de JavaScript: se guardan y se devuelven los textos de SQL (A4b-03).

**Operaciones por revisión** (A4b-05): 2 lecturas (`get` de las dos claves) y, como mucho, 2 escrituras (`put` de la tanda, si hay algo que enviar, y `put` del estado, si cambió). Es lo mismo con 0, con 50 o con 500 productos: no hay `list` (y por eso nada que paginar) ni una clave por producto. El diseño anterior hacía un `get` por producto y un `put` por cada cambio: con 500 productos que se agotaban pasaba de las 1.000 operaciones que Cloudflare deja por invocación, y el plan gratuito de KV da 1.000 escrituras al día para todo el bot. La auditoría proponía paginar el `list` y repartir el trabajo entre revisiones; con todo el estado en una clave no hace falta ninguna de las dos cosas, y además el estado se guarda entero o no se guarda.

Lo que sí se reparte son los **envíos**: como mucho 30 mensajes por revisión entre todos los destinatarios. Con los textos fijos para Julio quedan por debajo de las 50 peticiones a servicios de fuera que el plan gratuito de Workers deja por invocación. Las dos claves se escriben una vez cada una por revisión, lejos del límite de una escritura por segundo a la misma clave. Cada mensaje cabe en un mensaje de Telegram (4.096 caracteres, unos 50 productos). Si un día se agotaran cientos de productos a la vez, los que no quepan salen en la revisión siguiente.

### 2.3 Cada revisión

1. Lee las dos claves. Sin estado (la primera revisión después de desplegar, o un estado que no se entiende), empieza con `inicio` = `cursor` = la hora actual menos 24 horas y sigue como cualquier otra revisión, completa: lee las cargas de esas 24 horas y avisa lo que toque (R2). El estado se guarda al final; si la revisión falla antes, la siguiente vuelve a empezar con sus propias 24 horas.
2. Decide el modo: la **primera revisión de cada día** (hora de Guatemala; normalmente la de las 12:05 a. m.) es **completa**; las demás leen solo la ventana.
3. Ejecuta `inventario_bajo.sql` con `inicio`, `cursor`, `completa`, la carga vigente de cada producto y `vistos`.
4. El estado nuevo de los productos es lo que contestó la consulta. Los avisos entregados se conservan mientras la carga vigente sea la misma y la consulta no diga `rearmar`.
5. Por cada destinatario de `TELEGRAM_CHAT_IDS`, arma un mensaje con lo que le falta: AGOTADO si el nivel es `agotado`, INVENTARIO BAJO si es `bajo` (y de esa carga no le llegó ya el AGOTADO). Los productos inactivos no avisan (R5).
6. Apunta la tanda en `inventario:envio`, envía, y guarda el estado con el resultado de cada envío.

### 2.4 Cargas que no se pierden ni se cuentan dos veces (A4b-02)

- **Ventana hacia atrás.** Cada revisión lee los lotes con `creado_en` posterior a `cursor − 24 horas` (nunca anteriores a `inicio`). Así entra el lote que se hace visible después de que el cursor ya pasó por su hora: con el mismo `creado_en` que el último leído, con un id menor, o porque su transacción terminó tarde.
- **Cuenta por identidad.** Como los mismos lotes vuelven a salir, cada uno cuenta una vez por su `lote_id` (`vistos`), no por su hora ni por tener un id mayor que el anterior. `vistos` guarda solo los lotes que todavía pueden volver a salir.
- **Revisión completa, una vez al día.** Lee todas las cargas desde `inicio` y calcula de nuevo cada referencia. Recupera lo que se hizo visible con más de 24 horas de atraso.
- **Lote atrasado** (decisión de Julio, 3/12/2026): ocurrió antes que la carga vigente y llegó después. No cambia la carga vigente; su cantidad entra en la referencia. Mientras la carga vigente esté en la ventana, su referencia se calcula de nuevo en cada revisión y ya lo incluye; si salió de la ventana, la consulta le suma a la referencia guardada los lotes atrasados que no estaban en `vistos`. Los avisos enviados no se repiten, salvo que el producto vuelva a quedar por encima del umbral (`rearmar`).

**Límites del diseño:**

- Una carga que se hace visible **más de 24 horas después** de su `creado_en` no arma su aviso hasta la revisión completa siguiente: como mucho, un día de atraso.
- Lo anterior a `inicio` no cuenta nunca (R2), tampoco en la revisión completa.
- **Al empezar sin estado** no se sabe qué avisos de esas 24 horas ya habían llegado con la versión anterior o antes de perderse el estado: pueden llegar una vez más. Si había una tanda apuntada, sus avisos quedan inciertos y no se repiten (§2.5).
- La revisión completa recorre la historia de todos los productos con cargas desde `inicio`, y esa historia crece. Hoy es una consulta corta; si algún día se acercara al tiempo límite de 15 s, se pasa a semanal o se mueve `inicio`.
- Una carga cuya cantidad se edita en Audit App corrige su referencia mientras siga en la ventana y, si no, en la revisión completa siguiente (antes: hasta la siguiente carga del producto).
- Cloudflare puede, rara vez, disparar un cron dos veces. KV no da exclusión entre las dos ejecuciones: si coincidieran, el mismo aviso podría salir dos veces.

### 2.5 Entrega por carga, umbral y destinatario (A4b-04)

Un aviso consta como entregado solo si Telegram lo confirma (HTTP 2xx y `ok: true`, A4b-14).

| Qué pasó | Estado | Qué sigue |
| --- | --- | --- |
| Telegram lo confirmó | `entregado` | No se repite |
| Telegram lo rechazó (HTTP 4xx, o `ok: false`) | `pendiente` | Se reintenta en cada revisión, **solo** a ese destinatario, mientras el producto siga en ese nivel. Julio recibe un texto fijo la primera vez |
| La petición salió y la respuesta no llegó | `incierta` | **No se repite**: pudo llegar. Julio recibe un texto fijo |
| La revisión se cortó después de apuntar la tanda y antes de guardar el resultado (por ejemplo, KV falló) | `incierta` | Igual. La revisión siguiente ve una tanda sin resultado y marca sus avisos |
| KV falló al apuntar la tanda | sin marca | No se envió nada: la revisión siguiente lo manda |

Telegram no ofrece una clave de idempotencia para `sendMessage`: ante la duda se prefiere **no duplicar**. El costo es que un aviso incierto pudo no llegar; por eso Julio se entera.

El estado es de la carga: con una carga nueva del producto, los dos avisos quedan listos otra vez para todos (CA-4).

### 2.6 Registro y fallas (A4b-12)

Una línea por revisión, por `registrar()`: `inventario_inicio` (la que empezó sin estado), `inventario_revisado` o `inventario_fallido`, con `duracion_ms` y, si algo no salió bien, un `codigo_error` cerrado (`base_…`, `kv`, `config_invalida`, `estado_invalido`, `aviso_pendiente`, `aviso_incierto`). Sin conteos de lotes, de productos ni de avisos, sin nombres y sin chats.

Si la revisión falla, Julio recibe un texto fijo en `TELEGRAM_CHAT_ID_ADMIN` y el estado no cambia: la siguiente lee lo mismo.
