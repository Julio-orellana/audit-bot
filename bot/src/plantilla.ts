/**
 * La respuesta armada por el servidor SOLO con los resultados de las herramientas. Se
 * envía en dos casos:
 *   - la guarda de cifras bloqueó la respuesta del modelo (spec R1, plan §5): el texto
 *     del modelo se descarta entero;
 *   - se acabó el tiempo y el modelo no llegó a redactar, pero ya había resultados de
 *     algo más que `buscar_productos`; lleva al final el aviso de que puede faltar
 *     información (spec R3).
 *
 * No interpreta la pregunta ni calcula nada: copia las cifras tal como salieron de la
 * base, con los términos de CONTEXTO §4.
 *
 * Los resultados se leen a la defensiva (campo por campo, comprobando el tipo): si
 * algo no tiene la forma esperada, esa línea no sale, pero nunca se inventa un valor.
 */
import { diaAnterior, dinero, entero, fechaCorta, horaYDia } from "./formato";
import { TEXTOS } from "./textos";

export interface ResultadoDeHerramienta {
  nombre: string;
  resultado: Record<string, unknown>;
}

type Objeto = Record<string, unknown>;

const esObjeto = (v: unknown): v is Objeto => typeof v === "object" && v !== null && !Array.isArray(v);
const lista = (v: unknown): Objeto[] => (Array.isArray(v) ? v.filter(esObjeto) : []);
const texto = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  // Los textos de la base van en una línea: un salto de línea no puede romper la lista.
  const limpio = v.replace(/\s+/g, " ").trim();
  return limpio === "" ? null : limpio;
};
const numero = (v: unknown): string | null => entero(v);

/** Une las partes que existen: `unir(", ", a, null, b)` → `a, b`. */
function unir(separador: string, ...partes: (string | null | false | undefined)[]): string {
  return partes.filter((p): p is string => typeof p === "string" && p !== "").join(separador);
}

function etiqueta(resultado: Objeto, clave = "periodo_resuelto"): string | null {
  const periodo = resultado[clave];
  return esObjeto(periodo) ? texto(periodo.etiqueta) : null;
}

/** «Ventas, del lunes 16 al domingo 22 de noviembre de 2026:» */
function titulo(nombre: string, resultado: Objeto): string {
  return `${unir(", ", nombre, etiqueta(resultado))}:`;
}

// ------------------------------------------------------------------ una sección por herramienta

function existencias(r: Objeto): string[] {
  const productos = lista(r.productos);
  if (productos.length === 0) return ["No encuentro existencias de ese producto."];
  const lineas = ["Existencias según el sistema:"];
  for (const p of productos) {
    const nombre = texto(p.producto);
    if (!nombre) continue;
    if (p.es_derivado === true) {
      lineas.push(`- ${nombre}: ${unir("; ",
        texto(p.producto_base) && `usa las de ${texto(p.producto_base)}`,
        numero(p.alcanza_para) && `alcanza para ${numero(p.alcanza_para)}`,
      ) || "es una presentación de otro producto"}`);
      continue;
    }
    const hay = numero(p.existencias);
    const conteo = numero(p.ultimo_conteo_cantidad);
    const cuando = fechaCorta(p.ultimo_conteo_fecha);
    const ultimo = conteo && cuando ? ` (último conteo: ${conteo}, el ${cuando})` : hay ? " (sin conteo registrado)" : "";
    lineas.push(`- ${nombre}: ${hay ?? "sin existencias registradas"}${ultimo}`);
  }
  // El total viene de la consulta (§3.11): solo se muestra cuando se preguntó por categoría.
  if (Array.isArray(r.categorias) && numero(r.total_existencias)) {
    lineas.push(`En total: ${numero(r.total_existencias)}.`);
  }
  if (r.recortado === true && numero(r.total_filas)) {
    lineas.push(`Son ${numero(r.total_filas)} productos; aquí va solo una parte. Pregunte por un producto o una categoría para ver el resto.`);
  }
  return lineas;
}

