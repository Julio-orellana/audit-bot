# 004 · Plan

## 1. Piezas

| Pieza | Dónde | Sprint |
| --- | --- | --- |
| `reporte/catalogo.py`: compara `reportes.productos()` con la lista de conocidos (archivo cifrado en la caché de Actions) y arma el aviso | GitHub Actions, en el mismo flujo diario, en pasos aparte | MVP (004-a) |
| `bot/src/catalogo/proponer.ts`: llamada al modelo con salida estructurada | Worker (disparado por el flujo diario con `repository_dispatch` → endpoint `/interno/proponer`, protegido con secreto propio) | Sprint 2 |
| `bot/src/catalogo/validar.ts`: reglas de R5 y lista de palabras genéricas | Worker | Sprint 2 |
| `bot/src/catalogo/aprobar.ts`: `callback_query` de Telegram, botones y comandos `agregar:` / `quitar:` | Worker (mismo webhook; `allowed_updates` incluye `callback_query`) | Sprint 2 |
| `.github/workflows/respaldo-sinonimos.yml`: copia semanal de KV al repositorio | GitHub Actions | Sprint 2 |

### 1.1 Detección (004-a)

**Pasos de `reporte-diario.yml`**, después de «Generar y enviar» y de las marcas. Los tres llevan `continue-on-error` y su propio tiempo máximo. Permisos sin cambios (`contents: read`, `actions: read`); no hay commits.

| Paso | Qué hace |
| --- | --- |
| Recuperar la lista de productos conocidos | `actions/cache/restore` de `reporte/estado/catalogo.bin`. Una clave de caché no se puede sobrescribir: la clave es `catalogo-v1-<run_id>-<intento>` y se recupera la más reciente con el prefijo `catalogo-v1-` |
| Revisar el catálogo | `python -m reporte.catalogo [--forzar]`. Recibe la URL del lector, el token, `TELEGRAM_CHAT_ID_ADMIN` y `TELEGRAM_CHAT_IDS`. La lista sirve solo para comprobar que el chat de administrador está en ella (spec R2): el aviso sale solo a ese chat. Si no está, termina con código 1 sin leer la base |
| Guardar la lista de productos conocidos | `actions/cache/save`, solo si la revisión terminó bien (`guardar=true`) |

**La lista.** JSON con `version`, `revisado` (día de Guatemala) y los productos, cifrado con Fernet (`cryptography`). La clave sale de `TELEGRAM_BOT_TOKEN` con HKDF-SHA256. Si cambian los campos, se sube `VERSION_ESTADO` y el prefijo de la clave de caché.

**Una vez al día.** Si `revisado` es hoy, el script termina sin leer la base. El grupo de concurrencia del flujo hace que las 7:27 esperen a las 6:47. La caché dura mientras se use: GitHub borra lo que pasa 7 días sin leerse.

**La consulta** es `SELECT ... FROM reportes.productos()` en `reporte/datos.py`, con las mismas tres comprobaciones del reporte (rol, solo lectura y versión).

**CA-1 y CA-2 en `prueba-reportes`** se prueban en un equipo, con la URL de esa rama y un archivo de estado aparte, para no tocar la lista del flujo:

```bash
python -m reporte.catalogo --estado /tmp/prueba-catalogo.bin              # arma la lista
# …se agrega, renombra, desactiva o cambia el factor en la rama…
python -m reporte.catalogo --estado /tmp/prueba-catalogo.bin --forzar     # avisa los cambios
```

Con las variables `REPORTES_DATABASE_URL`, `REPORTES_ROL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID_ADMIN` y `TELEGRAM_CHAT_IDS` en la terminal.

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
| La lista de conocidos se pierde o se daña (la caché no es almacenamiento permanente) | Se regenera desde Neon y se avisa que se reinició. Los cambios hechos entre la última revisión y ese día no se avisan |
| Alguien lee la caché desde un PR | El archivo va cifrado; sin el secreto no se puede leer ni falsificar |
