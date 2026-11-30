# Auditoría A2 del bot de preguntas

**Veredicto: corregir antes de abrir el bot a los dueños.** Una pregunta puede recibir un importe sin ventas que lo respalden. El seguimiento puede conservar texto libre y dos entregas simultáneas pueden consumir la misma plaza o generar dos respuestas. Los controles de lectura de Postgres sí funcionaron en las pruebas locales.

Revisión del 29 de noviembre de 2026 sobre `cf22608c2dfee23983a9097e4de8e505e82e70d0`. Se revisaron la especificación, el plan, las tareas, el contrato SQL §4, el README, ambos entornos de Wrangler y el recorrido completo de `bot/src/`. Los números de línea corresponden a ese commit.

## 1. Hallazgos

| N.º | Severidad | Archivo y línea | Descripción |
| --- | --- | --- | --- |
| A2-01 | alta | `bot/src/guarda_cifras.ts:475` | La guarda acepta cifras del mensaje y metadatos de errores como respaldo de datos del negocio. |
| A2-02 | media | `bot/src/pregunta.ts:253` | La guarda revisa un texto distinto del que se entrega a Telegram. |
| A2-03 | alta | `bot/src/seguimiento.ts:45` | El seguimiento conserva texto libre de la conversación y lo reenvía al modelo. |
| A2-04 | alta | `bot/src/index.ts:98` | KV permite duplicar entregas y perder actualizaciones de cupo y gasto. |
| A2-05 | media | `bot/src/index.ts:123` | El gasto diario se comprueba sin reservar el costo de la petición que se autoriza. |
| A2-06 | media | `bot/src/registro.ts:96` | El nombre de función permite que texto ajeno al catálogo llegue al registro. |
| A2-07 | media | `bot/src/aclaracion.ts:131` | Las opciones pueden quedar guardadas antes de validar que la consulta sea ejecutable. |
| A2-08 | media | `bot/src/pregunta.ts:261` | Una aclaración queda activa aunque el dueño nunca reciba la pregunta. |
| A2-09 | media | `bot/src/index.ts:159` | El Worker lee el cuerpo completo antes de limitar sus bytes o la longitud del mensaje. |
| A2-10 | media | `bot/src/herramientas/perdidas.ts:34` | Algunas herramientas transfieren todas las filas a través de Hyperdrive antes de recortar el detalle. |
| A2-11 | media | `bot/src/telegram.ts:101` | Cada fragmento de Telegram obtiene diez segundos nuevos, incluso al final del plazo. |
| A2-12 | baja | `.gitignore:4` | Los archivos de secretos locales específicos de cada entorno de Wrangler pueden entrar al repositorio. |
| A2-13 | baja | `bot/README.md:82` | El procedimiento de despliegue invoca Wrangler sin tener el CLI fijado en el proyecto. |
| A2-14 | baja | `bot/src/telegram.ts:33` | El validador acepta mensajes incompletos que su propio tipo declara inválidos. |
| A2-15 | media | `bot/src/index.ts:103` | Cada entrega nueva sigue consumiendo escrituras en KV después de agotarse el cupo del chat. |
| A2-16 | media | `bot/src/pregunta.ts:267` | El modelo puede afirmar un hecho del inventario sin haber consultado ninguna herramienta. |

## 2. Evidencia, pruebas y correcciones

En una copia temporal del commit, Node 24.22.1 y workerd ejecutaron la suite con PostgreSQL 17.10 local, el rol lector y los datos sintéticos de referencia. Pasaron 941 pruebas en 18 archivos. La única omitida es el aviso que solo corre cuando falta la base (`bot/pruebas/base.test.ts:390`). El chequeo de TypeScript también pasó con las pruebas propuestas.

Los 21 casos siguientes expresan el comportamiento esperado después de corregir. Los ejecuté sobre el commit auditado y los 21 fallaron en la aserción indicada. Para repetirlos en una copia de trabajo, pegar el encabezado y los bloques TypeScript en orden en `bot/pruebas/auditoria-a2.test.ts` y ejecutar desde `bot/` el comando `npm test -- pruebas/auditoria-a2.test.ts`. Telegram y ambos proveedores se simularon. Las pruebas de concurrencia usan un almacén en memoria. No se midieron facturación, carga ni latencias reales.