function ventas(r: Objeto): string[] {
  if (r.modo === "por_producto_base") {
    const bases = lista(r.productos_base);
    if (bases.length === 0) return [`No hay ventas registradas de ese producto${etiqueta(r) ? `, ${etiqueta(r)}` : ""}.`];
    const lineas = [titulo("Ventas", r)];
    for (const base of bases) {
      const nombre = texto(base.producto_base);
      if (!nombre) continue;
      lineas.push(`- ${nombre}: ${unir(", ",
        numero(base.base_unidades) && `${numero(base.base_unidades)} unidades`, dinero(base.base_importe))}`);
      const presentaciones = lista(base.presentaciones);
      // Con una sola presentación que es el propio producto, el desglose repetiría la línea.
      if (presentaciones.length === 1 && presentaciones[0]!.es_derivado !== true) continue;
      for (const p of presentaciones) {
        const equivale = p.es_derivado === true && numero(p.factor) && numero(p.unidades_base)
          ? ` (×${numero(p.factor)} = ${numero(p.unidades_base)} unidades)` : "";
        lineas.push(`   · ${unir(": ", texto(p.producto), unir(", ", numero(p.cantidad) && `${numero(p.cantidad)}${equivale}`, dinero(p.importe)))}`);
      }
    }
    if (Array.isArray(r.ids_no_encontrados) && r.ids_no_encontrados.length > 0) {
      lineas.push("De otro de los productos consultados no hay ventas en ese período.");
    }
    if (r.recortado === true) lineas.push("El desglose es más largo; aquí va solo una parte.");
    return lineas;
  }

  if (r.modo === "por_categoria") {
    const categorias = lista(r.categorias);
    const sinVentas = Array.isArray(r.categorias_sin_ventas) ? r.categorias_sin_ventas.map(texto).filter(Boolean) : [];
    if (categorias.length === 0) return [`No hay ventas registradas en esa categoría${etiqueta(r) ? `, ${etiqueta(r)}` : ""}.`];
    const lineas = [titulo("Ventas", r)];
    for (const c of categorias) {
      const equivale = numero(c.categoria_unidades_base) && c.categoria_unidades_base !== c.categoria_cantidad
        ? ` (equivalen a ${numero(c.categoria_unidades_base)} unidades)` : "";
      lineas.push(`${texto(c.categoria) ?? "Categoría"}: ${unir(", ",
        numero(c.categoria_cantidad) && `${numero(c.categoria_cantidad)} vendidos${equivale}`, dinero(c.categoria_importe))}`);
    }
    for (const p of lista(r.productos)) {
      lineas.push(`- ${unir(": ", texto(p.producto), unir(", ", numero(p.cantidad), dinero(p.importe)))}`);
    }
    if (categorias.length > 1) {
      lineas.push(`Total: ${unir(", ", numero(r.total_cantidad) && `${numero(r.total_cantidad)} vendidos`, dinero(r.total_importe))}`);
    }
    if (sinVentas.length > 0) lineas.push(`Sin ventas: ${sinVentas.join(", ")}.`);
    if (r.recortado === true) lineas.push("Hay más productos; aquí va solo una parte.");
    return lineas;
  }

  if (r.modo === "ranking") {
    const productos = lista(r.productos);
    if (productos.length === 0) return [`No hay ventas registradas${etiqueta(r) ? `, ${etiqueta(r)}` : ""}.`];
    const lineas = [titulo(r.orden === "menos" ? "Lo menos vendido" : "Lo más vendido", r)];
    for (const p of productos) {
      lineas.push(`${numero(p.puesto) ? `${numero(p.puesto)}. ` : "- "}${unir(": ", texto(p.producto), unir(", ", numero(p.cantidad), dinero(p.importe)))}`);
    }
    return lineas;
  }
  return [];
}

