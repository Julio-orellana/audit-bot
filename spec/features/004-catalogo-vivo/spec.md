# 004 · Catálogo vivo

| Campo | Valor |
| --- | --- |
| Estado | Borrador aprobado en su diseño (25/11/2026) |
| Sprint | MVP: solo la detección y el aviso (004-a). Sprint 2: propuesta, aprobación y aprendizaje (004-b). |
| Depende de | 001 (`reportes.productos`), 002 (el flujo diario) y 003 (Worker, KV y diccionario de sinónimos) |

## 1. Objetivo

Que el bot siga entendiendo cuando el bar agregue, cambie o quite productos, **sin** que aprenda solo. El sistema detecta los cambios, propone apodos coloquiales y preguntas de prueba, y Julio los aprueba con un toque en Telegram.

## 2. Comportamiento base (ya cubierto por 003)

Un producto nuevo se encuentra por su nombre desde el primer día, porque `buscar_productos` lee el catálogo vivo de Neon. Esta feature solo agrega **apodos** y **avisos**.

## 3. Requisitos

- **R1. Detección (004-a).** Cada día, en el mismo flujo del reporte, se compara `reportes.productos` contra la **lista de productos conocidos** de la última revisión que terminó bien. Se reportan:
  - productos nuevos, renombrados, desactivados o reactivados;
  - cambios de categoría, de producto base o de factor;
  - productos que ya no aparecen en el catálogo.

  **La lista de conocidos** (decisión del 29/11/2026: el repositorio es público):
  - No se guarda en el repositorio y Actions no hace commits. Se guarda en la caché de GitHub Actions (`actions/cache`).
  - La caché no es privada: los flujos de un PR, también desde un fork, [pueden leer la caché de `main`](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching). Por eso el archivo va **cifrado y autenticado**, con una clave que se deriva de `TELEGRAM_BOT_TOKEN`. Un PR desde un fork no recibe secretos. No hace falta un secreto nuevo.
  - Si la caché no está, está dañada o no se puede descifrar (por ejemplo, porque cambió el token), la lista **se regenera desde `reportes.productos` sin avisar cambios ese día**, y Julio recibe un aviso corto de que se reinició. Si hay señales de R3, van en ese mismo aviso.

  **Cuándo corre y si falla:**
  - Después del reporte, en un paso aparte. Corre aunque el reporte ya se hubiera enviado o haya fallado.
  - Una vez al día (día de Guatemala): en el horario de las 6:47; en el de las 7:27, solo si el de las 6:47 no lo logró. A mano, con `forzar`, se vuelve a revisar.
  - Una falla de la detección no pone en rojo el flujo ni cambia el envío del reporte: Julio recibe un aviso de texto.
  - La lista nueva se guarda solo **después** de que el aviso salió. Un aviso puede repetirse, pero un cambio no se pierde.
  - El repositorio es público (002 R7): el registro solo dice «catálogo: N cambios, M señales» (o que no se repitió, o la causa de una falla, sin datos). Ni el registro, ni los artefactos, ni la caché muestran nombres de productos.
- **R2. Aviso (004-a).** Si hay cambios o señales de calidad, Julio recibe en su chat de administrador (`TELEGRAM_CHAT_ID_ADMIN`) un resumen en texto; si no cabe en un mensaje de Telegram, en varios. Si no hay ni unos ni otras, no se envía nada. Los dueños nunca reciben estos avisos.
  - El aviso lleva nombres de productos, que son datos del negocio: sale solo si ese chat está también en `TELEGRAM_CHAT_IDS`, la única lista de chats que reciben datos (decisión de Julio, 3/12/2026). Si no está, la revisión no se hace y ese chat recibe un texto fijo que lo explica.
- **R3. Señales de calidad (004-a).** El aviso marca problemas evidentes:
  - nombres que solo difieren en mayúsculas o espacios;
  - producto de licor en la categoría Cervezas (por una lista de palabras y marcas, en `reporte/catalogo.py`);
  - derivado de un derivado;
  - factor 0;
  - nombre con doble espacio.

  Se miran solo los productos **activos** (en Audit App, desactivar es la forma de quitar un duplicado). Una señal se repite cada día mientras no se corrija.
