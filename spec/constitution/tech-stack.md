# Stack técnico

| Pieza | Tecnología | Dónde corre |
| --- | --- | --- |
| Datos | Postgres de Audit App en Neon; esquema `reportes` con funciones de solo lectura | Neon |
| Reporte diario | Python 3.12, `psycopg`, `reportlab`, API de bots de Telegram (`sendDocument`) | GitHub Actions, lanzado a las 6:47 a. m. de Guatemala por el Cron Trigger del Worker de producción (`workflow_dispatch`); los horarios de GitHub `47 12 * * *` y `27 13 * * *` quedan de respaldo; más ejecución manual |
| Bot de preguntas | TypeScript, Cloudflare Worker, Hyperdrive con `pg`, Responses API de OpenAI por `fetch` | Cloudflare Workers (plan de pago, US$5 al mes más uso) |
| Pruebas | `pytest` (reporte) y `vitest` (Worker); banco de preguntas versionado | Local y CI |

## Estructura del repositorio

```
CONTEXTO.md
spec/constitution/   misión, stack, ruta
spec/features/       001-vistas-reportes, 002-reporte-diario, 003-bot-preguntas
db/                  reportes.sql (funciones de solo lectura; CREATE OR REPLACE, idempotente) y rol-solo-lectura.sql
reporte/             script del PDF y sus pruebas
bot/                 Worker de Cloudflare y sus pruebas
.github/workflows/   reporte-diario.yml
```

## Secretos

Nunca en el repositorio.

| Dónde | Secretos |
| --- | --- |
| GitHub | `REPORTES_DATABASE_URL` (rol de solo lectura), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_IDS`, `TELEGRAM_CHAT_ID_ADMIN`, `PDF_FIRMA_SECRETO` (005, el mismo valor que en el Worker), `INTERNO_SECRETO` (004, el mismo valor que en el Worker), `BOT_INTERNO_URL` (004); variable `REPORTES_ROL` |
| Worker | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CHAT_IDS`, `TELEGRAM_CHAT_ID_ADMIN`, `OPENAI_API_KEY` o `ANTHROPIC_API_KEY` (según `MODELO_PROVEEDOR`), `INTERNO_SECRETO` (004), `PDF_FIRMA_SECRETO` (005), `APRENDIZAJE_SECRETO` (008, solo durante la prueba); conexión por Hyperdrive con el rol de solo lectura |
| Worker, solo producción | `GITHUB_DISPATCH_TOKEN` (002): token *fine-grained* de GitHub, solo del repositorio `audit-bot`, con permiso **Actions: Read and write** y nada más, que vence al año. Lo usa el Cron Trigger para lanzar `reporte-diario.yml`. Cómo crearlo y cargarlo: `bot/README.md` |

**Configuración visible** (no es secreta; va en `[vars]` de `bot/wrangler.toml`, decisión del 29/11/2026): `MODELO_PROVEEDOR`, `MODELO_ID`, `PRESUPUESTO_DIARIO_USD`, precios por millón de tokens, límites de mensajes y `APRENDIZAJE_HASTA` (008). El repositorio es público, así que aquí nunca va un chat id, un token ni una URL.

## Reglas técnicas

- Zona horaria `America/Guatemala`. El «día» es el campo `fecha` de cada registro.
- Las llamadas a OpenAI van con `store: false`, funciones de esquema estricto, timeout y tope de tokens.
- El webhook responde 200 de inmediato y procesa después (`ctx.waitUntil`). Rechaza mensajes sin el token secreto o de chats no autorizados.
- Las funciones de `reportes` tienen una comprobación contra `Producto.stock_teorico` de Audit App, que se repite cuando cambie Audit App.
