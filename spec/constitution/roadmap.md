# Ruta (por sprints, actualizada el 25/11/2026)

## MVP (Sprint 1, 7 días)

Al final del día 7, los dueños reciben el PDF diario y le pueden hacer al bot las preguntas principales.

| Entra en el MVP | Queda para el Sprint 2 |
| --- | --- |
| 001 completa: funciones de `reportes` en producción, incluidos lo más vendido, el orden por existencias y el precio | Función `compras` (opcional) |
| 002: **solo el PDF diario** | Resúmenes semanal y mensual |
| 003: 6 funciones, diccionario base (banco §2–§3), períodos coloquiales, guarda de cifras, topes, seguridad y modelo elegido con el **banco núcleo** (~80 casos) | Banco completo (~200 casos) y ajuste fino |
| 004-a: aviso diario de productos nuevos o cambiados | 004-b: propuesta de apodos y aprobación con botones |
| Guía de una página para los dueños | 008: modo aprendizaje |

## Quién hace qué

| Quién | Hace | Carpetas |
| --- | --- | --- |
| **Claude Code** | Implementación principal: SQL de `reportes`, consultas compartidas, PDF y herramientas del bot | `db/`, `reporte/`, `bot/src/herramientas/` |
| **Codex** | Implementación en paralelo: CI, fechas (Python y TS), Worker base (webhook, seguridad, KV, topes), banco en JSON y su ejecutor. **Auditorías cruzadas.** | `.github/`, `bot/` (excepto `herramientas/`), `pruebas/` |
| **Claude (este chat)** | Specs, prompts, operaciones en Neon (ramas, aplicar en producción), revisión de resultados | `spec/` |
| **Julio** | Revisar y fusionar PRs, comparación con Audit App, limpieza del catálogo, contraseñas y cuentas, dueños | — |

**Reglas para trabajar en paralelo:**

- Cada agente trabaja en su propia rama de git, con `git worktree` y su propia carpeta. Todo entra a `main` por PR, y Julio fusiona.
- El **contrato** se congela el día 1 a mediodía y se cambia solo con un PR propio: las firmas de `db/consultas/*.sql` y los esquemas JSON de las 6 herramientas.
- Ningún agente se conecta a Neon de producción. Las pruebas usan Postgres local o la rama `prueba-reportes`.

## Sprint 1, día por día

| Día | Claude Code | Codex | Julio / Claude (chat) | Hito |
| --- | --- | --- | --- | --- |
| 1 | Contrato (consultas y esquemas) → `db/reportes.sql` (funciones) + `casos_referencia.sql` | CI con Postgres + esquema; `fechas.py` y `fechas.ts` con `pruebas/fechas.json` | Contraseña del rol; limpieza del catálogo (§9 del banco) con los dueños; cuenta de Cloudflare | Contrato congelado |
| 2 | Pruebas de 001 en verde; consultas compartidas | Worker base: webhook, secreto, lista blanca, KV, topes, registros sin texto | Claude aplica en `prueba-reportes`; Julio corre la comparación con Audit App | 001 cuadra en la rama |
| 3 | `reporte/` (PDF diario) + Telegram | **Auditoría A1:** SQL de `reportes` (seguridad y cifras) | Claude aplica 001 en producción, de día | 001 en producción |
| 4 | Flujo de GitHub Actions; primer PDF a Julio | Banco núcleo (~80 casos) en JSON + ejecutor | Julio revisa el PDF contra el Excel | PDF diario llegando a Julio |
| 5 | Herramientas del bot + adaptador del modelo (Luna / Haiku) + guarda de cifras + diccionario | Corrige con Claude Code lo que salga de A1; integra el ejecutor del banco | Cuenta de Anthropic/OpenAI con límite | Bot responde en el Worker de prueba |
| 6 | Correr el banco y corregir fallas; 004-a; **auditoría A2** del Worker (lo escribió Codex, así que lo audita Claude Code) | Corrige lo que salga de A2 | Elegir modelo; bot activo solo para Julio | Bot en producción para Julio |
| 7 | Correcciones finales | Correcciones finales | **Revisión A3:** cifras de PDF, bot y Excel de un mismo día; guía para los dueños; agregar sus chats | **MVP entregado: empieza la prueba** |

**Auditorías (solo las necesarias):**

- **A1 · SQL de `reportes`:** funciones `SECURITY DEFINER` con `search_path` fijo, sin escrituras y con las cifras de los casos de referencia.
- **A2 · Seguridad del Worker:** secreto del webhook, lista blanca, topes, registros sin texto e intentos de cambiar las reglas.
- **A3 · Cifras de punta a punta:** el PDF, el bot y el Excel cuadran el mismo día. No la hace un agente: la hacen Julio y un script.

## Sprint 2 (semana 2, durante la prueba con los dueños)

- Resúmenes semanal y mensual (002).
- 004-b: propuesta de apodos y aprobación con botones.
- Banco completo (~200 casos) y ajuste fino.
- `compras` (si se aprueba).
- 008: modo aprendizaje, durante la semana de prueba (decisión de Julio, 4/12/2026).
- Ajustes de lenguaje que pidan los dueños.

## Sprint 3 (semana 3)

- Cierre de la prueba, confirmación de D1 y ajustes finales.
- Entrega formal: guía, monitoreo, propuesta Q500 + Q200 al mes.
- Borrar las ramas de prueba de Neon.

## Criterios de terminado

- **001:** existencias = `stock_teorico()` en el 100 % de los productos y totales = Excel en un día, una semana y un mes.
- **002:** el PDF de un día real cuadra con el Excel de Audit App.
- **003:**
  - ≥ 95 % de aciertos en el banco (en el MVP, sobre el banco núcleo);
  - 0 cifras inventadas;
  - rechaza chats no autorizados y pedidos de escritura;
  - respeta los topes.
- **004:** ningún apodo entra sin aprobación de Julio.
