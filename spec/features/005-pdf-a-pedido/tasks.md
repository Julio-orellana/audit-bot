# 005 · Tareas

## H1 · PDF y flujo (Claude Code)
- [x] T1. Copiar spec, plan y tasks a `spec/features/005-pdf-a-pedido/`.
- [x] T2. `db/consultas/ventas_por_dia.sql` + CONTRATO §3 + pruebas contra Postgres con los casos de referencia.
- [x] T3. `reporte/a_pedido.py`: firma, destino, datos, PDF, envío y R5.
- [x] T4. Plantilla del PDF de producto o categoría y muestras con datos inventados en `reporte/muestras/`.
- [x] T5. `.github/workflows/pdf-a-pedido.yml` + actionlint.
- [x] T6. Pruebas: firma alterada (CA-4), destino desconocido, suma por día = total (CA-2), un día y varios días, sin ventas, registros sin datos (CA-3).

## H2 · Bot (Claude Code)
- [x] T7. Intención «pdf» en el diccionario y herramienta `pedir_pdf` (esquema estricto).
  - Se le ofrece al modelo solo si el dueño pidió un PDF. Sin producto ni categoría: un día es el reporte diario; varios días, el reporte general (desde T14; antes el bot preguntaba de qué lo quería).
- [x] T8. Validación, topes en KV (R3), un solo pedido en curso por chat, destino_ref, firma y disparo.
  - **Nota de H1 (correcciones de A4a, 3/12/2026). El flujo ya espera esto:**
  - **`emitido`:** el flujo tiene una entrada más, `emitido`, y la firma cubre **seis** entradas (plan §1.1, con vectores nuevos; los de antes ya no sirven). Es la hora en que se firma, en UTC, al segundo y con `Z`: `new Date().toISOString().slice(0, 19) + "Z"`. Con milisegundos o con `+00:00`, el flujo lo rechaza.
  - **Firmar justo antes de disparar:** el pedido vence a los 15 minutos. Si el disparo se reintenta, se vuelve a poner `emitido` y se vuelve a firmar.
  - **Validar antes de disparar** (R2): `productos` y `categorias` son ids `[1-9][0-9]{0,17}` separados por comas (hasta 5 y hasta 3), o vacío; `desde` y `hasta`, `AAAA-MM-DD`; `destino_ref`, 22 caracteres base64url; `firma`, 43. El primer paso del flujo comprueba lo mismo y, si algo no pasa, termina sin avisarle a nadie: el chat no se entera.
  - **Fechas sin datos** (R7): si el período tiene un día futuro o empieza antes del primer día con datos, el flujo contesta al chat con un texto fijo en lugar del PDF. El bot puede dispararlo igual y dejar que el flujo conteste; el texto de confirmación de T9 no debería prometer un PDF de un día futuro.
- [x] T9. Textos fijos de confirmación, tope y error; «Excel, imagen o gráfica» siguen con la respuesta del plan (CA-6).
- [x] T10. Casos del banco y medición real con Luna (CA-7).
  - [x] Casos: `C09-f` a `C09-k` y `C03-e`, y `C09-b` y `C09-c` esperan `pedir_pdf`. Contados en `banco-preguntas.md` §8 (003).
  - [x] Medición real con `gpt-6-luna` (Julio, 3/12/2026, 23:02): núcleo 84/84 y completo 207/212. Cumple §8 de `banco-preguntas.md`.

## H3 · Reporte general y estado del PDF (Claude Code, 3/12/2026)
- [x] T14. `reporte/`: reporte general de varios días, `resumen_por_semana.sql` (CONTRATO §3.18) y muestras de una semana y de un mes (R8, CA-11).
- [x] T15. `bot/`: sin producto ni categoría no se pregunta; «todo» y el PDF pendiente (R8, CA-12 y CA-13); preguntas por el estado (R9, CA-14).
- [x] T16. Casos del banco: `C09-l` a `C09-v` y `C03-f` a `C03-h`. La medición con Luna es la de T10.
- [x] T17. Workers Logs en producción (`bot/wrangler.toml`).
- [ ] T18. Julio: desplegar, y probar CA-12 a CA-14 desde Telegram.

## Auditoría y entrega
- [x] T11. A4 (Codex · Astra 6.2 · alto): R2, R3, R4, inyección en entradas e idempotencia.
  - [x] A4a, la parte de H1 (`reporte/` y el flujo), el 3/12/2026: 11 hallazgos, A4a-01 a A4a-11. El informe no se publica.
  - [x] La parte del bot: A4b, 17 hallazgos. Evidencia: PR #40 y #41. El informe no se publica.
- [x] T12. Correcciones de A4.
  - [x] A4a-01 a A4a-11 (3/12/2026): hora del pedido firmada y vigencia de 15 minutos (01); entradas validadas en el primer paso y fuera del entorno del trabajo (02); fechas sin datos (03); avisos por destinatario y solo con `ok: true` (04 y 06); aviso a Julio sin el repositorio (05); categoría sin ventas (07); tamaño del PDF antes de enviar (08); cifras completas (09); rojo por significado (10); registros de las bibliotecas en WARNING (11).
  - [x] Las dos decisiones que dejó A4a en `reporte/` (#38): un pedido vencido o con la hora adelantada le avisa a Julio, y al chat no; y el reporte diario también deja las bibliotecas en WARNING.
  - [x] A4b-07 a A4b-11 (3/12/2026): cupos atómicos y liberación por intento (07 y 08), sin reintento si se pierde la respuesta (09), preguntas por un PDF (10) e insistencia confirmada (11).
  - [x] A4b-01 a 06 y 12 a 17 (3/12/2026). Evidencia: PR #41.
- [ ] T13. Julio: `PDF_FIRMA_SECRETO` en el Worker y en GitHub, desplegar y probar CA-1 a CA-6 desde Telegram.
  - [x] Secreto y despliegue. Evidencia: 4 ejecuciones correctas de `pdf-a-pedido.yml` el 3 y 4/12/2026; sin el mismo secreto en los dos lados, el flujo rechaza la firma.
  - [ ] Comprobar CA-1 a CA-6, uno por uno.

## Del uso real (3/12/2026)

- [x] T19. Período sin movimientos (R11 y CA-17): `reporte/a_pedido.py` pregunta a `resumen.sql` si el período tiene algún día con datos; si no, no arma el PDF y le manda al chat «No hay movimientos registrados en ese período todavía. Lo último llegó a las <hora>.», con la hora de `corte.sql`. Pruebas en `reporte/pruebas/test_a_pedido.py` y, con la base, en `db/pruebas/test_pdf_pedido.py`.
