# 001 · Vistas de reportes

| Campo | Valor |
| --- | --- |
| Estado | Borrador para aprobar. Tablas y columnas confirmadas el 20/11/2026 contra `audit-app` (commit `29762c2`). |
| Fase | 1 |
| Decisiones | D1 = A (provisional), D2 = B (funciones en lugar de vistas), D3 = A. Ver `plan.md` §2. |
| Lo usan | 002-reporte-diario y 003-bot-preguntas |

## 1. Objetivo

Crear en la base de Audit App (Neon) un esquema `reportes` de solo lectura que defina **en un solo lugar** todos los números del proyecto. El PDF y el bot solo filtran, suman y ordenan lo que da ese esquema, usando las mismas consultas compartidas (`db/consultas/`). Así las dos piezas dan siempre la misma cifra, y esa cifra es la misma que da Audit App.

## 2. Alcance

**Incluye**

- `db/reportes.sql`: crea el esquema `reportes` y sus objetos con `CREATE OR REPLACE`. Se puede ejecutar varias veces.
- `db/consultas/*.sql`: consultas con parámetros (rango de fechas, productos) que leen solo `reportes.*`.
- Comprobación de existencias contra `Producto.stock_teorico()` y de totales contra `services.resumen_general()` de Audit App.
- Procedimiento de respaldo, prueba en una rama de Neon, aplicación y reversión.

**No incluye**

- Tablas, triggers, extensiones ni índices en las tablas de Audit App. Si algo resulta lento, se anota y lo decide Julio.
- Ningún cambio en el esquema `public` ni en el código de Audit App.
- El rol de solo lectura: está en `db/rol-solo-lectura.sql`.

## 3. Definiciones (CONTEXTO.md §4, confirmadas en el código)

Coinciden con `inventario/services.py` (`resumen_producto` y `resumen_general`), que es lo que usa el reporte de Excel de Audit App.

| Término en el reporte | Definición exacta | Tabla |
| --- | --- | --- |
| **Vendió** | Σ `cantidad × precio_venta_unitario` con `tipo = 'venta'` | `inventario_movimientosalida` |
| **Productos vendidos** | Σ `cantidad` de las ventas, tal como se vendieron (un cubetazo cuenta 1) | ídem |
| **Lo que le costó** | Σ `cantidad × costo_unitario_snapshot` de las ventas. En un derivado, el snapshot ya es el costo del paquete (costo base × factor). | ídem |
| **Lo que se perdió** | Mermas (`tipo = 'merma'`) + faltantes confirmados (`tipo = 'ajuste'` y `cantidad > 0`), cada uno a `cantidad × costo_unitario_snapshot` | ídem |
| **Sobrante confirmado** | `tipo = 'ajuste'` y `cantidad < 0`. **No** suma a la ganancia ni resta a la pérdida, igual que en Audit App. | ídem |
| **Ganancia del día** | Vendió − lo que le costó − lo que se perdió. Es el `ganancia_neta` de Audit App. No incluye sueldos, alquiler, luz ni otros gastos. | — |
| **Faltó en el conteo (sin revisar)** | `estado = 'pendiente'` y diferencia vigente < 0, valorada al costo promedio del producto hasta la fecha del conteo (la misma regla que usará el ajuste al confirmarse). Va en «Para revisar» y **no** suma a la pérdida. | `inventario_discrepanciainventario` |
| **Existencias** | La regla de `Producto.stock_teorico()`: un producto base tiene compras − todas sus salidas (con signo) − Σ(salidas de cada derivado × `factor_equivalencia` actual). Un derivado no tiene existencias propias; solo se informa cuántos alcanzan (`existencias del base ÷ factor`, división entera). | `inventario_lotecompra`, `inventario_movimientosalida`, `inventario_producto` |
| **Unidades base** | En un derivado, `cantidad × factor_equivalencia`, contadas en su producto base. `Gallo lata` es otro producto y nunca suma a `Gallo`. | `inventario_producto` |
| **Día de un registro** | Su columna `fecha` (`DateField`), salvo que se decida otra cosa en D1. | — |
| **Día de un evento** (corrección, resolución de discrepancia) | El día calendario en `America/Guatemala` de su hora en el servidor (`inventario_correccionhistorial.fecha`, `resuelta_en`). | — |