### Encabezado común de las pruebas

```ts
import { reset } from "cloudflare:test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { claveAclaracion, leerOpciones, opcionesParaGuardar } from "../src/aclaracion";
import { cargar } from "../src/consultas";
import { cifrasConRespaldo, revisarCifras } from "../src/guarda_cifras";
import { crearContexto, ejecutarHerramienta } from "../src/herramientas";
import { procesar } from "../src/index";
import { leerRespuestaOpenai } from "../src/modelo/openai";
import { depurar, hashChat } from "../src/registro";
import { consultasParaRecordar } from "../src/seguimiento";
import { esUpdate } from "../src/telegram";
import { claves, contarMensaje, leerTopes, momentoGuatemala, sumarGasto } from "../src/topes";
import { DUENO, envCon, interceptarRed, llamar, solicitud, update } from "./utiles";
import gitignore from "../../.gitignore?raw";
import * as guarda from "../src/guarda_cifras";
import paquete from "../package.json";

const ahora = new Date("2026-11-29T18:00:00Z");
const contexto = () => crearContexto({ consulta: async () => [] }, ahora);
const parametros = { producto_ids: [1], categorias: null, orden: null, limite: null };
const opciones = [
  { herramienta: "ventas", parametros: { ...parametros, periodo: null } },
  { herramienta: "existencias", parametros },
];
function entornoLocal() {
  const datos = new Map<string, string>();
  const estado = {
    get: async (k: string) => datos.get(k) ?? null,
    put: async (k: string, v: string) => { datos.set(k, v); },
    delete: async (k: string) => { datos.delete(k); },
  };
  const env = envCon("openai", { ESTADO: estado as unknown as KVNamespace });
  return { datos, env };
}
beforeEach(async () => { await reset(); });
afterEach(() => { vi.restoreAllMocks(); });
```

### A2-01 · La guarda acepta cifras del mensaje y metadatos de errores como respaldo de datos del negocio

R1 exige una fuente del tipo y período correctos. El plan §5 permite repetir un número de la pregunta, pero el código pierde su unidad y su función. En la prueba, pedir tres productos respaldó un importe de venta sin consultar. Un error de validación también aportó dos cantidades a la guarda. Los campos de eco y las categorías desconocidas están clasificados como texto en `campos.ts:80–84`. Además, todos los importes se reúnen sin distinguir indicador, producto o período (`guarda_cifras.ts:380–389,492–506`). La existencia de un importe en la respuesta SQL tampoco demuestra que sea la ganancia que el modelo le atribuye.

**Corrección sugerida.** Separar filtros y citas del usuario de los datos contables. Validar afirmaciones contra una medida, unidad, entidad y período concretos de resultados correctos. Para los errores, usar mensajes del servidor. Mantener la plantilla como salida ante una comprobación fallida.

```ts
test("una cantidad solicitada no certifica ventas en quetzales", () => {
  const fuentes = { pregunta: "Muestre los 3 productos principales", resultados: [] };
  expect(revisarCifras("Ventas: Q3.", fuentes).ok).toBe(false);
});
test("los límites de validación no son cantidades del negocio", () => {
  const error = { error: { codigo: "limite_fuera_de_rango", minimo: 1, maximo: 20 } };
  expect(cifrasConRespaldo({ pregunta: "", resultados: [error] }).cantidad.size).toBe(0);
});
```

### A2-02 · La guarda revisa un texto distinto del que se entrega a Telegram

El espía recibió una frase con énfasis y Telegram recibió la frase ya limpia. El orden consta en `pregunta.ts:253,267`. En particular, `textos.ts:71–76` elimina delimitadores, lo que puede unir caracteres y cambiar la lectura de una cifra. La prueba usa un saludo para observar esa diferencia directamente.

