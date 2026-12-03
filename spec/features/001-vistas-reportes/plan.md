# 001 · Plan

## 1. Copia vigente y lo que se confirmó en el código (20/11/2026)

**Copia.** `~/Desktop/audit-app` y `~/Desktop/audit-app 2` tienen el **mismo código**. Comparados sin tomar en cuenta los finales de línea, no hay ni una diferencia. Los dos «cambios sin commit» de `audit-app 2` (`checklist_prompt37_windows.md` y `limpiar_datos_prueba.py`, del 9/9) son solo cambios de LF a CRLF. `audit-app` está limpia en `29762c2` y su `diagnostico.log` llega al 22/10/2026, así que es la que se usó por última vez. **Se toma `audit-app` como vigente** (falta que Julio lo confirme). `audit-app 2` sirve como copia desechable para la comparación de §5.

**Nombres.** No hay `db_table`, `db_column`, `RenameModel` ni `RenameField` en ningún modelo ni migración (0001–0016). Las tablas siguen el nombre por defecto de Django y el usuario es el de `django.contrib.auth`.

| Modelo | Tabla | Columnas que usa este proyecto |
| --- | --- | --- |
| `Categoria` | `inventario_categoria` | `id`, `nombre`, `activo` |
| `Producto` | `inventario_producto` | `id`, `nombre`, `categoria_id`, `precio_venta_actual`, `activo`, `producto_base_id`, `factor_equivalencia` |
| `LoteCompra` | `inventario_lotecompra` | `id`, `producto_id`, `fecha`, `cantidad`, `costo_unitario`, `ocurrido_en`, `reloj_sospechoso`, `creado_en`, `registrado_por_id` |
| `MovimientoSalida` | `inventario_movimientosalida` | `id`, `producto_id`, `fecha`, `tipo`, `cantidad`, `precio_venta_unitario`, `costo_unitario_snapshot`, `motivo`, `registrado_por_id`, `ocurrido_en`, `reloj_sospechoso`, `creado_en` |
| `ConteoFisico` | `inventario_conteofisico` | `id`, `producto_id`, `fecha`, `cantidad_contada`, `ocurrido_en`, `reloj_sospechoso`, `ajuste_generado_id`, `registrado_por_id`, `creado_en` |
| `DiscrepanciaInventario` | `inventario_discrepanciainventario` | `id`, `conteo_id`, `producto_id`, `contado`, `teorico_al_conteo`, `diferencia`, `diferencia_recalculada`, `estado`, `requiere_revision`, `cantidad_confirmada`, `ajuste_id`, `nota_resolucion`, `resuelta_por_id`, `resuelta_en`, `creado_en` |
| `CorreccionHistorial` | `inventario_correccionhistorial` | `id`, `tipo_registro`, `registro_id`, `accion`, `datos_anteriores` (jsonb), `datos_nuevos` (jsonb), `motivo`, `realizado_por_id`, `fecha` (timestamptz) |
| `User` | `auth_user` | `id`, `username`, `first_name`, `last_name` (nada más) |

**Hechos del código que cambian el diseño**

1. `MovimientoSalida.cantidad` es `IntegerField` con signo. Un `ajuste` positivo es un faltante (resta stock) y uno negativo es un sobrante.
2. Un faltante confirmado **es** un `MovimientoSalida` tipo `ajuste` (`discrepancias.resolver_discrepancia`). Se crea con la `fecha` y el `ocurrido_en` **del conteo**, no de cuando se confirmó; su `creado_en` sí es la hora de la confirmación.
3. `DiscrepanciaInventario` no tiene `fecha` propia (su día es `conteo.fecha`). Tiene tres estados: `pendiente`, `resuelta` y `descartada`. Además tiene `requiere_revision`, y al resolverse se borra `diferencia_recalculada`.
4. `CorreccionHistorial.accion` vale `edicion`, `eliminacion` o `nota`; `nota` la escribe el sistema y no pide revisión. La eliminación es **física**: la fila borrada ya no existe. `datos_anteriores` sale de `services.snapshot_registro()` e incluye `producto_nombre` y `registrado_por_username`.
5. Solo el rol `admin` puede editar o eliminar registros (`RequiereRol("admin")`).
6. El vendedor no elige la `fecha`: es `timezone.localdate()` en Guatemala al registrar. **Una venta a las 12:30 a. m. queda con la fecha del día siguiente** (ver D1).
7. `creado_en` es la hora en que el servidor recibió el registro y `ocurrido_en` es la hora del equipo. `reloj_sospechoso` solo detecta relojes **adelantados** más de 2 minutos.
8. `Producto.stock_teorico()` no filtra por `activo` ni por `tipo`, y usa el `factor_equivalencia` **actual** para toda la historia. En un derivado devuelve `stock_base // factor` (división entera de Python, que redondea hacia abajo también con negativos).
9. `services.resumen_general()`, que usa el Excel, toma **solo productos activos** si no se le pasa la lista. Este proyecto incluye todos los productos (ver §5).
10. `app_desktop.py` ejecuta `migrate` contra Neon **cada vez que la app arranca** y solo atrapa `OperationalError`/`InterfaceError` (ver D2).
11. `costo_promedio_cache` y `stock_teorico_cache` siempre son `NULL` en Neon; no se usan.

## 2. Decisiones (tomadas el 25/11/2026)

**Resultado:** D1 = A (provisional, hasta que respondan los dueños), **D2 = B (funciones)**, D3 = A. La tabla queda como registro de las opciones.

