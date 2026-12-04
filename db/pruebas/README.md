# Pruebas de `db/` (feature 001)

Prueban `db/reportes.sql`, `db/rol-solo-lectura.sql`, `db/migraciones/`, `db/endurecer-public.sql`, `db/fixtures/casos_referencia.sql`, `db/verificacion/` y las consultas de `db/consultas/` (leídas con `reporte/consultas.py` y `reporte/datos.py`) contra un **Postgres 18 local**. Nunca se conectan a Neon: se niegan a correr si el servidor no es `127.0.0.1`, `localhost` o un socket local.

## Cómo correrlas

```bash
docker run -d --name auditbot-pg18 -e POSTGRES_PASSWORD=local_solo_pruebas -p 127.0.0.1:55432:5432 postgres:18
```

```bash
python3 -m venv .venv && .venv/bin/pip install -r db/pruebas/requirements.txt
```

```bash
.venv/bin/python -m pytest db/pruebas -q
```

La contraseña de arriba no es un secreto: es la de un contenedor desechable que solo escucha en este equipo. Para usar otro servidor local, o el servicio de Postgres de CI:

```bash
PRUEBAS_ADMIN_URL="postgresql://postgres:<clave>@localhost:5432/postgres" .venv/bin/python -m pytest db/pruebas -q
```

En CI (`CI=true`) y sin `PRUEBAS_ADMIN_URL`, usan el `DATABASE_URL` del servicio de Postgres del flujo. Fuera de CI nunca miran `DATABASE_URL`. Si el servicio se llama distinto de `localhost` (por ejemplo `postgres`), hay que permitirlo con `PRUEBAS_HOSTS_PERMITIDOS=postgres`. Un host que contenga `neon` se rechaza siempre.

## Qué hacen con el servidor

Al empezar borran y vuelven a crear la base `reportes_pruebas` y los roles `audit_app_dueno`, `reportes_definidor` y `reportes_lector`; al terminar los borran (con `PRUEBAS_CONSERVAR=1` los dejan, para mirar con `psql`). Por eso el servidor debe ser uno de pruebas.

Los roles son de todo el servidor, no de una base. Si otra base del mismo servidor ya tiene aplicado `reportes.sql` (el flujo de CI lo aplica en la suya antes de llamar a pytest), `reportes_definidor` y `reportes_lector` no se borran: se reutilizan, y a `reportes_lector` se le cambia la contraseña. Esa otra base no se toca.

La base se arma como en Neon: el dueño de las tablas (`audit_app_dueno`) **no es superusuario**, y es él quien aplica `reportes.sql` y `rol-solo-lectura.sql`. Cada prueba que agrega datos lo hace en una transacción que se deshace, así que los 9 casos de referencia quedan siempre intactos.

## Qué cubre cada archivo

