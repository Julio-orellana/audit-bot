# 005 · Plan

## 1. Flujo

1. **Bot.** Reconoce la intención «pdf» (por el diccionario, como las intenciones cerradas) y llama a la herramienta nueva `pedir_pdf` con `{producto_ids | categorias, periodo}`.
2. **Servidor.**
   - Valida con las mismas reglas de `ventas` y resuelve el período a fechas.
   - Aplica los topes R3 en KV.
   - Calcula `destino_ref = base64url(HMAC-SHA256(PDF_FIRMA_SECRETO, chat_id))[:22]`.
   - Firma todas las entradas: `firma = HMAC(PDF_FIRMA_SECRETO, entradas ordenadas)`.
   - Dispara `pdf-a-pedido.yml` con workflow_dispatch, con el mismo token y la misma lógica de reintento que `despachar.ts`.
   - Responde al chat con el texto fijo «Listo, te preparo el PDF de <qué> de <cuándo>. Llega en uno o dos minutos.» El servidor lo redacta con nombres del resultado de la herramienta.
3. **Flujo `pdf-a-pedido.yml`:**
   - entradas: `productos`, `categorias`, `desde`, `hasta`, `destino_ref`, `firma`;
   - checkout, Python, `python -m reporte.a_pedido`;
   - con `concurrency: pdf-a-pedido-${{ inputs.destino_ref }}` y `timeout-minutes: 10`.
4. **`reporte/a_pedido.py`:**
   - verifica la firma; si no coincide, termina con código 0 sin enviar nada y registra solo «firma inválida»;
   - resuelve `destino_ref` contra `TELEGRAM_CHAT_IDS` y `TELEGRAM_CHAT_ID_ADMIN`; si no coincide ninguno, termina igual;
   - consulta, arma el PDF y lo manda con `sendDocument` a ese chat;
   - si falla, ejecuta R5.

## 2. Consultas

- Se reusan `ventas_unidades_base.sql`, `ventas_por_categoria.sql`, `existencias.sql` y `perdidas.sql`.
- **Nueva:** `ventas_por_dia.sql`, con `:desde`, `:hasta`, `:producto_base_ids` o `:categoria_ids`. Da una fila por día calendario con unidades e importe, sobre `reportes.ventas()`. Es solo un archivo de consulta: no cambia la base ni la versión de `reportes`. Va en CONTRATO §3 con su número de cambio.

## 3. Secretos nuevos

- `PDF_FIRMA_SECRETO`, el mismo valor en el Worker (wrangler secret) y en GitHub Actions (gh secret set).
- El Worker reusa `GITHUB_DISPATCH_TOKEN`, que ya tiene Actions: write en el repositorio.

## 4. Riesgos

- **Entradas del flujo visibles** (repositorio público): por eso van solo ids, fechas y referencias firmadas (R2).
- **Abuso:** topes R3, y nada más que chats autorizados (R4).
- **Retrasos de GitHub:** workflow_dispatch suele arrancar enseguida, a diferencia de schedule. Si a los 10 minutos no llegó, el usuario puede volver a pedirlo; el tope cuenta solo los envíos que sí salieron.

## 5. Orden

- **H1** (reporte/, flujo, consulta y spec) va en paralelo con G.
- **H2** (bot) va después de G y H1.
- Después, la auditoría **A4** (Codex) y las correcciones.