| # | Decisión | Opciones | Recomendación |
| --- | --- | --- | --- |
| **D1** | ¿A qué día pertenecen las ventas después de medianoche? | **A.** Tal como está `fecha` (día calendario). Cuadra con el Excel, pero la noche del miércoles queda partida entre dos reportes. **B.** «Jornada» con hora de corte (p. ej. 6:00 a. m.) calculada con `ocurrido_en`. Es como lo piensan los dueños, pero no cuadra día a día con el Excel y depende del reloj del equipo. | Preguntarles a los dueños. Mientras tanto, A. Las vistas traen una columna `jornada` para poder cambiar sin rehacerlas. |
| **D2** | Las vistas pueden **bloquear el arranque de Audit App**. Postgres no deja cambiar el tipo ni borrar una columna que use una vista, y Audit App migra al arrancar. Ya pasó una vez: la migración `0016` cambió `correccionhistorial.accion` de `varchar(10)` a `varchar(15)`; con una vista encima habría fallado con un error que `app_desktop.py` no atrapa. Lo mismo pasaría si una versión nueva de Django cambia `auth_user`. | **A.** Vistas, como dice CONTEXTO, y un procedimiento obligatorio antes de cada actualización de Audit App: `DROP SCHEMA reportes CASCADE` → actualizar → volver a aplicar `reportes.sql`. **B.** Funciones SQL de solo lectura con cuerpo en texto (`LANGUAGE sql STABLE SECURITY DEFINER`, `SET search_path` fijo), cuyo dueño es un rol sin login que solo tiene `SELECT` sobre las 8 tablas. Postgres no registra dependencias de esos cuerpos: una migración nunca se bloquea y, si una columna cambia, solo falla el reporte y lo detecta la verificación de versión. El rol lector recibiría `EXECUTE` sobre las funciones en lugar de `SELECT`. | **B**: un olvido en A deja al bar sin poder abrir la app. Pero cambia la decisión §4.6 de CONTEXTO y el rol que pediste, así que lo decides tú. |
| **D3** | Un faltante se confirma días después del conteo y su `ajuste` queda con la fecha del conteo. El PDF de ese día ya se envió, así que esa pérdida nunca saldría en un reporte diario. | **A.** Dejarla en el día del conteo (igual que el Excel) y agregar en el PDF diario la línea «Ayer se confirmó un faltante del lunes 16: Q90 (ya sumado a ese día)». El resumen semanal o mensual la incluye normal. **B.** Contarla el día en que se confirmó (`creado_en`). | **A** |

Decisiones por defecto, que se pueden cambiar:

- Se incluyen productos inactivos (dinero que entró es dinero que entró).
- «Para revisar» incluye también los faltantes **descartados** y los confirmados por **menos** de lo que faltó, porque son la forma de tapar un faltante.
- Las notas automáticas (`accion = 'nota'`) no van a «Para revisar».

### 2.1 Qué garantiza D2 y qué no (3/12/2026, auditoría A1: A16 y A17)

La tabla de arriba queda como se decidió. Dos frases suyas hay que leerlas así: «una migración nunca se bloquea» y «lo detecta la verificación de versión».

**A16 · No bloquea por dependencias, pero sí puede hacer esperar.** Con funciones de cuerpo en texto, Postgres nunca **rechaza** una migración de Audit App. Pero una lectura abierta retiene `AccessShareLock` sobre cada tabla que ya leyó, hasta que su transacción termina. Un `ALTER TABLE` de Audit App que necesite `AccessExclusiveLock` **espera** a que termine. Mientras espera, lo que llegue después a esa tabla hace cola detrás de él: las lecturas nuevas del PDF y del bot fallan a los 3 s (`lock_timeout` del lector) y lo que escriba la propia app también espera.

Lo que acota una lectura (`db/rol-solo-lectura.sql`): `statement_timeout` de 15 s por consulta e `idle_in_transaction_session_timeout` de 30 s. No hay un tope para la transacción entera (`transaction_timeout` = 0). En la práctica el reporte lee en segundos y cada consulta tarda milisegundos (CA-9). El PDF diario cierra la conexión en cuanto termina de leer; el PDF a pedido la mantiene abierta además mientras dibuja.

**Tiempo de espera y reintento recomendado para el migrador** (Audit App al arrancar, o quien aplique un `ALTER` a mano):

- `SET lock_timeout = '20s'` antes de migrar: más que los 15 s de una consulta, así que la que esté en curso alcanza a terminar.
- Si falla con SQLSTATE `55P03` (`lock_not_available`), esperar **30 s** y reintentar, hasta **3 intentos**. En 30 s Postgres ya cortó cualquier lectura que se hubiera quedado inactiva.
- Si a los 3 sigue igual, no insistir: ver qué sesión retiene la tabla (`pg_locks` y `pg_stat_activity`).
- No dejarlo sin límite: sin `lock_timeout`, el `ALTER` espera lo que haga falta y detiene a todos los que lleguen detrás.

Es una recomendación: este proyecto no puede fijar los ajustes de Audit App y desde aquí no se sabe si hoy fija alguno. `55P03` es un `OperationalError`, de los que `app_desktop.py` atrapa (§1, punto 10); no se ha probado qué hace la app después de atraparlo.

**A17 · La versión del contrato no dice si el esquema de Audit App sigue siendo compatible.** Son dos cosas distintas:

| | Versión del contrato | Compatibilidad con el esquema de Audit App |
| --- | --- | --- |
| Qué dice | Qué texto de `db/reportes.sql` está instalado: funciones, parámetros, columnas, tipos y significado (`CONTRATO.md` §5) | Si esas funciones todavía pueden correr sobre las tablas que hay ahora |
| Cuándo cambia | Cuando este proyecto aplica una migración propia | Cuando Audit App migra |
| Cómo se ve | `reportes.info().version` | Solo llamando a las funciones |

Un `migrate` incompatible (una columna renombrada o borrada) **no cambia `info()`**: la comprobación de versión pasa y la consulta falla después. Sin hacer nada, se nota tarde: Julio recibe el aviso de que el reporte diario falló con «la base dio un error al leer».

**Cómo se detecta una deriva: probar las funciones después de cada `migrate`** (cada versión nueva de Audit App).

1. En la base ya migrada, como `reportes_lector` o como el dueño, correr las diez. Basta con que respondan: una columna que falta da error aunque no haya ni una fila.

<!-- deriva -->
```sql
SELECT count(*) FROM reportes.info();
SELECT reportes.normalizar('prueba');
SELECT count(*) FROM reportes.productos();
SELECT count(*) FROM reportes.ventas(current_date - 6, current_date);
SELECT count(*) FROM reportes.perdidas(current_date - 6, current_date);
SELECT count(*) FROM reportes.resumen_diario(current_date - 6, current_date);
SELECT count(*) FROM reportes.existencias();
SELECT count(*) FROM reportes.para_revisar(current_date - 6, current_date);
SELECT count(*) FROM reportes.corte_datos();
SELECT count(*) FROM reportes.compras(now() - interval '7 days');
```

2. En local, antes de publicar esa versión de Audit App: actualizar `db/fixtures/esquema_audit_app.sql` con su estructura (T4, sin datos) y correr `db/pruebas`.
3. Que respondan no prueba que digan lo mismo: un cambio de significado (un `tipo` de movimiento nuevo, otra tabla que reste existencias) no da error. Para eso está la comparación con Audit App de §5 (CA-3 y CA-4).

Pruebas de las dos: `db/pruebas/test_reportes_ca11_migraciones.py`.

## 3. Contrato de los objetos (versión 1.0.0)