| Archivo | Criterio de 001 `spec.md` §5 |
| --- | --- |
| `test_reportes_ca1_idempotencia.py` | CA-1: dos ejecuciones seguidas, sin error y sin cambios |
| `test_reportes_ca2_huella_y_reversion.py` | CA-2 (huella idéntica) y ensayo local de la reversión de CA-10 |
| `test_reportes_ca5_casos_referencia.py` | CA-5: los 9 casos de §6, uno por uno, leídos como `reportes_lector` |
| `test_reportes_ca6_ca7_cuadre_y_columnas.py` | CA-6 (ganancia = vendió − costo − pérdida) y CA-7 (nombres prohibidos) |
| `test_reportes_ca8_seguridad.py` | CA-8: `SECURITY DEFINER`, `search_path`, dueño, y que el lector no lee ni escribe |
| `test_reportes_ca11_migraciones.py` | CA-11: cambiar el tipo de una columna usada pasa sin error. Auditoría A1: una lectura abierta hace esperar a un `ALTER` (A16) y `info()` no avisa de un cambio incompatible, las funciones sí al llamarlas (A17) |
| `test_reportes_reglas.py` | Reglas del contrato: negativos, redondeo, cada tipo de `para_revisar`, D1 y D3 |
| `test_reportes_paridad_audit_app.py` | Ensayo local de CA-3 y CA-4 contra las fórmulas de Audit App transcritas |
| `test_reportes_compras.py` | Contrato 1.2.0 (006): `reportes.compras(desde)` con lotes de base y de derivado, empates y salidas antes y después; `existencias_despues` contra `existencias()` reconstruida a la hora de cada lote y contra la regla escrita en Python con movimientos al azar; el lector la ejecuta y no lee tablas; `compras_desde.sql` y su cursor; y `db/verificacion/compras_contra_existencias.sql` |
| `test_reportes_migracion_1_3_0.py` | `db/migraciones/1.3.0.sql` y su reversión: copia literal de `reportes.sql`, los diez cuerpos y sus md5, qué cinco cambian, 1.2.0 → 1.3.0 igual que instalar de cero, `ventas` y `perdidas` borradas y vueltas a crear con su dueño, ruta y permisos, lo que el PDF y el bot reciben antes y después, lo que no acepta, el lector ejecuta las diez y no lee tablas, huella de Audit App, reversión y reaplicación, y el ensayo con COMMIT (también con `psql`). A la 1.2.0 se llega con la propia reversión (`reportes_migraciones.py`) |
| `test_migraciones_plantilla.py` | Auditoría A4b-17: `db/migraciones/README.md`. Ejecuta el bloque que exige la ACL del contrato antes de sustituir funciones, leído del propio README: pasa con la ACL que instala el proyecto y se detiene con el lector con opción de delegar, con un permiso a PUBLIC o a otro rol, con uno que no dio el dueño y con una función sin ACL propia. Y que con la variante de la auditoría se habría detenido antes de que la 1.3.0 borrara nada |
| `test_reportes_auditoria_a1_1_3_0.py` | Auditoría A1, lo cerrado en 1.3.0: importes sin tope (A11), porcentajes que no caben en `integer` (A10), derivados encadenados y ciclos (A14), ventanas cortas con las mismas filas que antes y sin armar la historia (A15) y límites del calendario con SQLSTATE 22023 (A18, y los mismos en `ventas_por_dia.sql`, 001 T43). Al final, cómo fallaba cada uno con la 1.2.0. Con `MEDIR_A15=1` y `-s` corre además la medición de A15 sobre 200 000 movimientos e imprime la tabla |
| `test_reportes_migracion_1_2_0.py` | `db/migraciones/1.2.0.sql` y su reversión: copia literal de la 1.2.0 publicada, los diez cuerpos y sus md5, 1.1.0 → 1.2.0, lo que no acepta, el lector conserva lo suyo y gana `compras`, huella de Audit App, reversión y reaplicación. A la 1.2.0 y a la 1.1.0 se llega con las reversiones (`reportes_migraciones.py`); las pruebas de la 1.1.0 de `test_reportes_migracion.py` parten de ahí |
| `test_reportes_auditoria_a1.py` | Auditoría A1, lo corregido en 1.1.0: ruta de búsqueda (A01), `con_compras` (A05), conteos corregidos (A06), clases de valor del detalle (A07), corte de datos (A08), enteros de diez dígitos (A12), «alcanza para» (A13), las guardas del lector (A03, A04) y lo que viene de PUBLIC (A02, A19), con `db/endurecer-public.sql` ensayado en una transacción que se deshace |
| `test_reportes_migracion.py` | `db/migraciones/1.1.0.sql` y su reversión: copia literal de `reportes.sql`, 1.0.0 → 1.1.0 igual que instalar de cero, lo que no acepta, permisos del lector y huella |
| `test_consultas_destacados.py` | Auditoría A4b-16: lo que el PDF imprime contado o destacado sale de las consultas. `mejor_dia`, `peor_dia`, `sin_ventas` y `dias_sin_ventas` de `resumen_por_dia.sql`, `mejor_semana` de `resumen_por_semana.sql`, `mejor_dia` de `ventas_por_dia.sql` y `asuntos_para_revisar.sql`, que da siempre el número de frases de PARA REVISAR; y, de punta a punta, que el PDF escribe eso |
| `test_consultas_contrato.py` | 001-T9: columnas y tipos de las 20 consultas según `db/consultas/CONTRATO.md` §3, y dinero con 2 decimales |
| `test_consultas_inventario_bajo.py` | 006 y auditoría A4b: `inventario_bajo.sql` (CONTRATO §3.20). La referencia, el porcentaje y el nivel (A4b-06); el orden de las cargas con microsegundos (A4b-03); la ventana de 24 horas, la cuenta por `lote_id` y la revisión completa (A4b-02); `rearmar`; y que el lector la ejecuta. Las pruebas hacen de KV: le pasan a cada revisión lo que salió de la anterior |
| `test_consultas_referencia.py` | 001-T9: cada consulta da los valores de §6 sobre los casos de referencia, leída como `reportes_lector` |
| `test_consultas_reglas.py` | 001-T9: porcentajes, inactivos, desempates, «qué se está acabando», orden de «para revisar» y búsqueda |
| `test_consultas_bot.py` | 003 A2-10: los recortes del bot (`db/consultas/bot/`) dan las mismas filas y totales que la consulta completa, con 10 000 movimientos. Con `-s` muestra las filas antes y después |
| `test_consultas_datos.py` | 002-T6: las tres comprobaciones de `reporte/datos.py` (rol, solo lectura y versión) y la conexión |
| `test_consultas_registros_tardios.py` | 002 CA-14: ventana de `registros_tardios` y que no cambia las cifras del día |
| `test_reporte_pdf.py` | 002 CA-1 a CA-5, CA-8, CA-10, CA-12 y CA-14: el PDF diario de punta a punta, con Telegram simulado. Con `GUARDAR_MUESTRAS=1` guarda las 5 muestras del diario en `reporte/muestras/` |
| `test_pdf_pedido.py` | 005 CA-1 a CA-3 y CA-11: el PDF a pedido y el reporte general con los casos de referencia, la suma por día y el envío solo al chat que lo pidió, con Telegram simulado. Con `GUARDAR_MUESTRAS=1` guarda sus 4 muestras |
| `test_catalogo_db.py` | 004 CA-1 a CA-3 y R3: la detección de cambios del catálogo como `reportes_lector`, con Telegram simulado. Confirma sus productos de prueba y los borra al terminar |

