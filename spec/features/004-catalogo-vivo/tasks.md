# 004 · Tareas

## MVP (004-a)

- ~~T1. Generar `bot/catalogo/conocidos.json` inicial desde `reportes.productos`.~~ **Reemplazada por la caché** (decisión del 29/11/2026): no hay archivo en el repositorio; la primera revisión arma la lista.
- [x] T2. `reporte/catalogo.py`: comparación, señales de calidad (R3) y texto del aviso (CA-1, CA-2). Probado con Postgres de prueba y Telegram simulado; **falta CA-1 y CA-2 en `prueba-reportes`** (Julio y Claude, `plan.md` §1.1).
- [x] T3. Integrarlo al flujo diario: aviso solo a `TELEGRAM_CHAT_ID_ADMIN` y lista cifrada en la caché de Actions, sin commits (CA-3).
  - [x] 3/12/2026 (decisión de Julio con la auditoría A4b-01): el aviso sale solo si ese chat está también en `TELEGRAM_CHAT_IDS`; si no, `reporte/catalogo.py` se niega con un texto fijo. El paso del flujo recibe la lista para comprobarlo.

## Sprint 2 (004-b)

- [x] T4. `validar.ts` con la lista de palabras genéricas y pruebas de «litro», «marinero grande» y «light» (CA-4).
- [x] T5. `proponer.ts` con salida estructurada, `store: false` y tope por producto (CA-10).
- [x] T6. Endpoint `/interno/proponer` con `INTERNO_SECRETO`; el flujo diario lo llama todos los días, con un reintento a los 30 s. **Falta cargar los secretos** (`bot/README.md`).
- [x] T7. `aprobar.ts`: botones, «Elegir», `agregar:` / `quitar:`, recordatorio y archivo (CA-5 a CA-8). **Falta que Julio confirme los textos.**
- [x] T8. Registro de términos no encontrados en `buscar_productos` (CA-9).
- [x] T9. Respaldo de los apodos aprobados: la versión anterior en KV antes de cada cambio y el JSON por Telegram los lunes (`plan.md` §5). Nada en el repositorio.
- [x] T10. Prueba de punta a punta, local (`bot/pruebas/aprobar.test.ts`): producto inventado → propuesta → Aprobar → la pregunta lo encuentra → `quitar:` → ya no. La rama `prueba-reportes` ya no existe y no se crean productos de prueba en producción (Julio, 4/12/2026): la prueba real es con el próximo producto nuevo del bar.