> **Cambio (3/12/2026, feature 006).** El contrato vigente es el **1.2.0** (`db/consultas/CONTRATO.md` §2.9 y §7): hay una décima función, `reportes.compras(desde timestamptz)`, con los lotes de compra que llegaron al servidor después de `desde` y lo que había de su producto base justo después de cada uno. Las nueve de abajo no cambian (en `info()`, solo el número de versión). Se aplica con §7.2.

> **Cambio (29/11/2026, auditoría A1).** El contrato pasó a **1.1.0** (`db/consultas/CONTRATO.md` §2 y §7): `existencias()` agrega al final `con_compras`, las nueve funciones usan la ruta `pg_catalog, pg_temp` y `corte_datos()` cuenta también `resuelta_en`. La tabla de abajo queda como el punto de partida.

El texto de abajo dice qué devuelve cada uno. Con D2 = A son vistas; con D2 = B, funciones con las mismas columnas (`reportes.ventas(desde, hasta)`, etc.).

> **Cambio (25/11/2026, PR de 001).** Las firmas exactas, con parámetros y tipos, quedaron en `db/consultas/CONTRATO.md` §2, que es lo que manda si hay diferencia con esta tabla. Respecto a lo de abajo: las funciones de rango reciben `(desde, hasta)`; `para_revisar` recibe además `incluir_abiertos`; hay una función más, `reportes.normalizar(texto)`, con la única definición de `nombre_busqueda`; `revisar_de_nuevo` exige que la discrepancia siga `pendiente`; y `ultimo_ocurrido_en` no cuenta los registros con el reloj adelantado.

| Objeto | Columnas | Reglas |
| --- | --- | --- |
| `info` | `version`, `zona` (`America/Guatemala`), `hora_corte_jornada` (entero, 0 si D1 = A) | Una sola fila |
| `productos` | `producto_id`, `nombre`, `nombre_busqueda`, `categoria_id`, `categoria`, `activo`, `es_derivado`, `producto_base_id` (el propio id si es base), `producto_base`, `factor` (1 si es base), `precio_venta_actual` | `nombre_busqueda` = minúsculas sin tildes con `translate()`, sin extensiones |
| `ventas` | `movimiento_id`, `fecha`, `jornada`, `ocurrido_en`, `creado_en`, `producto_id`, `producto`, `categoria`, `producto_base_id`, `producto_base`, `cantidad`, `precio_unitario`, `importe`, `costo_unitario`, `costo`, `unidades_base`, `registrado_por`, `reloj_sospechoso` | `tipo = 'venta'`; `importe = cantidad × precio`, `costo = cantidad × snapshot`, `unidades_base = cantidad × factor` |
| `perdidas` | `movimiento_id`, `fecha`, `jornada`, `confirmado_en`, `origen` (`merma` \| `faltante_confirmado`), `producto_id`, `producto`, `producto_base_id`, `cantidad`, `costo_unitario`, `costo`, `motivo`, `registrado_por`, `discrepancia_id`, `fecha_conteo` | `merma`, o `ajuste` con `cantidad > 0`. `discrepancia_id` es nulo si el ajuste se registró a mano. `confirmado_en = creado_en` (para D3). |
| `resumen_diario` | `fecha`, `vendio`, `productos_vendidos`, `costo`, `perdida_mermas`, `perdida_faltantes`, `perdida`, `ganancia`, `lineas_venta` | Un día aparece si tiene al menos una venta o una pérdida |
| `existencias` | `producto_id`, `producto`, `categoria`, `activo`, `es_derivado`, `producto_base_id`, `existencias` (nulo en derivados), `alcanza_para`, `ultimo_conteo_fecha`, `ultimo_conteo_cantidad`, `ultimo_conteo_ocurrido_en` | `alcanza_para` de un derivado = `floor(existencias_base::numeric / factor)`, **no** `/` entero de Postgres, que trunca hacia cero con negativos |
| `para_revisar` | `tipo`, `dia`, `momento`, `producto`, `cantidad`, `monto`, `quien`, `motivo`, `detalle` (jsonb con claves en lista blanca), `referencia`, `abierto` | Ver tabla siguiente |
| `corte_datos` | `ultimo_en_servidor`, `ultimo_ocurrido_en` | `max(creado_en)` de las tres tablas de movimientos y `max(fecha)` de correcciones |

Tipos de `para_revisar`:

