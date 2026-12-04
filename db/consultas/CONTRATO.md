# Contrato · consultas compartidas y herramientas del bot

| Campo | Valor |
| --- | --- |
| Versión del contrato | **1.3.0** (la que devuelve `reportes.info()`). Historial en §7. |
| Estado | Propuesto el 25/11/2026 para congelar. Después se cambia solo con un PR propio (`roadmap.md`). |
| Fuentes | 001 `plan.md` §3 y §4 · 003 `spec.md` §4 · `banco-preguntas.md` §10 |
| Lo cumplen | `db/reportes.sql` (funciones), `db/consultas/*.sql` (día 2), `reporte/` y `bot/src/herramientas/` |

Este archivo fija **firmas**: nombres, parámetros, columnas y tipos. No fija el SQL de adentro.
Lo que cambia respecto a las specs está marcado con **«Cambio»** y resumido en §6.

## 1. Reglas comunes

### 1.1 Parámetros de las consultas

- Se escriben `:nombre`, con `nombre` = `[a-z_][a-z0-9_]*`.
- Un `:nombre` es parámetro solo si **no** lo precede otro `:` ni una letra, dígito o `_`. Así `::date` es una conversión de tipo y no un parámetro. Expresión de referencia: `(?<![:\w]):([a-z_][a-z0-9_]*)`.
  - «Letra» y «dígito» son solo los de ASCII: `\w` es `[A-Za-z0-9_]`. Así es `\w` en JavaScript (sin la bandera `u`); en Python hay que compilar la expresión con `re.ASCII`, porque sin ella `\w` acepta también letras con tilde (`á`, `ñ`). Con esa bandera los dos traductores encuentran exactamente los mismos parámetros.
- Cada uso lleva su conversión explícita (`:desde::date`, `:producto_ids::bigint[]`), para que ningún cliente tenga que adivinar tipos.
- Un mismo nombre puede aparecer varias veces. En TypeScript todas sus apariciones van al mismo `$n`; en Python, a `%(nombre)s`.
- Las consultas **no** usan `%` (se busca con `strpos`, no con `LIKE`) ni llevan `:palabra` dentro de comentarios o textos. El traductor de Python duplica igualmente cualquier `%`.
- Cada archivo es **una sola sentencia** `SELECT` (puede empezar por `WITH`), sin `;` intermedios, y lee **solo** `reportes.*`.
- «Nulo» en la columna *Admite nulo* significa que se puede pasar `NULL`; si no lo dice, es obligatorio.

### 1.2 Tipos y cómo llegan a cada cliente

| Tipo SQL | Se usa para | Python (`psycopg`) | TypeScript (`pg`) |
| --- | --- | --- | --- |
| `date` | días | `datetime.date` | **Configurar el tipo 1082 como texto** (`'AAAA-MM-DD'`). Por defecto `pg` crea un `Date` a medianoche local y corre el día. |
| `timestamptz` | instantes | `datetime` con zona | `Date` (instante correcto; se muestra en `America/Guatemala`) |
| `numeric` | dinero, siempre con 2 decimales | `Decimal` | **texto** (`'575.00'`). No pasar por `number`. |
| `integer` | cantidades de una fila, factor, porcentajes | `int` | `number` |
| `bigint` | ids y sumas de cantidades | `int` | **texto** por defecto; convertir con `Number()` (ningún valor de este proyecto pasa de 2^53) |
| `bigint[]` | listas de ids | `list[int]` | `number[]` |
| `text`, `boolean`, `jsonb` | — | `str`, `bool`, `dict` | `string`, `boolean`, objeto |

- Dinero: quetzales con 2 decimales exactos. Ninguna pieza redondea ni suma dinero por su cuenta.
  - **Sin tope de tamaño (1.3.0, A11).** Es `numeric` sin precisión fija, redondeado a centavos con `round(…, 2)` (la mitad, hacia afuera). Hasta la 1.2.0 las funciones y las consultas lo convertían a `numeric(14,2)`: un importe de más de Q999 999 999 999.99, o un total que lo pasara al sumar, hacía fallar la consulta entera. Los valores que cabían salen idénticos, con sus dos decimales.
- Porcentajes: `integer`, redondeado en SQL (mitad hacia afuera). **Nulo significa «no comparable»**: el período anterior vale 0 o (1.3.0, A10) el porcentaje no cabe en `integer`. En los dos casos los importes de los dos períodos y su diferencia llegan completos; quien lo muestra omite el porcentaje y no dice por cuál de los dos motivos falta.
- Los totales que necesita una respuesta vienen **ya calculados** en columnas `total_*`, aunque el cliente recorte filas.

### 1.3 Normalización de texto para buscar

`nombre_busqueda`, `categoria_busqueda` y el `:texto` de `buscar_productos.sql` usan la misma función. En SQL está en un solo lugar, `reportes.normalizar(texto)`, y las consultas la llaman en vez de repetirla. Python y TypeScript la necesitan también (diccionario de sinónimos) y deben repetirla tal cual:

1. Cambiar cada carácter de `ORIGEN` por el de la misma posición en `DESTINO`; cualquier otro carácter queda igual.
2. Pasar a minúsculas **solo las letras de la A a la Z**. No se usa la conversión del idioma ni de la base, para que dé lo mismo en cualquier servidor.
3. Cambiar cada tramo de espacio, tabulador, salto de línea o retorno de carro por **un** espacio y quitar los de los extremos.

```
ORIGEN  = ÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇáàäâãéèëêíìïîóòöôõúùüûñç
DESTINO = AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc
```

Ejemplos: `Ron zacapà edicion` → `ron zacapa edicion` · `MARINERO PEQUEÑO` → `marinero pequeno` · `TACO DE  PUYASO` → `taco de puyaso`.

Quitar la «s» final de los plurales («gallos» → «gallo») es trabajo de quien llama (003 `plan.md` §4) y se aplica solo al texto buscado, nunca a `nombre_busqueda`.

`buscar_productos.sql` vuelve a pasar `:texto` por `reportes.normalizar()`: aplicarla dos veces no cambia nada, y así un cliente que normalice distinto no deja de encontrar productos.

### 1.4 Día, jornada y zona

- `fecha` es la columna `fecha` del registro (D1 = A). Todos los rangos `desde`–`hasta` filtran por `fecha` y son **inclusivos** en los dos extremos.
- `jornada` acompaña a `fecha`: con `hora_corte_jornada = 0` (hoy) es igual a `fecha`; con una hora de corte `h > 0` sería el día en `America/Guatemala` de `ocurrido_en` menos `h` horas. Pasar a filtrar por `jornada` (D1 = B) sube la versión mayor.
- El día de un **evento** (corrección, resolución de un faltante, confirmación) es el día calendario en `America/Guatemala` de su hora en el servidor.

### 1.5 Límites de calendario y la vía del historial (1.3.0, A18)

Cuatro entradas trabajan sobre un **calendario** y validan sus límites antes de leer nada: las consultas `resumen_por_dia.sql` (§3.5) y `ventas_por_dia.sql` (§3.16), que generan una fila por día, `resumen_por_semana.sql` (§3.18), que genera una por semana, y la función `reportes.para_revisar()` (§2.7), y con ella `para_revisar.sql` (§3.12). En las cuatro:

- `desde` y `hasta` son dos días de verdad: ni nulos ni `infinity` ni `-infinity`;
- `desde ≤ hasta`;
- como mucho **366 días** contando los dos extremos (`hasta − desde ≤ 365`), el mismo tope que el bot aplica a todo `periodo` (§4.4).

Si no se cumple, fallan con **SQLSTATE `22023`** (`invalid_parameter_value`) antes de restar las fechas, de generar la serie y de abrir ninguna tabla. El mensaje contiene siempre el texto fijo `reportes, rango de fechas no válido (días finitos, desde <= hasta y 366 días como máximo)` y **nunca** los valores recibidos ni datos de la base. Quien llama reconoce el error por el SQLSTATE; el texto es para quien lea el registro.

> Las funciones son `LANGUAGE sql` y las consultas, una sola sentencia: en SQL no existe `RAISE`. El error lo produce `pg_size_bytes()`, que rechaza con ese SQLSTATE un texto que no es un tamaño, por lo que Postgres antepone su propia frase (`invalid size: "…"`, o su traducción según el idioma del servidor) al texto fijo. Con un rango válido recibe `'0'` y no pasa nada.

Antes de la 1.3.0: con un límite nulo, `resumen_por_dia.sql` devolvía cero filas y `para_revisar()` solo lo abierto; con el rango al revés, cero filas; con más de 366 días, una fila por día sin tope; y con una fecha infinita, `resumen_por_dia.sql` fallaba con el error de la resta (SQLSTATE 22008). `ventas_por_dia.sql` hacía lo mismo que `resumen_por_dia.sql` hasta el 3/12/2026 (001 T43). Es un archivo de consulta: valida también contra una base anterior y no lleva migración.

**La vía del historial.** Lo que de verdad necesita «desde siempre» lo pide a las funciones que **no** generan un calendario, y que por eso siguen aceptando `-infinity` e `infinity`:

- `reportes.ventas()` y `reportes.perdidas()` con `desde = '-infinity'`: `registros_tardios.sql` (§3.15) y `confirmadas_despues.sql` (§3.10), porque un registro atrasado puede ser de cualquier día anterior. Desde la 1.3.0 la ventana de llegada va también a la función (§2.3), así que ya no arman toda la historia.
- `reportes.resumen_diario('-infinity', 'infinity')`: el primer día con datos del PDF a pedido (`reporte/datos.py`, `primer_dia()`). Devuelve una fila por día **con** movimientos, no un calendario.
- `reportes.compras('-infinity')`: todos los lotes (la comprobación final de `db/reportes.sql` y de las migraciones).

`resumen.sql`, `resumen_comparado.sql`, `perdidas.sql` y las consultas de ventas tampoco generan un calendario propio ni validan el tamaño del rango: lo limita quien llama (§4.4). El PDF a pedido, que es quien usa `ventas_por_dia.sql`, además no deja pasar de 92 días.

## 2. Funciones del esquema `reportes` (lo que leen las consultas)

Todas son `LANGUAGE sql STABLE SECURITY DEFINER`, con `SET search_path = pg_catalog, pg_temp`, cuerpo en texto y dueño `reportes_definidor`. El lector (`reportes_lector`) solo tiene `EXECUTE`, dado función por función.

**Ruta de búsqueda (1.1.0, auditoría A1 · A01).** El esquema temporal va nombrado y al final: si no se nombra, Postgres lo mira antes que `pg_catalog` para tablas y tipos. `public` no está en la ruta, así que dentro de las funciones toda tabla de Audit App se escribe `public.tabla` y toda función propia `reportes.función`; sin su esquema, la función no se puede crear. La comprobación final de `db/reportes.sql` y CA-8 exigen la ruta exacta en todas.

| Función | Devuelve |
| --- | --- |
| `reportes.info()` | 1 fila |
| `reportes.normalizar(texto text)` | Un `text`: el texto normalizado (§1.3). Nulo si recibe nulo. **Cambio: no estaba en 001 `plan.md` §3.** |
| `reportes.productos()` | 1 fila por producto (activos e inactivos) |
| `reportes.ventas(desde date, hasta date, llegada_desde timestamptz DEFAULT NULL, llegada_hasta timestamptz DEFAULT NULL)` | 1 fila por venta vigente. **1.3.0: dos parámetros opcionales** (§2.3) |
| `reportes.perdidas(desde date, hasta date, llegada_desde timestamptz DEFAULT NULL, llegada_hasta timestamptz DEFAULT NULL)` | 1 fila por merma o faltante confirmado. **1.3.0: dos parámetros opcionales** (§2.4) |
| `reportes.resumen_diario(desde date, hasta date)` | 1 fila por día con al menos una venta o una pérdida |
| `reportes.existencias()` | 1 fila por producto (base y derivados) |
| `reportes.para_revisar(desde date, hasta date, incluir_abiertos boolean DEFAULT true)` | 1 fila por elemento |
| `reportes.corte_datos()` | 1 fila |
| `reportes.compras(desde timestamptz)` | 1 fila por lote de compra con `creado_en > desde`. **1.2.0: nueva** (§2.9) |

### 2.1 `info()`

| Columna | Tipo | Regla |
| --- | --- | --- |
| `version` | `text` | Semver del contrato: `1.3.0` |
| `zona` | `text` | `America/Guatemala` |
| `hora_corte_jornada` | `integer` | `0` (D1 = A) |

### 2.2 `productos()`

