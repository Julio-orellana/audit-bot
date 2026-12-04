/**
 * Qué clase de dato es cada campo de los resultados de las seis herramientas
 * (CONTRATO §4.3; las columnas son las de §2 y §3). Es el ÚNICO lugar donde se
 * clasifican: la guarda de cifras (`guarda_cifras.ts`) decide con esta tabla qué puede
 * respaldar cada campo.
 *
 *   - una cifra con «Q» solo la respaldan los campos `dinero`;
 *   - una cantidad, solo los campos `cantidad`;
 *   - un porcentaje, solo los campos `porcentaje`;
 *   - una fecha o una hora, solo los campos `fecha` (ahí están el período y `datos_hasta`).
 *
 * Un campo que no está aquí NO respalda nada: una columna nueva sin tipo hace que la
 * guarda bloquee la respuesta que la cite. `pruebas/campos.test.ts` falla si una columna
 * del contrato o una clave de un resultado queda sin tipo.
 */

export type TipoCampo =
  /** `numeric` del contrato: quetzales. */
  | "dinero"
  /** Unidades y conteos (`integer` o `bigint` que no es un id). */
  | "cantidad"
  /** Porcentaje ya calculado en SQL. */
  | "porcentaje"
  /** `date` o `timestamptz`: un día o un instante. Los instantes se comparan en hora de Guatemala. */
  | "fecha"
  /** Texto de la base o del servidor (nombres, motivos, etiquetas): respalda las cifras que trae escritas, cada una con su tipo. */
  | "texto"
  /** Lista u objeto que solo agrupa otros campos. */
  | "grupo"
  /** Toma el tipo del campo que lo contiene: `vendio.actual` es dinero; `productos_vendidos.actual`, cantidad. */
  | "medida"
  /** Ids, posiciones y referencias: nunca respaldan una cifra. */
  | "interno"
  /** Sí/no, códigos y valores enumerados: no llevan cifras. */
  | "otro";