| `tipo` | Origen | `dia` |
| --- | --- | --- |
| `venta_eliminada`, `registro_eliminado` | `correccionhistorial`, `accion = 'eliminacion'` | día de `correccionhistorial.fecha` |
| `registro_editado` | `accion = 'edicion'`; `detalle` dice qué cambió (cantidad, precio, fecha, producto, tipo) | ídem |
| `faltante_sin_revisar`, `sobrante_sin_revisar` | discrepancia `pendiente`; `monto` = cantidad × costo promedio hasta `conteo.fecha` | día del conteo; `abierto = true` mientras siga pendiente |
| `revisar_de_nuevo` | discrepancia con `requiere_revision = true` | día del conteo |
| `faltante_descartado` | `estado = 'descartada'` con diferencia **vigente** < 0. **Cambio (revisión del PR #2):** antes decía la diferencia original; `descartar_discrepancia()` no borra `diferencia_recalculada`. | día de `resuelta_en` |
| `faltante_reducido` | `resuelta` con `0 ≤ cantidad_confirmada < −diferencia` | día de `resuelta_en` |
| `reloj_mal_puesto` | `reloj_sospechoso = true` en ventas, compras o conteos | `fecha` del registro |

`detalle` solo copia estas claves de `datos_anteriores` y `datos_nuevos`: `tipo`, `fecha`, `cantidad`, `precio_venta_unitario`, `costo_unitario_snapshot`, `producto_nombre`, `registrado_por_username`.

**Costo promedio para valorar lo pendiente.** Es el de `Producto.costo_promedio()`: Σ(`cantidad × costo_unitario`) / Σ `cantidad` de los lotes del producto base con `fecha ≤` la fecha del conteo, redondeado a centavos. En un derivado se multiplica por su factor.

## 4. Consultas compartidas (`db/consultas/`)

> **Cambio (25/11/2026, PR de 001).** Los parámetros y las columnas de cada consulta están en `db/consultas/CONTRATO.md` §3, que es lo que manda. Cambia respecto a la tabla de abajo: `para_revisar.sql` recibe `desde` y `hasta` en lugar de `dia`; `ventas_por_producto.sql` recibe `orden`; `ventas_por_categoria.sql` y `existencias.sql` reciben `categoria_ids` (varias); `existencias.sql` recibe `orden` y `limite`; y hay dos consultas nuevas, `info.sql` y `categorias.sql`. El porqué de cada una está en el §6 del contrato.

Archivos `.sql` con parámetros escritos como `:nombre`. Python (`psycopg`) los traduce a `%(nombre)s` y TypeScript (`pg`) a `$1…$n`, cada uno con un traductor de pocas líneas que tiene sus propias pruebas. El Worker los importa como texto (regla `Text` de Wrangler). Así ninguna de las dos piezas escribe su propio SQL.

| Archivo | Parámetros | Devuelve |
| --- | --- | --- |
| `resumen.sql` | `desde`, `hasta` | vendió, productos vendidos, costo, pérdida (mermas y faltantes), ganancia |
| `resumen_comparado.sql` | `desde`, `hasta`, `desde_ant`, `hasta_ant` | los dos períodos, la diferencia y el porcentaje (nulo si el anterior es 0), calculados en SQL |
| `resumen_por_dia.sql` | `desde`, `hasta` | una fila por día, para el mejor y el peor día del semanal y el mensual |
| `ventas_por_producto.sql` | `desde`, `hasta`, `limite` | por producto tal como se vendió, ordenado por importe |
| `ventas_unidades_base.sql` | `desde`, `hasta`, `producto_base_ids` | por producto base: unidades base y desglose por presentación |
| `ventas_por_categoria.sql` | `desde`, `hasta`, `categoria_id` | ídem por categoría |
| `perdidas.sql` | `desde`, `hasta` | detalle de pérdidas |
| `confirmadas_despues.sql` | `desde_evento`, `hasta_evento` | faltantes confirmados en la ventana con `fecha` anterior (D3) |
| `existencias.sql` | `producto_ids` o `categoria_id` | existencias y último conteo |
| `para_revisar.sql` | `dia` | elementos del día y todos los `abierto = true` |
| `buscar_productos.sql` | `texto` (ya normalizado) | hasta 10 coincidencias con su base |
| `corte.sql` | — | hasta qué hora hay datos |

## 5. Comprobación contra Audit App (CA-3 y CA-4)

Script `db/verificacion/comparar_con_audit_app.py`, que Julio ejecuta **dentro de `manage.py shell`**:

```bash
export PYTHONDONTWRITEBYTECODE=1
export DATABASE_URL="<rama prueba-reportes>" DIRECT_DATABASE_URL="<la misma>"
export RAMA_ESPERADA="<id del endpoint de la rama>"
cd ~/Desktop/"audit-app 2" && venv/bin/python manage.py shell < ~/Desktop/audit-bot/db/verificacion/comparar_con_audit_app.py
```

- **Por qué `manage.py shell`:** `InventarioConfig.ready()` arranca el hilo de sincronización offline, que puede subir a la base los pendientes guardados en el SQLite local. `shell` está en `_COMANDOS_SIN_HILO` y no lo arranca; un script propio con `django.setup()` sí lo arrancaría.
- **Por qué `audit-app 2`:** tiene el mismo código y así la copia vigente queda sin tocar.
- **Variables de entorno:** `django-environ` no sobrescribe las variables que ya existen, así que estas mandan sobre el `.env`. Se exportan las dos (`manage.py` usa `DIRECT_DATABASE_URL`).
- El script primero verifica que el host conectado contenga `RAMA_ESPERADA` y se detiene si no. Luego pone la sesión en `default_transaction_read_only = on`.
- Compara `stock_teorico()` de todos los productos y `resumen_general(productos=Producto.objects.all())` en tres rangos (un día, una semana y un mes reales) contra `reportes.*` en la misma conexión, y escribe las diferencias en un CSV ignorado por git.

## 6. Seguridad

- Dueño de los objetos (D2 = A): el rol dueño de la base en Neon. Sin `security_invoker`, el lector no necesita permisos sobre las tablas.
- Dueño de los objetos (D2 = B): rol `reportes_definidor` `NOLOGIN` con `SELECT` sobre las 8 tablas y nada más, y funciones con `SET search_path = pg_catalog, pg_temp` y sin SQL dinámico.
  - **Cambio (29/11/2026, auditoría A1 · A01).** Antes era `pg_catalog, public`. Con el esquema temporal sin nombrar, Postgres lo mira primero para tablas y tipos; ahora va nombrado y al final, y `public` sale de la ruta (todo va con su esquema).
  - **Cambio (25/11/2026, PR de 001).** De `auth_user` el permiso es por columna: solo `id`, `username`, `first_name` y `last_name`. El rol que aplica `reportes.sql` queda como miembro de `reportes_definidor` (con `SET` e `INHERIT`): Postgres 16+ lo exige para cambiar el dueño de las funciones y para volver a aplicar el archivo. No le agrega permisos, porque ya es dueño de esas tablas. Está explicado en el encabezado de `db/reportes.sql`.
- Rol lector: `db/rol-solo-lectura.sql`. Se crea **por SQL**, no en la consola de Neon, porque los roles de la consola entran en `neon_superuser`.
  - **Cambio (29/11/2026, auditoría A1 · A02, A03, A04 y A19).** El archivo da `EXECUTE` función por función y ya no deja permisos por defecto para objetos futuros. Antes de terminar revisa al lector (atributos, membresías, objetos propios, permisos sobre esquemas, tablas, columnas, secuencias y funciones) y, si encuentra algo que no debe tener, se detiene y lo dice. Lo que el lector recibe de PUBLIC (tablas temporales, crear objetos grandes, conectarse a otras bases) lo avisa sin tocarlo: la propuesta para cerrarlo está en `db/endurecer-public.sql`, que no se ejecuta sola.

## 7. Aplicación y reversión

1. **Respaldo.** Rama de Neon `respaldo-pre-reportes-AAAAMMDD` desde `main`, más `pg_dump --schema-only` (sin datos) para armar la base de pruebas local.
2. **Rama de prueba** `prueba-reportes` desde `main`: huella del catálogo (CA-2) → `reportes.sql` dos veces → huella → comparación de §5 → `rol-solo-lectura.sql` → pruebas como lector (CA-8) → `EXPLAIN ANALYZE` (CA-9).
3. **Ensayo de D2 (CA-11)** en la rama de prueba: `ALTER TABLE inventario_movimientosalida ALTER COLUMN motivo TYPE varchar(300)`. Con A debe fallar y el procedimiento debe resolverlo. Con B debe pasar y las funciones deben seguir respondiendo.
4. **Producción**, de día (el bar cerrado): `reportes.sql` → `rol-solo-lectura.sql` → CA-2 y CA-8 otra vez.
5. **Limpieza:** borrar `prueba-reportes`; conservar el respaldo 7 días.

Reversión: `DROP SCHEMA reportes CASCADE;` y luego la reversión del rol que está al final de `db/rol-solo-lectura.sql` (y lo mismo para `reportes_definidor` si D2 = B; **cambio:** sus sentencias están al final de `db/reportes.sql` y `db/pruebas` las ejecuta tal como están escritas). `DROP OWNED BY` no sirve: lo ejecuta el dueño de la base, que no es superusuario, y en Postgres 16 falla (comprobado).

### 7.1 Pasar de 1.0.0 a 1.1.0 (auditoría A1, 29/11/2026)

Producción y sus ramas ya tienen la 1.0.0. No se vuelve a aplicar `db/reportes.sql`: se aplica **`db/migraciones/1.1.0.sql`**, que solo reemplaza las nueve funciones. No toca roles, membresías, permisos sobre tablas ni nada de `public`, y no crea dependencias, así que el `migrate` de Audit App no se entera. Lo aplica Claude (chat) con el rol dueño; Julio repite la comparación con Audit App antes de producción.

**Regla de orden: primero la base, después el código.** `db/consultas/existencias.sql` de esta versión lee `existencias().con_compras`. El reporte diario la ejecuta desde `main`, y el bot la lleva dentro. Si el PR de las correcciones se fusiona (o el bot se publica) antes de que producción esté en 1.1.0, la lista de «qué se está acabando» falla con «column e.con_compras does not exist» y ese día no sale el PDF. Al revés no hay problema: el código anterior pide las columnas por su nombre y funciona con la 1.1.0.

| # | Dónde | Qué | Se espera |
| --- | --- | --- | --- |
| 1 | Neon | Rama de respaldo `respaldo-pre-1-1-0-AAAAMMDD` desde `main` y rama `prueba-reportes-1-1-0` desde `main` | Las dos ramas creadas |
| 2 | Rama de prueba | `db/verificacion/huella.sql` → `huella-antes.txt`, y M2 de la migración (md5 de los nueve cuerpos) | Los md5 de la 1.0.0. Si alguno es distinto, la migración se va a detener en su paso 0: avisar antes de seguir |
| 3 | Rama de prueba | `db/migraciones/1.1.0.sql`, el archivo completo, de una vez | `NOTICE: reportes 1.1.0 aplicado: 9 funciones…` y `NOTICE: Migración a reportes 1.1.0 aplicada. reportes_lector ejecuta 9 de 9 funciones.` Sin ningún `ERROR` |
| 4 | Rama de prueba | `huella.sql` → `huella-despues.txt` y `diff` con la de antes; M1 y M2 de la migración; `db/verificacion/permisos_fuera_de_reportes.sql` | Huella idéntica (CA-2). Versión `1.1.0`. En las nueve: ruta `pg_catalog, pg_temp`, dueño `reportes_definidor`, `lector_ejecuta = true`, `publico_ejecuta = false`. Las mismas 11 líneas de permisos del definidor |
| 5 | Rama de prueba | `db/rol-solo-lectura.sql` (quita los dos permisos por defecto de la versión anterior y pasa las guardas de A03) y sus comprobaciones V1 a V8 | Termina sin `ERROR`. Tres `WARNING` esperados: tablas temporales, objetos grandes y otras bases (vienen de PUBLIC; ver `db/endurecer-public.sql`). V2 y V6: 0 filas. V7: nueve filas en `true` / `false`. Si se detiene, el mensaje dice qué permiso encontró: no se corrige a mano, se avisa |
| 6 | Rama de prueba | Huella otra vez | Cambia solo `pg_default_acl` **dentro de `reportes`**, que la huella no mira: debe salir idéntica a la del paso 2 |
| 7 | Rama de prueba, Julio | Comparación con Audit App de §5 (`comparar_con_audit_app.py` con `RAMA_ESPERADA` de esta rama) | 0 diferencias en existencias (CA-3) y en día, semana, mes e historial (CA-4), igual que con la 1.0.0 |
| 8 | Rama de prueba | `EXPLAIN (ANALYZE)` de `existencias.sql` con `orden = 'menos'` y de `para_revisar.sql` sobre 7 días (CA-9) | Anotar las cifras junto a las de la 1.0.0 (T15: `existencias` 1.2 ms, `para_revisar` 3.6 ms). `existencias.sql` ya no llama a `ventas()` ni a `perdidas()` de toda la historia, así que no debería tardar más; `para_revisar` valida cada corrección y puede subir algo. Las dos, muy por debajo de 2 s |
| 9 | Producción, de día (el bar cerrado), con el OK de Julio | Pasos 2 a 6, en el mismo orden | Lo mismo que en la rama |
| 10 | GitHub | Fusionar el PR de las correcciones. Después, publicar el bot | El reporte del día siguiente sale; «qué se está acabando» ya no incluye productos sin compras |
| 11 | Neon | Borrar `prueba-reportes-1-1-0`; conservar el respaldo 7 días | |

**Si la migración se detiene**, no queda nada a medias (todo va en una transacción) y el mensaje dice por qué: la base no está en 1.0.0 ni en 1.1.0, algún cuerpo no es el de la 1.0.0 publicada, falta o sobra una función, quien ejecuta no es el dueño, o el texto llegó alterado (la comprobación final compara el md5 de los nueve cuerpos con los del archivo).

**Reversión a 1.0.0.** `db/migraciones/1.1.0-reversion.sql`, con las mismas guardas. Antes hay que volver al código anterior (revertir el PR y, si ya se publicó, el bot): las consultas de la 1.1.0 no funcionan con la 1.0.0. Devuelve también lo corregido (A01, A05 a A08, A12 y A13), así que es para salir de un problema, no para quedarse. `db/rol-solo-lectura.sql` nuevo no hace falta revertirlo: funciona igual con la 1.0.0.

**`db/endurecer-public.sql` no forma parte de este orden.** Es una propuesta aparte (tablas temporales y objetos grandes, que el lector tiene por PUBLIC) y la decide Julio. Su parte B cambia la huella de `pg_proc`: si se aplica, la huella «de antes» de cualquier comparación posterior se toma después.

### 7.2 Pasar de 1.1.0 a 1.2.0 (función `compras` para 006, 3/12/2026)

Producción y sus ramas están en la 1.1.0 desde el 1/12/2026. Igual que entonces, no se vuelve a aplicar `db/reportes.sql`: se aplica **`db/migraciones/1.2.0.sql`**. Vuelve a crear las diez funciones con el mismo texto de `db/reportes.sql`: ocho quedan con el mismo cuerpo, byte por byte; en `info()` solo cambia el número de versión; y `compras(desde)` es nueva. El lector conserva `EXECUTE` en las nueve y lo gana en `compras`. No toca roles, membresías, permisos sobre tablas ni nada de `public`, y no crea dependencias, así que el `migrate` de Audit App no se entera. Lo aplica Claude (chat) con el rol dueño; Julio repite la comparación con Audit App antes de producción.

**Orden: primero la base, después el código que la usa.** La consulta nueva `db/consultas/compras_desde.sql` lee `reportes.compras()`, que en la 1.1.0 no existe: la revisión de inventario del Worker (006) se publica después de que producción esté en 1.2.0. A diferencia de la 1.1.0, el PDF y las preguntas del bot no usan nada nuevo: funcionan igual con la 1.1.0 y con la 1.2.0, así que fusionar el PR antes de migrar no rompería el reporte del día. Se mantiene el mismo orden de siempre para no tener dos procedimientos.

| # | Dónde | Qué | Se espera |
| --- | --- | --- | --- |
| 1 | Neon | Rama de respaldo `respaldo-pre-1-2-0-AAAAMMDD` desde `main` y rama `prueba-reportes-1-2-0` desde `main` | Las dos ramas creadas |
| 2 | Rama de prueba | `db/verificacion/huella.sql` → `huella-antes.txt`, y la consulta M2 de la migración (md5 de los cuerpos y qué ejecuta el lector) | Nueve funciones con los md5 de la 1.1.0 (lista de abajo) y `lector_ejecuta = true` en las nueve. Si un md5 es distinto, o el lector ejecuta solo algunas, la migración se va a detener en su paso 0: avisar antes de seguir |
| 3 | Rama de prueba | `db/migraciones/1.2.0.sql`, el archivo completo, de una vez | `NOTICE: reportes 1.2.0 aplicado: 10 funciones a nombre de reportes_definidor.` y `NOTICE: Migración a reportes 1.2.0 aplicada. reportes_lector ejecuta 10 de 10 funciones.` Sin ningún `ERROR` |
| 4 | Rama de prueba | `huella.sql` → `huella-despues.txt` y `diff` con la de antes; M1, M2 y M3 de la migración; `db/verificacion/permisos_fuera_de_reportes.sql`; `db/verificacion/compras_contra_existencias.sql` | Huella idéntica (CA-2). Versión `1.2.0`. En las diez: los md5 de la 1.2.0 (lista de abajo), ruta `pg_catalog, pg_temp`, dueño `reportes_definidor`, `lector_ejecuta = true`, `publico_ejecuta = false`. M3: tantos lotes como hay y `sin_existencias = 0`. Las mismas 11 líneas de permisos del definidor. `diferencias=0` y `sin_existencias=0` en la comparación de `compras` con `existencias` |
| 5 | Rama de prueba | `db/rol-solo-lectura.sql` (ya conoce las diez) y sus comprobaciones V1 a V8 | Termina sin `ERROR`. Los tres `WARNING` de siempre: tablas temporales, objetos grandes y otras bases (vienen de PUBLIC). V2 y V6: 0 filas. V7: **diez** filas en `true` / `false`. Si se detiene, el mensaje dice qué encontró: no se corrige a mano, se avisa |
| 6 | Rama de prueba | Huella otra vez | Idéntica a la del paso 2 |
| 7 | Rama de prueba, Julio | Comparación con Audit App de §5 (`comparar_con_audit_app.py` con `RAMA_ESPERADA` de esta rama) | 0 diferencias en existencias (CA-3) y en día, semana, mes e historial (CA-4), igual que con la 1.1.0: las funciones que compara no cambiaron |
| 8 | Rama de prueba | `EXPLAIN (ANALYZE)` de `compras_desde.sql` con `:desde = '-infinity'` (toda la historia) y con `:desde` = hace un día (CA-9) | Anotar las dos cifras. La primera recorre la historia de cada producto una vez; la segunda, solo la de los productos con un lote en el último día. Las dos, muy por debajo de 2 s |
| 9 | Producción, de día (el bar cerrado), con el OK de Julio | Pasos 2 a 6, en el mismo orden | Lo mismo que en la rama |
| 10 | GitHub | Fusionar el PR de la 1.2.0. Después, la sesión del Worker de 006 puede publicar la revisión de inventario | El reporte del día siguiente sale igual que siempre |
| 11 | Neon | Borrar `prueba-reportes-1-2-0`; conservar el respaldo 7 días | |

**Huellas (md5 del cuerpo de cada función, `pg_catalog.md5(prosrc)`).**

| Función | 1.1.0 (partida) | 1.2.0 (final) |
| --- | --- | --- |
| `compras` | no existe | `1b8289458ac993de40e7f899e40b4c33` |
| `corte_datos` | `6bb912e3f0d64aa15d5c6bcd936d9891` | igual |
| `existencias` | `a0bcaa805b9dfac08fcf6424035ae39b` | igual |
| `info` | `32d9abd859067c9cc96c65b3857a7cc2` | `ae0e5199c7ca5b65253169a96e3c7991` |
| `normalizar` | `a29dce79e5a8bbcf0bbd8a46516fdb76` | igual |
| `para_revisar` | `48d18544ba2aedf1b9930958457c1ddb` | igual |
| `perdidas` | `893004cc8f74f207fe7311b6d1367c34` | igual |
| `productos` | `31b54daa15a0b40e3f586b23f2e5b0e0` | igual |
| `resumen_diario` | `402c0a388841df44621727f95a1b9b22` | igual |
| `ventas` | `f2872a0608890b853c811f1904ab3b51` | igual |

**Si la migración se detiene**, no queda nada a medias (todo va en una transacción) y el mensaje dice por qué: la base no está en 1.1.0 ni en 1.2.0 (una 1.0.0 pasa antes por §7.1), algún cuerpo no es el de la 1.1.0 publicada, falta o sobra una función, quien ejecuta no es el dueño, el lector ejecuta solo algunas de las nueve, o el texto llegó alterado (la comprobación final compara el md5 de los diez cuerpos con los del archivo).

**Reversión a 1.1.0.** `db/migraciones/1.2.0-reversion.sql`, con las mismas guardas: borra `compras` y deja las nueve funciones de la 1.1.0. Antes hay que apagar o volver atrás la revisión de inventario del Worker, que es lo único que usa `compras`; el PDF y las preguntas del bot siguen funcionando. `db/rol-solo-lectura.sql` de esta versión pide las diez funciones: después de revertir no hace falta ejecutarlo (el lector conserva las nueve) y, si se ejecuta, se detiene diciendo que falta `compras`.

**Texto para el informe.** Lo que Claude (chat) le devuelve a Julio después de cada aplicación, una vez por la rama de prueba y otra por producción. Solo números y estados, sin datos del negocio:

```
reportes 1.2.0 · <rama de prueba prueba-reportes-1-2-0 | producción> · <fecha y hora de Guatemala>
1. Partida: reportes 1.1.0; md5 de los nueve cuerpos = los de la 1.1.0: <sí | no: cuáles>; el lector ejecutaba <9> de 9.
2. Migración: db/migraciones/1.2.0.sql aplicado entero, en una transacción. Sin ERROR.
   NOTICE: «reportes 1.2.0 aplicado: 10 funciones a nombre de reportes_definidor.»
   NOTICE: «Migración a reportes 1.2.0 aplicada. reportes_lector ejecuta 10 de 10 funciones.»
3. Después: info() = 1.2.0; md5 de los diez cuerpos = los de la 1.2.0: <sí | no: cuáles>;
   ruta pg_catalog, pg_temp, dueño reportes_definidor, lector ejecuta y PUBLIC no, en las diez: <sí | no>.
4. Huella de Audit App: antes = después: <idéntica | qué cambió>. Permisos del definidor: <11> líneas, las mismas.
5. compras: <N> lotes; sin existencias: <0>; contra existencias(): productos=<N>, diferencias=<0>.
6. rol-solo-lectura.sql: sin ERROR; V7 con diez filas en true / false; los tres WARNING de PUBLIC.
7. Tiempos: compras_desde con toda la historia <X> ms; con el último día <Y> ms.
8. Comparación con Audit App (Julio, solo en la rama): <0 diferencias | pendiente>.
Pendiente: <lo que falte, o «nada»>. Reversión disponible: db/migraciones/1.2.0-reversion.sql.
```

### 7.3 Pasar de 1.2.0 a 1.3.0 (auditoría A1: A10, A11, A14, A15 y A18, 3/12/2026)

Producción y sus ramas están en la 1.2.0 desde el 3/12/2026. Igual que entonces, no se vuelve a aplicar `db/reportes.sql`: se aplica **`db/migraciones/1.3.0.sql`**. Vuelve a crear las diez funciones con el mismo texto de `db/reportes.sql`: cambian cinco cuerpos (`info`, `ventas`, `perdidas`, `resumen_diario` y `para_revisar`) y los otros cinco quedan byte por byte. `ventas` y `perdidas` ganan dos parámetros opcionales y, como para Postgres eso es otra función, la migración borra `ventas(date, date)` y `perdidas(date, date)` y crea las nuevas en la misma transacción, con su dueño, su ruta, sin `EXECUTE` para PUBLIC y con el `EXECUTE` que tenía el lector; al final lo comprueba. No toca roles, membresías, permisos sobre tablas ni nada de `public`, y no crea dependencias, así que el `migrate` de Audit App no se entera. Lo aplica Claude (chat) con el rol dueño; Julio repite la comparación con Audit App antes de producción.

**Orden: primero la base, después el código que la usa. Esta vez no es opcional.** `registros_tardios.sql` y `confirmadas_despues.sql` de este PR llaman a `ventas()` y `perdidas()` con cuatro argumentos, que en la 1.2.0 no existen, y las dos las usa el **PDF diario**: si el PR se fusiona antes de migrar producción, el reporte del día siguiente falla. Al revés no hay problema: el PDF y el bot que están publicados hoy llaman con dos argumentos y funcionan igual con la 1.2.0 y con la 1.3.0. El bot no usa esas dos consultas: su código nuevo funciona con las dos versiones.

| # | Dónde | Qué | Se espera |
| --- | --- | --- | --- |
| 1 | Neon | Rama de respaldo `respaldo-pre-1-3-0-AAAAMMDD` desde `main` y rama `prueba-reportes-1-3-0` desde `main` | Las dos ramas creadas |
| 2 | Rama de prueba | `db/verificacion/huella.sql` → `huella-antes.txt`, y la consulta M2 de la migración (md5 de los cuerpos y qué ejecuta el lector; solo lee el catálogo, así que sirve también antes de aplicarla) | Diez funciones con los md5 de la 1.2.0 (lista de abajo) y `lector_ejecuta = true` en las diez. Si un md5 es distinto, o el lector ejecuta solo algunas, la migración se va a detener en su paso 0: avisar antes de seguir |
| 3 | Rama de prueba | `db/migraciones/1.3.0.sql`, el archivo completo, de una vez | `NOTICE: reportes 1.3.0 aplicado: 10 funciones a nombre de reportes_definidor.` y `NOTICE: Migración a reportes 1.3.0 aplicada. reportes_lector ejecuta 10 de 10 funciones.` Sin ningún `ERROR`. La comprobación del paso 6 ya ensayó en ese servidor que un rango sin límites se rechaza con SQLSTATE 22023 y que la historia entera se suma sin desbordar |
| 4 | Rama de prueba | `huella.sql` → `huella-despues.txt` y `diff` con la de antes; M1 a M4 de la migración; `db/verificacion/permisos_fuera_de_reportes.sql`; `db/verificacion/compras_contra_existencias.sql` | Huella idéntica (CA-2). Versión `1.3.0`. En las diez: los md5 de la 1.3.0 (lista de abajo), ruta `pg_catalog, pg_temp`, dueño `reportes_definidor`, `lector_ejecuta = true`, `publico_ejecuta = false`; `ventas` y `perdidas`, con cuatro parámetros. M3: las dos cuentas de cada función iguales y `sin_firmas_anteriores = true`. M4: `discrepancias_sin_valorar = 0` (si no es 0, hay un producto en un ciclo o a más de 32 niveles: avisar). Las mismas 11 líneas de permisos del definidor. `diferencias=0` en la comparación de `compras` con `existencias` |
| 5 | Rama de prueba | `db/rol-solo-lectura.sql` (ya pide las firmas nuevas) y sus comprobaciones V1 a V8 | Termina sin `ERROR`. Los tres `WARNING` de siempre: tablas temporales, objetos grandes y otras bases (vienen de PUBLIC). V2 y V6: 0 filas. V7: **diez** filas en `true` / `false`. Si se detiene, el mensaje dice qué encontró: no se corrige a mano, se avisa |
| 6 | Rama de prueba | Huella otra vez | Idéntica a la del paso 2 |
| 7 | Rama de prueba, Julio | Comparación con Audit App de §5 (`comparar_con_audit_app.py` con `RAMA_ESPERADA` de esta rama) | 0 diferencias en existencias (CA-3) y en día, semana, mes e historial (CA-4). `ventas`, `perdidas` y `resumen_diario` cambiaron de cuerpo: esta es la comprobación de que sus números no |
| 8 | Rama de prueba | `EXPLAIN (ANALYZE, BUFFERS)` de `registros_tardios.sql` y de `confirmadas_despues.sql` con la ventana de ayer, y de `resumen_por_dia.sql` y `para_revisar.sql` con los últimos 31 días (CA-9) | Anotar las cifras. En las dos primeras, la lectura de `ventas` y `perdidas` entrega solo lo que llegó en la ventana (pocas filas), no la historia. Todas, muy por debajo de 2 s |
| 9 | Producción, de día (el bar cerrado), con el OK de Julio | Pasos 2 a 6, en el mismo orden | Lo mismo que en la rama |
| 10 | GitHub | Fusionar el PR de la 1.3.0, **después** del paso 9 | El reporte del día siguiente sale igual que siempre |
| 11 | Neon | Borrar `prueba-reportes-1-3-0`; conservar el respaldo 7 días | |

**Huellas (md5 del cuerpo de cada función, `pg_catalog.md5(prosrc)`).**

| Función | 1.2.0 (partida) | 1.3.0 (final) |
| --- | --- | --- |
| `compras` | `1b8289458ac993de40e7f899e40b4c33` | igual |
| `corte_datos` | `6bb912e3f0d64aa15d5c6bcd936d9891` | igual |
| `existencias` | `a0bcaa805b9dfac08fcf6424035ae39b` | igual |
| `info` | `ae0e5199c7ca5b65253169a96e3c7991` | `f5f9870595f39b667c4be94c52a45091` |
| `normalizar` | `a29dce79e5a8bbcf0bbd8a46516fdb76` | igual |
| `para_revisar` | `48d18544ba2aedf1b9930958457c1ddb` | `766a15d6fd1df62f7dfbfe0a46cbf5cd` |
| `perdidas` | `893004cc8f74f207fe7311b6d1367c34` | `672fd206c9797288ed23dd88f0587aa5` |
| `productos` | `31b54daa15a0b40e3f586b23f2e5b0e0` | igual |
| `resumen_diario` | `402c0a388841df44621727f95a1b9b22` | `e9c9e00c614abeedd14cddc5beffc7e7` |
| `ventas` | `f2872a0608890b853c811f1904ab3b51` | `b71f88a4541c95e53fd1f69a415a44f2` |

**Si la migración se detiene**, no queda nada a medias (todo va en una transacción, también el borrado de las dos firmas anteriores) y el mensaje dice por qué: la base no está en 1.2.0 ni en 1.3.0 (una 1.1.0 pasa antes por §7.2), algún cuerpo no es el de la 1.2.0 publicada, falta o sobra una función, quien ejecuta no es el dueño, el lector ejecuta solo algunas de las diez, el servidor no rechaza un rango sin límites con el SQLSTATE esperado, o el texto llegó alterado (la comprobación final compara el md5 de los diez cuerpos con los del archivo).

**Reversión a 1.2.0.** `db/migraciones/1.3.0-reversion.sql`, con las mismas guardas: borra las `ventas` y `perdidas` de cuatro parámetros y deja las diez funciones de la 1.2.0, con los mismos md5 de la columna «partida». **Antes hay que volver atrás el código** (revertir el PR): las dos consultas del PDF diario fallan sin las firmas de cuatro parámetros. `db/rol-solo-lectura.sql` de esta versión pide las firmas nuevas: después de revertir no hace falta ejecutarlo (el lector conserva las diez) y, si se ejecuta, se detiene diciendo cuáles faltan.

**Texto para el informe.** Lo que Claude (chat) le devuelve a Julio después de cada aplicación, una vez por la rama de prueba y otra por producción. Solo números y estados, sin datos del negocio:

```
reportes 1.3.0 · <rama de prueba prueba-reportes-1-3-0 | producción> · <fecha y hora de Guatemala>
1. Partida: reportes 1.2.0; md5 de los diez cuerpos = los de la 1.2.0: <sí | no: cuáles>; el lector ejecutaba <10> de 10.
2. Migración: db/migraciones/1.3.0.sql aplicado entero, en una transacción. Sin ERROR.
   NOTICE: «reportes 1.3.0 aplicado: 10 funciones a nombre de reportes_definidor.»
   NOTICE: «Migración a reportes 1.3.0 aplicada. reportes_lector ejecuta 10 de 10 funciones.»
3. Después: info() = 1.3.0; md5 de los diez cuerpos = los de la 1.3.0: <sí | no: cuáles>;
   ruta pg_catalog, pg_temp, dueño reportes_definidor, lector ejecuta y PUBLIC no, en las diez: <sí | no>.
   ventas y perdidas con cuatro parámetros; sin las firmas anteriores: <sí | no>.
4. Huella de Audit App: antes = después: <idéntica | qué cambió>. Permisos del definidor: <11> líneas, las mismas.
5. Discrepancias sin valorar (M4): <0>. compras contra existencias(): diferencias=<0>.
6. rol-solo-lectura.sql: sin ERROR; V7 con diez filas en true / false; los tres WARNING de PUBLIC.
7. Tiempos: registros_tardios <X> ms (ventas entrega <n> filas); confirmadas_despues <Y> ms (perdidas entrega <n> filas);
   resumen_por_dia <Z> ms; para_revisar <W> ms.
8. Comparación con Audit App (Julio, solo en la rama): <0 diferencias | pendiente>.
Pendiente: <lo que falte, o «nada»>. Reversión disponible: db/migraciones/1.3.0-reversion.sql (antes, revertir el PR).
```

## 8. Riesgos

| Riesgo | Nivel | Mitigación |
| --- | --- | --- |
| Bloquear migraciones de Audit App | Alto | D2. Una lectura abierta sí las hace esperar: §2.1 (A16) |
| Un `migrate` de Audit App deja una función sin poder correr y `info()` no lo dice | Medio | Probar las funciones después de cada `migrate` (§2.1, A17) |
| Cambiar `factor_equivalencia` reescribe la historia en unidades base y existencias | Medio | Es lo mismo que hace Audit App; se documenta en la guía de entrega |
| Una corrección de `fecha` cambia días pasados | Bajo | Sale en «Para revisar»; el semanal y el mensual se recalculan al generarse |
| Lo registrado sin conexión llega tarde | Medio | `corte_datos` en cada PDF; D3 para faltantes |
| `fecha` no tiene índice (solo `ocurrido_en` y las FK) | Bajo | Volumen de un bar; se mide con CA-9 antes de pensar en índices |
| `creado_en` tampoco tiene índice: las consultas de ventana corta recorren la tabla de salidas aunque ya no armen su historia (A15, §7.3) | Bajo | Medido con 200 000 movimientos: 30 ms y 18 ms. Un índice sería una migración de Audit App, no de este proyecto |
| Más consultas despiertan más seguido el cómputo de Neon | Medio | Revisar el plan del cliente (CONTEXTO §7) |