const ORIGEN_PERDIDA: Record<string, string> = {
  merma: "quebrado o vencido",
  faltante_confirmado: "faltó en el conteo",
};

function perdidas(r: Objeto): string[] {
  const total = dinero(r.total_perdida);
  if (!total) return [];
  if (r.total_filas === 0) return [`No hay nada registrado como perdido${etiqueta(r) ? `, ${etiqueta(r)}` : ""}.`];
  const lineas = [`${titulo("Lo que se perdió", r)} ${total}`];
  lineas.push(unir(". ",
    dinero(r.total_mermas) && `Producto quebrado o vencido: ${dinero(r.total_mermas)}`,
    dinero(r.total_faltantes) && `Faltantes confirmados en el conteo: ${dinero(r.total_faltantes)}`,
  ) + ".");
  for (const d of lista(r.detalle)) {
    const origen = typeof d.origen === "string" ? ORIGEN_PERDIDA[d.origen] : undefined;
    // El motivo de un faltante confirmado es una nota automática de Audit App, no algo
    // que escribió una persona: solo se muestra el de lo quebrado o vencido.
    const motivo = d.origen === "merma" ? texto(d.motivo) : null;
    const nota = unir("; ", origen, motivo && `motivo: «${motivo}»`);
    lineas.push(`- ${unir(": ", texto(d.producto), unir(", ", numero(d.cantidad), dinero(d.costo)))}${nota ? ` (${nota})` : ""}`);
  }
  if (r.recortado === true) lineas.push("Hay más; aquí va solo una parte.");
  return lineas;
}

function medida(r: Objeto, clave: string): Objeto {
  const m = r[clave];
  return esObjeto(m) ? m : {};
}

function conSigno(valor: string | null, original: unknown): string | null {
  if (valor === null) return null;
  const negativo = typeof original === "string" ? original.trim().startsWith("-") : typeof original === "number" && original < 0;
  return negativo || /^Q?0(?:\.0+)?%?$/.test(valor) ? valor : `+${valor}`;
}

function resumen(r: Objeto): string[] {
  const vendio = medida(r, "vendio");
  const ganancia = medida(r, "ganancia");
  if (!dinero(vendio.actual)) return [];
  const lineas = [titulo("Resumen", r)];
  const productos = numero(medida(r, "productos_vendidos").actual);
  lineas.push(`Vendió: ${dinero(vendio.actual)}${productos ? ` (${productos} productos)` : ""}`);
  if (dinero(medida(r, "costo").actual)) lineas.push(`Le costó ese producto: ${dinero(medida(r, "costo").actual)}`);
  if (dinero(medida(r, "perdida").actual)) lineas.push(`Se perdió: ${dinero(medida(r, "perdida").actual)}`);
  if (dinero(ganancia.actual)) {
    lineas.push(`Ganancia: ${dinero(ganancia.actual)}. No incluye sueldos, alquiler, luz ni otros gastos.`);
  }
  const anterior = etiqueta(r, "periodo_anterior");
  if (anterior && dinero(vendio.anterior)) {
    lineas.push(`Período anterior (${anterior}): ${unir("; ",
      `vendió ${dinero(vendio.anterior)}`,
      dinero(ganancia.anterior) && `ganancia ${dinero(ganancia.anterior)}`)}.`);
    const porcentaje = numero(vendio.porcentaje);
    const diferencia = conSigno(dinero(vendio.diferencia), vendio.diferencia);
    if (diferencia) {
      lineas.push(`Diferencia en lo vendido: ${diferencia}${porcentaje ? ` (${conSigno(`${porcentaje}%`, vendio.porcentaje)})` : ""}.`);
    }
  }
  return lineas;
}

const TIPO_REVISAR: Record<string, string> = {
  venta_eliminada: "Se borró una venta",
  registro_eliminado: "Se borró un registro",
  registro_editado: "Se cambió un registro",
  faltante_sin_revisar: "Faltó en el conteo y todavía no se ha revisado",
  sobrante_sin_revisar: "Sobró en el conteo y todavía no se ha revisado",
  revisar_de_nuevo: "Un conteo cambió y hay que revisarlo de nuevo",
  faltante_descartado: "Se revisó un faltante y se decidió no contarlo",
  reloj_mal_puesto: "Registro hecho con la hora del equipo mal puesta",
};