| Columna | Tipo | Regla |
| --- | --- | --- |
| `producto_id` | `bigint` | |
| `nombre` | `text` | |
| `nombre_busqueda` | `text` | §1.3 |
| `categoria_id` | `bigint` | |
| `categoria` | `text` | |
| `activo` | `boolean` | |
| `es_derivado` | `boolean` | `producto_base_id` de Audit App no es nulo |
| `producto_base_id` | `bigint` | El de su base; **el propio id** si es base |
| `producto_base` | `text` | Nombre de su base; el propio si es base |
| `factor` | `integer` | `factor_equivalencia` si es derivado; `1` si es base |
| `precio_venta_actual` | `numeric` | Precio de hoy en el catálogo (no el de una venta pasada) |

### 2.3 `ventas(desde, hasta, llegada_desde, llegada_hasta)`

`tipo = 'venta'` y `fecha` entre `desde` y `hasta`.

**Límites de llegada (1.3.0, A15).** `llegada_desde` y `llegada_hasta` son opcionales (por defecto, nulos) y acotan además por `creado_en`, la hora en que el registro llegó al servidor: `llegada_desde ≤ creado_en < llegada_hasta` (incluye el inicio, excluye el fin). Un nulo es «sin ese límite»: `ventas(desde, hasta)`, con dos argumentos, devuelve lo mismo que siempre. No cambian el criterio del día, que sigue siendo `fecha` (§1.4): solo dejan fuera lo que no llegó en la ventana **antes** de armar las filas. Existen porque una función `SECURITY DEFINER` no se puede filtrar desde afuera: sin ellos, `registros_tardios.sql` traía todas las ventas de la historia para quedarse con las que llegaron ayer.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `movimiento_id` | `bigint` | |
| `fecha` | `date` | |
| `jornada` | `date` | §1.4 |
| `ocurrido_en` | `timestamptz` | Hora del equipo que registró |
| `creado_en` | `timestamptz` | Hora en que llegó al servidor |
| `producto_id` | `bigint` | Tal como se vendió |
| `producto` | `text` | |
| `categoria` | `text` | La del producto vendido |
| `producto_base_id` | `bigint` | Como en `productos()` |
| `producto_base` | `text` | |
| `cantidad` | `integer` | |
| `precio_unitario` | `numeric` | `precio_venta_unitario`; nulo si la venta no lo tiene |
| `importe` | `numeric` | `cantidad × precio_unitario`; `0.00` si el precio es nulo (igual que la suma de Audit App) |
| `costo_unitario` | `numeric` | `costo_unitario_snapshot` |
| `costo` | `numeric` | `cantidad × costo_unitario` |
| `unidades_base` | `bigint` | `cantidad × factor` (factor **actual**) |
| `registrado_por` | `text` | Nombre para mostrar; nulo si ya no hay usuario |
| `reloj_sospechoso` | `boolean` | |

### 2.4 `perdidas(desde, hasta, llegada_desde, llegada_hasta)`

`tipo = 'merma'`, o `tipo = 'ajuste'` con `cantidad > 0`; `fecha` entre `desde` y `hasta`. Los sobrantes (`ajuste` con `cantidad < 0`) no aparecen.

**Límites de llegada (1.3.0, A15).** Los mismos dos parámetros opcionales de `ventas()` (§2.3), sobre el `creado_en` del movimiento, que aquí es la columna `confirmado_en`.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `movimiento_id` | `bigint` | |
| `fecha` | `date` | En un faltante confirmado es la fecha **del conteo** (D3 = A) |
| `jornada` | `date` | §1.4 |
| `confirmado_en` | `timestamptz` | `creado_en` del movimiento: cuándo se confirmó (o se registró la merma) |
| `origen` | `text` | `merma` \| `faltante_confirmado` |
| `producto_id` | `bigint` | |
| `producto` | `text` | |
| `producto_base_id` | `bigint` | |
| `cantidad` | `integer` | |
| `costo_unitario` | `numeric` | `costo_unitario_snapshot` |
| `costo` | `numeric` | `cantidad × costo_unitario` |
| `motivo` | `text` | |
| `registrado_por` | `text` | |
| `discrepancia_id` | `bigint` | Nulo en mermas y en ajustes registrados a mano |
| `fecha_conteo` | `date` | Nulo si no hay conteo asociado |

### 2.5 `resumen_diario(desde, hasta)`

Se arma sumando `ventas()` y `perdidas()` del mismo rango: no tiene definiciones propias.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `fecha` | `date` | |
| `vendio` | `numeric` | Σ `importe` |
| `productos_vendidos` | `bigint` | Σ `cantidad` de las ventas (un cubetazo cuenta 1) |
| `costo` | `numeric` | Σ `costo` de las ventas |
| `perdida_mermas` | `numeric` | Σ `costo` con `origen = 'merma'` |
| `perdida_faltantes` | `numeric` | Σ `costo` con `origen = 'faltante_confirmado'` |
| `perdida` | `numeric` | `perdida_mermas + perdida_faltantes` |
| `ganancia` | `numeric` | `vendio − costo − perdida` |
| `lineas_venta` | `bigint` | Número de ventas |

### 2.6 `existencias()`

Misma regla que `Producto.stock_teorico()` sin argumentos (todo lo registrado hasta ahora, sin filtrar por `activo` ni por `tipo`).

| Columna | Tipo | Regla |
| --- | --- | --- |
| `producto_id` | `bigint` | |
| `producto` | `text` | |
| `categoria` | `text` | |
| `activo` | `boolean` | |
| `es_derivado` | `boolean` | |
| `producto_base_id` | `bigint` | Como en `productos()` |
| `existencias` | `bigint` | Base: compras − salidas propias − Σ(salidas de cada derivado × su factor actual). **Nulo en derivados.** |
| `alcanza_para` | `bigint` | Derivado: cociente entero de las existencias de su base entre el factor, redondeando hacia abajo también con negativos (el `//` de Python). Es exacto con cualquier tamaño: se calcula con `div` y `mod`, no con una división decimal (1.1.0, A13). Nulo en productos base y si el factor es 0. |
| `ultimo_conteo_fecha` | `date` | Último conteo físico del producto (por `fecha`, `ocurrido_en`, `id`). Nulo en derivados y si nunca se contó. |
| `ultimo_conteo_cantidad` | `integer` | |
| `ultimo_conteo_ocurrido_en` | `timestamptz` | |

**Columna nueva en 1.1.0 (A05), la última:** `con_compras`, de tipo `boolean`. Su producto base (el propio, si es base) tiene al menos un lote de compra con `cantidad > 0`. Se mira en los lotes; no se deduce de las existencias. Nunca es nula.

> Va descrita aquí y no como fila de la tabla a propósito: `bot/pruebas/campos.test.ts` exige que cada columna de estas tablas tenga un tipo en `bot/src/campos.ts`, y el PR de las correcciones de A1 no toca `bot/`. Ninguna consulta le entrega `con_compras` al bot (`existencias.sql` la devuelve como `con_inventario`). Cuando el bot la clasifique (`con_compras: "otro"`), pasa a ser la última fila de la tabla.

`stock_teorico()` de Audit App = `coalesce(existencias, alcanza_para)`.

### 2.7 `para_revisar(desde, hasta, incluir_abiertos)`

Devuelve los elementos cuyo `dia` está entre `desde` y `hasta` y, si `incluir_abiertos`, además todos los que tienen `abierto = true`, sin importar su día.

**Límites (1.3.0, A18).** `desde` y `hasta` cumplen §1.5 o la función falla con SQLSTATE `22023` antes de leer nada, también cuando solo se piden los abiertos. `incluir_abiertos` nulo sigue valiendo `true`.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `tipo` | `text` | Ver la tabla de abajo |
| `dia` | `date` | Día al que pertenece el elemento |
| `momento` | `timestamptz` | Instante del hecho |
| `producto` | `text` | |
| `cantidad` | `integer` | |
| `monto` | `numeric` | Nulo donde no aplica y, en una discrepancia, si no se pudo valorar (ver «Costo promedio») |
| `quien` | `text` | Nombre para mostrar |
| `motivo` | `text` | Lo que escribió la persona |
| `detalle` | `jsonb` | Solo las claves listadas abajo |
| `referencia` | `text` | `correccion:<id>`, `discrepancia:<id>`, `movimiento:<id>`, `compra:<id>` o `conteo:<id>` |
| `abierto` | `boolean` | `true` mientras nadie lo haya revisado |

