# Ruta

| Fase | Feature | Entregable | Días |
| --- | --- | --- | --- |
| 0 | — | Copia vigente de Audit App confirmada; nombres reales de tablas; specs 001–003; bot de Telegram, rol de solo lectura y proyecto de OpenAI creados | 1 |
| 1 | 001-vistas-reportes | Esquema `reportes` en Neon, con respaldo previo y prueba en base de pruebas; comprobación contra `stock_teorico` | 1 |
| 2 | 002-reporte-diario | PDF diario por GitHub Actions; primero solo a Julio | 2–3 |
| 3 | — | Prueba de dos semanas con los dueños y ajustes de lenguaje | en paralelo |
| 4 | 003-bot-preguntas | Worker con funciones fijas y banco de unas 30 preguntas; elección entre `gpt-6-luna` y `gpt-6.1-terra` | 4–5 |
| 5 | — | Guía para los dueños, monitoreo y entrega | 1 |

Total: 9–11 días de trabajo (unas 4 semanas a medio tiempo).

## Criterios de terminado

- **Fase 1:** las existencias de la vista coinciden con `stock_teorico` en el 100% de los productos.
- **Fase 2:** el PDF de un día real cuadra con el reporte de Excel de Audit App para la misma fecha.
- **Fase 4:**
  - cero cifras inventadas en el banco de preguntas;
  - rechaza chats no autorizados y pedidos de escritura;
  - respeta el tope de gasto.
