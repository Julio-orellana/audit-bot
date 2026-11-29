# 002 · Tareas

Marca `[x]` al terminar. Entre paréntesis, el criterio que cubre cada tarea.

## Preparación (fase 0)

- [x] T1. Crear el bot con BotFather; guardar el token como secreto y desactivar la opción de agregarlo a grupos (`/setjoingroups`). **Hecho (25/11, confirmado por Julio el 29/11):** secreto `TELEGRAM_BOT_TOKEN` en GitHub.
- [x] T2. Obtener el chat id de Julio con `getUpdates` (antes de configurar ningún webhook) y guardar `TELEGRAM_CHAT_IDS` y `TELEGRAM_CHAT_ID_ADMIN`. **Hecho (25/11):** los dos secretos en GitHub; `TELEGRAM_CHAT_IDS` tiene solo el chat de Julio y se queda así en la fase 2 (decisión del 29/11).
- [x] T3. Crear el repositorio privado y cargar los secretos de `plan.md` §7. **Hecho (25/11):** los 4 secretos y la variable `REPORTES_ROL`. **Cambio:** el repositorio es público desde el 29/11 (spec R7); se aceptan por ahora los 60 días sin actividad que apagan los horarios, y en el sprint 3 un Cron Trigger de Cloudflare lanzará el flujo (decisión del 29/11).

## Construcción

- [ ] T4. `fechas.py` y `pruebas/fechas.json`, compartido con el bot (CA-7).
- [x] T5. `textos.py`: formato de dinero, fechas, horas y frases de «Para revisar» (CA-3, CA-5). **Hecho (29/11):** sin *locale*; todas las frases de plan §4, incluido `registro_tardio` de venta y de pérdida, en su orden; el texto libre de la base pasa por un filtro de palabras prohibidas.
- [x] T6. `datos.py` y `consultas.py`, con las verificaciones de rol, solo lectura y versión (CA-10). **Hecho (28/11):** además, la ventana de `registros_tardios` para el reporte del día D (`plan.md` §2) y su prueba de CA-14 en la parte de datos. El aviso a Julio de CA-10 queda para T9 y T10.
- [x] T7. `pdf.py` a partir de `generar_muestra.py`, con recorte por prioridad (CA-1, CA-2, CA-4). **Hecho (29/11):** mide antes de dibujar; ganancia negativa y día sin ventas en rojo. Muestras en `reporte/muestras/`.
- [ ] T8. Diseño de los resúmenes semanal y mensual siguiendo el estilo de la muestra; Julio lo aprueba.
- [x] T9. `telegram.py` con reintentos y aviso a Julio (CA-8, CA-10). **Hecho (29/11):** httpx; hasta 3 reintentos ante 429 (`retry_after`, máximo 60 s) o 5xx; 403 y demás 4xx sin reintento.
- [x] T10. `generar.py` con `--fecha`, `--tipo`, `--destino`, `--forzar` y `--solo-pdf`. **Hecho (29/11):** `--destino julio|duenos`; `--tipo semanal|mensual` termina con «todavía no disponible»; `auto` (por defecto) envía el diario y anota qué resumen faltó. Marca de enviado en `reporte/enviados/` para R4.
- [x] T11. Pruebas de integración en CI con Postgres de servicio (CA-1 a CA-5, CA-7). **Hecho (29/11)** con los pasos de `ci.yml` reproducidos en local (Postgres 18 y Python 3.12 en Docker), más CA-8, CA-10, CA-12 y CA-14. `ci.yml` instala ya `reporte/requirements.txt` (T12).
- [x] T12. `reporte-diario.yml` con los dos horarios, idempotencia por artefacto y `timeout-minutes` (CA-9, CA-11, CA-12). **Hecho (29/11):** horarios `47 12` y `27 13` con destino `duenos`; a mano, `fecha`, `tipo`, `destino` (por defecto `julio`) y `forzar`. La búsqueda del artefacto está en `reporte/idempotencia.py`; el de los dueños se llama `enviado-<tipo>-<fecha>` y el de las pruebas de Julio lleva `-julio` al final, para que una prueba no bloquee el envío a los dueños. Si la API de GitHub falla, termina en rojo sin enviar (el horario de las 7:27 lo reintenta). Permisos `contents: read` y `actions: read`, `timeout-minutes: 10`, concurrencia `reporte-diario` sin cancelar, Python 3.12 con caché de pip. Validación sin Telegram: `actionlint` en `.github/workflows/flujos.yml` y `reporte/pruebas/test_flujo_reporte_diario.py` y `test_idempotencia.py` en CI.
  - **CA-9 ✅ (29/11):** con la API de GitHub simulada, la segunda ejecución con el artefacto presente termina en verde sin enviar, con `forzar` vuelve a enviar, un artefacto vencido no cuenta y la prueba de Julio no bloquea a los dueños. **En Actions:** ejecución 46284797840 (`destino=julio`, 28/11) envió y subió `enviado-diario-2026-11-28-julio`; la segunda, 46288127656, terminó en verde con «Ya se había enviado», «Generar y enviar» y «Guardar la marca» saltados y ningún artefacto. `forzar` no se probó en Actions para no enviar otra vez (lo cubre la prueba simulada). El sufijo `-julio` queda aprobado (29/11).
  - **CA-12 ✅ (29/11):** los secretos solo están en el `env` del paso «Generar y enviar», nunca en `run` ni en `with`; ningún `${{ }}` dentro de `run`; el artefacto es un solo archivo (la marca `.txt` de `generar.py`, sin el PDF), con `if-no-files-found: error`; el registro de `generar.py` e `idempotencia.py` no muestra token, URL, chats, cifras ni nombres (pruebas de CA-12 de T11 y `test_idempotencia.py`). **En Actions:** en los registros de las ejecuciones 46284797840 y 46288127656, 0 coincidencias de `api.telegram.org/bot`, `postgres`, `neon` y `Q[0-9]`; el artefacto tiene un solo archivo de 258 bytes con `tipo`, `fecha`, `destino` y `enviado_en`. Si falla la consulta del artefacto, basta el correo de falla de GitHub (decisión del 29/11).
  - **CA-11:** `timeout-minutes: 10` como tope. **Duración ✅:** 20 s la ejecución que envió y 16 s la que no. **Falta:** el tamaño del PDF real (< 200 KB), que se ve en Telegram.

## Puesta en marcha

- [ ] T13. Ejecución manual con `--destino julio` sobre 3 días reales y comparación con el Excel de Audit App generado con todos los productos (CA-6).
- [ ] T14. Una semana de envío automático solo a Julio; registrar la hora de llegada de cada día (CA-13).
- [ ] T15. Fase 3: agregar los chats de los dueños a `TELEGRAM_CHAT_IDS` (cada uno escribe primero `/start` al bot) y empezar las dos semanas de prueba.
- [ ] T16. Recoger los ajustes de lenguaje de los dueños y su respuesta sobre D1; registrar los resultados en `resultados.md`.
