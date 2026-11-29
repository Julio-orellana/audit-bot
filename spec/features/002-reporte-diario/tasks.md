# 002 · Tareas

Marca `[x]` al terminar. Entre paréntesis, el criterio que cubre cada tarea.

## Preparación (fase 0)

- [ ] T1. Crear el bot con BotFather; guardar el token como secreto y desactivar la opción de agregarlo a grupos (`/setjoingroups`).
- [ ] T2. Obtener el chat id de Julio con `getUpdates` (antes de configurar ningún webhook) y guardar `TELEGRAM_CHAT_IDS` y `TELEGRAM_CHAT_ID_ADMIN`.
- [ ] T3. Crear el repositorio privado y cargar los secretos de `plan.md` §7.

## Construcción

- [ ] T4. `fechas.py` y `pruebas/fechas.json`, compartido con el bot (CA-7).
- [x] T5. `textos.py`: formato de dinero, fechas, horas y frases de «Para revisar» (CA-3, CA-5). **Hecho (29/11):** sin *locale*; todas las frases de plan §4, incluido `registro_tardio` de venta y de pérdida, en su orden; el texto libre de la base pasa por un filtro de palabras prohibidas.
- [x] T6. `datos.py` y `consultas.py`, con las verificaciones de rol, solo lectura y versión (CA-10). **Hecho (28/11):** además, la ventana de `registros_tardios` para el reporte del día D (`plan.md` §2) y su prueba de CA-14 en la parte de datos. El aviso a Julio de CA-10 queda para T9 y T10.
- [x] T7. `pdf.py` a partir de `generar_muestra.py`, con recorte por prioridad (CA-1, CA-2, CA-4). **Hecho (29/11):** mide antes de dibujar; ganancia negativa y día sin ventas en rojo. Muestras en `reporte/muestras/`.
- [ ] T8. Diseño de los resúmenes semanal y mensual siguiendo el estilo de la muestra; Julio lo aprueba.
- [x] T9. `telegram.py` con reintentos y aviso a Julio (CA-8, CA-10). **Hecho (29/11):** httpx; hasta 3 reintentos ante 429 (`retry_after`, máximo 60 s) o 5xx; 403 y demás 4xx sin reintento.
- [x] T10. `generar.py` con `--fecha`, `--tipo`, `--destino`, `--forzar` y `--solo-pdf`. **Hecho (29/11):** `--destino julio|duenos`; `--tipo semanal|mensual` termina con «todavía no disponible»; `auto` (por defecto) envía el diario y anota qué resumen faltó. Marca de enviado en `reporte/enviados/` para R4.
- [x] T11. Pruebas de integración en CI con Postgres de servicio (CA-1 a CA-5, CA-7). **Hecho (29/11)** con los pasos de `ci.yml` reproducidos en local (Postgres 18 y Python 3.12 en Docker), más CA-8, CA-10, CA-12 y CA-14. **Falta en `ci.yml`** (T12): instalar `reporte/requirements.txt`; sin eso la recolección falla por `httpx` y `reportlab`.
- [ ] T12. `reporte-diario.yml` con los dos horarios, idempotencia por artefacto y `timeout-minutes` (CA-9, CA-11, CA-12).

## Puesta en marcha

- [ ] T13. Ejecución manual con `--destino julio` sobre 3 días reales y comparación con el Excel de Audit App generado con todos los productos (CA-6).
- [ ] T14. Una semana de envío automático solo a Julio; registrar la hora de llegada de cada día (CA-13).
- [ ] T15. Fase 3: agregar los chats de los dueños a `TELEGRAM_CHAT_IDS` (cada uno escribe primero `/start` al bot) y empezar las dos semanas de prueba.
- [ ] T16. Recoger los ajustes de lenguaje de los dueños y su respuesta sobre D1; registrar los resultados en `resultados.md`.
