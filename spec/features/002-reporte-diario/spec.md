# 002 · Reporte diario en PDF

| Campo | Valor |
| --- | --- |
| Estado | Borrador para aprobar |
| Fase | 2 (y la prueba de la fase 3) |
| Depende de | 001-vistas-reportes |
| Diseño aprobado | Rediseño del 29/11/2026: A4 de 4 páginas, a partir de la plantilla «A4 Informe de Ventas Moderno Azul y Verde» de Canva (`referencias/plantilla-canva.png`, solo como referencia de estilo y fuera del repositorio). Muestras en `reporte/muestras/`. Reemplaza al diseño de una página. |

## 1. Objetivo

Cada mañana, cada dueño recibe en su chat privado de Telegram un PDF de **4 páginas A4**, en lenguaje sencillo, con la ganancia y la pérdida del día anterior y lo que hay que revisar. Los lunes llega además el resumen de la semana y el día 1, el del mes.

## 2. Usuarios y entrega

- **Fase 2:** solo Julio (`TELEGRAM_CHAT_IDS` = su chat).
- **Fase 3 en adelante:** los dos dueños y Julio. El mismo PDF para todos.
- Se envía como documento (`sendDocument`) con nombre `reporte-AAAA-MM-DD.pdf`, `semana-AAAA-MM-DD.pdf` o `mes-AAAA-MM.pdf`, y un texto corto, por ejemplo: «Miércoles 18: ganancia Q2,860 · pérdida Q260 · 3 cosas para revisar».

## 3. Contenido del PDF (diseño del 29/11/2026)

**Formato.** A4 vertical (595 × 842 pt), márgenes de 40 pt y **siempre 4 páginas**, en este orden: Resumen, Ventas, Inventario y pérdidas, Para revisar. Ninguna tabla se parte entre páginas y ninguna página queda en blanco: si no hay nada que mostrar, lleva su frase de «no hubo».

**Estilo** (tomado de la plantilla de Canva, sin copiar sus recursos gráficos):

- Colores: azul marino `#16177B` (títulos, cifras y encabezados de tabla); verde menta `#00F4B2` (barras de las tarjetas, encabezados de gráfico y día resaltado); azul marino suave `#8B8CC0` (las barras de los días que no se resaltan); azul `#2D8BBA` (barras de las categorías); verde oscuro `#0E8A5F` (solo la flecha ▲, porque el menta no se lee como texto); gris `#EDEDED` y `#F4F4F4` (fondos de tarjetas y recuadros); rojo `#D92D20` (solo pérdidas, faltantes, avisos, cosas para revisar, registros tardíos y la flecha ▼; si no hay, nada va en rojo).
- **Cambio del 2/12/2026** (decisión de Julio, [005 «Estilo de los PDF»](../005-pdf-a-pedido/spec.md)): ningún texto del PDF lleva comillas angulares; los títulos, los rótulos de las cifras (VENDIÓ, GANANCIA, PÉRDIDAS, QUEDAN) y los avisos van en mayúsculas, y los párrafos nunca. Donde esta sección cita un título o un rótulo entre comillas, en el PDF va sin ellas y en mayúsculas.
- Tipografía Montserrat (licencia OFL, en `reporte/fuentes/` con su licencia): Light en mayúsculas para los títulos grandes; Regular y SemiBold para lo demás. Se incrusta solo el subconjunto de letras usadas. Ningún texto mide menos de 9 pt.
- **En cada página:** encabezado con la marca «AY LUPITA» en texto, líneas onduladas en la esquina de arriba a la derecha, por encima de la línea fina del título y sin cruzar el título grande (dibujadas por código; son el único adorno que llega al borde de la hoja) y «Página N de 4»; de la página 2 en adelante, también el nombre del reporte y su período. Pie con «Datos registrados en el sistema hasta las 2:15 a. m. del jueves 19 de noviembre», tomado de `reportes.corte_datos`.

**Página 1 · Resumen**

