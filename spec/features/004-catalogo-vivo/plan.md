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
| `bot/src/catalogo/aprobar.ts`: botones, `agregar:` / `quitar:`, recordatorio y archivo | Worker (mismo webhook y el cron del reporte) | 004-b, hecho |
| `bot/src/catalogo/aprobados.ts`: cómo usa el bot los apodos aprobados, y la copia semanal | Worker | 004-b, hecho |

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

**Recorrido.** `reporte/catalogo.py` deja los ids nuevos en la cola de la lista cifrada → `reporte/apodos.py` los manda a `POST /interno/proponer` → el Worker lee el catálogo con `existencias.sql` y, por cada producto, pide la propuesta, aplica las reglas de R5 y corre las preguntas de prueba → guarda la propuesta como pendiente y le escribe a Julio.

- **El registro de Actions es público.** Los ids van dentro de la lista cifrada de productos conocidos y no en `env`, que GitHub imprime. La URL del bot es un secreto. La respuesta del bot lleva solo ids: `faltan`, los que no alcanzó a empezar, que `apodos.py` vuelve a mandar enseguida, y `pendientes`, los que tuvieron una falla pasajera.
- **La cola no se pierde entre ejecuciones** (auditoría A5-12). Los productos que esperan apodos van en la lista cifrada, con cuántas revisiones llevan sin salir. `apodos.py` saca los que el bot atendió; los `pendientes`, los que no se alcanzaron a mandar y los de una petición fallida se quedan, y el flujo guarda la lista **después** de este paso. Al quinto intento sin salir, el producto se saca de la cola y Julio recibe un texto fijo.
- **Falla pasajera o resultado definitivo.** Es pasajera si el modelo no contestó (sin respuesta, sin tiempo, un error de su servidor o demasiadas peticiones) o si se acabó el presupuesto de hoy para propuestas: el producto queda pendiente. Es definitivo si ningún apodo pasó las reglas, si el modelo contestó algo que no sirve o si rechazó la petición. Un error del servidor del modelo cuenta como gastado, por lo reservado para esa petición.
- **Todos los días** (decisión de Julio, 3/12/2026), cuando la revisión del catálogo terminó bien. Sin productos nuevos ni palabras con 2 búsquedas, el bot no escribe, no gasta ni abre la base.
- **Un reintento a los 30 s**, con los ids que no quedaron entregados. Si vuelve a fallar, Julio recibe un texto fijo. Lo que ya está en una propuesta guardada, producto o palabra, no se propone otra vez.
- **Modelo.** `gpt-6.1-terra`, Responses API con `text.format` de tipo `json_schema` y `strict: true`, `store: false`. El esquema no lleva cantidades: las pone el servidor.
- **Presupuesto.** Cada producto reserva US$0.05 en `EstadoGlobal` y después queda lo que costó. Las propuestas no reservan si ya se gastó la mitad del presupuesto del día: la otra mitad es de los dueños.
- **Preguntas de prueba.** Corren con las instrucciones, las herramientas y el modelo del bot, como si el apodo ya estuviera aprobado. Pasa si la consulta pide ese producto y ningún otro. No se consultan datos de ventas.
- **El banco existente** no se corre por cada apodo (decisión de Julio, 3/12/2026): un apodo solo cambia las preguntas que lo dicen, así que se marca con advertencia si aparece en alguna de `banco/preguntas.json`.
- **En desarrollo** (`gpt-6.2-sol`) las preguntas de prueba no caben en la reserva y los apodos salen como "no se pudo probar".

### 1.3 Aprobación (004-b, segunda mitad)

**La propuesta abierta** vive en el objeto `EstadoChat` del chat de Julio, no en KV: gastar el código y marcar apodos tienen que ser operaciones atómicas. Si no se puede guardar lo elegido, el código vuelve a valer.

- **El vencimiento va en la misma operación** (auditoría A5-04): abrir, marcar, agregar o gastar una propuesta comprueba, con la hora del toque, que no haya cumplido sus 7 días. No depende de que el cron la haya archivado.
- **Lo que se recuerda** (auditoría A5-05): una propuesta cerrada se recuerda 90 días desde que se cerró, y se borra al leer, sin esperar a que se guarde otra.
- **Cupo y repetidos** (auditoría A5-06): como mucho 5 palabras no encontradas por día de Guatemala, cuente quien cuente las llamadas al endpoint, y nunca dos veces la misma palabra o el mismo producto. Lo decide el objeto al guardar la propuesta, en una sola operación.