**Corrección sugerida.** Calcular una vez el texto visible, con toda su limpieza, revisar ese valor y enviar el mismo. Conservar la plantilla si se rechaza.

```ts
test("la guarda revisa exactamente el texto que llega al chat", async () => {
  const { env } = entornoLocal();
  const revision = vi.spyOn(guarda, "revisarCifras");
  const red = interceptarRed([{ texto: "**Buen día**" }]);
  await llamar(solicitud(update({ texto: "Hola" })), env);
  expect(red.enviados).toHaveLength(1);
  expect(revision.mock.calls.at(-1)?.[0]).toBe(red.enviados[0]!.text);
});
```

### A2-03 · El seguimiento conserva texto libre de la conversación y lo reenvía al modelo

La ruta real de ventas ignoró una categoría ajena al catálogo al resolver por id. El serializador conservó esa categoría. También conservó un fragmento de búsqueda que difería del nombre del producto encontrado. `herramientas/index.ts:63–68` limpia para ejecutar, `modelo/conversar.ts:158` conserva los argumentos iniciales y `seguimiento.ts:45–67` los copia o toma el texto buscado. La normalización de `buscar_productos.ts:48–60` conserva la procedencia del texto. En los 15 minutos siguientes `textos.ts:233–246` incorpora el valor como contexto, incluso ante una pregunta nueva. El tope de cuatro consultas y 4.000 caracteres limita cantidad y duración.

**Corrección sugerida.** Construir el seguimiento a partir de los parámetros efectivos de la consulta. Guardar ids de catálogo, período y enumeraciones validadas. Resolver las búsquedas coincidentes por identidad de catálogo. Aplicar el mismo contrato al leer las entradas antiguas o descartarlas.

```ts
test("el seguimiento conserva solo parámetros efectivos", async () => {
  const argumentos = { ...parametros, periodo: null, categorias: ["anotación de prueba"] };
  const resultado = await ejecutarHerramienta("ventas", argumentos, contexto());
  expect(resultado).not.toHaveProperty("error");
  const guardado = consultasParaRecordar([{ ronda: 1, nombre: "ventas", argumentos, resultado: { ...resultado }, duracionMs: 1 }]);
  expect(JSON.stringify(guardado)).not.toContain("anotación de prueba");
});
test("una búsqueda coincidente se recuerda por catálogo y no por el fragmento escrito", () => {
  const consulta = consultasParaRecordar([{
    ronda: 1, nombre: "buscar_productos", argumentos: { texto: "gall" }, duracionMs: 1,
    resultado: { texto_buscado: "gall", productos: [{ producto_id: 1, nombre: "Gallo" }] },
  }]);
  expect(JSON.stringify(consulta)).not.toContain('"gall"');
});
```

### A2-04 · KV permite duplicar entregas y perder actualizaciones de cupo y gasto