1. Título en mayúsculas finas con una línea fina debajo: «REPORTE DEL DÍA» (diario), «REPORTE DE LA SEMANA» o «REPORTE DEL MES». Debajo, el período: «Miércoles 18 de noviembre de 2026», «Del lunes 16 al domingo 22 de noviembre de 2026» o «Noviembre de 2026».
2. **Día sin ventas:** «No hay ventas registradas para el martes 17. Si el bar abrió, puede que las ventas no hayan llegado al sistema», en una franja roja suave con el título SIN VENTAS REGISTRADAS (en los resúmenes, «para la semana del…» o «para noviembre»). El PDF se envía igual.
3. **Tres tarjetas** como las de la plantilla (barra menta con el título, cifra grande sobre gris):
   - VENDIÓ (desde el 2/12/2026; antes «Vendió en total»). Debajo: los productos vendidos y la comparación con el período anterior («17 productos · Q900 más que el miércoles pasado (+12%)»; «…que la semana anterior»; «…que en octubre»). Si el período anterior vendió Q0: «El miércoles pasado no hubo ventas registradas» (revisión del 29/11/2026). Antes del monto va una flecha ▲ verde si vendió más o ▼ roja si vendió menos (revisión de Julio del 29/11/2026). Sin flecha si vendió igual o si el período anterior no tuvo ventas. La flecha sale del signo de `vendio_dif` de la consulta; Python no resta nada.
   - GANANCIA (antes «Ganancia del día»). Debajo: «ya restado lo perdido». Si es negativa es un aviso: la cifra y el rótulo van en rojo, con el signo menos.
   - PÉRDIDAS (antes «Pérdida del día»): la cifra y el rótulo, en rojo si no es cero. Debajo: «producto quebrado o faltante».
4. **Franja «Así se calculó la ganancia»:** lo que vendió − lo que le costó − lo que se perdió = ganancia, en una sola línea. Abajo, siempre: «No incluye sueldos, alquiler, luz ni otros gastos del negocio».
5. **Gráfico de lo que vendió cada día** con `resumen_por_dia` y encabezado menta. Solo «vendió»: la ganancia ya está en la tarjeta y en la cuenta. Rediseño del 29/11/2026: la línea con dos series no se entendía de un vistazo.
   - **Diario y semanal:** una barra horizontal por día. El día a la izquierda («Mié 18») y lo que vendió escrito al final de la barra. Sin ejes, sin cuadrícula y sin leyenda. El día del reporte (diario) o el mejor día (semanal) en menta; los demás en azul marino suave. Un día en Q0 lleva una barra mínima y «Q0». El diario muestra los últimos 7 días; el semanal, sus 7 días.
   - **Mensual:** una columna por día del mes, sin número sobre cada una. Solo el mejor y el peor día llevan encima su monto y su fecha («Q1,476 / Mié 18»), con una raya fina hasta su columna si no la tocan; el mejor día va en menta. Abajo, solo los días 1, 8, 15, 22 y 29.
   - El largo de cada barra es proporcional a la del día que más vendió: es geometría, no una cifra (R1).
6. **Recuadro gris «Lo más importante»:** las 3 primeras frases de «Para revisar» y «Vea los N en la página 4» si hay más de 3; si no hay nada, «Nada pendiente de revisar». En el semanal y el mensual, además, el mejor y el peor día (por lo que se vendió; el peor, entre los días con ventas) y cuántos días no tuvieron ventas registradas.

**Página 2 · Ventas**

1. Tabla **«Lo que más se vendió»**: hasta 10 productos, tal como se vendieron (un cubetazo es un cubetazo), con encabezado azul marino: Producto · Cantidad · Vendió.
2. **«Ventas por categoría»**, con encabezado menta: barras horizontales de mayor a menor, con el nombre de la categoría encima y el monto en quetzales que da la consulta al final de la barra. Sin porcentajes (R1). Caben 8 barras; si hay más categorías: «Y N más: véalos en Audit App». Reemplaza a la dona (29/11/2026).
3. Tabla **«Lo que menos se vendió»**: 5 productos activos, incluidos los que no vendieron nada. En un período sin ventas no se muestra (todos estarían en cero) y en su lugar va la frase de «no hubo».

**Página 3 · Inventario y pérdidas**

1. Tabla **«Se está acabando»**: los 10 productos con menos existencias según el sistema, al preparar el reporte (`existencias.sql` con `:orden` = `menos`): Producto · Quedan · Último conteo.
2. Tabla **«Lo que se perdió (Qx)»**: cada pérdida con su motivo, cantidad y costo; los faltantes confirmados («faltó en el conteo, ya revisado»); y los faltantes de días anteriores que se confirmaron en el período (D3 = A), aclarando que ya están sumados en su día. Abajo: «Se cuenta a lo que le costó el producto, no al precio de venta». Si no caben todas las filas, «Y N más: véalos en Audit App».

**Página 4 · Para revisar (n)**

