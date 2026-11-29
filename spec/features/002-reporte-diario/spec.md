# 002 · Reporte diario en PDF

| Campo | Valor |
| --- | --- |
| Estado | Borrador para aprobar |
| Fase | 2 (y la prueba de la fase 3) |
| Depende de | 001-vistas-reportes |
| Diseño aprobado | `referencias/reporte-diario-ejemplo.pdf` (generado por `referencias/generar_muestra.py`) |

## 1. Objetivo

Cada mañana, cada dueño recibe en su chat privado de Telegram un PDF de **una página**, en lenguaje sencillo, con la ganancia y la pérdida del día anterior y lo que hay que revisar. Los lunes llega además el resumen de la semana y el día 1, el del mes.

## 2. Usuarios y entrega

- **Fase 2:** solo Julio (`TELEGRAM_CHAT_IDS` = su chat).
- **Fase 3 en adelante:** los dos dueños y Julio. El mismo PDF para todos.
- Se envía como documento (`sendDocument`) con nombre `reporte-AAAA-MM-DD.pdf`, `semana-AAAA-MM-DD.pdf` o `mes-AAAA-MM.pdf`, y un texto corto, por ejemplo: «Miércoles 18: ganancia Q2,860 · pérdida Q260 · 3 cosas para revisar».

## 3. Contenido del PDF diario (en este orden, como la muestra)

1. **Encabezado:** «Reporte del día» y la fecha larga («Miércoles 18 de noviembre de 2026»).
2. **Dos tarjetas:** «Ganancia del día» y «Pérdida del día». Si la ganancia es negativa, la tarjeta va en rojo con el signo menos.
3. **Vendió en total**, con los productos vendidos y la comparación contra el mismo día de la semana anterior («Q900 más que el miércoles pasado (+12%)»). Si ese día vendió Q0, en su lugar dice «El miércoles pasado no hubo ventas registradas» (revisión del 29/11/2026).
4. **Así se calculó la ganancia:** lo que vendió, menos lo que le costó, menos lo que se perdió, igual a la ganancia. Abajo, siempre: «No incluye sueldos, alquiler, luz ni otros gastos del negocio».
5. **Lo que más se vendió:** los 5 productos con mayor importe, tal como se vendieron (un cubetazo es un cubetazo).
6. **Lo que se perdió (Qx):** cada merma con su motivo y cada faltante confirmado («ya revisado»), al costo. Abajo: «Se cuenta a lo que le costó el producto, no al precio de venta». Si en la decisión D3 (001 `plan.md` §2) se elige la opción A, también los faltantes de días anteriores que se confirmaron ese día, aclarando que ya están sumados en su día.
7. **Para revisar (n):** hasta 5 elementos en frases completas, ordenados por importancia. Si hay más, «y N más» y dónde verlos.
   - **Registros atrasados** (decisión del 25/11/2026): ventas y mermas con fecha de un día **anterior** al del reporte que se registraron después de que salió el reporte de su día. Se agrupan por día y por persona, con cuántos son, el monto y la hora. No cambian las cifras del día del reporte (pertenecen a su propio día): avisan que el PDF de ese día ya quedó corto y en cuánto. Motivo: el 25/11 se registraron entre las 11:02 y las 11:52 a. m. 5 ventas del 24/11 (Q363) que el reporte de las 7:00 no habría incluido.
8. **Pie:** «Datos registrados en el sistema hasta las 2:15 a. m. del jueves 19 de noviembre», tomado de `reportes.corte_datos`.

**Días sin ventas:** el PDF se envía igual, con «No hay ventas registradas para el martes 17. Si el bar abrió, puede que las ventas no hayan llegado al sistema».

## 4. Resúmenes semanal y mensual

- **Semanal** (lunes): de lunes a domingo de la semana anterior. Mismos bloques que el diario, con la comparación contra la semana previa, el mejor y el peor día, y los pendientes que siguen abiertos.
- **Mensual** (día 1): el mes anterior, comparado con el mes previo. Mismos bloques.
- Cada resumen es un PDF aparte de una página y se envía después del diario.

## 5. Lenguaje

- Se usan solo los términos de CONTEXTO §4: «ganancia del día», «pérdida del día», «lo que se perdió», «faltó en el conteo», «Para revisar».
- El texto del PDF **no** contiene ninguna de estas palabras: `merma`, `discrepancia`, `alerta`, `ajuste`, `stock`, `snapshot`, `SKU`, `teórico`, `derivado`, `factor`.
- **Dinero:** `Q1,234` si todas las cifras del bloque son enteras; si alguna tiene centavos, todo el bloque usa dos decimales (`Q1,234.50`). Lo que se ve tiene que cuadrar al centavo.
- **Fechas y horas:** en español y sin depender del *locale* del sistema («jueves 19 de noviembre», «11:48 p. m.»).