## 4. Requisitos

- **R1. Esquema único.** Todo lo que crea este feature vive en el esquema `reportes`. Nada se crea, cambia ni borra fuera de él.
- **R2. Objetos y contrato** (columnas en `plan.md` §3):

  | Objeto | Para qué |
  | --- | --- |
  | `reportes.info` | Versión del contrato (semver), zona horaria y hora de corte de jornada (si D1 la usa) |
  | `reportes.productos` | Catálogo con nombre normalizado para buscar, categoría, activo, si es derivado, su base y su factor |
  | `reportes.ventas` | Una fila por venta vigente, con importe, costo, unidades base y producto base |
  | `reportes.perdidas` | Una fila por merma o faltante confirmado, con su costo y cuándo se confirmó |
  | `reportes.resumen_diario` | Por día: vendió, productos vendidos, costo, pérdida y ganancia |
  | `reportes.existencias` | Por producto base: existencias del sistema y último conteo físico |
  | `reportes.para_revisar` | Correcciones, faltantes sin revisar, faltantes descartados o reducidos, y registros con el reloj mal puesto |
  | `reportes.corte_datos` | Hasta qué hora llegaron datos al servidor (`max(creado_en)`) |

- **R3. Ventas vigentes.** Una venta eliminada ya no existe en la tabla (Audit App la borra físicamente) y por lo tanto no está en `reportes.ventas`. Una venta editada aparece con sus valores actuales. Las dos cosas aparecen en `reportes.para_revisar` a partir de `inventario_correccionhistorial`.
- **R4. Sin doble conteo.** El faltante confirmado se toma **solo** del `ajuste`, nunca también de `cantidad_confirmada` de la discrepancia.
- **R5. Seguridad.**
  - Los objetos se crean **sin** `security_invoker`, para que el rol lector los lea sin permiso sobre las tablas de Audit App.
  - De `auth_user` solo se expone un nombre para mostrar (`first_name last_name`, o `username` si están vacíos). Nunca `password`, `email` ni banderas de permisos.
- **R6. Contrato versionado.** Quitar o renombrar una columna sube la versión mayor de `reportes.info`. El PDF y el bot se detienen si la versión mayor no es la que esperan.
- **R7. Rendimiento.** Cada consulta de `db/consultas/` sobre 31 días termina en menos de 2 s.
- **R8. Respaldo y reversión.** Antes de aplicar en producción hay una rama de respaldo de Neon. La reversión deja la base exactamente como estaba.
- **R9. No romper Audit App.** Ninguna actualización futura de Audit App puede quedar bloqueada sin aviso por estos objetos (ver D2).

## 5. Criterios de aceptación

| # | Criterio | Cómo se mide |
| --- | --- | --- |
| CA-1 | `db/reportes.sql` se ejecuta dos veces seguidas sin error | Rama de prueba: dos ejecuciones con `ON_ERROR_STOP=1`, código de salida 0 |
| CA-2 | No cambia nada fuera de `reportes` | Huella de `pg_class`, `pg_attribute`, `pg_proc`, `pg_namespace` y `pg_default_acl` sin `reportes`, antes y después: idéntica |
| CA-3 | Existencias = `stock_teorico()` en el **100 %** de los productos (base y derivados) | Script de `plan.md` §5 sobre la misma rama: 0 diferencias |
| CA-4 | Totales = `resumen_general()` de Audit App al centavo (vendió, costo, merma, pérdida por ajuste, ganancia neta) en un día, una semana y un mes reales, con **todos** los productos | Mismo script: 0 diferencias en los 3 rangos |
| CA-5 | Los casos de §6 dan exactamente los resultados esperados | `pytest` sobre datos sintéticos |
| CA-6 | En todos los días, `ganancia = vendió − costo − pérdida` al centavo | Consulta sobre `resumen_diario`: 0 filas que no cuadren |
| CA-7 | Ningún objeto de `reportes` tiene una columna que contenga `password`, `email`, `token`, `secret` ni `is_` | `information_schema.columns`: 0 filas |
| CA-8 | Ningún objeto tiene `security_invoker`; el rol lector puede leer todos y no puede leer ninguna tabla de Audit App | `pg_class.reloptions` y prueba conectado como `reportes_lector` |
| CA-9 | Cada consulta de `db/consultas/` sobre 31 días tarda menos de 2 s | `EXPLAIN (ANALYZE)` en la rama de prueba |
| CA-10 | Hay respaldo antes de aplicar en producción y la reversión está probada | Rama `respaldo-pre-reportes-AAAAMMDD` creada; reversión ejecutada en la rama de prueba y CA-2 vuelve a dar idéntico |
| CA-11 | Con la opción elegida en D2, una migración de Audit App que cambia el tipo de una columna usada no deja a la app sin abrir | Prueba en la rama de prueba con una migración de ensayo (ver `plan.md` §7) |

