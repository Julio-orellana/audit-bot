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

### 1.1 La firma: formato exacto

El bot y `reporte/firma.py` calculan lo mismo. `HMAC` es HMAC-SHA256, y su resultado se escribe siempre en **base64url sin relleno** (43 caracteres: `A–Z a–z 0–9 - _`, sin `=`).

- **Secreto:** el texto de `PDF_FIRMA_SECRETO` en UTF-8, sin espacios ni saltos en los extremos (`trim`) y de 32 caracteres o más. Se usa como texto: aunque parezca hexadecimal, no se decodifica.
- **`destino_ref`** = los primeros 22 caracteres de `HMAC(secreto, chat_id)`. El `chat_id` va como texto decimal, con su `-` si es un grupo.
- **`firma`** = `HMAC(secreto, mensaje)` completo. El mensaje tiene las cinco entradas en orden alfabético, una por línea como `clave=valor`, unidas con `\n` y sin salto al final. Las vacías también van (`categorias=`). `firma` no se firma a sí misma.
- **Valores:** `productos` y `categorias` son ids numéricos separados por comas, sin espacios. `desde` y `hasta` son `AAAA-MM-DD`. Se firma el mismo texto que se manda en `inputs`, sin cambiarle nada.
- **Qué se acepta:** de 1 a 5 productos o de 1 a 3 categorías, nunca las dos cosas, y hasta 92 días. Las dos listas vacías con `desde` = `hasta` piden el reporte diario de ese día.

Vectores de prueba (datos inventados). Los comprueba `reporte/pruebas/test_firma.py`, y el bot debe dar lo mismo:

| | Vector 1: dos productos, un día | Vector 2: una categoría, tres días, un grupo |
| --- | --- | --- |
| secreto | `secreto-de-prueba-0123456789abcdef` | el mismo |
| chat_id | `123456789` | `-1001234567890` |
| `productos` | `12,34` | (vacío) |
| `categorias` | (vacío) | `7` |
| `desde` | `2026-12-01` | `2026-11-30` |
| `hasta` | `2026-12-01` | `2026-12-02` |
| **`destino_ref`** | `FdL4GEfE_VWdFFYjvuYHxx` | `fnkwuHDOtWWVfGevgH36Sn` |
| **`firma`** | `z2NgONm5cNmXeE4uO1OyPjV9ydHALdI5EKEZ__DMLOk` | `ebrqnEfM3bXXbbPDD6F6DnkzrC4xeqdaIzcbhRnEFdU` |

El mensaje del vector 1, tal como se firma:

```text
categorias=
desde=2026-12-01
destino_ref=FdL4GEfE_VWdFFYjvuYHxx
hasta=2026-12-01
productos=12,34
```

## 2. Consultas

- Se reusan `ventas_unidades_base.sql`, `ventas_por_categoria.sql`, `existencias.sql` y `perdidas.sql`.
- **Nueva:** `ventas_por_dia.sql`, con `:desde`, `:hasta`, `:producto_base_ids` o `:categoria_ids`. Da una fila por día calendario con unidades e importe, sobre `reportes.ventas()`. Es solo un archivo de consulta: no cambia la base ni la versión de `reportes`. Va en CONTRATO §3 con su número de cambio.

## 3. Secretos nuevos

- `PDF_FIRMA_SECRETO`, el mismo valor en el Worker (wrangler secret) y en GitHub Actions (gh secret set).
- El Worker reusa `GITHUB_DISPATCH_TOKEN`, que ya tiene Actions: write en el repositorio.

## 4. Riesgos

- **Entradas del flujo visibles** (repositorio público): por eso van solo ids, fechas y referencias firmadas (R2).
- **Abuso:** topes R3, y nada más que chats autorizados (R4).
- **Tercer pedido seguido del mismo chat:** GitHub guarda una sola ejecución en espera por grupo de concurrencia. Si un chat pide tres PDF mientras sale el primero, el segundo se cancela sin aviso. `queue: max` lo evitaría, pero `actionlint` 1.7.12 todavía no lo acepta. El bot puede no disparar otro mientras haya uno en camino.
- **Fallas fuera de Python** (instalación o tiempo límite): las avisa el paso «Avisar si falló» (`reporte/aviso_pedido.py`), que solo usa la biblioteca estándar y vuelve a comprobar la firma.
- **`PDF_FIRMA_SECRETO` distinto en el Worker y en GitHub:** todos los pedidos terminan en «firma inválida», en verde y sin avisar a nadie (CA-4). Si no llega ningún PDF, es lo primero que hay que revisar.
- **Retrasos de GitHub:** workflow_dispatch suele arrancar enseguida, a diferencia de schedule. Si a los 10 minutos no llegó, el usuario puede volver a pedirlo; el tope cuenta solo los envíos que sí salieron.

## 5. Orden

- **H1** (reporte/, flujo, consulta y spec) va en paralelo con G.
- **H2** (bot) va después de G y H1.
- Después, la auditoría **A4** (Codex) y las correcciones.
