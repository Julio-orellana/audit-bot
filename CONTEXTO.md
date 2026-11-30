# Contexto · Bot de reportes para el bar (cliente de Audit App)

Documento de arranque del proyecto nuevo. Resume lo que se decidió el 19/11/2026 y lo que se verificó en el código de Audit App. Léelo completo antes de diseñar o programar.

## 1. La idea en una frase

Cada mañana, los dueños del bar (un matrimonio) reciben en Telegram un **PDF A4 de 4 páginas (diseño del 29/11/2026), en lenguaje sencillo**, con la ganancia y la pérdida del día anterior y lo que hay que revisar. Además pueden **preguntarle al bot** cosas como «¿cuántas cervezas hay?» o «¿cuántos Gallos se vendieron esta semana?».

## 2. Para quién y por qué

- **Cliente:** los dueños de un bar que ya usa **Audit App**, el sistema de auditoría de inventario que Julio desarrolló. Los dos reciben el mismo reporte.
- **Problema:** hoy tienen que entrar a Audit App en la computadora para ver cómo va el negocio. Lo que les importa es saber, desde el teléfono y sin términos técnicos, cuánto ganaron, cuánto perdieron y si alguien hizo algo raro (borró una venta, faltó producto en un conteo).
- **Cómo se vende:** como **control del negocio**, no como tecnología. Las alertas («Para revisar») son lo que más pesa.

## 3. Lo que ya existe: Audit App (verificado en el código el 19/11/2026)

- **Repositorio:** `github.com/Julio-orellana/audit-app`. Hay dos copias locales: `~/Desktop/audit-app` y `~/Desktop/audit-app 2`, las dos en el commit `29762c2`. `audit-app 2` tiene dos cambios sin commit del 9/9. **Confirmar cuál es la vigente antes de leer modelos.**
- **Qué es:** Django (proyecto `auditoria_aylupita`, app `inventario`), empaquetado como programa de escritorio para Windows (pywebview + waitress + PyInstaller). Roles: `admin`, `auditor` y `vendedor`.
- **Base de datos:** **Postgres en Neon (en la nube)**, por `DATABASE_URL`. Hay un modo sin conexión: lo que se registra sin internet queda en un SQLite local (`PendienteSincronizacion`) hasta que se sincroniza.
- **Ya usa `reportlab`** (para generar el manual) y `openpyxl` (para los reportes en Excel de `inventario/reportes.py`).
- **Está en uso:** el registro de diagnóstico muestra un reporte generado el 22/10/2026.

**Modelos relevantes** (`inventario/models.py`). Los nombres de tablas y columnas se confirman en la fase 0; con Django suelen ser `inventario_<modelo>`.

| Modelo | Datos útiles |
| --- | --- |
| `Categoria` | `nombre` (en el catálogo: Cervezas, Gaseosas, Cubetazos) |
| `Producto` | `nombre`, `categoria`, `precio_venta_actual`, `activo`, `producto_base` y `factor_equivalencia` (productos derivados) |
| `LoteCompra` | Compras: `producto`, `fecha`, `cantidad`, `costo_unitario`, `proveedor`, `registrado_por` |
| `MovimientoSalida` | Toda salida: `tipo` = `venta` \| `merma` \| `ajuste`, `fecha`, `cantidad`, `precio_venta_unitario`, `costo_unitario_snapshot`, `motivo`, `registrado_por` |
| `ConteoFisico` | Conteos físicos por producto y fecha |
| `DiscrepanciaInventario` | Diferencia entre lo teórico y lo contado; `estado` (pendiente o resuelta), `diferencia`, `cantidad_confirmada`, `resuelta_por` |
| `CorreccionHistorial` | Ediciones y eliminaciones de registros: `accion`, `motivo`, `realizado_por`, `fecha`, datos anteriores y nuevos |
| `AnclaTemporalMixin` | `ocurrido_en` y `reloj_sospechoso` (registro hecho con la hora del equipo mal puesta) |

**Regla de existencias** (`Producto.stock_teorico`):
- Un producto **base** tiene: compras − salidas propias − Σ(salidas de cada derivado × su `factor_equivalencia`).
- Un **derivado** no tiene existencias propias.
- Ejemplo real del catálogo: `Cubetazo gallo` y `Cubeta normal gallo` descuentan botellas de `Gallo`. `Gallo lata` es otro producto.

**Advertencia de seguridad.** El `DESARROLLO.md` de Audit App documenta que un script de pruebas borró datos reales de Neon una vez. Este proyecto **nunca escribe en la base de Audit App.** Usa un usuario de **solo lectura**, y la única excepción es crear las vistas de la fase 1, con respaldo previo.

## 4. Decisiones tomadas

1. **Mismo reporte para los dos dueños**, cada uno en su chat privado de Telegram. Solo los chats autorizados reciben y preguntan.
2. **Canal: Telegram**, gratis. La API de WhatsApp quedó descartada por costo. Correo, solo si lo piden.
3. **Lenguaje sencillo.** Términos acordados:
   - **Ganancia del día** = lo que vendió − lo que le costó ese producto − lo que se perdió. El PDF aclara que **no incluye sueldos, alquiler, luz ni otros gastos**.
   - **Pérdida del día** = producto quebrado o vencido (mermas) + faltantes **ya confirmados**, valorados **al costo**, no al precio de venta.
   - Un faltante **sin revisar** va en «Para revisar» y **no** se suma a la pérdida.
   - «merma» → «lo que se perdió»; «discrepancia» → «faltó en el conteo»; «alertas» → «Para revisar».