/**
 * Un faltante confirmado solo en parte, sin decir quién lo redujo (auditoría A1, A09): si
 * Audit App recalculó el faltante antes de cerrarlo, la diferencia con el conteo no la
 * decidió nadie. Se cuenta como diferencia frente al conteo, igual que el PDF:
 * «En el conteo del lunes 16 de noviembre faltaban 6 Gallo; al cerrarlo se confirmaron 2.»
 */
function faltanteReducido(e: Objeto): string {
  const detalle = (typeof e.detalle === "object" && e.detalle !== null ? e.detalle : {}) as Objeto;
  const cuando = fechaCorta(detalle.fecha_conteo) ?? fechaCorta(e.dia);
  const faltaban = numero(e.cantidad);
  const confirmadas = numero(detalle.cantidad_confirmada);
  const que = unir(" ", faltaban, texto(e.producto));
  const inicio = `En el conteo${cuando ? ` del ${cuando}` : ""} ${e.cantidad === 1 ? "faltaba" : "faltaban"}${que ? ` ${que}` : ""}`;
  const cierre = confirmadas === null || confirmadas === "0"
    ? "al cerrarlo no se confirmó ninguno"
    : `al cerrarlo se ${detalle.cantidad_confirmada === 1 ? "confirmó" : "confirmaron"} ${confirmadas}`;
  return `- ${inicio}; ${cierre}.`;
}

function pendientes(r: Objeto): string[] {
  const elementos = lista(r.elementos);
  if (elementos.length === 0) return ["No hay nada para revisar."];
  const lineas = [`Para revisar${numero(r.total_filas) ? `: ${numero(r.total_filas)}` : ""}`];
  for (const e of elementos) {
    if (e.tipo === "faltante_reducido") {
      lineas.push(faltanteReducido(e));
      continue;
    }
    const que = (typeof e.tipo === "string" && TIPO_REVISAR[e.tipo]) || "Hay algo para revisar";
    const motivo = texto(e.motivo);
    lineas.push(`- ${que}: ${unir(" · ",
      unir(", ", texto(e.producto), numero(e.cantidad), dinero(e.monto)),
      texto(e.quien),
      fechaCorta(e.dia),
      motivo && `escribió: «${motivo}»`,
    )}`);
  }
  if (r.recortado === true) lineas.push("Hay más; aquí va solo una parte.");
  return lineas;
}

function productos(r: Objeto): string[] {
  const encontrados = lista(r.productos);
  if (encontrados.length === 0) return ["No encuentro ese producto."];
  const lineas = ["Encontré estos productos:"];
  for (const p of encontrados) {
    const nombre = texto(p.nombre);
    if (!nombre) continue;
    const categoria = texto(p.categoria);
    const base = p.es_derivado === true ? texto(p.producto_base) : null;
    const detalle = unir("; ", dinero(p.precio_venta_actual), base && `es una presentación de ${base}`);
    lineas.push(`- ${nombre}${categoria ? ` (${categoria})` : ""}${detalle ? `: ${detalle}` : ""}`);
  }
  return lineas;
}

const SECCIONES: Record<string, (r: Objeto) => string[]> = {
  existencias, ventas, perdidas, resumen, pendientes_revision: pendientes, buscar_productos: productos,
};

