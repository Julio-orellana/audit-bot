# 002 · Plan

## 1. Estructura

```
reporte/
  generar.py        # punto de entrada: --fecha, --tipo diario|semanal|mensual|auto, --destino julio|todos, --forzar, --solo-pdf
  fechas.py         # «ayer», semana lunes–domingo, mes, comparaciones; zoneinfo America/Guatemala
  datos.py          # abre la conexión, hace las verificaciones de R3 y ejecuta db/consultas/*.sql
  consultas.py      # traductor de parámetros :nombre → %(nombre)s
  textos.py         # todas las frases, nombres de días y meses, formato de dinero y horas
  periodos.py       # qué reportes tocan y el período de cada tipo (diario, semanal, mensual)
  pdf.py            # dibujo con reportlab: A4, 4 páginas (diseño del 29/11/2026)
  fuentes/          # Montserrat Light, Regular y SemiBold, con su licencia OFL
  telegram.py       # sendDocument y sendMessage, con reintentos
  pruebas/
.github/workflows/reporte-diario.yml
```

Dependencias fijadas en `reporte/requirements.txt`: `psycopg[binary]`, `reportlab`, `httpx`, `pytest`, `pypdf` (para leer el texto en las pruebas).

## 2. Datos

- Una conexión por ejecución: `SET TRANSACTION READ ONLY`, `statement_timeout = 15s`. Hasta 3 intentos de conexión con espera creciente, porque el cómputo de Neon puede estar dormido.
- Verificaciones antes de leer (R3): `current_user = $REPORTES_ROL`, `current_setting('transaction_read_only') = 'on'` y versión mayor de `reportes.info`.
- Consultas por tipo de reporte (las mismas para los tres; cambia el período):
  - `resumen_comparado`: el día contra el mismo día de la semana anterior; la semana contra la anterior; el mes contra el anterior.
  - `resumen_por_dia`: los últimos 7 días (diario) o los días del período (semanal y mensual), para el gráfico y para el mejor y el peor día.
  - `ventas_por_producto`: `:orden` = `mas` con límite 10 y `menos` con límite 5.
  - `categorias` y luego `ventas_por_categoria` con todas sus categorías y sin límite, para las barras de categorías (se toma `categoria_importe` de cada una).
  - `existencias`: `:orden` = `menos`, límite 10, sin filtros.
  - `perdidas`, `confirmadas_despues` (D3 = A, con el período como ventana de confirmación), `para_revisar`, `registros_tardios` y `corte`.
  - **Ventana de `registros_tardios`** para el reporte del día D: `:antes_de` = D, `:desde_registro` = D a las 6:45 a. m. y `:hasta_registro` = D+1 a las 6:45 a. m. (Guatemala). Las ventanas de días seguidos no se traslapan, así que cada registro atrasado sale en un solo reporte. Las 6:45 es un poco antes del primer horario de envío (6:47); si ese envío falla y sale el de las 7:27, un registro hecho entre las 6:45 y las 7:27 puede aparecer en los dos reportes. Se acepta.
  - **Semanal y mensual:** la misma ventana, con `:antes_de` = primer día del período y `:hasta_registro` = el día siguiente al último, a las 6:45 a. m.
- **Período de cada tipo** (`periodos.py`): `--fecha` es el último día que entra. Semanal: la última semana lunes–domingo **completa** hasta esa fecha (con el domingo, esa misma semana). Mensual: el último mes completo (con el último día del mes, ese mismo mes). El mejor y el peor día los elige Python entre las filas de `resumen_por_dia` (el de más y el de menos `vendio`; el peor, entre los días con ventas): elige una fila, no calcula cifras.
- La diferencia y el porcentaje llegan calculados desde SQL; Python solo les da formato.

## 3. PDF

- **Diseño del 29/11/2026** (spec §3): A4 vertical (`reportlab.lib.pagesizes.A4`), márgenes de 40 pt, 4 páginas, Montserrat incrustada como subconjunto (reportlab lo hace solo con `TTFont`). El «−» (U+2212), las tildes y la «ñ» están en las tres variantes de Montserrat; lo comprueba una prueba.
- **Dibujo propio con el `canvas`**, no platypus: cada página tiene un lugar fijo y no se pasa contenido de una a otra, así que basta medir antes de dibujar. Cada bloque recibe la `y` y devuelve la nueva. Un `_Lienzo` sin canvas mide sin pintar y anota la caja de todo lo dibujado por página.
- **Qué cabe:**
  - Página 1: tarjetas, franja de la cuenta, «Lo más importante» y pie van primero; el gráfico toma el alto que queda (como mínimo 110 pt).
  - Página 2: 10 + 5 filas y hasta 8 barras de categorías caben siempre; un nombre largo se parte en dos líneas y, si aun así no cabe, se corta con «…».
  - Página 3: «Se está acabando» (10 filas) y después todas las pérdidas que quepan, con «Y N más: véalos en Audit App».
  - Página 4: hasta 25 frases, las que quepan; el resto se cuenta en «Y N más: véalos en Audit App».
