# Bot de preguntas (`bot/`)

Worker de Cloudflare que atiende a los dueños por Telegram: recibe la pregunta, se la pasa al modelo con 6 herramientas de solo lectura, revisa cada cifra de la respuesta contra los resultados (guarda de cifras) y contesta. La spec está en `spec/features/003-bot-preguntas/`.

## Cómo está armado

| Archivo | Qué hace |
| --- | --- |
| `src/index.ts` | Webhook: secreto, lista blanca, 200 inmediato, duplicados y topes |
| `src/pregunta.ts` | Una pregunta de punta a punta: modelo → herramientas → guarda → texto |
| `src/modelo/` | Interfaz común y los adaptadores de OpenAI (Responses API) y Anthropic (Messages API); rondas y tiempos límite en `conversar.ts` |
| `src/herramientas/` | Las 6 funciones fijas, con esquema estricto (`db/consultas/CONTRATO.md` §4) |
| `src/guarda_cifras.ts` y `src/plantilla.ts` | Ningún número sale sin respaldo; si falta, se envía la plantilla armada con los resultados |
| `src/campos.ts` | El tipo de cada campo de los resultados (dinero, cantidad, fecha…). Una columna nueva se clasifica aquí: sin tipo no respalda nada y `pruebas/campos.test.ts` falla |
| `src/aclaracion.ts` | Las opciones de una aclaración («¿vendidos o los que quedan?») en KV y las palabras clave con que el dueño elige una |
| `src/textos.ts` | Respuestas fijas e instrucciones del modelo |
| `src/seguimiento.ts`, `src/topes.ts`, `src/registro.ts` | Estado en KV y registros sin texto |
| `banco/` | Banco de preguntas para elegir el modelo |

## Pruebas

```bash
cd bot
npm ci --ignore-scripts
npm run typecheck
npm test
```

Ninguna prueba llama a una API real: el proveedor del modelo y Telegram están simulados (`pruebas/utiles.ts`), y las claves de `vitest.config.ts` son inventadas. Las pruebas corren con el entorno `produccion` de `wrangler.toml`.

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
| KV y Hyperdrive | los suyos | los suyos |

Cada entorno tiene su propio KV (el gasto y los topes de las pruebas no se mezclan con los reales), su propio Hyperdrive y sus propios secretos.

### Preparar un entorno (una sola vez)

Antes, `npm ci --ignore-scripts` (instala el wrangler del lockfile). Los pasos son los mismos; para producción se agrega `--env produccion` a cada comando. Los ids que devuelven los dos primeros reemplazan los marcadores `MARCADOR_ID_…` de `wrangler.toml`.

```bash
cd bot

# 1. KV para el estado (duplicados, topes, gasto, última consulta).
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

Después del primer despliegue se configura el webhook de ese bot (003 plan §7), con los chat id ya obtenidos con `getUpdates`:

```bash
curl -s "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  --data-urlencode "url=https://<worker>.<cuenta>.workers.dev/telegram" \
  --data-urlencode "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  --data-urlencode 'allowed_updates=["message"]' \
  --data-urlencode "drop_pending_updates=true"
```

Orden para pasar a producción: medir el modelo con el banco (abajo), desplegar producción solo con el chat de Julio en `TELEGRAM_CHAT_IDS` y, cuando responda bien, agregar a los dueños.

Para cambiar de modelo se editan `MODELO_ID` y los dos precios del entorno, y se despliega: el costo de cada pregunta se calcula con esos precios.

## Banco de preguntas

```bash
npm run banco                          # modelo falso que contesta lo esperado, conjunto núcleo: 84/84
npm run banco -- --conjunto=completo   # el banco entero: 171/171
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
| `--precio-entrada`, `--precio-salida` | USD por millón de tokens, para el costo. Si el modelo es el de algún entorno de `wrangler.toml`, se toman de ahí |
| `--salida=<ruta>` | Dónde escribir el informe. Por defecto, `banco/resultados-<modelo>.md` (con `completo`, `resultados-<modelo>-completo.md`) |
| `--en-seco` | Sin clave ni red: comprueba que todo carga y arma la primera petición |

El informe dice el modelo usado, los aciertos por criterio de `banco-preguntas.md` §8, el tiempo p95, los tokens y el costo por pregunta. Usa el catálogo sintético de `banco/catalogo.json`: no lleva datos del negocio. Mide qué herramienta y qué parámetros elige el modelo; la redacción y la guarda de cifras (CA-5) se prueban aparte.