/** Lo que se puede decir de un error de herramienta sin inventar nada. */
function deError(error: Objeto): string | null {
  switch (error.codigo) {
    case "fecha_futura":
      return "Solo tengo datos hasta hoy.";
    case "periodo_demasiado_largo":
      return "Ese período es demasiado largo para consultarlo de una vez. Pregunte por uno más corto.";
    case "rango_invertido": case "fecha_invalida": case "periodo_invalido":
      return "No entendí las fechas. Escríbalas de nuevo, por ejemplo: «la semana pasada» o «en octubre».";
    case "categoria_desconocida": {
      const validas = Array.isArray(error.validas) ? error.validas.map(texto).filter(Boolean) : [];
      return validas.length > 0 ? `No conozco esa categoría. Las que hay: ${validas.join(", ")}.` : "No conozco esa categoría.";
    }
    default:
      return null;
  }
}

// ------------------------------------------------------------------ la plantilla

function corte(resultados: readonly ResultadoDeHerramienta[], hoy: string, siempre: boolean): string | null {
  const ayer = diaAnterior(hoy);
  for (const { nombre, resultado } of resultados) {
    const cuando = horaYDia(resultado.datos_hasta);
    if (!cuando || nombre === "buscar_productos") continue;
    if (siempre) return `Datos hasta las ${cuando}.`;
    const periodo = resultado.periodo_resuelto;
    // spec §3: se dice hasta qué hora hay datos si el período incluye hoy o ayer.
    // Las existencias y lo que hay para revisar son «a este momento»: siempre.
    const hasta = esObjeto(periodo) && typeof periodo.hasta === "string" ? periodo.hasta : null;
    if (hasta === null || hasta >= ayer) return `Datos hasta las ${cuando}.`;
  }
  return null;
}

export interface OpcionesPlantilla {
  /**
   * La respuesta de «fuera de tiempo» (spec R3). Como nadie redactó:
   *   - solo sale si hay datos de algo más que `buscar_productos`: una lista de productos
   *     sola no contesta la pregunta, y un error suelto tampoco (devuelve `null`);
   *   - «Datos hasta las…» va sea cual sea el período;
   *   - la última línea avisa que puede faltar información.
   */
  fueraDeTiempo?: boolean;
}

/**
 * Arma la respuesta con los resultados de la conversación, en el orden en que se
 * pidieron. `hoy` es el día de Guatemala (`AAAA-MM-DD`). Devuelve `null` si no hay
 * nada que se pueda decir: quien llama usa entonces un texto fijo.
 *
 * `buscar_productos` solo se muestra si fue lo único que se consultó (preguntas de
 * precio): cuando hay ventas o existencias, la búsqueda fue un paso intermedio.
 */
export function armarPlantilla(
  resultados: readonly ResultadoDeHerramienta[], hoy: string, opciones: OpcionesPlantilla = {},
): string | null {
  const validos = resultados.filter((r) => esObjeto(r.resultado) && Object.hasOwn(SECCIONES, r.nombre));
  const conDatos = validos.filter((r) => !esObjeto(r.resultado.error));
  const datos = conDatos.filter((r) => r.nombre !== "buscar_productos");
  const fueraDeTiempo = opciones.fueraDeTiempo === true;
  if (fueraDeTiempo && datos.length === 0) return null;
  const elegidos = datos.length > 0 ? datos : conDatos;

  const vistos = new Set<string>();
  const secciones: string[] = [];
  for (const r of elegidos) {
    const seccion = SECCIONES[r.nombre]!(r.resultado).join("\n");
    // La misma consulta repetida (o dos que dan lo mismo) sale una sola vez.
    if (seccion === "" || vistos.has(seccion)) continue;
    vistos.add(seccion);
    secciones.push(seccion);
  }

  if (secciones.length === 0) {
    if (fueraDeTiempo) return null;
    for (const r of validos) {
      const mensaje = esObjeto(r.resultado.error) ? deError(r.resultado.error) : null;
      if (mensaje) return mensaje;
    }
    return null;
  }
  const datosHasta = corte(elegidos, hoy, fueraDeTiempo);
  if (datosHasta) secciones.push(datosHasta);
  if (fueraDeTiempo) secciones.push(TEXTOS.fueraDeTiempo);
  return secciones.join("\n\n");
}