- **Gráficas** (rediseño del 29/11/2026), todas dibujadas con rectángulos y texto, sin ejes ni leyenda:
  - Días del diario y del semanal: barras horizontales; el alto de cada fila es el que queda dividido entre 7 (como máximo 24 pt). La barra más larga es la del día que más vendió; un día en Q0 lleva una barra de 2 pt.
  - Días del mensual: columnas; arriba, una franja de dos líneas para el monto y la fecha del mejor y del peor día. Si quedan encimados se separan, sin salirse de los márgenes. Abajo, los días 1, 8, 15, 22 y 29.
  - Categorías: una barra por categoría con el nombre encima, en el recuadro de 212 pt junto a «Lo que menos se vendió».
  - `textos.py` decide qué día se resalta y cuáles llevan nota (el mejor y el peor día, con la misma regla de «Lo más importante») y escribe cada monto con el formato de §5 del spec. `pdf.py` solo mide el largo de las barras.
  - Las flechas ▲ y ▼ de la tarjeta VENDIÓ son glifos de Montserrat (las tres variantes los tienen; lo comprueba una prueba). Se dibujan a 14 pt porque a 9.5 pt miden 4 pt de alto.
- Las líneas onduladas son curvas calculadas en `pdf.py` (sin imágenes). Lo que se ve queda en la esquina de arriba a la derecha: desde x = 428 pt y por encima de la línea fina del título; debajo de ellas solo está «Página N de 4», con fondo blanco. Lo comprueba una prueba.
- `pdf.dibujar(contenido)` devuelve los bytes del PDF: mismo contenido → mismos bytes (`invariant=1`).

## 4. Frases de «Para revisar» (`textos.py`)

| `tipo` | Frase |
| --- | --- |
| `venta_eliminada` | Se borró una venta de 3 micheladas (Q105). La borró Ana López a las 11:48 p. m. y escribió: se registró dos veces. |
| `registro_editado` | Se cambió una venta de Gallo: de 10 a 6 unidades. Lo hizo Ana López a las 9:02 p. m.: me equivoqué. |
| `faltante_sin_revisar` | En el conteo del lunes 16 faltan 3 botellas de Gallo (Q36). Todavía no se ha revisado, por eso no está sumado en la pérdida. |
| `sobrante_sin_revisar` | En el conteo del lunes 16 sobran 2 botellas de Gallo. Todavía no se ha revisado. |
| `faltante_descartado` | Se revisó un faltante de 1 Gallo lata del lunes 16 y se decidió no contarlo. Lo hizo Ana López: (nota). |
| `faltante_reducido` | En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo se confirmaron 2. Lo cerró Ana López. **Cambio (29/11/2026, auditoría A1 · A09):** antes decía «pero solo se confirmaron 2. Lo hizo Ana López», que atribuía la diferencia a la persona; puede venir del recálculo por registros atrasados y la base no los distingue. |
| `revisar_de_nuevo` | El faltante de Gallo del lunes 16 cambió porque llegaron registros atrasados. Hay que volver a revisarlo. |
| `reloj_mal_puesto` | 2 ventas se registraron con la hora de la computadora mal puesta. |
| `registro_tardio` (venta) | El martes 25, entre las 11:02 y las 11:52 a. m., Ana López registró 5 ventas del lunes 24 (Q363). Llegaron después del reporte de ese día, así que no aparecen en él. |
| `registro_tardio` (merma) | El martes 25 a las 9:10 a. m., Ana López registró una pérdida del lunes 24 (Q40). Llegó después del reporte de ese día. |

Orden: borrados y cambios → registros atrasados (por monto) → descartados y reducidos → faltantes sin revisar (por monto) → revisar de nuevo → reloj. Los registros con el reloj mal puesto se agrupan en una sola frase.

Mientras el bot no exista, «y N más» remite a Audit App («véalos en Audit App», sin nombrar una sección: los faltantes y los registros atrasados no están en «Correcciones»; revisión del 29/11/2026). Cuando exista: «pregúntele al bot: ¿qué hay para revisar?».

