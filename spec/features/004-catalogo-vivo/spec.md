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

- **R1. Detección (004-a).** Cada día, en el mismo flujo del reporte, se compara `reportes.productos` contra `bot/catalogo/conocidos.json`. Se reportan:
  - productos nuevos, renombrados, desactivados o reactivados;
  - cambios de categoría, de producto base o de factor.
- **R2. Aviso (004-a).** Si hay cambios, Julio recibe en su chat de administrador un resumen en texto. Los dueños nunca reciben estos avisos.
- **R3. Señales de calidad (004-a).** El aviso marca problemas evidentes:
  - nombres que solo difieren en mayúsculas o espacios;
  - producto de licor en la categoría Cervezas;
  - derivado de un derivado;
  - factor 0;
  - nombre con doble espacio.
- **R4. Propuesta (004-b).** Por cada producto nuevo, un modelo de mayor calidad (Terra o Sonnet, configurable) recibe el nombre, la categoría, la base, el factor y el diccionario actual. Devuelve hasta 5 apodos y de 3 a 5 preguntas de prueba. Usa el modo de salida estructurada y `store: false`. Tope: US$0.05 por producto.
- **R5. Validación (004-b).** Reglas fijas, sin modelo, rechazan apodos que:
  - ya pertenezcan a otro producto o categoría;
  - estén en la lista de palabras genéricas (`litro`, `grande`, `pequeño`, `oferta`, `agua`, `light`, `unidad`, `botella`, `caja`…);
  - tengan menos de 3 letras;
  - choquen, ya normalizados, con el nombre de otro producto.
  Las preguntas de prueba se corren con el bot; si alguna falla o una del banco existente deja de pasar, el apodo se marca con advertencia.
- **R6. Aprobación (004-b).** Mensaje a Julio con botones **Aprobar**, **Elegir** y **Rechazar**:
  - **Elegir** permite marcar apodos uno por uno y escribir `agregar: <apodo>`.
  - Solo se aceptan pulsaciones del chat de administrador, con un código de propuesta que sirve una sola vez.
  - Sin respuesta, hay un recordatorio a los 3 días y se archiva a los 7. **Nunca se aprueba sola.**
- **R7. Aplicación inmediata (004-b).** Lo aprobado se guarda en KV (`sinonimos:aprobados`) y el bot lo usa desde la siguiente pregunta, sin redesplegar. `quitar: <apodo>` lo borra al momento.
- **R8. Respaldo (004-b).** Una vez por semana, un flujo de GitHub copia los apodos aprobados de KV a `bot/catalogo/sinonimos-aprobados.json`, con un commit propio.
- **R9. Palabras no encontradas (004-b).** Cuando `buscar_productos` no encuentra nada, se guarda **solo el término normalizado** (por ejemplo `pilsener`) con un contador, en KV y sin el resto del mensaje. Los términos que se repitan 2 veces o más entran al mismo flujo de propuesta y aprobación.

## 4. Criterios de aceptación

| # | Criterio | Cómo se mide |
| --- | --- | --- |
| CA-1 | Un producto agregado en la rama de prueba aparece en el aviso del día siguiente con su categoría y su base | Prueba en `prueba-reportes` |
| CA-2 | Renombrar, desactivar y cambiar el factor también se avisan | Ídem |
| CA-3 | Los dueños no reciben ningún aviso de catálogo | Prueba con chats simulados |
| CA-4 | Un apodo genérico o repetido nunca llega como recomendado | `pytest` / `vitest` con los casos «litro», «marinero grande» y «light» |
| CA-5 | Una pulsación de un chat que no es el de administrador no cambia nada | `vitest` |
| CA-6 | Tras aprobar, la siguiente pregunta con el apodo se resuelve bien, sin redesplegar | Prueba de punta a punta en el Worker de prueba |
| CA-7 | `quitar:` deshace un apodo al momento | Ídem |
| CA-8 | Ninguna propuesta se aprueba sin una acción de Julio | Prueba con reloj simulado: a los 7 días queda archivada |
| CA-9 | En KV solo hay términos sueltos, nunca texto de conversación | Revisión de claves y valores en la prueba |
| CA-10 | Costo de proponer apodos: menos de US$0.05 por producto | Registro de tokens |