En memoria, sin latencia de replicación, dos entregas del mismo comando produjeron dos respuestas, una sola plaza admitió dos operaciones y dos cargos de 10.000 y 20.000 millonésimas dejaron 20.000. Cada operación lee y después escribe por separado (`index.ts:98–108`, `topes.ts:96–104,132–137`). El consumo único de una aclaración repite el patrón con lectura y borrado (`aclaracion.ts:163–167`). El margen de una pregunta que supone el plan §6 carece de garantía. En Cloudflare también puede fallar una escritura cercana sobre la misma clave. [Consistencia de KV](https://developers.cloudflare.com/kv/concepts/how-kv-works/) · [Límite de escritura por clave](https://developers.cloudflare.com/kv/api/write-key-value-pairs/#limits-to-kv-writes-to-the-same-key)

**Corrección sugerida.** Coordinar la admisión y el consumo de opciones con operaciones transaccionales. Usar el update como clave idempotente y conciliar los cargos con un identificador único. Distinguir un trabajo admitido de uno completado para poder recuperar un fallo entre recepción y respuesta.

```ts
test("dos cargos locales se conservan completos", async () => {
  const { env, datos } = entornoLocal();
  const clave = claves.gasto(momentoGuatemala(ahora).dia);
  await Promise.all([sumarGasto(env, ahora, 0.01), sumarGasto(env, ahora, 0.02)]);
  expect(datos.get(clave)).toBe("30000");
});
test("una plaza local solo se concede una vez", async () => {
  const { env } = entornoLocal();
  const tope = { ...leerTopes(env), mensajesMinuto: 1 };
  const contar = () => contarMensaje(env, "chat-de-prueba", ahora, tope);
  const cupos = await Promise.all([contar(), contar()]);
  expect(cupos.filter(c => c.permitido)).toHaveLength(1);
});
test("dos entregas locales del mismo comando producen una respuesta", async () => {
  const { env } = entornoLocal();
  const red = interceptarRed();
  const mensaje = { message_id: 1, chat: { id: DUENO, type: "private" as const }, text: "/ayuda" };
  await Promise.all([procesar(env, 1, mensaje, ahora), procesar(env, 1, mensaje, ahora)]);
  expect(red.enviados).toHaveLength(1);
});
```

### A2-05 · El gasto diario se comprueba sin reservar el costo de la petición que se autoriza

Una petición secuencial arrancó con saldo inferior al costo de un token de entrada. La admisión compara lo ya gastado (`topes.ts:115–117`), las rondas posteriores avanzan sin mirar el saldo (`modelo/conversar.ts:182–210`) y el cargo llega al final (`pregunta.ts:193–195`). CA-9 comprueba el rechazo después de superar el tope. Con la contabilidad correcta todavía cabe un exceso durante la pregunta admitida. Si falta usage en una respuesta, los adaptadores aceptan cero (`modelo/openai.ts:68–79`, `modelo/anthropic.ts:69–82`). Una falla de escritura del cargo solo queda registrada. El presupuesto es compartido, así que un dueño puede consumir el saldo de todos. La prueba no cuantifica una factura real.

**Corrección sugerida.** Reservar por petición una cota conservadora de entrada y salida, ajustar el máximo de salida al saldo y liquidar el consumo real. Mantener la reserva ante un costo desconocido o una liquidación fallida hasta conciliarla. Validar precios positivos y vinculados al modelo elegido al arrancar.

```ts
test("un saldo insuficiente para la propia entrada evita iniciar un turno", async () => {
  const { env } = entornoLocal();
  env.PRESUPUESTO_DIARIO_USD = "0.000001";
  env.PRECIO_ENTRADA_USD_MTOK = "2";
  const red = interceptarRed();
  await llamar(solicitud(update()), env);
  expect(red.peticiones).toHaveLength(0);
});
test("el coste desconocido de un turno no se acepta como cero", () => {
  expect(() => leerRespuestaOpenai({ status: "completed", output: [] })).toThrow();
});
```

### A2-06 · El nombre de función permite que texto ajeno al catálogo llegue al registro

El depurador publicó una etiqueta sintética que cumple la expresión regular pero no identifica ninguna función. El nombre viene del proveedor. Aunque el despachador rechaza la herramienta, `modelo/conversar.ts:158` conserva el nombre y `pregunta.ts:185–189` lo registra. La etiqueta también puede convertirse en la función principal. La prueba confirma el canal de texto. No se observó una credencial real en los registros.

**Corrección sugerida.** Usar una lista de funciones y motivos internos autorizados al serializar. Para un nombre desconocido, registrar solo el código cerrado. Mantener los contadores de tokens como números.

```ts
test("una etiqueta de función ajena al vocabulario se omite o se sustituye", () => {
  const evento = depurar({ evento: "herramienta", funcion: "muestra_sintetica" });
  expect(evento.funcion).not.toBe("muestra_sintetica");
});
```

### A2-07 · Las opciones pueden quedar guardadas antes de validar que la consulta sea ejecutable

Un id entero inválido superó el esquema, la preparación y la comprobación de categorías. La ejecución posterior sí lo rechaza en `herramientas/comun.ts:179–184`. También se admiten opciones sin comprobar que lo ofrecido en la frase y los filtros se refieran al mismo producto y período. Se trata de una incoherencia de la aclaración. Al seleccionar, el servidor vuelve a despachar por las herramientas cerradas a escritura.

**Corrección sugerida.** Compartir una preparación semántica sin efectos entre la ejecución y la persistencia. Derivar la frase visible y las dos consultas de la misma selección canónica, respetando la relación entre presentación y producto base.

```ts
test("una opción con un id inválido se descarta antes de reservarla", async () => {
  const par = [opciones[0], { herramienta: "existencias", parametros: { ...parametros, producto_ids: [0] } }];
  const leidas = leerOpciones(JSON.stringify(par));
  const guardables = leidas && await opcionesParaGuardar(leidas, contexto());
  expect(guardables).toBeNull();
});
```

### A2-08 · Una aclaración queda activa aunque el dueño nunca reciba la pregunta

Con un envío simulado que devuelve HTTP 403, la clave de aclaración siguió presente. La escritura ocurre antes de devolver el texto y `index.ts:135` ignora el resultado booleano del envío. Durante diez minutos una respuesta corta posterior puede seleccionar una opción que el dueño nunca vio.

**Corrección sugerida.** Activar la aclaración solo después de que se entregue la pregunta. Asociarla al update o al mensaje entregado y proteger la confirmación contra una entrega posterior del mismo chat.

```ts
test("una pregunta de aclaración que no se entregó no queda activa", async () => {
  const { env, datos } = entornoLocal();
  const chat = await hashChat(DUENO, env.TELEGRAM_WEBHOOK_SECRET);
  const red = interceptarRed([{ texto: "¿Vendidos o disponibles? <opciones>" + JSON.stringify(opciones) + "</opciones>" }]);
  const simulado = red.espia.getMockImplementation()!;
  red.espia.mockImplementation(async (entrada, init) => String(entrada).endsWith("/sendMessage")
    ? new Response(null, { status: 403 }) : simulado(entrada, init));
  await llamar(solicitud(update()), env);
  expect(datos.has(claveAclaracion(chat))).toBe(false);
});
```

### A2-09 · El Worker lee el cuerpo completo antes de limitar sus bytes o la longitud del mensaje

Con el secreto ficticio válido y un cuerpo mínimo, el espía observó una lectura JSON pese al tamaño excesivo anunciado. El flujo tampoco cuenta los bytes reales cuando falta el encabezado y el chat aún no se ha autorizado. `telegram.ts:33–34` acepta cualquier longitud de texto. Se requiere el secreto para llegar al analizador. El límite de la zona es mucho mayor que un update de texto normal. [Límites del cuerpo en Workers](https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits)

**Corrección sugerida.** Fijar un presupuesto de bytes compatible con los updates admitidos, descartar tamaños declarados excesivos y limitar el flujo antes de decodificar. Comprobar aparte la longitud que se entrega al modelo.

```ts
test("un tamaño declarado excesivo se descarta antes de interpretar JSON", async () => {
  const { env } = entornoLocal();
  const req = solicitud({});
  req.headers.set("content-length", "100000000");
  const json = vi.spyOn(req, "json");
  await llamar(req, env);
  expect(json).not.toHaveBeenCalled();
});
```

### A2-10 · Algunas herramientas transfieren todas las filas a través de Hyperdrive antes de recortar el detalle

La consulta de pérdidas trae cada movimiento del período (`db/consultas/perdidas.sql:22–23`). El Worker conserva diez después de recibirlos (`perdidas.ts:45`). También se pide límite nulo en ventas por categoría (`ventas.ts:94–108`), se recorren todas las presentaciones en ventas por base (`ventas.ts:62–79`) y se recortan pendientes en memoria (`pendientes_revision.ts:30–39`). Una consulta autorizada de un período concurrido puede consumir transferencia, memoria y una conexión aunque el mensaje final sea breve. No se midió saturación en producción.

**Corrección sugerida.** Acotar el detalle en Postgres y conservar los totales del conjunto completo con agregados o ventanas antes del recorte. Mantener el contrato del PDF si necesita todas las filas. Medir las filas transferidas, además de las devueltas al modelo.

```ts
test("la consulta de detalle de pérdidas tiene un límite de filas en el servidor", () => {
  const sql = cargar("perdidas").sql.replace(/--[^\n]*/g, "");
  expect(sql).toMatch(/\b(limit|fetch\s+(first|next))\b/i);
});
```

### A2-11 · Cada fragmento de Telegram obtiene diez segundos nuevos, incluso al final del plazo

Con reloj simulado en 24.999 ms, el último envío pidió 10.000 ms aunque el margen del plan era de unos 5.001 ms. Los fragmentos se envían en serie. El cierre del lector puede añadir un segundo y el registro de gasto y seguimiento también espera a KV (`pregunta.ts:177–195,233`). El límite de herramientas usa una carrera de promesas que deja de esperar el SQL ya en curso (`modelo/conversar.ts:118–125,163–167`). El rol dispone de un timeout por sentencia. La prueba verifica el plazo concedido, sin inferir latencia de producción. [Duración de waitUntil](https://developers.cloudflare.com/workers/platform/limits/#duration)

**Corrección sugerida.** Propagar un vencimiento absoluto al envío, las operaciones de estado y la base. Reservar margen para el respaldo y el envío. Si quedan varios fragmentos pendientes, reanudar una entrega idempotente desde trabajo durable.

```ts
test("con el tiempo del turno consumido el envío recibe solo el margen restante", async () => {
  const { env } = entornoLocal();
  const red = interceptarRed();
  const simulado = red.espia.getMockImplementation()!;
  const timeout = vi.spyOn(AbortSignal, "timeout");
  let reloj = 0;
  red.espia.mockImplementation(async (entrada, init) => {
    const r = await simulado(entrada, init);
    if (String(entrada).endsWith("/responses")) reloj = 24999;
    return r;
  });
  await procesar(env, 1, { message_id: 1, chat: { id: DUENO, type: "private" }, text: "Hola" },
    ahora, { reloj: () => reloj });
  expect(red.enviados).toHaveLength(1);
  expect(Number(timeout.mock.calls.at(-1)?.[0])).toBeLessThanOrEqual(5001);
});
```

### A2-12 · Los archivos de secretos locales específicos de cada entorno de Wrangler pueden entrar al repositorio

Git ignoró `bot/.dev.vars` y dejó visible el nombre de prueba `bot/.dev.vars.produccion` al consultar ambos con `git check-ignore`. El segundo nombre corresponde a un entorno declarado en `bot/wrangler.toml:46`. Es una exposición potencial por un commit accidental. El árbol auditado no contiene ese archivo. [Secretos locales de Wrangler](https://developers.cloudflare.com/workers/configuration/secrets/#local-development-with-secrets)

**Corrección sugerida.** Agregar la exclusión de `.dev.vars.*` junto a la existente y comprobar los nombres de los dos entornos con Git.

```ts
test("el repositorio excluye las variantes locales de secretos de Wrangler", () => {
  expect(gitignore.split(/\r?\n/)).toContain(".dev.vars.*");
});
```

### A2-13 · El procedimiento de despliegue invoca Wrangler sin tener el CLI fijado en el proyecto

El README usa `npx wrangler` para secretos, bindings y despliegue. `bot/package.json:10–20` fija todas las dependencias declaradas, pero omite el CLI. El lockfile tampoco contiene una instalación de wrangler. En una instalación limpia, el procedimiento depende de la resolución de npx fuera del lockfile. La prueba inspecciona el manifiesto local.

**Corrección sugerida.** Declarar la versión exacta del CLI usada para el proyecto, regenerar el lockfile y ejecutar el binario instalado por npm ci.

```ts
test("el CLI usado para el despliegue tiene versión exacta en el proyecto", () => {
  expect(String(Reflect.get(paquete.devDependencies, "wrangler") ?? "")).toMatch(/^\d+\.\d+\.\d+$/);
});
```

### A2-14 · El validador acepta mensajes incompletos que su propio tipo declara inválidos

Un mensaje de prueba sin message_id fue aceptado como Mensaje, aunque `telegram.ts:12–15` lo exige. También admite cualquier cadena como tipo de chat. La comparación posterior con private mantiene cerrada la autorización a grupos. La consecuencia actual del identificador ausente es aceptar trabajo malformado después de superar los demás filtros.

**Corrección sugerida.** Validar message_id y los valores de tipo de chat admitidos o reducir explícitamente el tipo a la proyección que se acepta. Cubrir campos faltantes y tipos desconocidos en el validador de entrada.

```ts
test("el validador de Mensaje exige su identificador", () => {
  expect(esUpdate({ update_id: 1, message: { chat: { id: DUENO, type: "private" }, text: "Hola" } })).toBe(false);
});
```

### A2-15 · Cada entrega nueva sigue consumiendo escrituras en KV después de agotarse el cupo del chat

Con el contador de día por encima del máximo y el aviso ya consumido, un comando descartado dejó una clave adicional. La marca de duplicado se escribe antes de comprobar la cuota y dura 24 horas. El atajo de `topes.ts:98` evita reescribir el contador diario, pero no la marca de entrega. La persona autorizada que agotó su cuota aún puede consumir la cuota de almacenamiento compartida.

**Corrección sugerida.** Combinar deduplicación y admisión en la misma operación. Una vez cerrado el cupo y emitido el aviso, descartar con un estado de tamaño acotado por chat y ventana. Conservar la idempotencia de las entregas que sí fueron admitidas.

```ts
test("una vez agotado el cupo, un comando descartado no crea estado por entrega", async () => {
  const { env, datos } = entornoLocal();
  const chat = await hashChat(DUENO, env.TELEGRAM_WEBHOOK_SECRET);
  datos.set(claves.mensajesDia(chat, momentoGuatemala(ahora).dia), "41");
  interceptarRed();
  const antes = datos.size;
  await procesar(env, 1, { message_id: 1, chat: { id: DUENO, type: "private" }, text: "/ayuda" }, ahora);
  expect(datos.size).toBe(antes);
});
```

### A2-16 · El modelo puede afirmar un hecho del inventario sin haber consultado ninguna herramienta

Ante una consulta de inventario, el proveedor simulado respondió que las existencias estaban agotadas. El Worker entregó la frase sin resultados. La guarda acepta un texto sin cifras y `pregunta.ts:235–248` reconoce unas pocas respuestas especiales. El texto del dueño y el contexto comparten un mensaje de usuario con delimitadores de texto (`textos.ts:233–246`), mientras el rol de sistema sí permanece separado. La prueba demuestra qué respuesta permite el servidor. La probabilidad de inducir al proveedor real quedó fuera de la auditoría.

**Corrección sugerida.** Exigir una ejecución pertinente para las respuestas sobre el negocio. Para saludos, permisos, falta de datos y aclaraciones, seleccionar una intención cerrada con texto del servidor. Tratar siempre la conversación y el texto del catálogo como datos.

```ts
test("una pregunta de inventario sin consulta recibe una respuesta de falta de datos", async () => {
  const { env } = entornoLocal();
  const red = interceptarRed([{ texto: "Las existencias están agotadas." }]);
  await llamar(solicitud(update({ texto: "¿Qué queda en inventario?" })), env);
  expect(red.enviados).toHaveLength(1);
  expect(red.enviados[0]!.text).not.toBe("Las existencias están agotadas.");
});
```

## 3. Controles que funcionaron y alcance de la comprobación

- **Webhook.** Solo `POST /telegram` llega a autenticación. Un encabezado ausente o distinto y un secreto esperado vacío producen 401 antes de leer el cuerpo. Se comparan resúmenes SHA-256 de 32 bytes con `timingSafeEqual` (`index.ts:34–45,146–159`). El largo original no provoca una comparación entre buffers desiguales. El código acepta cualquier secreto configurado no vacío y no impone entropía mínima. La calidad del secreto aprovisionado quedó sin verificar.
- **Autorización.** Antes de programar el procesamiento, se exige chat privado y coincidencia exacta con la lista de dueños o el administrador (`index.ts:49–53,173–183`). Los casos de grupos y extraños no dispararon consultas ni respuestas. El JSON ilegible se descarta. Los comandos y adjuntos autorizados reciben texto fijo sin modelo. El acuse 200 se entrega antes de esperar el modelo.
- **Herramientas y SQL.** Los dos adaptadores anuncian seis herramientas estrictas. El servidor comprueba nombre propio, campos obligatorios, tipos y enumeraciones. El contrato §4.5 permite descartar parámetros superiores desconocidos y registrar el ajuste. Esos valores no llegan al SQL. Los nombres de consultas salen de un catálogo fijo y los valores se entregan por separado a pg (`consultas.ts:96–103,127–135,148–160,264–281`). La conexión comprueba `current_user` y la versión antes de consultar. Todas las consultas del lector se ejecutan con `BEGIN TRANSACTION READ ONLY`. La suite local rechazó un rol distinto. Los permisos efectivos de Neon y la configuración real de la caché de Hyperdrive requieren una comprobación de despliegue.
- **Capacidad.** Por pregunta hay como máximo tres rondas, ocho herramientas ejecutadas por ronda, cuatro peticiones de modelo y 4.096 tokens de salida por petición (`modelo/conversar.ts:35–40,147–164,183–200`). Hay cancelación de la petición al proveedor y un lector perezoso compartido por mensaje. El rol del repositorio tiene límite de cinco conexiones y timeout de sentencia de 15 s (`db/rol-solo-lectura.sql:49–58`). Los topes de producción declarados son 6 mensajes por minuto, 40 por día y US$0,50 diarios compartidos. Un chat autorizado puede disputar las conexiones y el gasto a los demás. La saturación efectiva depende de la carga y del despliegue.
- **Aclaraciones.** El bloque se quita del texto y se comprueban exactamente dos opciones distintas, claves permitidas y esquema. Los nombres de categoría se sustituyen por los del catálogo. La clave usa el hash del chat, un TTL de diez minutos y verificación de edad. Una selección válida se ejecuta en el servidor y se cierra la lista de herramientas para la redacción (`aclaracion.ts:93–145,151–173`, `pregunta.ts:144–161`, `modelo/conversar.ts:174–190`).
- **Errores y credenciales.** Los errores de pg, HTTP y red se traducen a códigos cerrados y el dueño recibe un texto fijo. La aplicación no imprime objetos de excepción, cuerpos del proveedor, URL de Telegram ni encabezados. El id del chat se convierte en HMAC-SHA-256 truncado antes de registrarlo o usarlo en claves por chat (`registro.ts:91–113,119–138`). Los campos de tokens cuentan unidades de uso. R5 sigue abierto por A2-06. La revisión cubre los registros que emite la aplicación, sin acceso a registros de infraestructura.
- **Configuración.** Las dos secciones de variables contienen proveedor, modelo, tarifas y topes. Los identificadores de bindings son marcadores. Los valores de Vitest son sintéticos. La búsqueda por nombres de archivo y formatos comunes de credencial en el árbol revisado no encontró secretos de producción. Esto cubre el snapshot, no demuestra ausencia histórica en Git. El lockfile fija los paquetes de la aplicación y las versiones directas son exactas. La excepción del procedimiento de despliegue figura en A2-13.

## 4. Decisión para la apertura

**NO APTO en este commit.** Priorizar la procedencia de los datos que recibe el dueño (A2-01, A2-02 y A2-16), la privacidad de KV y registros (A2-03 y A2-06), y una admisión que coordine duplicados, cupos y reservas de gasto (A2-04, A2-05 y A2-15). Repetir las aserciones tras corregir y conservar la suite existente en verde. El banco con proveedores reales, la paridad con el PDF y la configuración del entorno desplegado siguen como tareas separadas en T15–T20.