4. **Horario:** el PDF llega a las **7:00 a. m.** con los datos del día anterior, porque el bar cierra tarde. Los lunes, además, el resumen de la semana; el día 1, el del mes. El reporte dice **hasta qué hora hay datos**, porque lo registrado sin conexión puede llegar tarde.
5. **El «día» es el campo `fecha`** de cada registro, no la hora del servidor.
6. **Arquitectura dividida:**
   - **GitHub Actions** genera y envía el PDF (Python + `reportlab`), a una hora fija.
   - Un **Cloudflare Worker** (TypeScript) atiende las preguntas, siempre encendido, recibiendo los mensajes de Telegram.
   - Los dos leen **las mismas funciones SQL de solo lectura** de un esquema `reportes` en Neon (decisión D2 del 25/11/2026: a diferencia de las vistas, no bloquean las migraciones que Audit App ejecuta al arrancar), con un usuario de solo lectura. Así el PDF y el bot dan siempre los mismos números.
7. **El bot no escribe SQL libre.** Solo usa funciones fijas de solo lectura:
   - `buscar_productos(texto)`
   - `existencias(productos | categoria)`: lo que dice el sistema más el último conteo físico.
   - `ventas(productos | categoria, desde, hasta)`: en unidades base, incluyendo derivados.
   - `perdidas(desde, hasta)`
   - `resumen(desde, hasta)`: mismas definiciones que el PDF.
   - `pendientes_revision()`

   El servidor calcula las fechas («ayer», «esta semana» de lunes a domingo, «este mes») con la zona `America/Guatemala`. El modelo solo interpreta la pregunta y redacta la respuesta. Si le piden registrar algo, contesta que solo consulta.
8. **Modelo de OpenAI:** empezar con `gpt-6-luna` (US$0.10 de entrada / US$0.50 de salida por millón de tokens, precios del 16/11/2026). Si en el banco de preguntas confunde productos, pasar a `gpt-6.1-terra` (US$1 / US$5). Las llamadas van con `store: false`. Proyecto y clave de OpenAI propios, con límite de gasto.
9. **Seguridad:** lista blanca de chats, verificación del token secreto del webhook de Telegram, usuario de Neon de solo lectura, tope de gasto diario y registros técnicos sin el texto de las conversaciones.

## 5. Costos de operación

- **Telegram:** gratis.
- **GitHub Actions:** un trabajo diario de 1 o 2 minutos entra en el plan gratuito.
- **Cloudflare Workers:** el plan gratuito da 100,000 solicitudes al día y 10 ms de CPU por solicitud; el tiempo de espera por red o base de datos no cuenta. Hyperdrive está incluido. Si el bot pasa el límite de CPU, el plan pagado cuesta US$5 al mes.
- **OpenAI:** entre US$0.20 y US$2 al mes con dos usuarios haciendo unas 10 preguntas al día.
- **Neon:** la base ya existe. Revisar el plan del cliente, porque el bot la consulta más seguido.

## 6. Cómo lo haremos (ruta)

| Fase | Qué | Días de trabajo |
| --- | --- | --- |
| 0. Preparación | Confirmar la copia vigente de Audit App y los nombres reales de tablas. Escribir las specs (SDD) de las features 001–003. Crear el bot en Telegram (BotFather), el rol de solo lectura en Neon y el proyecto de OpenAI con límite. | 1 |
| 1. Funciones en Neon | Esquema `reportes` con funciones de solo lectura (ventas, existencias, pérdidas, pendientes). Respaldo antes de aplicarlas, prueba primero en una base de pruebas, y comprobación de que `existencias` coincide con `stock_teorico` de Django producto por producto. | 1 |
| 2. Reporte diario | Script en Python con `reportlab` siguiendo la muestra, envío por Telegram y flujo de GitHub Actions a las 13:00 UTC (7:00 a. m. en Guatemala). Al principio solo le llega a Julio. | 2–3 |
| 3. Prueba con los dueños | Dos semanas gratis recibiendo el PDF y ajustes de lenguaje. Corre en paralelo con la fase 4. | — |
| 4. Bot de preguntas | Worker con webhook, lista blanca, Hyperdrive, Responses API con funciones fijas, fechas, tope de gasto y un banco de unas 30 preguntas para elegir el modelo. | 4–5 |
| 5. Entrega | Guía de una página con ejemplos de preguntas, monitoreo y qué hacer si algo falla. | 1 |

**Total: 9 a 11 días de trabajo; unas 4 semanas dedicándole 3–4 horas diarias.**

## 7. Pendientes antes de programar

- Confirmar cuál copia de Audit App es la vigente.
- Que los dueños aprueben el PDF de muestra y den su lista de preguntas (sirve como banco de pruebas).
- Plan de Neon del cliente.
- Si quieren también el PDF por correo.

## 8. Referencias

- `referencias/reporte-diario-ejemplo.pdf`: diseño aprobado del PDF (datos inventados).
- `referencias/generar_muestra.py`: script de `reportlab` que lo genera; sirve de base para la fase 2.