| `tipo` | Origen | `dia` | `momento` | `cantidad` | `monto` | `quien` | `motivo` | `abierto` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `venta_eliminada` | corrección `eliminacion` de una venta | día de la corrección | hora de la corrección | la de la venta borrada | `cantidad × precio_venta_unitario` | quien la borró | motivo escrito | no |
| `registro_eliminado` | corrección `eliminacion` de otra cosa (merma, ajuste, compra, conteo) | ídem | ídem | la del registro, si la tiene | merma o faltante confirmado (ajuste con `cantidad > 0`): `cantidad × costo_unitario_snapshot`; otros: nulo | ídem | ídem | no |
| `registro_editado` | corrección `edicion` | ídem | ídem | la de **antes** del cambio | nulo | quien lo cambió | ídem | no |
| `faltante_sin_revisar` | discrepancia `pendiente` con diferencia vigente < 0 | fecha del conteo | hora del conteo | unidades que faltan | `cantidad × costo promedio` | quien contó | nulo | **sí** |
| `sobrante_sin_revisar` | discrepancia `pendiente` con diferencia vigente > 0 | ídem | ídem | unidades que sobran | `cantidad × costo promedio` | ídem | nulo | **sí** |
| `revisar_de_nuevo` | discrepancia `pendiente` con `requiere_revision` | ídem | ídem | valor absoluto de la diferencia vigente | `cantidad × costo promedio` | ídem | nulo | **sí** |
| `faltante_descartado` | discrepancia `descartada` con diferencia **vigente** < 0 (**cambio, revisión del PR #2**: antes era la original) | día de `resuelta_en` | `resuelta_en` | unidades que faltaban según la vigente | `cantidad × costo promedio` | quien la descartó | nota | no |
| `faltante_reducido` | discrepancia `resuelta` con `0 ≤ cantidad_confirmada < −diferencia` | ídem | ídem | unidades que faltaban | `(faltaban − confirmadas) × costo promedio`: lo que quedó sin contar | quien la resolvió | nota | no |
| `reloj_mal_puesto` | `reloj_sospechoso` en salidas, compras o conteos | `fecha` del registro | `creado_en` (servidor) | la del registro | nulo | quien lo registró | nulo | no |

- **Diferencia vigente** = `diferencia_recalculada` si existe; si no, `diferencia`.
- **Costo promedio** = el de `Producto.costo_promedio(hasta_fecha = fecha del conteo)`: Σ(`cantidad × costo_unitario`) ÷ Σ `cantidad` de las compras del producto con `fecha ≤` la del conteo, a 2 decimales con el mismo redondeo de Audit App (mitad al par); `0.00` si no hay compras.
- Una discrepancia pendiente con `requiere_revision` aparece **dos veces** (como faltante o sobrante sin revisar y como `revisar_de_nuevo`), con la misma `referencia`. Si al recalcular quedó en 0, solo aparece como `revisar_de_nuevo`.
- Un faltante resuelto con `cantidad_confirmada = 0` («revisado, no hay nada que ajustar») cuenta como `faltante_reducido`.
- Las notas automáticas (`accion = 'nota'`) no aparecen.
- **Cambio (revisión del PR #2).** `faltante_descartado` usa la diferencia vigente porque `descartar_discrepancia()` de Audit App no borra `diferencia_recalculada`: un faltante de 3 recalculado a 0 y luego descartado no aparece. En su `detalle`, `diferencia` sigue siendo la original (no se pidió cambiarla).
- **Producto base de un derivado (1.3.0, A14).** Se sube por `producto_base` hasta el producto que ya no tiene base, como máximo **32 niveles**, y se detecta un ciclo (A → B → A). Audit App no deja encadenar derivados: en datos válidos hay 1 nivel. Hasta la 1.2.0 el tope era 5 y, pasado el tope o dentro de un ciclo, la discrepancia se valoraba con las compras del propio derivado: casi siempre Q0.00, como si no valiera nada.
- **Valoración desconocida (1.3.0, A14).** Si la cadena no llega a su producto base (más de 32 niveles o un ciclo), el costo promedio no se conoce: `monto` y `detalle.costo_unitario` salen **nulos** en los cinco tipos de discrepancia. La fila sale igual, con su cantidad. No es lo mismo que un producto base **sin compras**, que sigue valiendo `0.00`. `para_revisar.sql` ya ordena los montos nulos al final de su prioridad, y el PDF y el bot ya escribían la frase sin monto cuando es nulo.
- Un dato dañado dentro de una corrección (una cantidad que no es número, por ejemplo) deja nulos `cantidad` y `monto`; nunca hace fallar la función.
- **Correcciones de un conteo (1.1.0, A06).** Audit App guarda la cantidad de un conteo como `cantidad_contada`. En las correcciones de `ConteoFisico` se lee como `cantidad` en `antes` y en `despues`: la columna `cantidad`, el `detalle` y `cambios` la muestran igual que en una venta o una compra (editar un conteo de 8 a 5 da `cantidad = 8` y `cambios = ["cantidad"]`).
- **Clase de valor de cada clave del detalle (1.1.0, A07).** `tipo`, `fecha`, `producto_nombre` y `registrado_por_username` solo admiten un texto; `cantidad`, solo un número; `precio_venta_unitario` y `costo_unitario_snapshot`, un número o un texto con forma de número (Audit App guarda los precios como texto, `"35.00"`). Cualquier otro valor (un objeto, una lista, un texto donde va un número) sale como nulo en `antes` y `despues`, y la columna `producto` no se arma con él. Las demás claves de la corrección se conservan.
- **Cantidad de una corrección (1.1.0, A12).** La columna `cantidad` toma cualquier entero que quepa en `integer` (de −2 147 483 648 a 2 147 483 647). Fuera de ese rango, o si no es un entero, queda nula.
- **`faltante_reducido` no dice quién redujo (A09).** Compara lo confirmado con la diferencia del conteo **original**. Si antes de resolver llegaron registros atrasados y la diferencia se recalculó, la «reducción» puede venir de ese recálculo y no de una decisión de quien lo cerró; Audit App borra la diferencia recalculada al resolver, así que la base no distingue los dos casos. Las frases que usen este tipo dicen lo que faltaba y lo que se confirmó al cerrarlo y, aparte, quién lo cerró. La regla no cambia en 1.1.0.

Claves de `detalle`:

| Tipos | Claves |
| --- | --- |
| Correcciones | `registro` (`venta` \| `merma` \| `ajuste` \| `salida` \| `compra` \| `conteo` \| `otro`), `antes` (objeto), y en ediciones `despues` (objeto) y `cambios` (lista de claves que cambiaron). `antes` y `despues` solo copian: `tipo`, `fecha`, `cantidad`, `precio_venta_unitario`, `costo_unitario_snapshot`, `producto_nombre`, `registrado_por_username`. |
| Discrepancias | `fecha_conteo`, `contado`, `diferencia` (la vigente en pendientes; la original en cerradas), `costo_unitario` (texto con 2 decimales, como los precios de las correcciones; nulo si la valoración es desconocida); además `diferencia_original` en `revisar_de_nuevo` y `cantidad_confirmada` en `faltante_reducido` |
| `reloj_mal_puesto` | `registro` (`venta` \| `merma` \| `ajuste` \| `compra` \| `conteo`), `ocurrido_en`, `creado_en` |

### 2.8 `corte_datos()`

| Columna | Tipo | Regla |
| --- | --- | --- |
| `ultimo_en_servidor` | `timestamptz` | El mayor entre `max(creado_en)` de salidas, compras y conteos, `max(fecha)` de correcciones y `max(resuelta_en)` de las discrepancias. Nulo si no hay nada. **1.1.0 (A08):** se agrega `resuelta_en`, porque descartar o confirmar un faltante sale en `para_revisar` y, sin esto, el corte podía quedar antes de algo que el mismo reporte muestra. |
| `ultimo_ocurrido_en` | `timestamptz` | `max(ocurrido_en)` de salidas, compras y conteos, **sin** los que tienen `reloj_sospechoso` |

### 2.9 `compras(desde)` — **1.2.0: nueva**

Una fila por lote de compra que llegó al servidor **después** de `desde` (`creado_en > desde`, sin incluirlo), de cualquier producto, activo o no. Con `desde` nulo no devuelve filas. La pidió el aviso de inventario bajo (006, plan §1): `existencias_despues` es su referencia.

Columnas, en este orden:

| Columna | Tipo | Regla |
| --- | --- | --- |
| `lote_id` | `bigint` | |
| `producto_id` | `bigint` | El producto del lote, tal como se registró |
| `producto_base_id` | `bigint` | Como en `productos()` (§2.2) |
| `producto_base` | `text` | Como en `productos()` (§2.2) |
| `cantidad_base` | `bigint` | La cantidad del lote en unidades de su producto base (`cantidad × factor` actual; en un producto base, la cantidad tal cual) |
| `ocurrido_en` | `timestamptz` | Hora del equipo que registró el lote |
| `creado_en` | `timestamptz` | Hora en que llegó al servidor. Es por la que filtra `desde` |
| `existencias_despues` | `bigint` | Lo que había del producto base justo después del lote |

**Cómo se calcula `existencias_despues`.** Es la regla de `existencias()` (§2.6) cortada en el instante del lote:

- suman los lotes del producto base con (`ocurrido_en`, `id`) menor o igual que los del lote: dos lotes con el mismo `ocurrido_en` se ordenan por `id`, y el propio lote ya está sumado;
- restan todas las salidas (ventas, mermas y ajustes, con su signo) con `ocurrido_en` menor o igual que el del lote: las del producto base y las de cada derivado directo por su factor **actual**. Una salida con el mismo `ocurrido_en` que el lote ya está descontada.

Con esto, si después del lote no hay más compras ni salidas del producto ni de sus presentaciones, `existencias_despues` es igual a `existencias().existencias` de su base.

- **Lote de un derivado.** Audit App no deja registrarlo (`LoteCompra.clean()`), y ni `stock_teorico()` ni `existencias()` lo suman a su base. Si existiera, su fila sale con `cantidad_base = cantidad × factor`, pero `existencias_despues` es lo que tenía la base en ese instante, **sin** ese lote: así cuadra con lo que después dirá `existencias()`.
- **Nula** solo si el producto base del lote es a su vez un derivado (Audit App no deja encadenarlos): `existencias()` tampoco le da existencias a esa base.
- Los registros con el reloj adelantado (`reloj_sospechoso`) cuentan con la hora que traen, igual que en `existencias()` cuentan siempre.
- Solo se recorre la historia de los productos base que tienen un lote nuevo: sin lotes nuevos no se lee ninguna salida.

## 3. Consultas compartidas (`db/consultas/*.sql`)

### 3.1 `info.sql` — **Cambio: nueva**

Sin parámetros. Una fila con las columnas de §2.1. Es lo que cada pieza lee para comprobar la versión antes de trabajar (001 R6; §5).

### 3.2 `corte.sql`

Sin parámetros. Una fila.

| Columna | Tipo |
| --- | --- |
| `ultimo_en_servidor` | `timestamptz` |
| `ultimo_ocurrido_en` | `timestamptz` |
| `zona` | `text` |

### 3.3 `resumen.sql`

| Parámetro | Tipo |
| --- | --- |
| `:desde` | `date` |
| `:hasta` | `date` |

Siempre **una** fila; con ceros si no hubo movimientos.

| Columna | Tipo |
| --- | --- |
| `desde`, `hasta` | `date` |
| `vendio` | `numeric` |
| `productos_vendidos` | `bigint` |
| `costo` | `numeric` |
| `perdida_mermas` | `numeric` |
| `perdida_faltantes` | `numeric` |
| `perdida` | `numeric` |
| `ganancia` | `numeric` |
| `lineas_venta` | `bigint` |
| `dias_con_datos` | `integer` |

### 3.4 `resumen_comparado.sql`

| Parámetro | Tipo |
| --- | --- |
| `:desde`, `:hasta` | `date` |
| `:desde_ant`, `:hasta_ant` | `date` |

Siempre **una** fila. Para cada medida `m` de `vendio`, `productos_vendidos`, `costo`, `perdida` y `ganancia` hay cuatro columnas:

| Columna | Tipo | Regla |
| --- | --- | --- |
| `m` | como en §3.3 | Período pedido |
| `m_ant` | ídem | Período anterior |
| `m_dif` | ídem | `m − m_ant` |
| `m_pct` | `integer` | `round(100 × m_dif ÷ abs(m_ant))`; **nulo («no comparable») si `m_ant = 0` o si no cabe en `integer`** |

Además: `desde`, `hasta`, `desde_ant`, `hasta_ant` (`date`), `perdida_mermas`, `perdida_faltantes` (`numeric`), `lineas_venta` (`bigint`), `dias_con_datos` y `dias_con_datos_ant` (`integer`).

**Porcentajes extremos (1.3.0, A10).** Un porcentaje menor que −2 147 483 648 o mayor que 2 147 483 647 (después de redondear) sale nulo, igual que con el anterior en 0. Antes hacía fallar la consulta entera con SQLSTATE 22003: de Q0.01 a Q250 000.00 son 2 499 999 900 %. Las columnas `m`, `m_ant` y `m_dif` de esa medida y todas las demás de la fila salen igual que siempre. Para distinguir los dos motivos basta mirar `m_ant`.

### 3.5 `resumen_por_dia.sql`

| Parámetro | Tipo |
| --- | --- |
| `:desde`, `:hasta` | `date` |

Una fila por **cada día calendario** del rango, en orden de `fecha`. **1.3.0 (A18):** `:desde` y `:hasta` cumplen §1.5 (dos días finitos, `desde ≤ hasta`, 366 días como máximo) o la consulta falla con SQLSTATE `22023`.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `fecha` | `date` | |
| `con_datos` | `boolean` | Falso si ese día no tuvo ventas ni pérdidas (entonces lo demás va en cero) |
| `vendio`, `costo`, `perdida_mermas`, `perdida_faltantes`, `perdida`, `ganancia` | `numeric` | |
| `productos_vendidos`, `lineas_venta` | `bigint` | |
| `mejor_dia` | `boolean` | **Nueva (3/12/2026, A4b-16).** El día que más vendió (`vendio`) entre los que tuvieron ventas (`lineas_venta > 0`). Con empate, el más antiguo. Ninguno si no hubo ventas en el rango |
| `peor_dia` | `boolean` | **Nueva.** El que menos vendió entre esos, si fueron dos o más. Con empate, el más antiguo: si todos vendieron lo mismo, es el mismo día que `mejor_dia` |
| `sin_ventas` | `boolean` | **Nueva.** `lineas_venta = 0`. No es lo contrario de `con_datos`: un día con pérdidas y sin ventas tiene datos y no tuvo ventas |
| `dias_sin_ventas` | `bigint` | **Nueva.** Cuántos días del rango tienen `sin_ventas`. Igual en cada fila |

Las cuatro columnas nuevas van al final. Son lo que el PDF escribe como «Mejor día», «Peor día» y «N días sin ventas registradas», y el día que resalta en el gráfico: quien lo dibuja no compara importes ni cuenta filas (001 R1).

### 3.6 `ventas_por_producto.sql` — **Cambio: se agrega `:orden`**

| Parámetro | Tipo | Admite nulo | Regla |
| --- | --- | --- | --- |
| `:desde`, `:hasta` | `date` | | |
| `:orden` | `text` | | `mas` \| `menos` |
| `:limite` | `integer` | Nulo = sin límite | ≥ 1 |

- `mas`: productos con al menos una venta en el rango, tal como se vendieron (un cubetazo es un cubetazo); orden `importe` ↓, `cantidad` ↓, `producto` ↑.
- `menos`: productos **activos**, incluidos los que no vendieron nada; orden `importe` ↑, `cantidad` ↑, `producto` ↑.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `puesto` | `bigint` | 1, 2, 3… en el orden pedido |
| `producto_id` | `bigint` | |
| `producto` | `text` | |
| `categoria` | `text` | |
| `activo`, `es_derivado` | `boolean` | |
| `producto_base_id` | `bigint` | |
| `producto_base` | `text` | |
| `factor` | `integer` | |
| `cantidad` | `bigint` | Unidades tal como se vendieron |
| `unidades_base` | `bigint` | |
| `importe`, `costo` | `numeric` | |
| `total_productos` | `bigint` | Filas antes de aplicar `:limite` |
| `total_cantidad` | `bigint` | Suma antes de aplicar `:limite` |
| `total_importe` | `numeric` | Ídem |
| `ganancia` | `numeric` | Importe menos costo de lo vendido **con costo registrado**. Nula si ninguna línea vendida lo tiene; 0.00 sin ventas. No resta pérdidas |
| `lineas_sin_costo` | `bigint` | Líneas de venta sin costo registrado (costo nulo): no entran en la ganancia |
| `total_costo`, `total_ganancia` | `numeric` | Suma antes de aplicar `:limite`, con las mismas reglas |
| `total_lineas_sin_costo` | `bigint` | Ídem |

Las cinco últimas, del cambio 24 (§6). La ganancia del negocio es la de `resumen.sql`, que resta las pérdidas (§3.3).

### 3.7 `ventas_unidades_base.sql`

| Parámetro | Tipo | Regla |
| --- | --- | --- |
| `:desde`, `:hasta` | `date` | |
| `:producto_base_ids` | `bigint[]` | Ids de productos **base**. El id de un derivado no devuelve nada: la herramienta `ventas` lleva cada id a su base (§4.4). |

Por cada base pedido que exista: una fila por **presentación** (el propio base y cada derivado activo o con ventas en el rango), aunque su cantidad sea 0. Orden: `producto_base`, `es_derivado`, `producto`.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `producto_base_id` | `bigint` | |
| `producto_base` | `text` | |
| `producto_id` | `bigint` | La presentación |
| `producto` | `text` | |
| `es_derivado` | `boolean` | |
| `factor` | `integer` | |
| `cantidad` | `bigint` | De esa presentación |
| `unidades_base` | `bigint` | `cantidad × factor` |
| `importe` | `numeric` | |
| `base_unidades` | `bigint` | Total del producto base (todas sus presentaciones) |
| `base_importe` | `numeric` | Ídem |
| `costo` | `numeric` | De esa presentación |
| `ganancia` | `numeric` | Importe menos costo de lo vendido **con costo registrado**. Nula si ninguna línea vendida lo tiene; 0.00 sin ventas. No resta pérdidas |
| `lineas_sin_costo` | `bigint` | Líneas de venta sin costo registrado (costo nulo): no entran en la ganancia |
| `base_costo`, `base_ganancia` | `numeric` | Total del producto base, con las mismas reglas |
| `base_lineas_sin_costo` | `bigint` | Ídem |

Nunca se suman productos base distintos: no hay total general.

### 3.8 `ventas_por_categoria.sql` — **Cambio: varias categorías y `:limite`**

| Parámetro | Tipo | Admite nulo | Regla |
| --- | --- | --- | --- |
| `:desde`, `:hasta` | `date` | | |
| `:categoria_ids` | `bigint[]` | | Categoría del producto **tal como se vendió** (por eso «cervezas» pide Cervezas + Cubetazos) |
| `:limite` | `integer` | Nulo = sin límite | |

Una fila por producto con ventas en el rango; orden `importe` ↓, `producto` ↑. Sin filas = no se vendió nada.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `categoria_id` | `bigint` | |
| `categoria` | `text` | |
| `producto_id`, `producto_base_id` | `bigint` | |
| `producto`, `producto_base` | `text` | |
| `es_derivado` | `boolean` | |
| `factor` | `integer` | |
| `cantidad`, `unidades_base` | `bigint` | |
| `importe` | `numeric` | |
| `categoria_cantidad`, `categoria_unidades_base` | `bigint` | Total de esa categoría |
| `categoria_importe` | `numeric` | Ídem |
| `total_cantidad`, `total_unidades_base`, `total_productos` | `bigint` | Total de todas las categorías pedidas, antes de `:limite` |
| `total_importe` | `numeric` | Ídem |
| `costo` | `numeric` | |
| `ganancia` | `numeric` | Importe menos costo de lo vendido **con costo registrado**. Nula si ninguna línea vendida lo tiene; 0.00 sin ventas. No resta pérdidas |
| `lineas_sin_costo` | `bigint` | Líneas de venta sin costo registrado (costo nulo): no entran en la ganancia |
| `categoria_costo`, `categoria_ganancia` | `numeric` | Total de esa categoría, con las mismas reglas |
| `categoria_lineas_sin_costo` | `bigint` | Ídem |
| `total_costo`, `total_ganancia` | `numeric` | Total de todas las categorías pedidas, antes de `:limite` |
| `total_lineas_sin_costo` | `bigint` | Ídem |

### 3.9 `perdidas.sql`

| Parámetro | Tipo |
| --- | --- |
| `:desde`, `:hasta` | `date` |

Una fila por pérdida; orden `costo` ↓, `movimiento_id` ↑. Sin filas = no hubo pérdidas.

| Columna | Tipo |
| --- | --- |
| `movimiento_id`, `producto_id`, `discrepancia_id` | `bigint` |
| `fecha`, `fecha_conteo` | `date` |
| `origen`, `producto`, `motivo`, `registrado_por` | `text` |
| `cantidad` | `integer` |
| `costo_unitario`, `costo` | `numeric` |
| `confirmado_en` | `timestamptz` |
| `total_mermas`, `total_faltantes`, `total_perdida` | `numeric` |
| `total_filas` | `bigint` |

### 3.10 `confirmadas_despues.sql` (D3)

| Parámetro | Tipo |
| --- | --- |
| `:desde_evento`, `:hasta_evento` | `date` |

Faltantes confirmados cuyo **día de confirmación** (Guatemala) cae en la ventana y cuya `fecha` es **anterior a `:desde_evento`**: pérdidas que ya están sumadas en un día anterior al del reporte. Orden: `confirmado_en` ↑.

**1.3.0 (A15): ya no lee toda la historia.** Le pasa a `reportes.perdidas()` los límites de llegada (§2.4): desde la medianoche de Guatemala del día anterior a `:desde_evento` hasta la del segundo día después de `:hasta_evento`. El día de margen a cada lado es a propósito: el criterio sigue siendo el día de confirmación, que la consulta decide igual que antes. Mismas columnas y mismas filas. Necesita reportes 1.3.0.

| Columna | Tipo |
| --- | --- |
| `movimiento_id`, `producto_id`, `discrepancia_id` | `bigint` |
| `fecha`, `fecha_conteo`, `dia_confirmado` | `date` |
| `confirmado_en` | `timestamptz` |
| `producto`, `registrado_por` | `text` |
| `cantidad` | `integer` |
| `costo` | `numeric` |
| `total_costo` | `numeric` |

### 3.11 `existencias.sql` — **Cambio: varias categorías, `:orden` y `:limite`**

| Parámetro | Tipo | Admite nulo | Regla |
| --- | --- | --- | --- |
| `:producto_ids` | `bigint[]` | Sí | |
| `:categoria_ids` | `bigint[]` | Sí | |
| `:orden` | `text` | Sí | `menos` \| `mas` |
| `:limite` | `integer` | Sí | |

- Filtro: sin `:producto_ids` ni `:categoria_ids`, todos los productos; con alguno, los que estén en cualquiera de las dos listas.
- Una lista **vacía** (`{}`) no es lo mismo que nulo: no coincide con nada. Con `:producto_ids = {}` y `:categoria_ids` nulo, el resultado no tiene filas.
- Con `:orden` nulo: base y derivados, orden `categoria`, `producto`.
- Con `:orden`: **solo productos base, activos y con al menos una compra registrada** (`con_inventario`), por `existencias` ↑ (`menos`) o ↓ (`mas`). Es la lista de «qué se está acabando».
- `con_inventario` es la columna `con_compras` de `reportes.existencias()` (§2.6). **1.1.0 (A05):** antes se deducía de existencias + ventas + pérdidas de toda la historia, y un producto sin compras con un sobrante confirmado salía como si llevara inventario. Una compra registrada es un lote con `cantidad > 0`.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `producto_id`, `producto_base_id` | `bigint` | |
| `producto`, `categoria`, `producto_base` | `text` | |
| `activo`, `es_derivado` | `boolean` | |
| `factor` | `integer` | |
| `con_inventario` | `boolean` | Su producto base tiene al menos una compra registrada (un lote con `cantidad > 0`): `con_compras` de §2.6 |
| `existencias` | `bigint` | Nulo en derivados (§2.6) |
| `existencias_base` | `bigint` | Las de su producto base (en un base, las propias) |
| `alcanza_para` | `bigint` | Solo en derivados |
| `ultimo_conteo_fecha` | `date` | El de su producto base |
| `ultimo_conteo_cantidad` | `integer` | Ídem |
| `ultimo_conteo_ocurrido_en` | `timestamptz` | Ídem |
| `total_existencias` | `bigint` | Σ `existencias` de los productos **base** del resultado, antes de `:limite` |
| `total_filas` | `bigint` | Filas antes de `:limite` |

### 3.12 `para_revisar.sql` — **Cambio: `:dia` pasa a `:desde` y `:hasta`**

| Parámetro | Tipo |
| --- | --- |
| `:desde`, `:hasta` | `date` |

Elementos con `dia` en el rango **y** todos los que siguen abiertos. El PDF diario pasa el mismo día en los dos; el bot, los últimos 7 días. `:desde` y `:hasta` cumplen §1.5 (1.3.0, A18): si no, falla con SQLSTATE `22023`.

Columnas: las 11 de §2.7, más:

| Columna | Tipo | Regla |
| --- | --- | --- |
| `prioridad` | `integer` | 1 borrados y cambios · 2 descartados y reducidos · 3 faltantes y sobrantes sin revisar · 4 revisar de nuevo · 5 reloj mal puesto |
| `orden` | `bigint` | 1, 2, 3…: por `prioridad`, luego `monto` ↓ (nulos al final), luego `momento` ↓ |
| `total_filas` | `bigint` | |

### 3.13 `buscar_productos.sql`

| Parámetro | Tipo | Regla |
| --- | --- | --- |
| `:texto` | `text` | Ya normalizado (§1.3). Vacío = sin resultados. |

Coincide un producto cuando **todas** las palabras de `reportes.normalizar(:texto)` están dentro de su `nombre_busqueda`, en cualquier orden (cada palabra puede ser solo una parte de una palabra del nombre). Hasta **10** filas; orden: `coincidencia`, activos antes que inactivos, `nombre` y, para desempatar, `producto_id`.

`coincidencia` es el primero de estos niveles que se cumple, comparando el texto ya normalizado con `nombre_busqueda`:

| Nivel | Se cumple cuando | Ejemplo con «gallo» |
| --- | --- | --- |
| `exacta` | El nombre es igual al texto | `gallo` |
| `prefijo` | El nombre empieza con el texto (como cadena: no hace falta que termine en una palabra completa) | `gallo lata`, `gallos` |
| `palabra` | Cada palabra del texto es una palabra completa del nombre, en cualquier orden | `cubetazo gallo` |
| `contiene` | Todo lo demás que coincide: alguna palabra del texto es solo una parte de una palabra del nombre | `cubeta gallos` |

| Columna | Tipo | Regla |
| --- | --- | --- |
| `producto_id`, `categoria_id`, `producto_base_id` | `bigint` | |
| `nombre`, `categoria`, `producto_base` | `text` | |
| `activo`, `es_derivado` | `boolean` | |
| `factor` | `integer` | |
| `precio_venta_actual` | `numeric` | Ampliación del banco §10 |
| `coincidencia` | `text` | `exacta` \| `prefijo` \| `palabra` \| `contiene` |

### 3.14 `categorias.sql` — **Cambio: nueva**

Sin parámetros. Una fila por categoría con al menos un producto; orden `categoria`. La usan las herramientas para pasar de nombre de categoría a `categoria_ids`.

| Columna | Tipo |
| --- | --- |
| `categoria_id` | `bigint` |
| `categoria` | `text` |
| `categoria_busqueda` | `text` |
| `productos`, `productos_activos` | `bigint` |

### 3.15 `registros_tardios.sql` — **Cambio: nueva (25/11/2026)**

| Parámetro | Tipo |
| --- | --- |
| `:antes_de` | `date` |
| `:desde_registro`, `:hasta_registro` | `timestamptz` |

Ventas y mermas con `fecha` **anterior** a `:antes_de` cuyo `creado_en` cae en `[:desde_registro, :hasta_registro)`. Lee `reportes.ventas` y `reportes.perdidas` (solo `origen = 'merma'`: los faltantes confirmados después ya los cubre §3.10) desde el inicio del historial hasta `:antes_de − 1`. Una fila por `tipo`, `fecha` y `registrado_por`. Orden: `monto` ↓, luego `fecha`, `tipo` y `registrado_por`.

**1.3.0 (A15): ya no lee toda la historia.** La ventana `[:desde_registro, :hasta_registro)` se pasa también a las dos funciones como límites de llegada (§2.3 y §2.4), que la aplican en la tabla antes de armar las filas. La fecha sigue yendo desde el inicio del historial: un registro atrasado puede ser de cualquier día anterior. Mismas columnas y mismas filas. Necesita reportes 1.3.0.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `tipo` | `text` | `venta` o `merma` |
| `fecha` | `date` | Día al que pertenecen los registros |
| `registrado_por` | `text` | |
| `registros` | `bigint` | Cuántas filas |
| `cantidad` | `bigint` | Suma de unidades, tal como se registraron |
| `monto` | `numeric` | Venta: suma de `importe`. Merma: suma de `costo` |
| `primero`, `ultimo` | `timestamptz` | `creado_en` mínimo y máximo del grupo |

### 3.16 `ventas_por_dia.sql` — **Cambio: nueva (2/12/2026)**

| Parámetro | Tipo | Admite nulo | Regla |
| --- | --- | --- | --- |
| `:desde`, `:hasta` | `date` | | |
| `:producto_base_ids` | `bigint[]` | Sí | Ids de productos **base**, con todas sus presentaciones (§3.7). El id de un derivado no coincide con nada |
| `:categoria_ids` | `bigint[]` | Sí | Categoría del producto **tal como se vendió** (§3.8) |

Una fila por **cada día calendario** del rango, en orden de `fecha`; un día sin ventas va en cero. `:desde` y `:hasta` cumplen §1.5 (001 T43): dos días finitos, `desde ≤ hasta` y 366 días como máximo, o la consulta falla con SQLSTATE `22023` antes de leer ninguna tabla. Se pasa **una** de las dos listas y la otra nula. Con las dos nulas no coincide nada y todos los días salen en cero: para el total del negocio está `resumen_por_dia.sql` (§3.5).

Columnas, en este orden:

| Columna | Tipo | Regla |
| --- | --- | --- |
| `fecha` | `date` | |
| `cantidad` | `bigint` | Unidades tal como se vendieron (un cubetazo cuenta 1) |
| `unidades_base` | `bigint` | `cantidad × factor` |
| `importe` | `numeric` | |
| `total_cantidad`, `total_unidades_base` | `bigint` | La suma de todo el rango, repetida en cada fila |
| `total_importe` | `numeric` | Ídem |
| `mejor_dia` | `boolean` | **Nueva (3/12/2026, A4b-16), la última.** El día de mayor `importe`, si es mayor que 0. Con empate, el más antiguo. Es el que el PDF resalta |

`total_importe` cuadra al centavo con la suma de `base_importe` de los mismos productos (§3.7) o con `total_importe` de las mismas categorías (§3.8). Con varios productos base, las unidades de la fila suman productos distintos: ahí solo se muestra `importe` (§3.7).

Hoy la usa solo el PDF a pedido; si el bot la llega a usar, la consulta se agrega a `bot/src/consultas.ts`.

### 3.17 `compras_desde.sql` — **Cambio: nueva (3/12/2026, contrato 1.2.0)**

| Parámetro | Tipo | Regla |
| --- | --- | --- |
| `:desde` | `timestamptz` | El cursor de la revisión: se devuelven los lotes con `creado_en` **posterior**. En la primera revisión, la hora actual (006 R2) |

Una fila por lote de `reportes.compras(:desde)` (§2.9). Orden: `creado_en` ↑ y, para desempatar, `lote_id` ↑, de modo que la última fila de cada `producto_base_id` es la de su lote que llegó de último al servidor. Sin filas = no llegó ningún lote.

Columnas, en este orden: las ocho de §2.9, con sus mismos tipos, y además:

| Columna | Tipo | Regla |
| --- | --- | --- |
| `siguiente_desde` | `text` | El `creado_en` de la fila escrito con sus microsegundos (ISO 8601, por ejemplo `2026-12-03T16:05:00.123456-06:00`). El de la última fila se guarda como cursor y se pasa tal cual en `:desde` la siguiente vez. No se arma con el `Date` de `creado_en`: en TypeScript solo guarda milisegundos (§1.2) y, con ese cursor recortado, el mismo lote volvería a salir |

No trae `activo`: quien la usa lee después `existencias.sql` (§3.11) de esos productos base, que sí lo trae (006 R5).

Desde el 3/12/2026 el aviso de inventario bajo no la usa: lee `inventario_bajo.sql` (§3.20), que hace con estos mismos lotes las cuentas que antes hacía el Worker. Un cursor solo por `creado_en` deja fuera el lote que se hace visible más tarde con la misma hora del último leído.

La usa la revisión de inventario del Worker (006), que la tiene en `bot/src/consultas.ts`.

### 3.18 `resumen_por_semana.sql` — **Cambio: nueva (3/12/2026)**

| Parámetro | Tipo |
| --- | --- |
| `:desde`, `:hasta` | `date` |

Una fila por **cada semana** (lunes a domingo) que toca el rango, en orden. La primera y la última se recortan al rango; una semana sin ventas va en cero. `:desde` y `:hasta` cumplen §1.5 o la consulta falla con SQLSTATE `22023` antes de leer ninguna tabla.

Columnas, en este orden:

| Columna | Tipo | Regla |
| --- | --- | --- |
| `desde`, `hasta` | `date` | Los días de esa semana que se suman: nunca salen del rango pedido |
| `vendio` | `numeric` | La suma de `vendio` de esos días (§3.5). Las semanas suman, al centavo, el `vendio` del rango (§3.4) |
| `lineas_venta` | `bigint` | Cero = sin ventas registradas |
| `mejor_semana` | `boolean` | **Nueva (3/12/2026, A4b-16), la última.** La semana que más vendió entre las que tuvieron ventas. Con empate, la más antigua. Es la que el PDF resalta |

Hoy la usa solo el reporte general del PDF a pedido (005), con más de 31 días; si el bot la llega a usar, la consulta se agrega a `bot/src/consultas.ts`.

### 3.19 Recortes del bot (`db/consultas/bot/*.sql`) — **Cambio: nuevos (3/12/2026)**

El bot muestra pocas filas de cuatro consultas que el PDF usa completas. El recorte se hace en Postgres, encima de la consulta compartida, que no cambia:

```
WITH consulta AS (
<texto de db/consultas/NOMBRE.sql>
)
<texto de db/consultas/bot/NOMBRE.sql>
```

Los parámetros son los de la consulta compartida más los del recorte. Las columnas, su orden y los totales son los de la consulta completa.

| Recorte | Parámetros que agrega | Filas que devuelve |
| --- | --- | --- |
| `perdidas.sql` | `:filas` `integer` | Las primeras `:filas` |
| `para_revisar.sql` | `:filas` `integer` | Las primeras `:filas` |
| `ventas_por_categoria.sql` | `:filas` `integer` (con `:limite` nulo) | Las primeras `:filas` y la primera de cada categoría, donde van sus `categoria_*` |
| `ventas_unidades_base.sql` | `:filas` `integer`, `:producto_ids` `bigint[]` | Las primeras `:filas`, la de cada producto base y las de `:producto_ids` |

El de `ventas_unidades_base.sql` agrega una columna al final, `total_filas` (`bigint`): las filas del desglose completo. Un recorte puede usar `c.*`: las columnas ya están nombradas en la consulta compartida.

Los dos de ventas agregan además, al final, si en el período hubo pérdidas de lo consultado (mermas o faltantes confirmados, `reportes.perdidas()`), que la ganancia de un producto o una categoría no resta. Es un sí o no; los montos son los de `perdidas.sql`.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `con_perdidas` | `boolean` | En `ventas_por_categoria.sql`, de algún producto de las categorías pedidas; en `ventas_unidades_base.sql`, de esa presentación |
| `base_con_perdidas` | `boolean` | Solo en `ventas_unidades_base.sql`: del producto base o de cualquiera de sus presentaciones |

El PDF no los usa. Son archivos aparte, y no un `:limite` en las consultas, porque `reporte/consultas.py` exige todos los parámetros y `reporte/` no se tocaba en ese cambio.

### 3.20 `inventario_bajo.sql` — **Cambio: nueva (3/12/2026, auditoría A4b)**

Todo lo que el aviso de inventario bajo (006) necesita saber de cada producto, ya calculado: su carga vigente, la referencia (lo que había justo después de esa carga), lo que queda, el porcentaje y el nivel. Quien la usa solo escribe el texto y lleva la cuenta de qué aviso le llegó a quién: no ordena lotes, no suma, no compara con el 20 % ni redondea.

La base no guarda nada del aviso (006 R7). Lo que se recuerda entre una revisión y la siguiente vive en KV, entra por parámetros y sale por columnas.

| Parámetro | Tipo | Admite nulo | Regla |
| --- | --- | --- | --- |
| `:inicio` | `timestamptz` | | Desde cuándo cuentan las cargas: 24 horas antes de la primera revisión (006 R2). Un lote con `creado_en` anterior o igual nunca cuenta |
| `:cursor` | `timestamptz` | | El `creado_en` más reciente que ya se leyó: la columna `cursor` de la revisión anterior, tal cual. En la primera, igual que `:inicio`, con `:completa` verdadero |
| `:completa` | `boolean` | Nulo = falso | Verdadero: revisión completa. Falso: solo la ventana |
| `:estado` | `jsonb` | Nulo = lista vacía | Una lista con la carga vigente de cada producto que ya se sigue: `producto_id`, `lote_id`, `ocurrido` (el texto de `lote_ocurrido`), `cargado` y `referencia`, como salieron de esta consulta |
| `:vistos` | `bigint[]` | Nulo = lista vacía | Los lotes de la ventana que ya se tomaron en cuenta: la columna `vistos` de la revisión anterior |

**Qué lotes lee.** Los de `reportes.compras(desde)` (§2.9), con `desde` = `:inicio` en la revisión completa y, si no, el mayor entre `:inicio` y `:cursor` menos **24 horas**. Esa ventana hacia atrás es a propósito: un lote puede hacerse visible después de que el cursor ya pasó por su `creado_en` (con la misma hora, con los mismos microsegundos, que el último que se leyó, o porque su transacción terminó tarde). Como los mismos lotes vuelven a salir en cada revisión, cuentan una sola vez **por su `lote_id`** (`:vistos`), nunca por su hora ni porque su id sea mayor que otro.

**Qué es una carga.** El lote de un producto base con `cantidad_base` mayor que 0. El lote de una presentación no suma a su base (§2.9) y uno de 0 unidades no carga nada.

**Carga vigente.** La más reciente del producto por el momento en que ocurrió, `ocurrido_en`, y para desempatar, por `lote_id`. El orden lo decide Postgres con los microsegundos: dos cargas a 100 y a 900 µs del mismo segundo no son simultáneas.

**Referencia.**

- Si la carga vigente está entre los lotes leídos, es su `existencias_despues` (§2.9), calculada en este momento: ya incluye lo que ocurrió antes de esa carga y llegó después.
- Si quedó fuera de la ventana, es la `referencia` guardada en `:estado` más la `cantidad_base` de cada carga **atrasada** (ocurrió antes que la vigente y llegó después) que no esté en `:vistos`. Así una carga atrasada suma una sola vez.
- En la revisión completa no se usa la guardada: se leen todas las cargas desde `:inicio` y cada referencia se calcula de nuevo. Con eso entra lo que llegó con más de 24 horas de atraso, y también una carga cuya cantidad se corrigió en Audit App.

Una fila por producto **base** con carga vigente: los de `:estado` que siguen existiendo y los que tienen una carga entre los lotes leídos. Un producto que pasó a ser presentación de otro, o cuya carga ya no existe (en la revisión completa), no sale. Orden: `producto` y, para desempatar, `producto_id`. Sin filas = no hay ningún producto con carga vigente.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `producto_id` | `bigint` | El producto base |
| `producto` | `text` | |
| `activo` | `boolean` | Un producto inactivo no avisa (006 R5); su fila sale igual |
| `lote_id` | `bigint` | El lote de la carga vigente |
| `lote_ocurrido` | `text` | Su `ocurrido_en` escrito con microsegundos (ISO 8601). Se guarda y se devuelve en `:estado` tal cual: no pasa por un `Date` de JavaScript, que solo guarda milisegundos (§1.2) |
| `cargado` | `bigint` | La `cantidad_base` de la carga vigente |
| `cargado_dia` | `date` | El día de `ocurrido_en` en la zona de `info()` |
| `referencia` | `bigint` | Ver arriba |
| `existencias` | `bigint` | Lo que queda ahora: `existencias()` (§2.6) |
| `porcentaje` | `integer` | `round(100 × existencias ÷ referencia)`, la mitad hacia afuera. Nulo si la referencia no es mayor que 0 o si no cabe en `integer` |
| `nivel` | `text` | `agotado` si `existencias ≤ 0`; `bajo` si `existencias × 5 ≤ referencia` (queda el 20 % o menos); si no, `normal` |
| `rearmar` | `boolean` | Verdadero si la carga vigente es la misma de `:estado`, su referencia creció y el nivel es `normal`: los dos avisos de esa carga vuelven a estar listos (una carga atrasada dejó el producto por encima del umbral) |
| `cursor` | `text` | El mayor entre `:cursor` y el `creado_en` más reciente de los lotes leídos, con microsegundos. Igual en todas las filas. Se pasa tal cual en `:cursor` la siguiente vez |
| `vistos` | `bigint[]` | Los `lote_id` leídos con `creado_en` posterior a `cursor` menos 24 horas: los que pueden volver a salir. Igual en todas las filas |

Sin filas, el cursor y los vistos se quedan como estaban: la revisión siguiente lee la misma ventana, que es lo mismo o más.

Necesita reportes 1.2.0 (`compras()`). No cambia ninguna función ni la versión de `reportes`. `compras_desde.sql` (§3.17) se queda para quien quiera los lotes uno por uno; el aviso ya no la usa.

### 3.21 `asuntos_para_revisar.sql` — **Cambio: nueva (3/12/2026, auditoría A4b-16)**

| Parámetro | Tipo | Regla |
| --- | --- | --- |
| `:desde`, `:hasta` | `date` | Los mismos de `para_revisar.sql` (§3.12), con sus límites (§1.5) |
| `:antes_de` | `date` | Los mismos tres de `registros_tardios.sql` (§3.15) |
| `:desde_registro`, `:hasta_registro` | `timestamptz` | |

Siempre **una** fila: cuántos asuntos tiene PARA REVISAR en el PDF de un período. Es el número que el PDF escribe en el título de esa sección, en «Vea los N en la página 4» y en el mensaje de Telegram.

| Columna | Tipo | Regla |
| --- | --- | --- |
| `asuntos` | `bigint` | Los elementos de `para_revisar.sql` que no son `reloj_mal_puesto`, más 1 si hay alguno de `reloj_mal_puesto` (el PDF los junta en una sola frase), más los grupos de `registros_tardios.sql` |

Cuenta con las mismas dos fuentes y los mismos parámetros que las listas, y en la misma transacción: el número siempre es el de las frases que el PDF escribe. Hoy la usa solo `reporte/`; si el bot la llega a usar, la consulta se agrega a `bot/src/consultas.ts`.

## 4. Herramientas del bot (esquemas JSON, modo estricto)

### 4.1 Reglas

- Cada herramienta se declara con `strict: true`. El esquema de abajo va en `parameters` (OpenAI, Responses API) o en `input_schema` (Anthropic); `name` y `description` son los mismos en los dos.
- Solo se usa lo que admiten **los dos** proveedores en modo estricto: tipos básicos, `enum`, `anyOf`, `additionalProperties: false` en todos los objetos y **todas** las propiedades en `required`. Lo opcional se expresa con `anyOf` y `{"type": "null"}`.
- No se usan `minimum`, `maximum`, `minItems`, `maxItems`, `minLength`, `pattern`, `format` ni `$ref`: no son comunes a los dos. **Los límites los valida el servidor** (columna «Validación» de §4.4) y, si no se cumplen, la herramienta devuelve un error que el modelo puede leer.
- El Worker puede agregar un `enum` con los nombres vigentes de `categorias.sql` al construir las herramientas (catálogo vivo, 004). El esquema base no fija esa lista.
- Toda herramienta devuelve como máximo 20 filas y siempre incluye `periodo_resuelto` (si tiene `periodo`) y `datos_hasta` (de `corte.sql`).
- Un parámetro que no aplica a la llamada no da error: se ignora y la respuesta lo informa en `ajustes` (§4.5).

### 4.2 `periodo` (pieza compartida)

Va copiado tal cual dentro de `ventas`, `perdidas` y `resumen`. El modelo elige el tipo y copia los números que escribió el dueño; **las fechas las calcula el servidor** (`fechas.ts`, 003 §4 y banco §3).

```json
{
  "anyOf": [
    {
      "type": "object",
      "additionalProperties": false,
      "required": ["tipo", "n", "dia_semana", "mes", "anio", "desde", "hasta"],
      "properties": {
        "tipo": {
          "type": "string",
          "enum": [
            "hoy", "ayer", "hace_n_dias", "dia", "dia_semana", "fin_de_semana",
            "esta_semana", "semana_pasada", "semana_antepasada", "quincena", "este_mes", "mes_pasado",
            "mes", "ultimos_n_dias", "rango"
          ],
          "description": "hoy; ayer (también «anoche»); hace_n_dias (antier = 2); dia = una fecha concreta, en `desde`; dia_semana = el más reciente ya pasado; fin_de_semana = último sábado y domingo completos; esta_semana = de lunes a hoy; semana_pasada = lunes a domingo; semana_antepasada = la anterior a esa; quincena = la que va; este_mes; mes_pasado; mes = un mes por nombre; ultimos_n_dias = contando hoy; rango = de `desde` a `hasta`."
        },
        "n": {
          "anyOf": [{ "type": "integer" }, { "type": "null" }],
          "description": "Solo para hace_n_dias y ultimos_n_dias. En los demás tipos, null."
        },
        "dia_semana": {
          "anyOf": [
            { "type": "string", "enum": ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"] },
            { "type": "null" }
          ],
          "description": "Solo para tipo dia_semana."
        },
        "mes": {
          "anyOf": [{ "type": "integer" }, { "type": "null" }],
          "description": "Solo para tipo mes: 1 = enero … 12 = diciembre."
        },
        "anio": {
          "anyOf": [{ "type": "integer" }, { "type": "null" }],
          "description": "Solo para tipo mes y solo si el dueño dijo el año; si no, null."
        },
        "desde": {
          "anyOf": [
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["dia", "mes", "anio"],
              "properties": {
                "dia": { "type": "integer", "description": "Día del mes." },
                "mes": { "anyOf": [{ "type": "integer" }, { "type": "null" }], "description": "1 a 12; null si no lo dijo (mes actual)." },
                "anio": { "anyOf": [{ "type": "integer" }, { "type": "null" }], "description": "null si no lo dijo (año actual)." }
              }
            },
            { "type": "null" }
          ],
          "description": "Para tipo dia (la fecha) y rango (el primer día)."
        },
        "hasta": {
          "anyOf": [
            {
              "type": "object",
              "additionalProperties": false,
              "required": ["dia", "mes", "anio"],
              "properties": {
                "dia": { "type": "integer", "description": "Día del mes." },
                "mes": { "anyOf": [{ "type": "integer" }, { "type": "null" }], "description": "1 a 12; null si no lo dijo (mes actual)." },
                "anio": { "anyOf": [{ "type": "integer" }, { "type": "null" }], "description": "null si no lo dijo (año actual)." }
              }
            },
            { "type": "null" }
          ],
          "description": "Solo para tipo rango (el último día)."
        }
      }
    },
    { "type": "null" }
  ],
  "description": "Período de la pregunta. null si el dueño no dijo cuándo: el servidor usa ayer antes de las 6 p. m. y hoy desde las 6 p. m."
}
```

**Cambios respecto a 003 §4:** se agrega el tipo `hace_n_dias` («antier», banco §10); `periodo` admite `null` (regla de período por defecto del banco §10, aplicada por el servidor y no por el modelo); `mes` va como número, no como nombre; y en `dia` y `rango` el `mes` de la fecha también puede ser `null` («del 1 al 15»).

### 4.3 Las seis herramientas

En `ventas`, `perdidas` y `resumen`, `"periodo": { … §4.2 … }` significa el objeto completo de §4.2.

#### `buscar_productos`

```json
{
  "name": "buscar_productos",
  "description": "Busca productos del bar por nombre. Devuelve hasta 10 con su id, categoría, precio actual, si es una presentación de otro producto y cuál es su producto base. Úsala antes de `ventas` o `existencias` cuando el dueño nombra un producto, y para preguntas de precio.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["texto"],
    "properties": {
      "texto": { "type": "string", "description": "Nombre o parte del nombre, como lo escribió el dueño o como lo traduce el diccionario." }
    }
  }
}
```

#### `existencias`

```json
{
  "name": "existencias",
  "description": "Cuánto hay de cada producto según el sistema y cuándo fue el último conteo físico. Sin productos ni categorías devuelve todo. Con `orden` devuelve solo productos base con inventario, de menos a más o de más a menos.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["producto_ids", "categorias", "orden", "limite"],
    "properties": {
      "producto_ids": {
        "anyOf": [{ "type": "array", "items": { "type": "integer" } }, { "type": "null" }],
        "description": "Ids que devolvió buscar_productos. null si se pregunta por categoría o por todo."
      },
      "categorias": {
        "anyOf": [{ "type": "array", "items": { "type": "string" } }, { "type": "null" }],
        "description": "Nombres de categoría tal como están en el catálogo. null si se pregunta por productos o por todo."
      },
      "orden": {
        "anyOf": [{ "type": "string", "enum": ["menos", "mas"] }, { "type": "null" }],
        "description": "menos = lo que se está acabando; mas = lo que más hay; null = sin ordenar por cantidad."
      },
      "limite": {
        "anyOf": [{ "type": "integer" }, { "type": "null" }],
        "description": "Cuántos devolver cuando hay `orden`. null = 10."
      }
    }
  }
}
```

#### `ventas`

```json
{
  "name": "ventas",
  "description": "Lo que se vendió en un período. Con `producto_ids`: por producto base, en unidades base y con el desglose por presentación. Con `categorias`: por producto dentro de esas categorías, con totales. Los dos traen importe, costo y ganancia. Sin ninguno de los dos: lo más vendido o lo menos vendido.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["producto_ids", "categorias", "periodo", "orden", "limite"],
    "properties": {
      "producto_ids": {
        "anyOf": [{ "type": "array", "items": { "type": "integer" } }, { "type": "null" }],
        "description": "Ids que devolvió buscar_productos. null si se pregunta por categoría o por lo más vendido."
      },
      "categorias": {
        "anyOf": [{ "type": "array", "items": { "type": "string" } }, { "type": "null" }],
        "description": "Nombres de categoría tal como están en el catálogo. null si se pregunta por productos o por lo más vendido."
      },
      "periodo": { "…": "§4.2" },
      "orden": {
        "anyOf": [{ "type": "string", "enum": ["mas", "menos"] }, { "type": "null" }],
        "description": "Solo sin productos ni categorías: mas = lo más vendido, menos = lo menos vendido. null = mas."
      },
      "limite": {
        "anyOf": [{ "type": "integer" }, { "type": "null" }],
        "description": "Cuántos productos devolver. null = 20 con `categorias` y 5 sin productos ni categorías."
      }
    }
  }
}
```

**`limite` en `ventas`:** `null` vale **20** con `categorias` (todas las filas que caben en una respuesta, §4.1) y **5** sin productos ni categorías (lo más o lo menos vendido). Los totales por categoría son de todas sus filas, aunque `limite` recorte el detalle.

#### `perdidas`

```json
{
  "name": "perdidas",
  "description": "Lo que se perdió en un período: producto quebrado o vencido y faltantes ya confirmados, al costo. Devuelve los totales y el detalle.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["periodo"],
    "properties": {
      "periodo": { "…": "§4.2" }
    }
  }
}
```

#### `resumen`

```json
{
  "name": "resumen",
  "description": "Cómo le fue al negocio en un período: lo que vendió, lo que le costó, lo que se perdió, la ganancia y los productos vendidos, con la comparación contra el período anterior equivalente. Mismas definiciones que el PDF.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["periodo"],
    "properties": {
      "periodo": { "…": "§4.2" }
    }
  }
}
```

#### `pendientes_revision`

```json
{
  "name": "pendientes_revision",
  "description": "Lo que hay para revisar: ventas borradas o cambiadas, faltantes del conteo sin revisar, faltantes descartados o reducidos y registros con la hora mal puesta. Devuelve lo que sigue abierto y lo de los últimos 7 días.",
  "strict": true,
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": [],
    "properties": {}
  }
}
```

### 4.4 De cada herramienta a su consulta

| Herramienta | Caso | Consulta | Validación en el servidor |
| --- | --- | --- | --- |
| `buscar_productos` | — | `buscar_productos.sql`; sin coincidencia directa, además una por cada búsqueda de sinónimo (§4.6) | `texto` normalizado (§1.3), de 2 a 60 caracteres; se busca sin la «s» final |
| `existencias` | `producto_ids` y/o `categorias` | `categorias.sql` → `existencias.sql` | Como máximo 20 ids y 10 categorías; una categoría que no existe devuelve error con los nombres válidos |
| `existencias` | con `orden` | `existencias.sql` | `limite` de 1 a 20 (por defecto 10) |
| `ventas` | con `producto_ids` | `ventas_unidades_base.sql` (recorte, §3.19); si queda un id sin ubicar, además `existencias.sql` y otra vez `ventas_unidades_base.sql` | Como máximo 20 ids; no se combinan con `categorias`: si llegan las dos, ganan los productos (§4.5). Cada id pasa a su producto base, sin repetidos (ver abajo) |
| `ventas` | con `categorias` | `categorias.sql` → `ventas_por_categoria.sql` (recorte, §3.19) | Como máximo 10 categorías; `limite` 20 |
| `ventas` | sin ninguno | `ventas_por_producto.sql` | `orden` por defecto `mas`; `limite` de 1 a 20 (por defecto 5) |
| `perdidas` | — | `perdidas.sql` (recorte, §3.19) | Detalle de hasta 10 filas |
| `resumen` | — | `resumen_comparado.sql` | El período anterior equivalente lo calcula `fechas.ts` |
| `pendientes_revision` | — | `para_revisar.sql` (recorte, §3.19) con `:desde` = hoy − 6 y `:hasta` = hoy | — |
| todas | — | `corte.sql` (para `datos_hasta`) | — |

**Cualquier id de `buscar_productos` (pedido por Julio, 29/11/2026).** El modelo no tiene que distinguir `producto_id` de `producto_base_id`:

- `ventas` lleva cada id a su producto base y responde por esos bases, sin repetidos, en el orden pedido: `[gallo, cubetazo gallo]` es lo mismo que `[gallo]`, y `[cubetazo gallo]` da las ventas de Gallo con el cubetazo en el desglose. Primero pide `ventas_unidades_base.sql` con los ids tal como llegaron: cada base trae sus presentaciones (§3.7), y con eso se ubica casi siempre cada id. Solo si queda alguno sin ubicar (una presentación sin su base en la lista, o una inactiva sin ventas) se lee su `producto_base_id` en `existencias.sql` y se vuelve a pedir `ventas_unidades_base.sql` con los bases. Si algún id era de una presentación, `ajustes` lleva `presentacion_cambiada_por_su_base` (§4.5). `ids_no_encontrados` son los ids que no existen.
- `existencias` acepta los dos sin cambiar nada (§3.11): el id de un base trae sus existencias; el de una presentación, `existencias_base` y el último conteo de su base, y `alcanza_para`.

**Grupos de categorías (4/12/2026).** Si el dueño nombró un grupo del diccionario («cervezas», que en ventas son Cervezas y Cubetazos) y el modelo mandó solo una parte, el servidor agrega las que faltan, en `ventas`, `existencias` y `pedir_pdf` (005). En `existencias` el grupo de «cervezas» es solo Cervezas. Una categoría que el dueño nombró aparte («cervezas, sin los cubetazos») no se agrega, ni una que no esté en el catálogo.

Para todo `periodo`: `n` de 1 a 366; rangos al revés, futuros o de más de 366 días se rechazan (003 §4).

### 4.5 `ajustes`: lo que se ignoró

Un parámetro que no aplica a la llamada **no da error**: se ignora, la herramienta responde igual que sin él y lo anota en `ajustes`. Así el modelo no gasta una de sus 3 rondas en corregirlo.

**Cuándo aparece.** Solo en una respuesta correcta en la que se ignoró algo. Si no se ignoró nada, la clave no está (no llega como lista vacía). Una respuesta de error no la lleva. La puede llevar cualquiera de las seis herramientas.

**Qué contiene.** Una lista de objetos con dos textos: `parametro` (qué se ignoró) y `motivo` (por qué). **Nunca lleva el valor ignorado**, para que no parezca un dato de la base. Van primero los parámetros desconocidos y después lo demás.

| `motivo` | Herramientas | `parametro` | Cuándo |
| --- | --- | --- | --- |
| `no_aplica_con_producto_ids` | `ventas` | `categorias`, `orden`, `limite` | Hay `producto_ids` y además llega alguno de estos |
| `no_aplica_con_categorias` | `ventas` | `orden` | Hay `categorias`, sin `producto_ids` |
| `no_aplica_sin_orden` | `existencias` | `limite` | `orden` es `null`; se devuelven hasta 20 filas |
| `no_aplica_al_tipo_de_periodo` | `ventas`, `perdidas`, `resumen` | `periodo.<campo>`: `periodo.n`, `periodo.dia_semana`, `periodo.mes`, `periodo.anio`, `periodo.desde` o `periodo.hasta` | El campo no es `null` y el `tipo` no lo usa. No cambia las fechas |
| `parametro_desconocido` | las seis | El nombre que llegó, o `(otro)` | La herramienta no tiene un parámetro con ese nombre |
| `presentacion_cambiada_por_su_base` | `ventas` | `producto_ids` | Algún id era de una presentación y se cambió por su producto base (§4.4). No se ignora nada: el resultado es del base, con la presentación en el desglose |

Campos de `periodo` que usa cada `tipo`: `hace_n_dias` y `ultimos_n_dias`, `n`; `dia_semana`, `dia_semana`; `mes`, `mes` y `anio`; `dia`, `desde`; `rango`, `desde` y `hasta`. Los demás tipos no usan ninguno.

**Productos ganan sobre categorías.** En `ventas`, si llegan `producto_ids` y `categorias`, se responde solo por los productos, que son lo más preciso, y `categorias` sale en `ajustes`. Las categorías ignoradas no se buscan en el catálogo, así que una que no existe tampoco da error. La regla es solo de `ventas`: en `existencias` las dos listas se suman (§3.11).

Una lista vacía cuenta como `null`: no gana sobre nada y no es un ajuste.

**Qué se sigue comprobando:**

- A lo ignorado no se le aplican las validaciones de §4.4 (rangos, máximos, catálogo). Si es un parámetro de la herramienta, todavía debe cumplir el tipo de su esquema: `limite: "5"` da `argumentos_invalidos` aunque no aplique.
- Un parámetro desconocido se quita sin mirar su valor. Esto vale solo en el primer nivel: un campo de más **dentro** de `periodo` da `argumentos_invalidos`.
- Siguen dando error un valor inválido que sí aplica y un parámetro obligatorio que falta.
- El nombre de un parámetro desconocido se repite solo si tiene de 1 a 40 caracteres, todos letras de la A a la Z o `_`; si no, sale como `(otro)`. Se nombran como máximo 5, sin repetidos.

### 4.6 `buscar_productos`: coincidencia directa y sinónimos

La respuesta lleva `texto_buscado` (el texto normalizado y sin la «s» final, §1.3), `productos` (hasta 10, con las columnas de §3.13 menos `categoria_id`), `datos_hasta` y, **solo si se aplicó algún sinónimo**, `sinonimos`.

**Coincidencia directa.** Se mira cada fila que devuelve `buscar_productos.sql` para `texto_buscado`, con su nombre normalizado (§1.3):

1. Es directa si **cada** palabra buscada **empieza** alguna palabra del nombre. Las palabras se separan por espacios y el orden no importa: `litro gallo` es directa en `Gallo litro`, y `gall` también.
2. Las letras a media palabra no cuentan, aunque la consulta sí las encuentre (nivel `contiene`): `chela` no es directa en `Michelada gallo`. Si contara, «chelas» nunca llegaría a ser Cervezas.
3. **Si hay al menos una fila directa, `productos` son solo las directas** (Julio, 29/11/2026), en el orden de la consulta, y no se aplican sinónimos. Lo que la consulta encontró a media palabra se descarta: al buscar `ron` queda `Ron zacapa` y sale `corona`.
4. El filtro se aplica sobre las filas que da la consulta (hasta 10, §3.13) y no busca otras en su lugar: `productos` puede traer menos de las que dio la consulta.

No es la columna `coincidencia` de §3.13: una fila `contiene` puede ser directa (`gall` en `cubetazo gallo`) o no (`allo`).

**Sinónimos.** Solo si ninguna fila es directa, se buscan en `texto` las frases de producto o categoría del diccionario (`bot/src/sinonimos.ts`; las de intención y de período no se usan aquí). Se ignoran mayúsculas, tildes, signos y plurales simples; cada palabra cuenta en una sola frase y gana la más larga.

- Si algún sinónimo aplica, `productos` son **solo** los de sus búsquedas y las filas de `texto_buscado` se descartan. Los resultados se juntan por turnos (el primero de cada búsqueda, luego el segundo…), sin repetidos y hasta 10. La columna `coincidencia` compara con lo que buscó el sinónimo, no con `texto_buscado`.
- Si la frase es una categoría, no se busca por nombre: se informa en `sinonimos`. Si no hay otra frase que busque productos, `productos` queda vacío; el siguiente paso es llamar a `ventas` o `existencias` con esa categoría.
- Si ningún sinónimo aplica, quedan las filas que haya dado la consulta, aunque no sean directas, y no hay `sinonimos`.
- El filtro de la regla 3 es solo para las filas de `texto_buscado`. Las de las búsquedas de un sinónimo salen como las da la consulta.
- No se repite una búsqueda ya hecha, incluida la de `texto_buscado`, y hay como máximo 6 búsquedas adicionales. Un sinónimo que no aporta ninguna búsqueda ni nombra categorías no se informa.

**`sinonimos`** es una lista, en el orden en que las frases aparecen en el texto:

| Campo | Tipo | Cuándo está | Qué es |
| --- | --- | --- | --- |
| `frase` | texto | siempre | La frase del diccionario que se reconoció, normalizada. Puede diferir de lo escrito en signos o en el plural |
| `busquedas` | lista de textos | siempre; puede ir vacía | Lo que se buscó en lugar de `texto_buscado`, normalizado y sin la «s» final |
| `categorias` | lista de textos | si la frase es una categoría | Sus nombres en el catálogo |
| `categorias_ventas` | lista de textos | si el diccionario fija otras para ventas | Las que se usan en lugar de `categorias` si la pregunta es de ventas («chelas»: Cervezas y Cubetazos) |
| `ambiguo` | `true` | si son productos distintos | Se dan por separado o se pregunta cuál; no se suman. Si no lo es, el campo no está |

**Dos efectos aprobados** (Julio, 29/11/2026):

1. **Con una coincidencia directa no se aplican sinónimos**, aunque el texto sea una frase del diccionario: si algún nombre tiene una palabra que empiece con «litro», se devuelven las coincidencias directas de la consulta, no lo que el diccionario fija para «litro» (Gallo litro).
2. **Sin coincidencia directa basta con reconocer una parte del texto:** si «modelo negra» no existe, se devuelve lo que se encuentre para «modelo», y `sinonimos` lo dice.

## 5. Versión y compatibilidad

- `reportes.info().version` es la versión de este contrato. El PDF y el bot comprueban antes de leer que la versión **mayor** sea `1` y que la menor no sea más vieja que la que necesita cada uno; si no, se detienen.
- Quitar o renombrar una función, un parámetro o una columna, o cambiar su tipo o su significado: versión **mayor**.
- Agregar una columna al final, una función o una consulta: versión **menor**.
- Agregar a una función un parámetro **opcional al final**, con un valor por defecto con el que devuelve lo mismo que antes: versión **menor** (1.3.0: `llegada_desde` y `llegada_hasta` en `ventas()` y `perdidas()`). Las llamadas que ya existían no cambian ni una letra. Para Postgres es otra función, así que la migración borra la anterior y crea la nueva en la misma transacción, y le repone dueño, ruta, permisos y el `EXECUTE` del lector.
- Rechazar con un error una entrada que el contrato nunca admitió (un rango de calendario nulo, infinito, al revés o de más de 366 días, §1.5), o devolver nulo donde antes la consulta entera fallaba (§3.4): versión **menor**. Lo que se pedía dentro del contrato devuelve lo mismo.
- Las consultas piden las columnas por nombre (nunca `SELECT *` de una función), para que una columna nueva no rompa a nadie.
- **Orden al subir de versión menor.** El código anterior funciona con la base nueva, pero una consulta que usa una columna nueva no funciona con la base anterior (`existencias.sql` 1.1.0 lee `con_compras`; `registros_tardios.sql` y `confirmadas_despues.sql` 1.3.0 llaman a `ventas()` y `perdidas()` con cuatro argumentos). Por eso primero se migra la base (`db/migraciones/<versión>.sql`) y después se publica el código; al revertir, al revés.
- **Comprobación de la versión menor (001 T30 y T40).** Cada pieza declara la versión menor mínima que necesitan sus consultas. Con una base de la misma versión mayor y una menor más vieja se detiene antes de leer, con el texto `la base está en reportes X; este código necesita Y` (X, la de la base; Y, la que pide el código). Una menor más nueva pasa; el parche no cuenta.
- **Qué versión pide cada pieza desde la 1.3.0.** `reporte/` pide **1.3.0** (`VERSION_NECESARIA` en `reporte/datos.py`: usa las dos consultas de arriba). `bot/` pide **1.2.0** (`VERSION_NECESARIA` en `bot/src/consultas.ts`: ninguna de sus consultas pide algo que la 1.2.0 no tenga).

### 5.1 La versión no es la compatibilidad con Audit App (A17)

`reportes.info().version` identifica el contrato desplegado: qué funciones hay y qué devuelven. **No** comprueba que las tablas de Audit App sigan teniendo lo que esas funciones leen. Un `migrate` incompatible no cambia la versión: la comprobación pasa y la consulta falla al leer. Una deriva se detecta **probando las funciones después de cada `migrate`** de Audit App (`plan.md` §2.1 de 001, con las diez llamadas); un cambio de significado, que no da error, solo con la comparación contra Audit App (001 `plan.md` §5).

### 5.2 Una lectura abierta hace esperar a una migración (A16)

Las funciones no crean dependencias, así que Postgres no rechaza ninguna migración de Audit App. Pero la transacción de una lectura retiene `AccessShareLock` sobre las tablas que leyó hasta que termina, y un `ALTER` espera. Quien lea mantiene la transacción lo más corta posible y la cierra en cuanto tiene las filas. El `lock_timeout` y los reintentos recomendados para el migrador están en `plan.md` §2.1 de 001.

## 6. Cambios respecto a las specs (para que Julio los apruebe al congelar)

| # | Cambio | Por qué |
| --- | --- | --- |
| 1 | Las funciones de rango reciben `(desde, hasta)` y `para_revisar` recibe además `incluir_abiertos` | Con D2 = B no hay vistas: una función `SECURITY DEFINER` no se puede filtrar «desde afuera», así que el rango entra como parámetro |
| 2 | `para_revisar.sql`: `:dia` → `:desde`, `:hasta` | El bot pide «los últimos 7 días» (003 §4) y el semanal, la semana |
| 3 | `ventas_por_producto.sql`: nuevo `:orden` | Banco §10: lo más y lo menos vendido |
| 4 | `ventas_por_categoria.sql` y `existencias.sql`: `categoria_id` → `categoria_ids` | Banco §10: varias categorías |
| 5 | `existencias.sql`: `:orden` y `:limite`; con `:orden` solo productos base, activos y con compras | Banco §10: «qué se está acabando». Sin ese filtro saldrían primero los platos de cocina, que no llevan inventario |
| 6 | Consultas nuevas `info.sql` y `categorias.sql` | La comprobación de versión (001 R6) y pasar de nombre de categoría a id |
| 7 | `periodo`: tipo `hace_n_dias`, `periodo` nulo y `mes` como número | Banco §10 («antier», período por defecto) |
| 8 | Columnas `total_*` en las consultas con detalle | Las herramientas recortan a 20 filas y el modelo no puede sumar |
| 9 | Función nueva `reportes.normalizar(texto)` | Una sola definición de «minúsculas sin tildes» para `nombre_busqueda`, las categorías y el texto buscado |
| 10 | De `auth_user`, `reportes_definidor` solo puede leer `id`, `username`, `first_name` y `last_name` (permiso por columna) | 001 R5: aunque una función tuviera un error, no podría sacar contraseñas ni correos |
| 11 | Consulta nueva `registros_tardios.sql` (§3.15) | 002 §3.7: el 25/11 se registraron 5 ventas del 24/11 (Q363) después del reporte de ese día. No cambia ninguna función |
| 12 | Respuestas de las herramientas (29/11/2026): campo `ajustes` (§4.5), y coincidencia directa y campo `sinonimos` en `buscar_productos` (§4.6). En `ventas`, productos ganan sobre categorías. Aprobado por Julio, con los dos efectos de los sinónimos | Un parámetro que no aplica no gasta una de las 3 rondas del modelo, y el habla del bar («chelas») llega a su producto o categoría diciendo qué se tradujo. No cambia ningún esquema de §4.3, ninguna función ni ninguna consulta |
| 13 | `buscar_productos`: con al menos una coincidencia directa devuelve **solo** las directas (§4.6, 29/11/2026). Aprobado por Julio. Antes devolvía todas las filas de la consulta | Evita el ruido de letras a media palabra («ron» en «corona»), que el modelo podía sumar o listar como si fuera lo pedido. No cambia ningún esquema de §4.3, ninguna función ni ninguna consulta |
| 14 | `ventas` acepta en `producto_ids` cualquier id de `buscar_productos` y lo pasa a su producto base; motivo `presentacion_cambiada_por_su_base` en `ajustes` (§4.4, §4.5; 29/11/2026). Cambia la descripción de `producto_ids` en `ventas` (§4.3) | En el banco, el modelo barato confundía `producto_base_id` (ventas) con `producto_id` (existencias). Quitar la distinción en el servidor sale más barato que subir de modelo. No cambia ninguna función ni ninguna consulta |
| 15 | Consulta nueva `ventas_por_dia.sql` (§3.16; 2/12/2026) | 005: las ventas por día del PDF a pedido de un producto o una categoría. Es solo un archivo de consulta sobre `reportes.ventas()`: no cambia ninguna función ni la versión de `reportes` |
| 16 | Función nueva `reportes.compras(desde)` y consulta nueva `compras_desde.sql` (§2.9 y §3.17; 3/12/2026). Contrato 1.2.0 | 006: el aviso de inventario bajo toma como referencia lo que había justo después de cada carga, y esa cuenta tiene que salir de la misma regla que `existencias()`. Versión menor (§5): se agrega una función; las nueve que había no cambian (en `info()`, solo el número de versión) |
| 17 | Contrato 1.3.0 (3/12/2026): cinco hallazgos de la auditoría A1 que habían quedado para después. **A11:** el dinero es `numeric` sin precisión fija, con `round(…, 2)` (§1.2). **A10:** un porcentaje que no cabe en `integer` sale nulo, «no comparable» (§1.2 y §3.4). **A14:** la cadena de derivados sube hasta 32 niveles y detecta ciclos; sin producto base resuelto, el `monto` de la discrepancia sale nulo (§2.7). **A15:** `ventas()` y `perdidas()` reciben `llegada_desde` y `llegada_hasta`, opcionales, y `registros_tardios.sql` y `confirmadas_despues.sql` los usan (§2.3, §2.4, §3.10 y §3.15). **A18:** `resumen_por_dia.sql` y `para_revisar()` validan los límites del calendario y fallan con SQLSTATE 22023 (§1.5) | Decisiones de Julio del 3/12/2026 sobre cada hallazgo. Lo que reciben el PDF y el bot no cambia: mismas columnas, mismos nombres, mismos tipos (el dinero sigue siendo `numeric` con dos decimales) y mismos valores para todo lo que ya funcionaba. Versión menor (§5): nada se quita ni se renombra, y los parámetros nuevos son opcionales |
| 18 | `ventas_por_dia.sql` valida sus límites igual que `resumen_por_dia.sql`: SQLSTATE 22023 con texto fijo, antes de leer tablas (§1.5 y §3.16; 3/12/2026, 001 T43) | Genera la misma serie de días y había quedado fuera de A18. Es solo un archivo de consulta: no hay migración ni cambia la versión de `reportes`. Lo que se pedía dentro del contrato devuelve lo mismo (§5) |
| 19 | Consulta nueva `resumen_por_semana.sql` (§3.18; 3/12/2026) | 005: las ventas por semana del reporte general de más de 31 días. Los totales de la semana tienen que salir de la base (R1). Es solo un archivo de consulta sobre `reportes.resumen_diario()`: no hay migración ni cambia la versión de `reportes` |
| 20 | Recortes del bot: `db/consultas/bot/` con cuatro archivos (§3.19; 3/12/2026, 003 T24) | Auditoría A2-10: el bot traía todas las filas y las descartaba en el Worker. Las consultas compartidas no cambian y el PDF recibe lo mismo. No hay migración ni cambia la versión de `reportes` |
| 21 | Consulta nueva `inventario_bajo.sql` (§3.20; 3/12/2026, auditoría A4b) | 006: la carga vigente de cada producto, su referencia, el porcentaje y el nivel (agotado, bajo o normal) tienen que salir de la base (R4), con el orden de las cargas en microsegundos. Antes el Worker ordenaba los lotes con `Date`, sumaba las cargas atrasadas, comparaba con el 20 % y redondeaba. Es solo un archivo de consulta sobre `reportes.compras()` y `reportes.existencias()`: no hay migración ni cambia la versión de `reportes` |
| 22 | Columnas nuevas al final de `resumen_por_dia.sql` (`mejor_dia`, `peor_dia`, `sin_ventas`, `dias_sin_ventas`), de `resumen_por_semana.sql` (`mejor_semana`) y de `ventas_por_dia.sql` (`mejor_dia`), y consulta nueva `asuntos_para_revisar.sql` (§3.5, §3.16, §3.18 y §3.21; 3/12/2026, auditoría A4b-16) | 001 R1: el PDF imprimía el mejor y el peor día, la mejor semana, cuántos días no tuvieron ventas y cuántos asuntos hay para revisar con cuentas hechas en Python sobre las filas. Ahora salen de las consultas y Python solo les da formato. Son solo archivos de consulta: no hay migración ni cambia la versión de `reportes`. Las columnas que había no cambian |
| 23 | `periodo`: tipo `semana_antepasada` (§4.2; 4/12/2026, 003 T26) | La semana de hace dos no se podía pedir sola: solo salía en la comparación de `resumen(semana_pasada)`. Es de las herramientas del bot: no cambia ninguna consulta ni la versión de `reportes` |
| 24 | Ganancia por producto y por categoría: columnas nuevas al final de `ventas_por_producto.sql`, `ventas_unidades_base.sql` y `ventas_por_categoria.sql` (§3.6 a §3.8), y `con_perdidas` en los recortes del bot (§3.19). La herramienta `ventas` las devuelve con `producto_ids` y con `categorias` (§4.3; 4/12/2026, 003 T28) | Uso real del 4/12/2026: se preguntó cuánto se ganó con las cervezas y el bot solo podía dar la ganancia de todo el negocio. Son solo archivos de consulta: no hay migración ni cambia la versión de `reportes`. Las columnas que había no cambian y el PDF recibe lo mismo |

## 7. Historial de versiones

| Versión | Fecha | Qué cambió |
| --- | --- | --- |
| 1.0.0 | 25/11/2026 | Primera versión, en producción desde ese día. |
| 1.1.0 | 29/11/2026 | Correcciones de la auditoría A1 (`spec/features/001-vistas-reportes/auditoria-a1.md`). **Columna nueva:** `existencias().con_compras`, al final (A05). **Endurecimiento sin cambio de firmas:** ruta `pg_catalog, pg_temp` en las nueve funciones (A01); en `para_revisar`, la cantidad de los conteos corregidos (A06), la clase de valor de cada clave del detalle (A07) y las cantidades de diez dígitos (A12); `corte_datos().ultimo_en_servidor` cuenta `resuelta_en` (A08); `alcanza_para` con cociente entero exacto (A13). `existencias.sql` toma `con_inventario` de `con_compras`. Se aplica con `db/migraciones/1.1.0.sql`. Versión menor (§5): ninguna función, parámetro ni columna se quita, se renombra ni cambia de tipo. |
| 1.2.0 | 3/12/2026 | Lo que necesita el aviso de inventario bajo (006). **Función nueva:** `compras(desde timestamptz)`, con `existencias_despues` (§2.9), y su consulta `compras_desde.sql` (§3.17). `info()` dice `1.2.0`. Las otras ocho funciones no cambian ni una letra (mismo md5 del cuerpo que en la 1.1.0). El lector gana `EXECUTE` en `compras`. Se aplica con `db/migraciones/1.2.0.sql`. Versión menor (§5): nada se quita, se renombra ni cambia de tipo. |
| 1.3.0 | 3/12/2026 | Cinco hallazgos de la auditoría A1 que habían quedado para después. **Sin tope en el dinero (A11):** `numeric` sin precisión fija y `round(…, 2)` en `ventas`, `perdidas`, `resumen_diario`, `para_revisar` y diez consultas. **Porcentajes extremos (A10):** en `resumen_comparado.sql`, nulo si no cabe en `integer`. **Derivados (A14):** en `para_revisar`, hasta 32 niveles y con detección de ciclos; sin producto base resuelto, `monto` y `detalle.costo_unitario` nulos. **Ventanas cortas (A15):** `ventas()` y `perdidas()` ganan dos parámetros opcionales, `llegada_desde` y `llegada_hasta`; `registros_tardios.sql` y `confirmadas_despues.sql` los usan y ya no arman toda la historia. **Calendario (A18):** `resumen_por_dia.sql` y `para_revisar()` rechazan con SQLSTATE 22023 un rango nulo, infinito, al revés o de más de 366 días (§1.5). `info()` dice `1.3.0`. Cambian cinco cuerpos (`info`, `ventas`, `perdidas`, `resumen_diario`, `para_revisar`) y cinco no (mismo md5 que en la 1.2.0). `ventas` y `perdidas` se borran y se vuelven a crear con su dueño, su ruta, sin `EXECUTE` para PUBLIC y con el del lector. Se aplica con `db/migraciones/1.3.0.sql`. Versión menor (§5). |
