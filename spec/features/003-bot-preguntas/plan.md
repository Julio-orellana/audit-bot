# 003 · Plan

## 1. Estructura

```
bot/
  wrangler.toml          # Hyperdrive, KV, regla Text para ../db/consultas/*.sql, nodejs_compat (lo necesita pg)
  src/
    index.ts             # fetch: secreto → update → duplicado → autorización → 200 + waitUntil(procesar)
    pregunta.ts          # una pregunta: modelo + herramientas → guarda de cifras → texto, gasto y última consulta
    telegram.ts          # sendMessage, sendChatAction, partir mensajes largos
    modelo/              # interfaz común y adaptadores por fetch: openai.ts (Responses API, store:false) y
                         # anthropic.ts (Messages API); conversar.ts: máx. 3 rondas, 15 s por petición, 25 s en total
    herramientas/        # una por función: esquema JSON + ejecución con db/consultas
    fechas.ts            # resolver `periodo` en America/Guatemala (Intl), mismos vectores que Python
    consultas.ts         # carga los .sql y traduce :nombre → $n
    guarda_cifras.ts     # R1
    plantilla.ts         # la respuesta armada solo con los resultados, cuando la guarda bloquea al modelo
    seguimiento.ts       # `ultima:<chat>` en KV (función y parámetros, 15 min)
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

## 5. Guarda de cifras

- Se extraen de la respuesta todos los números (dinero, cantidades, porcentajes, días y horas).
- Se normalizan (comas, `Q`, decimales) y se buscan en: los resultados de las herramientas de esa conversación, el período resuelto, `datos_hasta` y la pregunta del dueño.
- Si alguno no aparece, se registra `cifra_sin_respaldo` (sin el texto) y se responde con una plantilla armada con los resultados de las herramientas.

## 6. Estado en KV (un namespace, `ESTADO`)

| Clave | Contenido | TTL |
| --- | --- | --- |
| `upd:<update_id>` | 1 | 24 h |
| `gasto:<AAAA-MM-DD>` | USD acumulados | 3 días |
| `msj:<hash chat>:<AAAA-MM-DD>` | contador | 2 días |
| `ultima:<hash chat>` | función y parámetros de la última consulta, **sin texto** | 15 min |

Unas 5 escrituras por mensaje (la de `ultima:` solo si hubo consulta), muy por debajo del límite diario de escrituras del plan gratuito de KV con dos usuarios. Que KV tarde en propagar no importa a esta escala: en el peor caso el tope se pasa por una pregunta.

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
| El modelo confunde productos | `buscar_productos` siempre primero; ambigüedad → preguntar; banco con casos de nombres parecidos |
| El modelo calcula o inventa | Instrucciones, funciones que ya traen las diferencias y guarda de cifras |
| Pasar los 30 s de `waitUntil` | Presupuesto de 25 s, máximo 3 rondas y tiempos límite por llamada |
| CPU por encima de 10 ms | Resultados de 20 filas como máximo; medir en el banco (CA-13); plan de US$5 si hace falta |
| Neon dormido: primera consulta lenta | Un reintento de conexión dentro del presupuesto de tiempo |
| Un mensaje intenta cambiar las reglas del bot | No hay ninguna herramienta que escriba ni SQL libre; lo peor posible es una respuesta equivocada, y la guarda de cifras la limita |