## 5. Envío por Telegram

- `sendDocument` (multipart) a cada chat de `TELEGRAM_CHAT_IDS`, con `caption` de 1024 caracteres como máximo.
- Ante 429 se espera `parameters.retry_after`. Ante 5xx o un error de red, hasta 3 reintentos con espera creciente. Un 403 (el dueño bloqueó el bot) se avisa a Julio y no se reintenta.
- El aviso de falla va a `TELEGRAM_CHAT_ID_ADMIN` (Julio) con `sendMessage`: tipo de error y fecha del reporte, sin cifras ni datos de conexión.

## 6. Flujo de GitHub Actions (`reporte-diario.yml`)

```yaml
on:
  schedule:
    - cron: "47 12 * * *"   # 6:47 a. m. Guatemala: lejos del minuto 00, que es la hora más cargada
    - cron: "27 13 * * *"   # 7:27 a. m.: respaldo por si la primera se retrasó mucho o se perdió
  workflow_dispatch:        # entradas: fecha, tipo, destino (julio|duenos; por defecto julio), forzar
                            # julio = solo el chat de administrador, y solo si está en TELEGRAM_CHAT_IDS
concurrency: { group: reporte-diario, cancel-in-progress: false }
permissions: { contents: read, actions: read }
```

- **Por qué dos horarios:** GitHub advierte que los flujos programados pueden atrasarse cuando hay mucha carga, sobre todo al inicio de cada hora, y que algunos pueden no ejecutarse nunca. El segundo horario solo envía si el primero no lo hizo.
- **Idempotencia sin base de datos:** al terminar bien se sube un artefacto `enviado-<tipo>-<clave>` por cada reporte enviado (clave: la fecha del diario, la del lunes del semanal o `AAAA-MM` del mensual) (`enviado-<tipo>-<fecha>-julio` en los envíos con `destino=julio`, para que una prueba no bloquee el de los dueños; retención 7 días) que contiene **solo** un archivo de texto con la fecha, el tipo y la hora de envío: el repositorio es público y cualquiera puede descargar los artefactos (spec R7). Antes de generar, el flujo busca el artefacto de cada tipo que toca con la API de GitHub (`reporte/idempotencia.py`) y solo genera los que faltan; si están todos y no hay `forzar`, termina sin enviar. Un lunes en que salió el diario y falló el semanal, se guarda la marca del diario y el horario de las 7:27 envía solo el semanal.
- `timeout-minutes: 10`; Python 3.12; secretos solo como variables de entorno del paso que los usa.
- **Repositorio público** (desde el 29/11/2026, spec R7). En los repositorios públicos GitHub desactiva los flujos programados tras 60 días sin actividad: se acepta por ahora, y en el sprint 3 un Cron Trigger de Cloudflare lanzará el flujo (decisión del 29/11/2026).
- **Si el atraso persiste en la prueba (CA-13):** pasar a un Cron Trigger de Cloudflare (puntual) que llame a `workflow_dispatch`. Necesita un token de GitHub con permiso solo de Actions en este repositorio. **Hecho el 2/12/2026: §6.1.**

### 6.1 Puntual y sin huecos (2/12/2026)

**Qué pasó.** Los horarios de GitHub corrieron con muchísimo retraso: los del 30/11 el 1/12 a las 03:13 y 04:00 UTC (14 h tarde), que mandaron el diario del 29/11; los del 1/12 el 2/12 a las 11:21 y 11:54 UTC (22 h tarde), que mandaron el del 1/12. El diario del 30/11 (y con él el mensual de noviembre) nunca salió: cada ejecución calculaba «ayer» con la hora en que arrancaba, así que un atraso de casi un día se saltaba un día.

**Disparo puntual.** El Worker de producción (`bot/`) tiene un Cron Trigger `47 12 * * *` (6:47 a. m. en Guatemala, solo en `[env.produccion]`). Su manejador `scheduled()` (`bot/src/despachar.ts`) hace `POST /repos/Julio-orellana/audit-bot/actions/workflows/reporte-diario.yml/dispatches` con `ref: main` e `inputs: {tipo: auto, destino: duenos}`, autenticado con el secreto `GITHUB_DISPATCH_TOKEN` (fine-grained, solo este repositorio, Actions: write, vence al año). Si GitHub no contesta 204, espera 30 s y reintenta una vez; si tampoco, Julio recibe por Telegram (`TELEGRAM_CHAT_ID_ADMIN`) un texto fijo. Del intento solo se registra el evento, el número de intento y el código de estado: nunca el token ni el cuerpo de la respuesta. Los dos horarios de GitHub se quedan de respaldo: la idempotencia evita los duplicados.

