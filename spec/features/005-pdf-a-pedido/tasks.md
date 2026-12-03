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
  - Se le ofrece al modelo solo si el dueño pidió un PDF. Sin producto ni categoría: un día es el reporte diario; varios días, el bot pregunta de qué lo quiere.
- [x] T8. Validación, topes en KV (R3), un solo pedido en curso por chat, destino_ref, firma y disparo.
  - **Nota de H1 (correcciones de A4a, 3/12/2026). El flujo ya espera esto:**
  - **`emitido`:** el flujo tiene una entrada más, `emitido`, y la firma cubre **seis** entradas (plan §1.1, con vectores nuevos; los de antes ya no sirven). Es la hora en que se firma, en UTC, al segundo y con `Z`: `new Date().toISOString().slice(0, 19) + "Z"`. Con milisegundos o con `+00:00`, el flujo lo rechaza.
  - **Firmar justo antes de disparar:** el pedido vence a los 15 minutos. Si el disparo se reintenta, se vuelve a poner `emitido` y se vuelve a firmar.
  - **Validar antes de disparar** (R2): `productos` y `categorias` son ids `[1-9][0-9]{0,17}` separados por comas (hasta 5 y hasta 3), o vacío; `desde` y `hasta`, `AAAA-MM-DD`; `destino_ref`, 22 caracteres base64url; `firma`, 43. El primer paso del flujo comprueba lo mismo y, si algo no pasa, termina sin avisarle a nadie: el chat no se entera.
  - **Fechas sin datos** (R7): si el período tiene un día futuro o empieza antes del primer día con datos, el flujo contesta al chat con un texto fijo en lugar del PDF. El bot puede dispararlo igual y dejar que el flujo conteste; el texto de confirmación de T9 no debería prometer un PDF de un día futuro.
- [x] T9. Textos fijos de confirmación, tope y error; «Excel, imagen o gráfica» siguen con la respuesta del plan (CA-6).
- [ ] T10. Casos del banco y medición real con Luna (CA-7).
  - [x] Casos: `C09-f` a `C09-k` y `C03-e`, y `C09-b` y `C09-c` esperan `pedir_pdf`. Contados en `banco-preguntas.md` §8 (003).
  - [ ] Medición real con `gpt-6-luna`, núcleo y completo.

## Auditoría y entrega
- [ ] T11. A4 (Codex · Astra 6.2 · alto): R2, R3, R4, inyección en entradas e idempotencia.
  - [x] A4a, la parte de H1 (`reporte/` y el flujo), el 3/12/2026: 11 hallazgos, A4a-01 a A4a-11. El informe no se publica.
  - [ ] La parte del bot, cuando exista H2.
- [ ] T12. Correcciones de A4.
  - [x] A4a-01 a A4a-11 (3/12/2026): hora del pedido firmada y vigencia de 15 minutos (01); entradas validadas en el primer paso y fuera del entorno del trabajo (02); fechas sin datos (03); avisos por destinatario y solo con `ok: true` (04 y 06); aviso a Julio sin el repositorio (05); categoría sin ventas (07); tamaño del PDF antes de enviar (08); cifras completas (09); rojo por significado (10); registros de las bibliotecas en WARNING (11).
  - [ ] Las de la parte del bot.
- [ ] T13. Julio: `PDF_FIRMA_SECRETO` en el Worker y en GitHub, desplegar y probar CA-1 a CA-6 desde Telegram.