- **R4. Propuesta (004-b).** Por cada producto nuevo, un modelo de mayor calidad (`MODELO_PROPUESTA`, por defecto `gpt-6.1-terra` de OpenAI) recibe el nombre, la categoría, la base, el factor y el diccionario actual. Devuelve hasta 5 apodos y de 3 a 5 preguntas de prueba. Usa el modo de salida estructurada y `store: false`. Tope: US$0.05 por producto.
- **R5. Validación (004-b).** Reglas fijas, sin modelo, rechazan apodos que:
  - ya pertenezcan a otro producto o categoría;
  - estén en la lista de palabras genéricas (`litro`, `grande`, `pequeño`, `oferta`, `agua`, `light`, `unidad`, `botella`, `caja`…);
  - tengan menos de 3 letras;
  - choquen, ya normalizados, con el nombre de otro producto.

  Las reglas miran también el apodo sin sus palabras genéricas: "marinero grande" choca igual que "marinero".

  Las preguntas de prueba se corren con el bot; si alguna falla o una del banco existente deja de pasar, el apodo se marca con advertencia.
- **R6. Aprobación (004-b).** Mensaje a Julio con botones **Aprobar**, **Elegir** y **Rechazar**:
  - **Aprobar** guarda los apodos sin advertencia. Los que tienen advertencia vuelven en otro mensaje para elegirlos.
  - **Elegir** permite marcar apodos uno por uno, escribir `agregar: <apodo>` (pasa por las reglas de R5) y **Guardar**.
  - **Rechazar** archiva la propuesta. Lo archivado no se propone otra vez en 90 días, contados desde que se cerró.
  - Solo se aceptan pulsaciones del chat de administrador, que además tiene que estar en `TELEGRAM_CHAT_IDS`, con un código de propuesta que sirve una sola vez.
  - Sin respuesta, hay un recordatorio a los 3 días y se archiva a los 7: desde entonces sus botones y `agregar:` ya no sirven, haya corrido o no la revisión de la mañana. **Nunca se aprueba sola.**
  - Un apodo es de un solo producto. Si dos aprobaciones llegan a la vez con el mismo apodo, vale la primera y la segunda se entera.
- **R7. Aplicación inmediata (004-b).** Lo aprobado se guarda en KV (`sinonimos:aprobados`) y el bot lo usa desde la siguiente pregunta, sin redesplegar. `quitar: <apodo>` lo borra al momento.
- **R8. Respaldo (004-b, decisión de Julio del 4/12/2026).** No se publica nada en el repositorio. Antes de cada cambio, la versión anterior de `sinonimos:aprobados` queda en KV con la fecha, 90 días. Los lunes, el Worker le manda a Julio el JSON completo como archivo por Telegram, solo si su chat está en `TELEGRAM_CHAT_IDS`.
- **R9. Palabras no encontradas (004-b).** Cuando `buscar_productos` no encuentra nada, se guarda **solo el término normalizado** (por ejemplo `pilsener`) con un contador, en KV y sin el resto del mensaje. Los términos que se repitan 2 veces o más le llegan a Julio uno por mensaje, con los 5 productos más parecidos como botones: al tocar uno, el término queda como su apodo. El flujo diario llama al bot todos los días, haya o no productos nuevos (decisión de Julio, 3/12/2026).

## 4. Criterios de aceptación

| # | Criterio | Cómo se mide |
| --- | --- | --- |
| CA-1 | Un producto agregado en la rama de prueba aparece en el aviso del día siguiente con su categoría y su base | Prueba en `prueba-reportes` |
| CA-2 | Renombrar, desactivar y cambiar el factor también se avisan | Ídem |
| CA-3 | Los dueños no reciben ningún aviso de catálogo | Prueba con chats simulados |
| CA-4 | Un apodo genérico o repetido nunca llega como recomendado | `pytest` / `vitest` con los casos «litro», «marinero grande» y «light» |
| CA-5 | Una pulsación de un chat que no es el de administrador no cambia nada | `vitest` |
| CA-6 | Tras aprobar, la siguiente pregunta con el apodo se resuelve bien, sin redesplegar | Prueba local de punta a punta (`bot/pruebas/aprobar.test.ts`) |
| CA-7 | `quitar:` deshace un apodo al momento | Ídem |
| CA-8 | Ninguna propuesta se aprueba sin una acción de Julio | Prueba con reloj simulado: a los 7 días queda archivada |
| CA-9 | En KV solo hay términos sueltos, nunca texto de conversación | Revisión de claves y valores en la prueba |
| CA-10 | Costo de proponer apodos: menos de US$0.05 por producto | Registro de tokens |
