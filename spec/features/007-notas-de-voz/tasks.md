# 007 · Tareas

- [x] T1. Spec, plan y tareas. Parámetros de `gpt-transcribe` y de los botones, verificados en la documentación oficial.
- [x] T2. `transcripcion.ts`: palabras clave y petición (R3).
- [x] T3. `estado.ts`: texto pendiente, de un solo uso, que vence a los 10 minutos (R4, R6).
- [x] T4. `telegram.ts` e `index.ts`: notas, `callback_query` y la función común de contestar (R1, R5, R7).
- [x] T5. `voz.ts`: tope de duración, gasto, confirmación y corrección (R1, R2).
- [x] T6. `pruebas/voz.test.ts`: CA-1 a CA-11.
- [x] T7. Banco de voz: casos, transcriptor falso y audios sintéticos (CA-12).
- [x] T8. `bot/README.md`, y 003 al día en lo que cambia.

## Entrega

- [x] T9. Julio: confirmar los textos nuevos (3/12/2026).
- [x] T10. Julio: correr el banco de voz con el modelo real. Hecho (4/12/2026, 00:04): 90 % sin ruido y 80 % con ruido, los mínimos.
- [x] T11. Julio: desplegar producción y actualizar `allowed_updates` del webhook. Hecho (4/12/2026), con `callback_query`.