**Sin huecos.** Cuando el flujo corre sin fecha y con tipo `auto` (el disparo del Worker, los horarios y la ejecución manual con la fecha vacía), `reporte/idempotencia.py` revisa los días de ayer − 2 a ayer en hora de Guatemala. Para cada día busca la marca de cada tipo que le toca según la regla de `auto` (el diario; el semanal si el día es domingo; el mensual si es fin de mes) y deja en la salida `envios`, del más viejo al más nuevo, los días con algo pendiente. `reporte/pendientes.py` llama a `generar.py` una vez por día, en ese orden; si un día falla, los siguientes salen igual y la ejecución queda en rojo. Cada reporte enviado deja su marca, en las casillas `artefacto_<n>`/`marca_<n>` (n de 1 a 5: tres diarios, a lo sumo un semanal y a lo sumo un mensual entre tres días seguidos; el flujo tiene un paso «Guardar la marca n» por casilla). `timeout-minutes` pasa a 15.

- **Con fecha, con un tipo que no es `auto` o con `forzar`:** un solo día, como antes. `forzar` sin fecha repite solo el de ayer: no reenvía tres días a los dueños.
- **Más atrás de ayer − 2** no se mira: un hueco más viejo se manda a mano con su fecha. Las marcas duran 7 días, así que las de los tres días revisados siempre están.
- **Con retraso.** El reporte de un día anterior a ayer, o el de ayer desde el mediodía de Guatemala, sale con una primera línea en el mensaje de Telegram: «Reporte del lunes 30 de noviembre · enviado con retraso» («Reporte de la semana del lunes 23 al domingo 29 de noviembre de 2026 · …», «Reporte de noviembre de 2026 · …»). Debajo va la leyenda de siempre. El PDF no cambia. Con fecha explícita no lleva la nota.
- **Las 6:45 de `registros_tardios`** (§2) siguen igual: un día atrasado usa su propia ventana, así que sus registros tardíos no se repiten en otro reporte.

## 7. Secretos y variables

| Nombre | Tipo | Nota |
| --- | --- | --- |
| `REPORTES_DATABASE_URL` | secreto | Rol `reportes_lector`, `sslmode=require` |
| `TELEGRAM_BOT_TOKEN` | secreto | |
| `TELEGRAM_CHAT_IDS` | secreto | Separados por coma. Fase 2: solo Julio. |
| `TELEGRAM_CHAT_ID_ADMIN` | secreto | **Nuevo**, no está en `tech-stack.md`: avisos de falla para Julio |
| `REPORTES_ROL` | variable | `reportes_lector` |
| `GITHUB_DISPATCH_TOKEN` | secreto **del Worker de producción**, no de GitHub | §6.1. Fine-grained, solo `audit-bot`, Actions: write, vence al año. Se carga con `npx --no-install wrangler secret put GITHUB_DISPATCH_TOKEN --env produccion` (`bot/README.md`) |

## 8. Pruebas

- **Unitarias:** fechas (vectores compartidos con el bot en `pruebas/fechas.json`, que incluyen fin de mes, año bisiesto, domingo y lunes 1), formato de dinero y horas, y frases.
- **Integración:** Postgres de servicio en CI + `esquema_audit_app.sql` + `casos_referencia.sql` + `reportes.sql`; se genera el PDF y se lee su texto con `pypdf` (CA-1 a CA-5, CA-7).
- **Datos extremos** para CA-2.
- Telegram simulado con `httpx.MockTransport` (CA-8, CA-10).

## 9. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Atraso o pérdida del cron de GitHub | Cron Trigger de Cloudflare (§6.1), con los dos horarios de GitHub de respaldo; idempotencia; sin fecha se revisan los tres últimos días |
| El token del Cron Trigger vence o se revoca | Julio recibe el aviso fijo por Telegram y los horarios de GitHub siguen enviando; se renueva cada año (`bot/README.md`) |
| D1 sin decidir: la noche queda partida entre dos reportes | El pie dice desde y hasta qué hora hay datos; se ajusta tras la prueba con los dueños |
| El Excel excluye productos inactivos | CA-6 compara contra el Excel generado con todos los productos |
| El cómputo de Neon tarda en despertar | Reintentos de conexión |
| El texto no cabe | Recorte por prioridad (§3) y CA-2 |