## 6. Requisitos

- **R1. Una fuente.** Todas las cifras salen de `db/consultas/` sobre `reportes.*` (001). El script no calcula ninguna cifra de negocio; solo da formato.
- **R2. Fecha del reporte.** «Ayer» en `America/Guatemala` según la hora de ejecución. Se puede pedir otra fecha a mano.
- **R3. Seguridad.**
  - Se conecta solo con `REPORTES_DATABASE_URL` (rol `reportes_lector`).
  - Antes de leer, verifica que `current_user` sea el rol esperado, que la transacción sea de solo lectura y que la versión mayor de `reportes.info` sea la esperada. Si algo falla, se detiene.
- **R4. Idempotencia.** Un reporte de una fecha y un tipo se envía una sola vez, salvo que se pida `forzar`.
- **R5. Fallas.** Si no se puede generar o enviar, los dueños no reciben nada a medias. Julio recibe un mensaje de texto con el error, sin datos sensibles, y el flujo termina con error.
- **R6. Registros técnicos.** Nunca muestran el token, la URL de la base ni los chats.
- **R7. Repositorio público** (decisión del 29/11/2026). Cualquiera puede leer los registros de GitHub Actions y descargar sus artefactos. Por eso los registros tampoco muestran cifras del negocio, nombres de productos ni de personas, ni texto del PDF; solo pasos, la fecha, el tipo y si salió bien. El PDF nunca se sube como artefacto ni se guarda en el repositorio (salvo las muestras con datos inventados de `reporte/muestras/`).

## 7. Criterios de aceptación

| # | Criterio | Cómo se mide |
| --- | --- | --- |
| CA-1 | Con los casos de 001 §6, el PDF muestra vendió Q575, costo Q309, pérdida Q120 y ganancia Q146 | `pytest`: texto extraído del PDF |
| CA-2 | Siempre es **una** página y nada queda por debajo del margen inferior | `pytest` con datos extremos: nombres de 40 caracteres, 12 elementos para revisar, día sin ventas, ganancia negativa |
| CA-3 | Ninguna palabra prohibida de §5 en el texto del PDF | `pytest`: 0 coincidencias, sin distinguir mayúsculas ni tildes |
| CA-4 | Aparecen la frase de gastos no incluidos y la línea «Datos registrados en el sistema hasta las…» | `pytest` |
| CA-5 | El bloque «Así se calculó la ganancia» cuadra tal como se ve | `pytest`: se leen las 4 cifras del texto y se comprueba la resta |
| CA-6 | En 3 días reales, los totales del PDF coinciden al centavo con el Excel de Audit App de esos días, incluidos los productos inactivos | Comparación manual documentada en `resultados.md` |
| CA-7 | Lunes → diario + semanal; día 1 → diario + mensual; lunes 1 → los tres; otro día → solo el diario | `pytest` con la fecha inyectada |
| CA-8 | Cada chat autorizado recibe el documento (`ok: true`). Ante 429 o 5xx se reintenta hasta 3 veces, respetando `retry_after`. | `pytest` con Telegram simulado; prueba real con Julio |
| CA-9 | Una segunda ejecución para la misma fecha y tipo no vuelve a enviar, salvo con `forzar` | Prueba en Actions: dos ejecuciones manuales seguidas |
| CA-10 | Con la base caída, la versión equivocada o un rol que no es el lector: los dueños no reciben nada, Julio recibe el aviso y el flujo termina con error | `pytest` y una prueba en Actions con un secreto de prueba |
| CA-11 | El trabajo completo dura menos de 3 minutos y el PDF pesa menos de 200 KB | Duración del flujo y tamaño del archivo |
| CA-12 | El registro del flujo no contiene el token, la URL de la base, los chats, cifras en quetzales, nombres de productos ni de personas; el artefacto no contiene el PDF | Búsqueda en el registro de una ejecución: 0 coincidencias; lista de archivos del artefacto |
| CA-13 | En las dos semanas de prueba, al menos 13 de 14 reportes llegan antes de las 7:30 a. m. | Hora del mensaje en Telegram |
| CA-14 | Una venta con fecha del día D−1 registrada el día D a las 11:00 a. m. aparece en «Para revisar» del reporte del día D (con persona, monto y hora) y no en el de ningún otro día; no se suma a las cifras del día D | `pytest` con fecha y horas inyectadas |
