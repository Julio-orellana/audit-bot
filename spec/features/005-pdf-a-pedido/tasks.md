# 005 · Tareas

## H1 · PDF y flujo (Claude Code)
- [x] T1. Copiar spec, plan y tasks a `spec/features/005-pdf-a-pedido/`.
- [x] T2. `db/consultas/ventas_por_dia.sql` + CONTRATO §3 + pruebas contra Postgres con los casos de referencia.
- [x] T3. `reporte/a_pedido.py`: firma, destino, datos, PDF, envío y R5.
- [x] T4. Plantilla del PDF de producto o categoría y muestras con datos inventados en `reporte/muestras/`.
- [x] T5. `.github/workflows/pdf-a-pedido.yml` + actionlint.
- [x] T6. Pruebas: firma alterada (CA-4), destino desconocido, suma por día = total (CA-2), un día y varios días, sin ventas, registros sin datos (CA-3).

## H2 · Bot (Claude Code)
- [ ] T7. Intención «pdf» en el diccionario y herramienta `pedir_pdf` (esquema estricto).
- [ ] T8. Validación, topes en KV (R3), un solo pedido en curso por chat, destino_ref, firma y disparo.
- [ ] T9. Textos fijos de confirmación, tope y error; «Excel, imagen o gráfica» siguen con la respuesta del plan (CA-6).
- [ ] T10. Casos del banco y medición real con Luna (CA-7).

## Auditoría y entrega
- [ ] T11. A4 (Codex · Astra 6.2 · alto): R2, R3, R4, inyección en entradas e idempotencia.
- [ ] T12. Correcciones de A4.
- [ ] T13. Julio: `PDF_FIRMA_SECRETO` en el Worker y en GitHub, desplegar y probar CA-1 a CA-6 desde Telegram.