**Al aprobar** se corre otra vez `motivoDeRechazo`, porque el catálogo pudo cambiar. Si guardar deja apodos con advertencia, van en una propuesta nueva con otro código.

- **Un apodo, un producto** (auditoría A5-10). La exclusividad se comprueba en `EstadoGlobal.cambiarAprobados`, en el mismo turno que escribe y comparando como el diccionario (sin tildes ni plurales). De dos aprobaciones simultáneas del mismo apodo queda la que llegó primero; la otra recibe el conflicto y Julio lee que ese apodo ya es de otro. Lo recién escrito queda también en el objeto, por si se reinicia antes de que KV lo muestre.
- **Apodos compuestos** (auditoría A5-14). No se acepta un apodo que junte dos o más nombres de otros productos, de categorías, del diccionario (también sus grupos) o apodos ya aprobados, con o sin palabras de enlace: «gallo michelada», «ron y cola».

**Al preguntar,** los apodos aprobados se leen una vez por mensaje. `buscarConApodos` solo interviene si el texto dice uno y ningún producto se llama así. Un apodo se reconoce con sus palabras seguidas y dentro del mismo trozo de una lista: «Gallo, Michelada» y «Gallo y Michelada» nombran dos cosas (auditoría A5-14). La pregunta de prueba de una propuesta usa esa misma función.

**Cada mañana,** el cron del reporte recuerda las propuestas de 3 días. Las de 7 se archivan solas, al leerlas o al tocarlas. Se cuentan días de Guatemala, porque la propuesta llega unos minutos después del cron.

## 2. Datos en KV (namespace `ESTADO`)

| Clave | Contenido | TTL |
| --- | --- | --- |
| `sinonimos:aprobados` | `{ apodo: producto_id }` | sin vencimiento |
| `sinonimos:respaldo:<fecha y hora>:<identificador>` | la versión anterior a un cambio; el identificador es único, y dos cambios en el mismo milisegundo son dos versiones (auditoría A5-11) | 90 días |
| `no_encontrado:<término>` | contador y última fecha. Hasta 3 palabras y 30 letras: una frase no se guarda (CA-9) | 30 días desde la última vez |

`sinonimos:aprobados` se lee y se escribe solo desde `EstadoGlobal`. KV puede tardar un minuto en mostrar un cambio, y dos aprobaciones seguidas se pisarían: el objeto las atiende en fila y recuerda lo último que escribió.

El diccionario efectivo = diccionario base del repositorio + `sinonimos:aprobados`. Si hay choque, gana el del repositorio y se avisa con la copia semanal.

## 3. Seguridad

- Los botones llevan solo el código de la propuesta. El Worker verifica que el chat sea `TELEGRAM_CHAT_ID_ADMIN` y que esté en `TELEGRAM_CHAT_IDS`. En un chat privado, el chat y quien toca son el mismo id.
- `/interno/proponer` exige el encabezado `X-Interno-Secreto` (secreto nuevo `INTERNO_SECRETO` en el Worker y en GitHub).
- El modelo de propuestas usa su propia variable (`MODELO_PROPUESTA`) y un tope propio dentro del gasto diario.

## 4. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Un apodo lleva a la cifra de otro producto | Validación fija, preguntas de prueba, aprobación humana y `quitar:` |
| Avisos de más (el bar edita mucho el catálogo) | Un solo mensaje diario con todos los cambios |
| La lista de conocidos se pierde o se daña (la caché no es almacenamiento permanente) | Se regenera desde Neon y se avisa que se reinició. Los cambios hechos entre la última revisión y ese día no se avisan |
| Alguien lee la caché desde un PR | El archivo va cifrado; sin el secreto no se puede leer ni falsificar |

## 5. Respaldo (R8)

Decisión de Julio, 4/12/2026. El repositorio es público y los apodos son nombres de productos del bar: no hay commit ni flujo de GitHub.

1. Antes de cada cambio, la versión anterior queda en KV (`sinonimos:respaldo:<fecha y hora>:<identificador>`, 90 días). Sirve para deshacer un error de Julio o del código.
2. Los lunes, el Worker le manda a Julio el JSON completo como archivo. Es la copia fuera de Cloudflare.

Cómo restaurar una versión: `bot/README.md`, «Apodos».
