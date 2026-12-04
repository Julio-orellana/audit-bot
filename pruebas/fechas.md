# Períodos del reporte y del bot

El servidor recibe el período y lee el reloj una sola vez. En Python se llama a `resolver_periodo(periodo, ahora)` con un `datetime` con zona. En TypeScript se llama a `resolverPeriodo(periodo, ahora)` con un `Date`. Omitir el reloj usa el instante actual. Los vectores guardan ese instante en ISO 8601 con desplazamiento o `Z`.

Ambas funciones devuelven `{desde, hasta, etiqueta}` con fechas ISO inclusivas o `{error}` con uno de estos códigos.

| Código | Condición |
| --- | --- |
| `periodo_invalido` | Tipo, modo o cantidad inválidos, campos incompatibles o día de la semana desconocido |
| `fecha_invalida` | Componentes que no forman una fecha gregoriana de los años 1 a 9999 |
| `rango_invertido` | El inicio es posterior al fin |
| `fecha_futura` | El período solicitado incluye una fecha posterior a hoy en Guatemala |
| `periodo_demasiado_largo` | La consulta incluye más de 366 fechas calendario |

## Forma de los parámetros

| Período | Ejemplo enviado al servidor |
| --- | --- |
| Sin expresión temporal | `null` |
| Hoy, ayer, esta semana, semana pasada, fin de semana, este mes o mes pasado | `{"tipo":"semana_pasada"}` |
| Semana antepasada (solo el bot; vectores en `fechas_bot.json`) | `{"tipo":"semana_antepasada"}` |
| Día de la semana | `{"tipo":"dia_semana","dia_semana":"viernes"}` |
| Quincena | `{"tipo":"quincena"}` o `{"tipo":"quincena","modo":"ultima_cerrada"}` |
| Mes por nombre o número | `{"tipo":"mes","mes":"octubre","anio":null}` |
| Últimos N días | `{"tipo":"ultimos_n_dias","n":7}` |
| Día del calendario o relativo | `{"tipo":"dia","dia":29,"mes":2,"anio":2028}` o `{"tipo":"dia","hace_dias":2}` |
| Rango de calendario | `{"tipo":"rango","desde":{"dia":1},"hasta":{"dia":15}}` |
| Rango entre dos días de semana | `{"tipo":"rango","desde":{"dia_semana":"lunes"},"hasta":{"dia_semana":"miércoles"}}` |

Los meses admiten 1–12 o su nombre en español. Los nombres de mes y de día de semana se envían en minúsculas, con tilde cuando corresponde. En una fecha de calendario, `dia` es obligatorio. Para `mes` y `anio`, omitir el campo o enviarlo como `null` expresa que el dueño lo dejó implícito. En el tipo `mes`, el mes sí es obligatorio.

## Decisiones confirmadas por Julio el 25/11/2026

| Ambigüedad | Decisión tomada | Por qué |
| --- | --- | --- |
| «El viernes», dicho un viernes | Elegir el viernes de hace siete días. | El banco pide el más reciente «ya pasado». Hoy todavía está en curso. |
| «El finde», dicho sábado o domingo | El domingo, usar el sábado de ayer y hoy con la etiqueta «(hasta ahora)». El sábado y de lunes a viernes, usar el último fin de semana completo. | El domingo ya hay datos del fin de semana en curso. |
| «La quincena» | Sin modo, el 1 y el 16 se usa la última quincena cerrada. Los demás días, del 1 o del 16 hasta hoy. Con `modo: ultima_cerrada`, devolver la mitad anterior completa. | Distingue «cuánto llevamos» de «cómo cerró» y respeta la duración real del mes. |
| Mes nombrado | Para el mes actual, terminar hoy. Un mes posterior sin año da error de futuro. | El banco admite lo que va del mes y la spec indica usar el año actual cuando se omite. |
| «Los últimos N días» y el límite de 366 | Incluir hoy como uno de los N. Contar ambos extremos del rango. «Hace N días» consulta una sola fecha, incluso si es antigua. | El límite controla cuántos días se consultan. |
| «Del 1 al 15» y fechas incompletas | Usar el mes de Guatemala si falta en ambos extremos. Si se menciona un solo mes, compartirlo. Cada año omitido toma el año actual. | Permite «del 1 al 15 de octubre» sin pedirle al modelo que complete el calendario. |
| «Entre el lunes y el miércoles» | Tomar el último miércoles ya terminado y el lunes inmediatamente anterior. Aplicar la misma regla a otros pares, incluso si cruzan de semana. | Da el intervalo completo más reciente. Dos extremos de calendario se respetan en el orden escrito. |
| Representación del período | Usar `null` cuando no se dice cuándo, `hace_dias` para «antier» y nombres de día de semana para los dos extremos coloquiales. | El servidor puede aplicar el corte de las 18:00 y hacer toda la aritmética. |
| Texto de la etiqueta | Para un día, escribir «lunes 16 de noviembre de 2026». En rangos, compartir el mes y el año cuando coincidan. | Evita repeticiones y conserva ambos meses o años al cruzar un límite. |