- Lista numerada con las frases y el orden de `plan.md` §4, hasta 25 elementos (menos si las frases son tan largas que no caben en la página). Si hay más: «Y N más: véalos en Audit App».
- **Registros atrasados** (decisión del 25/11/2026): ventas y mermas con fecha de un día **anterior** al del reporte que se registraron después de que salió el reporte de su día. Se agrupan por día y por persona, con cuántos son, el monto y la hora. No cambian las cifras del día del reporte (pertenecen a su propio día): avisan que el PDF de ese día ya quedó corto y en cuánto. Motivo: el 25/11 se registraron entre las 11:02 y las 11:52 a. m. 5 ventas del 24/11 (Q363) que el reporte de las 7:00 no habría incluido.
- Sin nada pendiente: «Nada pendiente de revisar».

## 4. Resúmenes semanal y mensual

- **Semanal** (lunes): de lunes a domingo de la semana anterior, comparado con la semana previa.
- **Mensual** (día 1): el mes anterior, comparado con el mes previo.
- Mismo diseño y mismas 4 páginas que el diario, con los cambios de §3: el gráfico tiene los días del período (barras en el semanal, columnas en el mensual, §3), «Lo más importante» agrega el mejor y el peor día, y «Para revisar» incluye los pendientes que siguen abiertos.
- Cada resumen es un PDF aparte (`semana-AAAA-MM-DD.pdf`, con la fecha del lunes, o `mes-AAAA-MM.pdf`), se envía después del diario y tiene su propia marca de «ya enviado» (R4).
- Pedido a mano con `--tipo semanal` o `mensual` y una fecha, sale el último período **completo** hasta esa fecha: nunca una semana o un mes a medias.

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
| CA-2 | Exactamente **4 páginas A4**, nada fuera de los márgenes (salvo el adorno de líneas onduladas), ninguna tabla partida y ningún texto de menos de 9 pt, en el diario, el semanal y el mensual | `pytest` con datos extremos: nombres de 40 caracteres, 30 elementos para revisar, día sin ventas, ganancia negativa, sin pérdidas y sin categorías |
| CA-3 | Ninguna palabra prohibida de §5 en el texto del PDF | `pytest`: 0 coincidencias, sin distinguir mayúsculas ni tildes |
| CA-4 | Aparecen la frase de gastos no incluidos y la línea «Datos registrados en el sistema hasta las…» | `pytest` |
| CA-5 | El bloque «Así se calculó la ganancia» cuadra tal como se ve | `pytest`: se leen las 4 cifras del texto y se comprueba la resta |
| CA-6 | En 3 días reales, los totales del PDF coinciden al centavo con el Excel de Audit App de esos días, incluidos los productos inactivos | Comparación manual documentada en `resultados.md` |
| CA-7 | Lunes → diario + semanal; día 1 → diario + mensual; lunes 1 → los tres; otro día → solo el diario. Cada uno con su propia marca de «ya enviado» | `pytest` con la fecha inyectada |
| CA-8 | Cada chat autorizado recibe el documento (`ok: true`). Ante 429 o 5xx se reintenta hasta 3 veces, respetando `retry_after`. | `pytest` con Telegram simulado; prueba real con Julio |
| CA-9 | Una segunda ejecución para la misma fecha y tipo no vuelve a enviar, salvo con `forzar` | Prueba en Actions: dos ejecuciones manuales seguidas |
| CA-10 | Con la base caída, la versión equivocada o un rol que no es el lector: los dueños no reciben nada, Julio recibe el aviso y el flujo termina con error | `pytest` y una prueba en Actions con un secreto de prueba |
| CA-11 | El trabajo completo dura menos de 3 minutos y cada PDF pesa menos de 400 KB, con las fuentes incrustadas como subconjunto | Duración del flujo; `pytest`: tamaño del archivo y fuentes con prefijo de subconjunto |
| CA-12 | El registro del flujo no contiene el token, la URL de la base, los chats, cifras en quetzales, nombres de productos ni de personas; el artefacto no contiene el PDF | Búsqueda en el registro de una ejecución: 0 coincidencias; lista de archivos del artefacto |
| CA-13 | En las dos semanas de prueba, al menos 13 de 14 reportes llegan antes de las 7:30 a. m. | Hora del mensaje en Telegram |
| CA-14 | Una venta con fecha del día D−1 registrada el día D a las 11:00 a. m. aparece en «Para revisar» del reporte del día D (con persona, monto y hora) y no en el de ningún otro día; no se suma a las cifras del día D | `pytest` con fecha y horas inyectadas |