> **Cambio (25/11/2026, PR de 001): cómo se miden con funciones (D2 = B).** Tres criterios estaban escritos para vistas:
>
> - **CA-2.** La huella (`db/verificacion/huella.sql`) deja fuera los permisos de `reportes_definidor`, porque con D2 = B ese rol recibe `SELECT` sobre 8 tablas de Audit App: es el único cambio fuera de `reportes` y es intencional. Esos permisos se comprueban uno por uno con `db/verificacion/permisos_fuera_de_reportes.sql` (deben ser exactamente 11 líneas). Los permisos de cualquier otro rol, incluido el lector, sí entran en la huella.
> - **CA-7.** Con funciones no hay columnas en `information_schema.columns`; se revisan los nombres de las columnas de salida y de los parámetros de cada función (`pg_proc.proargnames` e `information_schema.parameters`) y las claves de `detalle`.
> - **CA-8.** En `reportes` no hay vistas, así que no hay `security_invoker` que revisar. Se comprueba que cada función sea `SECURITY DEFINER`, con `search_path` fijo, cuerpo en texto y dueño `reportes_definidor`; que `PUBLIC` no pueda ejecutarlas; y, conectado como `reportes_lector`, que las ejecute todas y no pueda leer ni escribir ninguna tabla de Audit App.

## 6. Casos de referencia (datos sintéticos)

Compras del día D−1: 100 `Gallo` a Q12 y 24 `Gallo lata` a Q9. Movimientos del día D:

| # | Registro | Efecto esperado |
| --- | --- | --- |
| 1 | Venta: 10 `Gallo` a Q20 (snapshot Q12) | Vendió +200, costo +120, unidades base de `Gallo` +10 |
| 2 | Venta: 2 `Cubetazo gallo` (factor 6) a Q150 (snapshot Q72) | Vendió +300, costo +144, unidades base de `Gallo` +12 |
| 3 | Merma: 4 `Gallo`, motivo «quebradas» | Pérdida +48 |
| 4 | Conteo con faltante de 6 `Gallo`, resuelto con ajuste +6 (snapshot Q12) | Pérdida +72, una sola vez (R4) |
| 5 | Conteo con faltante de 3 `Gallo`, todavía pendiente | Pérdida +0; aparece en `para_revisar` valorado en Q36 |
| 6 | Venta de 3 micheladas (Q105) eliminada por un admin con motivo | No está en `ventas`; aparece en `para_revisar` con quién, a qué hora y el motivo |
| 7 | Venta: 5 `Gallo lata` a Q15 (snapshot Q9), `reloj_sospechoso = true` | Vendió +75, costo +45; no suma a `Gallo`; aparece en `para_revisar` |
| 8 | Conteo con sobrante de 2 `Gallo`, resuelto con ajuste −2 | Pérdida +0, ganancia +0; existencias +2 |
| 9 | Conteo con faltante de 1 `Gallo lata`, **descartado** | Pérdida +0; aparece en `para_revisar` («se revisó y no se ajustó») |

**Totales esperados del día D:** vendió Q575 · productos vendidos 17 · costo Q309 · pérdida Q120 · ganancia **Q146** · unidades base de `Gallo` vendidas 22.

**Existencias esperadas al cierre de D:** `Gallo` 70 (100 − 10 − 4 − 6 + 2 − 12) · `Cubetazo gallo` alcanza para 11 · `Gallo lata` 19.

**`para_revisar` esperado:** 4 elementos (casos 5, 6, 7 y 9).