El traductor de parámetros y la ventana de registros tardíos, que no necesitan base, se prueban en `reporte/pruebas/test_consultas.py`; los textos, el PDF, Telegram y `generar.py`, en el resto de `reporte/pruebas/`.

El repositorio es público (002 spec R7): las pruebas del PDF comparan con `reporte/pruebas/ayudas_texto.py`, que al fallar no imprime el texto del PDF, cifras ni nombres. `PRUEBAS_MOSTRAR_TEXTO=1` lo muestra en el equipo propio.

`db/endurecer-public.sql` es una propuesta que nadie aplica: ni estas pruebas al armar la base ni los flujos. Solo se ensaya dentro de transacciones que se deshacen.

`reportes_base.py` tiene las rutas y los nombres comunes, `reportes_migraciones.py` lleva la base de una versión a otra y guarda los md5 de cada una, `reportes_ayudas.py` inserta filas de prueba y `reportes_referencia.py` es la transcripción a Python de `MotorStockCosto` y `resumen_general()` de Audit App (commit `29762c2`).

CA-3 y CA-4 se miden de verdad con `db/verificacion/comparar_con_audit_app.py`, dentro de `manage.py shell` de Audit App y sobre la rama `prueba-reportes`. CA-9 y CA-10 también son de la rama de Neon.
