# 004 · Plan

## 1. Piezas

| Pieza | Dónde | Sprint |
| --- | --- | --- |
| `reporte/catalogo.py`: compara `reportes.productos` con `bot/catalogo/conocidos.json`, arma el aviso y actualiza el archivo con un commit del flujo | GitHub Actions, en el mismo flujo diario | MVP (004-a) |
| `bot/src/catalogo/proponer.ts`: llamada al modelo con salida estructurada | Worker (disparado por el flujo diario con `repository_dispatch` → endpoint `/interno/proponer`, protegido con secreto propio) | Sprint 2 |
| `bot/src/catalogo/validar.ts`: reglas de R5 y lista de palabras genéricas | Worker | Sprint 2 |
| `bot/src/catalogo/aprobar.ts`: `callback_query` de Telegram, botones y comandos `agregar:` / `quitar:` | Worker (mismo webhook; `allowed_updates` incluye `callback_query`) | Sprint 2 |
| `.github/workflows/respaldo-sinonimos.yml`: copia semanal de KV al repositorio | GitHub Actions | Sprint 2 |

## 2. Datos en KV (namespace `ESTADO`)

| Clave | Contenido | TTL |
| --- | --- | --- |
| `sinonimos:aprobados` | `{ apodo: producto_id \| categoria }` | sin vencimiento |
| `propuesta:<código>` | producto, apodos, advertencias, estado | 7 días |
| `no_encontrado:<término>` | contador y última fecha | 30 días |

El diccionario efectivo = diccionario base del repositorio + `sinonimos:aprobados`. Si hay choque, gana el del repositorio y se avisa.

## 3. Seguridad

- Los botones llevan solo el código de la propuesta. El Worker verifica que `callback_query.from.id` sea `TELEGRAM_CHAT_ID_ADMIN`.
- `/interno/proponer` exige el encabezado `X-Interno-Secreto` (secreto nuevo `INTERNO_SECRETO` en el Worker y en GitHub).
- El modelo de propuestas usa su propia variable (`MODELO_PROPUESTAS`) y un tope propio dentro del gasto diario.

## 4. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Un apodo lleva a la cifra de otro producto | Validación fija, preguntas de prueba, aprobación humana y `quitar:` |
| Avisos de más (el bar edita mucho el catálogo) | Un solo mensaje diario con todos los cambios |
| La lista de conocidos se desincroniza | Se regenera desde Neon si falta o está corrupta, y se avisa |