export const TIPOS_DE_CAMPO: Readonly<Record<string, TipoCampo>> = {
  // ---- dinero
  precio_venta_actual: "dinero", precio_unitario: "dinero", precio_venta_unitario: "dinero",
  importe: "dinero", base_importe: "dinero", categoria_importe: "dinero", total_importe: "dinero",
  costo: "dinero", costo_unitario: "dinero", costo_unitario_snapshot: "dinero", total_costo: "dinero",
  base_costo: "dinero", categoria_costo: "dinero",
  base_ganancia: "dinero", categoria_ganancia: "dinero", total_ganancia: "dinero",
  monto: "dinero",
  vendio: "dinero", ganancia: "dinero", perdida: "dinero", perdida_mermas: "dinero", perdida_faltantes: "dinero",
  total_perdida: "dinero", total_mermas: "dinero", total_faltantes: "dinero",

  // ---- cantidad
  cantidad: "cantidad", unidades_base: "cantidad", base_unidades: "cantidad",
  categoria_cantidad: "cantidad", categoria_unidades_base: "cantidad",
  total_cantidad: "cantidad", total_unidades_base: "cantidad", total_productos: "cantidad",
  productos_vendidos: "cantidad", lineas_venta: "cantidad",
  // «2 ventas sin costo registrado»: la herramienta solo las devuelve si hay alguna.
  lineas_sin_costo: "cantidad", base_lineas_sin_costo: "cantidad", categoria_lineas_sin_costo: "cantidad",
  total_lineas_sin_costo: "cantidad",
  existencias: "cantidad", existencias_base: "cantidad", total_existencias: "cantidad", alcanza_para: "cantidad",
  ultimo_conteo_cantidad: "cantidad",
  // «×6 = 12 unidades»: a cuántas unidades equivale una presentación.
  factor: "cantidad",
  total_filas: "cantidad", registros: "cantidad", productos_activos: "cantidad",
  dias_con_datos: "cantidad", dias_con_datos_ant: "cantidad", dias_con_datos_anterior: "cantidad",
  // `detalle` de «Para revisar» (§2.7). `diferencia` dentro de una medida toma el tipo de la medida.
  contado: "cantidad", diferencia: "cantidad", diferencia_original: "cantidad", cantidad_confirmada: "cantidad",
  // `compras_desde.sql` (§3.17) e `inventario_bajo.sql` (§3.20): son del aviso de inventario bajo (006), no de las herramientas.
  cantidad_base: "cantidad", existencias_despues: "cantidad",
  // `inventario_bajo.sql` (§3.20): la cantidad de la carga vigente. Tampoco la usan las herramientas.
  cargado: "cantidad",
  // Conteos que escribe el PDF (§3.5 y §3.21): días sin ventas y asuntos para revisar.
  dias_sin_ventas: "cantidad", asuntos: "cantidad",
  // Cuántos puestos se pidieron en «lo más vendido»: respalda «los 5 más vendidos».
  limite: "cantidad",

  // ---- porcentaje
  porcentaje: "porcentaje",

  // ---- fecha (días e instantes)
  desde: "fecha", hasta: "fecha", desde_ant: "fecha", hasta_ant: "fecha", datos_hasta: "fecha",
  fecha: "fecha", jornada: "fecha", fecha_conteo: "fecha", dia: "fecha", dia_confirmado: "fecha",
  momento: "fecha", ocurrido_en: "fecha", creado_en: "fecha", confirmado_en: "fecha",
  ultimo_conteo_fecha: "fecha", ultimo_conteo_ocurrido_en: "fecha",
  ultimo_en_servidor: "fecha", ultimo_ocurrido_en: "fecha", primero: "fecha", ultimo: "fecha",
  cargado_dia: "fecha",

  // ---- texto
  nombre: "texto", nombre_busqueda: "texto", producto: "texto", producto_base: "texto", producto_nombre: "texto",
  categoria: "texto", categoria_busqueda: "texto", categorias_sin_ventas: "texto",
  motivo: "texto", quien: "texto", registrado_por: "texto", registrado_por_username: "texto",
  // Los escribe el servidor con las fechas que él mismo resolvió.
  etiqueta: "texto", periodo_corto: "texto", datos_hasta_texto: "texto",
  // `sinonimos` (§4.6) se lee entero como texto: sus claves de adentro no necesitan tipo.
  sinonimos: "texto",

  // ---- grupo
  periodo_resuelto: "grupo", periodo_anterior: "grupo",
  // En `existencias` y `ventas` es la lista de filas; en `categorias.sql` (§3.14), un conteo que las herramientas no devuelven.
  productos: "grupo",
  productos_base: "grupo", presentaciones: "grupo",
  // Filas con totales (`ventas`) o nombres del catálogo (`existencias`).
  categorias: "grupo",
  // Filas de `perdidas` y el objeto `detalle` de «Para revisar».
  detalle: "grupo",
  elementos: "grupo", antes: "grupo", despues: "grupo",

  // ---- medida
  actual: "medida", anterior: "medida",

  // ---- interno
  producto_id: "interno", producto_base_id: "interno", categoria_id: "interno", movimiento_id: "interno",
  discrepancia_id: "interno", ids_no_encontrados: "interno", referencia: "interno",
  // El lote y el cursor de `compras_desde.sql` (§3.17).
  lote_id: "interno", siguiente_desde: "interno",
  // `inventario_bajo.sql` (§3.20): la hora de la carga como texto, y el cursor y los lotes vistos de la revisión.
  lote_ocurrido: "interno", cursor: "interno", vistos: "interno",
  // Posiciones (el `puesto` del ranking; el `orden` y la `prioridad` de «Para revisar»):
  // son 1, 2, 3… y respaldarían cualquier cantidad pequeña.
  puesto: "interno", orden: "interno", prioridad: "interno",
  hora_corte_jornada: "interno",

  // ---- otro
  activo: "otro", es_derivado: "otro", abierto: "otro", recortado: "otro", con_inventario: "otro",
  con_datos: "otro", reloj_sospechoso: "otro",
  // `inventario_bajo.sql` (§3.20): agotado, bajo o normal, y si los avisos de la carga se vuelven a armar.
  nivel: "otro", rearmar: "otro",
  // Los destacados del PDF (§3.5, §3.16 y §3.18): los marca la consulta.
  mejor_dia: "otro", peor_dia: "otro", sin_ventas: "otro", mejor_semana: "otro",
  modo: "otro", origen: "otro", tipo: "otro", coincidencia: "otro", registro: "otro", cambios: "otro",
  ajustes: "otro", codigo: "otro", campo: "otro", version: "otro", zona: "otro",
  // Un error no respalda nada (A2-01): la guarda no lo abre. Sus límites («de 1 a 20») y
  // los nombres que repite son de la validación, no datos del negocio.
  error: "otro", minimo: "otro", maximo: "otro", validas: "otro", desconocidas: "otro",
  // Eco de lo que se buscó (lo escribió el modelo con palabras del dueño): no es un dato de la base.
  texto_buscado: "otro", nombre_coincide: "otro", pedida: "otro", sugeridas: "otro",
  // existencias() de reportes 1.1.0 (PR #22): si el producto tuvo compras en el período.
  con_compras: "otro",
  // Si en el período hubo pérdidas de lo consultado (§3.19).
  con_perdidas: "otro", base_con_perdidas: "otro",
};

/** Dentro de una medida (`vendio`, `productos_vendidos`…) estas claves toman su tipo. */
const DE_MEDIDA: ReadonlySet<string> = new Set(["actual", "anterior", "diferencia"]);

/**
 * El tipo de un campo. `contenedor` es el tipo del campo que lo contiene.
 * `undefined`: el campo no está clasificado y no respalda nada.
 */
export function tipoDeCampo(clave: string, contenedor?: TipoCampo): TipoCampo | undefined {
  if ((contenedor === "dinero" || contenedor === "cantidad") && DE_MEDIDA.has(clave)) return contenedor;
  return Object.hasOwn(TIPOS_DE_CAMPO, clave) ? TIPOS_DE_CAMPO[clave] : undefined;
}
