# 004 · Plan

## 1. Piezas

| Pieza | Dónde | Sprint |
| --- | --- | --- |
| `reporte/catalogo.py`: compara `reportes.productos()` con la lista de conocidos (archivo cifrado en la caché de Actions) y arma el aviso | GitHub Actions, en el mismo flujo diario, en pasos aparte | MVP (004-a) |
| `bot/src/catalogo/proponer.ts`: llamada al modelo con salida estructurada | Worker; lo llama `interno.ts` | 004-b, hecho |
| `bot/src/catalogo/interno.ts`: `POST /interno/proponer`, guarda la propuesta y le escribe a Julio | Worker | 004-b, hecho |
| `bot/src/catalogo/no_encontrados.ts`: contador de palabras que `buscar_productos` no encontró (R9) | Worker | 004-b, hecho |
| `reporte/apodos.py`: llama al endpoint desde el flujo diario, con los ids nuevos | GitHub Actions | 004-b, hecho |
| `bot/src/catalogo/validar.ts`: reglas de R5 y lista de palabras genéricas | Worker | 004-b, hecho |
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

### 1.2 Propuesta (004-b, primera mitad)

**Recorrido.** `reporte/catalogo.py` deja los ids nuevos en un archivo del runner → `reporte/apodos.py` los manda a `POST /interno/proponer` → el Worker lee el catálogo con `existencias.sql` y, por cada producto, pide la propuesta, aplica las reglas de R5 y corre las preguntas de prueba → guarda la propuesta como pendiente y le escribe a Julio.

- **El registro de Actions es público.** Los ids van en un archivo y no en `env`, que GitHub imprime. La URL del bot es un secreto. La respuesta del bot lleva solo `faltan`: los ids que no alcanzó a empezar, que `apodos.py` vuelve a mandar.
- **Todos los días** (decisión de Julio, 3/12/2026), cuando la revisión del catálogo terminó bien. Sin productos nuevos ni palabras con 2 búsquedas, el bot no escribe, no gasta ni abre la base.
- **Un reintento a los 30 s**, con los ids que no quedaron entregados. Si vuelve a fallar, Julio recibe un texto fijo. Lo que ya está en una propuesta guardada, producto o palabra, no se propone otra vez.
- **Modelo.** `gpt-6.1-terra`, Responses API con `text.format` de tipo `json_schema` y `strict: true`, `store: false`. El esquema no lleva cantidades: las pone el servidor.
- **Presupuesto.** Cada producto reserva US$0.05 en `EstadoGlobal` y después queda lo que costó. Las propuestas no reservan si ya se gastó la mitad del presupuesto del día: la otra mitad es de los dueños.
- **Preguntas de prueba.** Corren con las instrucciones, las herramientas y el modelo del bot, como si el apodo ya estuviera aprobado. Pasa si la consulta pide ese producto y ningún otro. No se consultan datos de ventas.
- **El banco existente** no se corre por cada apodo (decisión de Julio, 3/12/2026): un apodo solo cambia las preguntas que lo dicen, así que se marca con advertencia si aparece en alguna de `banco/preguntas.json`.
- **En desarrollo** (`gpt-6.2-sol`) las preguntas de prueba no caben en la reserva y los apodos salen como "no se pudo probar".

**Para L2 (T7).** La propuesta es `PropuestaGuardada` (`interno.ts`). El código tiene 32 caracteres y cabe en `callback_data`. KV no puede gastar un código de forma atómica: hay que hacerlo en un Durable Object. Al aprobar, se corre otra vez `motivoDeRechazo`, porque el catálogo pudo cambiar. Una propuesta con `producto: null` son palabras no encontradas: Julio dice de qué producto son.

## 2. Datos en KV (namespace `ESTADO`)

| Clave | Contenido | TTL |
| --- | --- | --- |
| `sinonimos:aprobados` | `{ apodo: producto_id \| categoria }` | sin vencimiento |
| `propuesta:<código>` | producto, apodos, advertencias, estado (`pendiente`) | 7 días |
| `no_encontrado:<término>` | contador y última fecha. Hasta 3 palabras y 30 letras: una frase no se guarda (CA-9) | 30 días desde la última vez |

El diccionario efectivo = diccionario base del repositorio + `sinonimos:aprobados`. Si hay choque, gana el del repositorio y se avisa.

## 3. Seguridad

- Los botones llevan solo el código de la propuesta. El Worker verifica que `callback_query.from.id` sea `TELEGRAM_CHAT_ID_ADMIN`.
- `/interno/proponer` exige el encabezado `X-Interno-Secreto` (secreto nuevo `INTERNO_SECRETO` en el Worker y en GitHub).
- El modelo de propuestas usa su propia variable (`MODELO_PROPUESTA`) y un tope propio dentro del gasto diario.

## 4. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Un apodo lleva a la cifra de otro producto | Validación fija, preguntas de prueba, aprobación humana y `quitar:` |
| Avisos de más (el bar edita mucho el catálogo) | Un solo mensaje diario con todos los cambios |
| La lista de conocidos se pierde o se daña (la caché no es almacenamiento permanente) | Se regenera desde Neon y se avisa que se reinició. Los cambios hechos entre la última revisión y ese día no se avisan |
| Alguien lee la caché desde un PR | El archivo va cifrado; sin el secreto no se puede leer ni falsificar |

## 5. Pendiente de L2: el respaldo de R8 publicaría nombres

R8 y T9 piden copiar los apodos aprobados a `bot/catalogo/sinonimos-aprobados.json` con un commit semanal. El repositorio es **público** y los apodos son nombres de productos del bar: esa copia rompería la regla de no publicar datos del negocio. Además, el flujo diario no tiene permisos de escritura.

Propuesta, sin publicar nada:

1. Cada vez que cambia `sinonimos:aprobados`, el Worker guarda antes la versión anterior en KV con la fecha (`sinonimos:respaldo:<fecha>`, 90 días). Así se recupera un error de Julio o del código.
2. Una vez por semana, el Worker le manda a Julio el JSON completo como archivo por Telegram, solo si su chat está en `TELEGRAM_CHAT_IDS`. Así hay una copia fuera de Cloudflare.

Con eso sobran `respaldo-sinonimos.yml` y el commit. Mientras L2 no decida, T9 no se hace.
