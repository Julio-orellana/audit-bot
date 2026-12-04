/**
 * La respuesta armada por el servidor SOLO con los resultados de las herramientas. Se
 * envía en tres casos:
 *   - la consulta fue una sola y clara (`respuesta_directa.ts`): el modelo no redacta;
 *   - la guarda de cifras bloqueó la respuesta del modelo (spec R1, plan §5): el texto
 *     del modelo se descarta entero;
 *   - se acabó el tiempo y el modelo no llegó a redactar, pero ya había resultados de
 *     algo más que `buscar_productos`; lleva al final el aviso de que puede faltar
 *     información (spec R3).
 *
 * El estilo (spec §3): la respuesta con su cifra en el primer renglón, fechas como se dicen
 * («ayer», «el lunes 30»), el desglose sin ceros y uno por renglón, « | » para separar datos
 * en un renglón y 4 renglones como máximo, salvo listas pedidas.
 *
 * No calcula nada: copia las cifras tal como salieron de la base, con los términos de
 * CONTEXTO §4. De la pregunta solo se usa qué detalle pide (`Detalle`).
 *
 * Los resultados se leen a la defensiva (campo por campo, comprobando el tipo): si
 * algo no tiene la forma esperada, esa línea no sale, pero nunca se inventa un valor.
 */
import { datosHasta, diaCorto, dinero, entero, fechaCorta, periodoCorto } from "./formato";
import { normalizar } from "./normalizar";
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

/** Qué detalle pide la pregunta; sin nada, la respuesta más corta. */
export interface Detalle {
  /** Pide una lista («¿qué cervezas hay?»): sale entera. */
  lista?: boolean;
  /** Pregunta por dinero: las ventas de un producto llevan también su importe. */
  dinero?: boolean;
  /** Pregunta por la ganancia: las ventas de un producto o una categoría contestan con ella. */
  ganancia?: boolean;
  /** Compara con otro período: el resumen lleva también el anterior. */
  comparar?: boolean;
  /** Pidió «el reporte»: el resumen dice a qué hora llega el PDF. */
  reporte?: boolean;
}

interface Contexto extends Detalle {
  /** El día de Guatemala, `AAAA-MM-DD`. */
  hoy: string;
}

/** Renglones de una respuesta que no es una lista pedida. */
const MAX_RENGLONES = 4;

const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const positivo = (v: unknown): v is number => typeof v === "number" && v > 0;
const punto = (t: string) => `• ${t}`;
/** «Ayer se vendieron…»; si no se sabe el período, la frase empieza sin él. */
const conPeriodo = (r: Objeto, c: Contexto, frase: string) => mayuscula(unir(" ", periodoCorto(r.periodo_resuelto, c.hoy), frase));
const unirNombres = (nombres: readonly string[]) =>
  (nombres.length > 1 ? `${nombres.slice(0, -1).join(", ")} y ${nombres.at(-1)}` : nombres.join(""));

/** La primera línea y sus detalles, sin pasar de los renglones: lo que no cabe se junta en el último con « | ». */
function conDesglose(primera: string, detalles: readonly string[], c: Contexto): string[] {
  const caben = MAX_RENGLONES - 1;
  if (detalles.length === 0) return [`${primera}.`];
  const lineas = c.lista || detalles.length <= caben
    ? detalles
    : [...detalles.slice(0, caben - 1), detalles.slice(caben - 1).join(" | ")];
  return [`${primera}:`, ...lineas.map(punto)];
}

// ------------------------------------------------------------------ una sección por herramienta

function existencias(r: Objeto, c: Contexto): string[] {
  const productos = lista(r.productos).filter((p) => texto(p.producto) !== null);
  if (productos.length === 0) return ["No encuentro existencias de ese producto."];
  const mas = r.recortado === true ? ["Hay más productos. Pregunte por uno o por una categoría para ver el resto."] : [];

  // «¿cuántas cervezas hay?»: el total ya viene de la consulta (§3.11).
  const categorias = (Array.isArray(r.categorias) ? r.categorias : []).map(texto).filter((x): x is string => x !== null);
  const propios = productos.filter((p) => p.es_derivado !== true);
  const filas = (de: readonly Objeto[]) => de.map((p) => punto(`${texto(p.producto)}: ${numero(p.existencias) ?? "sin existencias registradas"}`));
  if (categorias.length > 0 && numero(r.total_existencias)) {
    const total = `Quedan ${numero(r.total_existencias)} en ${unirNombres(categorias)}`;
    return c.lista && propios.length > 0 ? [`${total}:`, ...filas(propios.filter((p) => p.existencias !== 0)), ...mas] : [`${total}.`];
  }

  // Un producto y las formas en que se vende (que usan sus mismas existencias) es uno solo.
  const unico = productos.length === 1 ? productos[0]
    : propios.length === 1 && productos.every((p) => p.producto_base_id === propios[0]!.producto_base_id) ? propios[0] : undefined;
  if (unico !== undefined) {
    const p = unico;
    const nombre = texto(p.producto)!;
    if (p.es_derivado === true) {
      const base = texto(p.producto_base);
      const hay = numero(p.existencias_base);
      const alcanza = numero(p.alcanza_para);
      if (alcanza && base && hay) return [`Alcanza para ${alcanza} ${nombre}: quedan ${hay} ${base}.`];
      return alcanza ? [`Alcanza para ${alcanza} ${nombre}.`] : [`${nombre} no tiene existencias propias${base ? `: usa las de ${base}` : ""}.`];
    }
    const hay = numero(p.existencias);
    if (hay === null) return [`No hay existencias registradas de ${nombre}.`];
    if (p.existencias === 0) return [`Ya no queda ${nombre}.`];
    return [`${p.existencias === 1 ? "Queda" : "Quedan"} ${hay} ${nombre}.`];
  }
  // Varios productos: una línea por cada uno con existencias propias. Aquí el cero sí se dice.
  return ["Quedan:", ...(propios.length > 0 ? filas(propios)
    : productos.map((p) => punto(unir(": ", texto(p.producto), numero(p.alcanza_para) && `alcanza para ${numero(p.alcanza_para)}`)))), ...mas];
}

/** «Michelada gallo» de Gallo → «michelada»: cómo se vendió, sin repetir el producto. */
function forma(presentacion: string, base: string): string {
  const deLaBase = new Set(normalizar(base).split(" "));
  const resto = presentacion.split(" ").filter((p) => !deLaBase.has(normalizar(p))).join(" ");
  return resto === "" ? presentacion : resto.toLowerCase();
}

/** «115 normales», «5 en michelada», «12 en cubetazo (2 vendidos)». Solo lo que sí se vendió. */
function formasDeVenta(base: Objeto): string[] {
  const nombre = texto(base.producto_base) ?? "";
  return lista(base.presentaciones)
    .filter((p) => positivo(p.unidades_base) && texto(p.producto) !== null)
    .sort((a, b) => Number(a.es_derivado === true) - Number(b.es_derivado === true) || Number(b.unidades_base) - Number(a.unidades_base))
    .map((p) => {
      const unidades = numero(p.unidades_base);
      if (p.es_derivado !== true) return `${unidades} ${p.unidades_base === 1 ? "normal" : "normales"}`;
      const veces = p.cantidad !== p.unidades_base && numero(p.cantidad)
        ? ` (${numero(p.cantidad)} ${p.cantidad === 1 ? "vendido" : "vendidos"})` : "";
      return `${unidades} en ${forma(texto(p.producto)!, nombre)}${veces}`;
    });
}

/** Lo vendido y lo que dejó un producto o un grupo de categorías, copiado de los resultados. */
interface Ganancia {
  nombre: string;
  plural: boolean;
  importe: unknown;
  ganancia: unknown;
  sinCosto: unknown;
  conPerdidas: boolean;
}

/** «Cervezas» → «las cervezas». El catálogo no trae el género: sale de la terminación. */
function conArticulo(categoria: string): string {
  const nombre = categoria.toLowerCase();
  if (!nombre.endsWith("s")) return categoria;
  return `${/(?:as|ciones|carnes)$/.test(nombre) ? "las" : "los"} ${nombre}`;
}

/** «vendieron Q410 y dejaron Q120 de ganancia». Nula: no hay costo con qué saberla, y no es Q0. */
function loQueDejo(x: Ganancia, aclaracion = ""): string {
  const vendio = `${x.nombre} ${x.plural ? "vendieron" : "vendió"} ${dinero(x.importe)}`;
  const gano = dinero(x.ganancia);
  if (gano === null) return `${vendio}, pero no hay costo registrado para saber la ganancia`;
  if (String(x.ganancia).trim().startsWith("-")) return `${vendio} y la ganancia fue ${gano}${aclaracion}`;
  return `${vendio} y ${x.plural ? "dejaron" : "dejó"} ${gano} de ganancia${aclaracion}`;
}

const ANTES_DE_GASTOS = " (antes de gastos fijos)";

/** La ganancia de lo vendido, con sus avisos. Cada cifra ya viene de la consulta: aquí no se resta ni se suma. */
function ganancias(r: Objeto, c: Contexto, cosas: readonly Ganancia[]): string[] {
  const cuando = periodoCorto(r.periodo_resuelto, c.hoy);
  const sinCosto = (x: Ganancia) => (dinero(x.ganancia) !== null && positivo(x.sinCosto)
    ? `(${numero(x.sinCosto)} ${x.sinCosto === 1 ? "venta sin costo registrado no entra" : "ventas sin costo registrado no entran"} en la ganancia)` : "");
  const perdidas = cosas.some((x) => x.conPerdidas && dinero(x.ganancia) !== null)
    ? [cosas.length === 1 && !cosas[0]!.plural ? "No resta las pérdidas de ese producto." : "No resta las pérdidas de esos productos."] : [];
  if (cosas.length === 1) {
    const x = cosas[0]!;
    return [`${mayuscula(unir(", ", cuando, loQueDejo(x, ANTES_DE_GASTOS)))}.`, sinCosto(x), ...perdidas].filter((l) => l !== "");
  }
  return [
    `${mayuscula(unir(", ", cuando, `la ganancia de cada uno${ANTES_DE_GASTOS}`))}:`,
    ...cosas.map((x) => punto(unir(" ", `${loQueDejo(x)}.`, sinCosto(x)))),
    ...perdidas,
  ];
}

const vendieron = (cantidad: unknown) => (cantidad === 1 ? "se vendió" : "se vendieron");

function ventasDeProductos(r: Objeto, c: Contexto): string[] {
  const bases = lista(r.productos_base).filter((b) => texto(b.producto_base) !== null);
  if (bases.length === 0) return [`${conPeriodo(r, c, "no se vendió nada de eso")}.`];
  // Si se preguntó por una forma de venderlo (un cubetazo), su cifra y no la del producto.
  const cosas = bases.flatMap((b) => {
    const pedidas = lista(b.presentaciones).filter((p) => p.pedida === true);
    if (pedidas.length > 0) {
      return pedidas.map((p) => ({
        nombre: texto(p.producto), cantidad: p.cantidad, importe: p.importe, formas: [] as string[],
        ganancia: p.ganancia, sinCosto: p.lineas_sin_costo, conPerdidas: p.con_perdidas === true,
      }));
    }
    return [{
      nombre: texto(b.producto_base), cantidad: b.base_unidades, importe: b.base_importe, formas: formasDeVenta(b),
      ganancia: b.base_ganancia, sinCosto: b.base_lineas_sin_costo, conPerdidas: b.con_perdidas === true,
    }];
  }).filter((x) => x.nombre !== null && numero(x.cantidad) !== null);
  const vendidas = cosas.filter((x) => positivo(x.cantidad));
  const nombres = (de: typeof cosas) => de.map((x) => x.nombre!);
  const mas = [
    ...(Array.isArray(r.ids_no_encontrados) && r.ids_no_encontrados.length > 0 ? ["De otro de los productos no hay ventas."] : []),
    ...(r.recortado === true ? ["Hay más; aquí va solo una parte."] : []),
  ];
  if (cosas.length === 0) return [];
  if (vendidas.length === 0) return [`${conPeriodo(r, c, `no se vendió ${nombres(cosas).join(" ni ")}`)}.`, ...mas];
  const nada = cosas.filter((x) => !positivo(x.cantidad));
  const sinVentas = nada.length > 0 ? [`No se vendió ${nombres(nada).join(" ni ")}.`] : [];
  if (c.ganancia) return [...ganancias(r, c, vendidas.map((x) => ({ ...x, nombre: x.nombre!, plural: false }))), ...sinVentas, ...mas];
  if (cosas.length === 1) {
    const { nombre, cantidad, importe, formas } = cosas[0]!;
    const plata = c.dinero && dinero(importe) ? ` por ${dinero(importe)}` : "";
    const primera = conPeriodo(r, c, `${vendieron(cantidad)} ${numero(cantidad)} ${nombre}${plata}`);
    return [...conDesglose(primera, formas.length > 1 ? formas : [], c), ...mas];
  }
  return [
    `${conPeriodo(r, c, "se vendieron")}:`,
    ...vendidas.map((x) => punto(unir(" | ", `${numero(x.cantidad)} ${x.nombre}`, c.dinero && dinero(x.importe)))),
    ...sinVentas,
    ...mas,
  ];
}

function ventasDeCategorias(r: Objeto, c: Contexto): string[] {
  const categorias = lista(r.categorias).filter((x) => texto(x.categoria) !== null && positivo(x.categoria_unidades_base));
  const sinVentas = (Array.isArray(r.categorias_sin_ventas) ? r.categorias_sin_ventas : []).map(texto).filter((x): x is string => x !== null);
  if (categorias.length === 0) {
    return [`${conPeriodo(r, c, sinVentas.length > 0 ? `no se vendió nada de ${unirNombres(sinVentas)}` : "no se vendió nada de eso")}.`];
  }
  if (c.ganancia) {
    // Los total_* son de todas las pedidas: lo que no vendió suma cero.
    return ganancias(r, c, [{
      nombre: unirNombres(categorias.map((x) => conArticulo(texto(x.categoria)!))),
      plural: categorias.length > 1 || texto(categorias[0]!.categoria)!.toLowerCase().endsWith("s"),
      importe: r.total_importe, ganancia: r.total_ganancia, sinCosto: r.total_lineas_sin_costo, conPerdidas: r.con_perdidas === true,
    }]);
  }
  const una = categorias.length === 1 ? categorias[0]! : null;
  const unidades = una ? una.categoria_unidades_base : r.total_unidades_base;
  const importe = dinero(una ? una.categoria_importe : r.total_importe);
  const primera = conPeriodo(r, c, unir(" ", vendieron(unidades), numero(unidades),
    `de ${unirNombres(categorias.map((x) => texto(x.categoria)!))}`, c.dinero && importe && `por ${importe}`));
  if (c.lista) {
    const filas = lista(r.productos).filter((p) => positivo(p.cantidad)).map((p) => `${texto(p.producto)}: ${numero(p.cantidad)}`);
    return [...conDesglose(primera, filas, c), ...(r.recortado === true ? ["Hay más productos; aquí va solo una parte."] : [])];
  }
  return conDesglose(primera, una ? [] : categorias.map((x) => `${numero(x.categoria_unidades_base)} de ${texto(x.categoria)}`), c);
}

function ventas(r: Objeto, c: Contexto): string[] {
  if (r.modo === "por_producto_base") return ventasDeProductos(r, c);
  if (r.modo === "por_categoria") return ventasDeCategorias(r, c);
  if (r.modo !== "ranking") return [];
  const productos = lista(r.productos);
  if (productos.length === 0) return [`${conPeriodo(r, c, "no hubo ventas")}.`];
  return [
    `${unir(" ", r.orden === "menos" ? "Lo menos vendido" : "Lo más vendido", periodoCorto(r.periodo_resuelto, c.hoy))}:`,
    ...productos.map((p) => `${numero(p.puesto) ? `${numero(p.puesto)}. ` : "• "}${unir(": ", texto(p.producto), unir(" | ", numero(p.cantidad), dinero(p.importe)))}`),
  ];
}

const ORIGEN_PERDIDA: Record<string, string> = {
  merma: "quebrado o vencido",
  faltante_confirmado: "faltó en el conteo",
};

function perdidas(r: Objeto, c: Contexto): string[] {
  const total = dinero(r.total_perdida);
  if (!total) return [];
  if (r.total_filas === 0) return [`${conPeriodo(r, c, "no se perdió nada")}.`];
  const primera = conPeriodo(r, c, `se perdieron ${total}`);
  const partes = unir(" | ",
    total !== dinero(r.total_mermas) && dinero(r.total_mermas) !== "Q0" && dinero(r.total_mermas) && `Quebrado o vencido: ${dinero(r.total_mermas)}`,
    total !== dinero(r.total_faltantes) && dinero(r.total_faltantes) !== "Q0" && dinero(r.total_faltantes) && `Faltó en el conteo: ${dinero(r.total_faltantes)}`,
  );
  const detalle = lista(r.detalle).map((d) => {
    const origen = typeof d.origen === "string" ? ORIGEN_PERDIDA[d.origen] : undefined;
    // El motivo de un faltante confirmado es una nota automática de Audit App, no algo
    // que escribió una persona: solo se muestra el de lo quebrado o vencido.
    const motivo = d.origen === "merma" ? texto(d.motivo) : null;
    return unir(" | ", unir(" ", numero(d.cantidad), texto(d.producto)), dinero(d.costo), motivo ? `"${motivo}"` : origen);
  }).filter((x) => x !== "");
  if (c.lista || detalle.length < MAX_RENGLONES - 1) {
    return [...conDesglose(primera, detalle, { ...c, lista: true }), ...(r.recortado === true ? ["Hay más; aquí va solo una parte."] : [])];
  }
  return [`${primera}.`, ...(partes ? [partes] : [])];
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

/**
 * Un resumen de un solo día sin ninguna venta ni pérdida: en ceros parecería que el bar no
 * vendió, y puede que Audit App todavía no haya enviado nada. `null` si hubo movimientos.
 */
export function sinMovimientos(nombre: string, r: Objeto, hoy: string): string | null {
  const { desde, hasta } = esObjeto(r.periodo_resuelto) ? r.periodo_resuelto : {};
  if (nombre !== "resumen" || r.dias_con_datos !== 0 || typeof desde !== "string" || desde !== hasta) return null;
  if (desde === hoy) {
    const hora = datosHasta(r, hoy);
    const ultimo = hora && ` Lo último llegó a ${/^1:/.test(hora) ? "la" : "las"} ${hora}${hora.endsWith(".") ? "" : "."}`;
    return `Todavía no hay ventas de hoy registradas en Audit App.${ultimo ?? ""}`;
  }
  const dia = diaCorto(desde, hoy);
  // «el miércoles 18», también si es ayer.
  return dia && `No hay movimientos registrados ${dia === "ayer" ? `el ${fechaCorta(desde)!.split(" de ")[0]}` : dia}.`;
}

function resumen(r: Objeto, c: Contexto): string[] {
  const vacio = sinMovimientos("resumen", r, c.hoy);
  if (vacio !== null) return [vacio];
  const vendio = medida(r, "vendio");
  const ganancia = medida(r, "ganancia").actual;
  const gano = dinero(ganancia);
  if (!dinero(vendio.actual)) return [];
  const perdio = typeof ganancia === "string" && ganancia.trim().startsWith("-");
  const lineas = [
    `${conPeriodo(r, c, unir(" y ", `vendió ${dinero(vendio.actual)}`, gano && `${perdio ? "la ganancia fue" : "ganó"} ${gano} (antes de gastos fijos)`))}.`,
    unir(" | ",
      dinero(medida(r, "costo").actual) && `Costo: ${dinero(medida(r, "costo").actual)}`,
      dinero(medida(r, "perdida").actual) && `Pérdidas: ${dinero(medida(r, "perdida").actual)}`),
  ];
  const anterior = periodoCorto(r.periodo_anterior, c.hoy);
  if (c.comparar && anterior && dinero(vendio.anterior)) {
    const diferencia = conSigno(dinero(vendio.diferencia), vendio.diferencia);
    const porcentaje = numero(vendio.porcentaje);
    lineas.push(unir(" | ", `${mayuscula(anterior)} vendió ${dinero(vendio.anterior)}`,
      diferencia && `Diferencia: ${diferencia}${porcentaje ? ` (${conSigno(`${porcentaje}%`, vendio.porcentaje)})` : ""}`));
  }
  if (c.reporte) lineas.push(TEXTOS.horaDelPdf);
  return lineas.filter((l) => l !== "");
}

/** Como el PDF (`reporte/textos.py`). */
const SIN_VALORAR = "(sin valorar)";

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
 * «En el conteo del lunes 16 faltaban 6 Gallo; al cerrarlo se confirmaron 2.»
 */
function faltanteReducido(e: Objeto, c: Contexto): string {
  const detalle = (typeof e.detalle === "object" && e.detalle !== null ? e.detalle : {}) as Objeto;
  const dia = fechaCorta(detalle.fecha_conteo) === null ? e.dia : detalle.fecha_conteo;
  const cuando = diaCorto(dia, c.hoy)?.replace(/^el /, "del ").replace(/^(?=hoy|ayer)/, "de ");
  const faltaban = numero(e.cantidad);
  const confirmadas = numero(detalle.cantidad_confirmada);
  const que = unir(" ", faltaban, texto(e.producto));
  const inicio = `En el conteo${cuando ? ` ${cuando}` : ""} ${e.cantidad === 1 ? "faltaba" : "faltaban"}${que ? ` ${que}` : ""}`;
  const cierre = confirmadas === null || confirmadas === "0"
    ? "al cerrarlo no se confirmó ninguno"
    : `al cerrarlo se ${detalle.cantidad_confirmada === 1 ? "confirmó" : "confirmaron"} ${confirmadas}`;
  return punto(`${inicio}; ${cierre}.`);
}

function pendientes(r: Objeto, c: Contexto): string[] {
  const elementos = lista(r.elementos);
  if (elementos.length === 0) return ["No hay nada para revisar."];
  const total = numero(r.total_filas);
  const lineas = [total ? `Hay ${total} ${r.total_filas === 1 ? "cosa" : "cosas"} para revisar:` : "Para revisar:"];
  for (const e of elementos) {
    if (e.tipo === "faltante_reducido") {
      lineas.push(faltanteReducido(e, c));
      continue;
    }
    const que = (typeof e.tipo === "string" && TIPO_REVISAR[e.tipo]) || "Hay algo para revisar";
    const motivo = texto(e.motivo);
    // Monto nulo en una discrepancia: no se pudo valorar (A14, CONTRATO §2.7). No es Q0. El sobrante nunca lleva monto.
    const monto = dinero(e.monto) ?? (e.tipo === "faltante_sin_revisar" ? SIN_VALORAR : null);
    lineas.push(punto(unir(": ", que, unir(" | ",
      unir(" ", numero(e.cantidad), texto(e.producto)), monto, texto(e.quien), diaCorto(e.dia, c.hoy), motivo && `"${motivo}"`))));
  }
  if (r.recortado === true) lineas.push("Hay más; aquí va solo una parte.");
  return lineas;
}

function productos(r: Objeto): string[] {
  const encontrados = lista(r.productos);
  if (encontrados.length === 0) return ["No encuentro ese producto."];
  return ["Encontré estos productos:", ...encontrados.filter((p) => texto(p.nombre) !== null)
    .map((p) => punto(unir(": ", texto(p.nombre), dinero(p.precio_venta_actual))))];
}

const SECCIONES: Record<string, (r: Objeto, c: Contexto) => string[]> = {
  existencias, ventas, perdidas, resumen, pendientes_revision: pendientes, buscar_productos: productos,
};

/** Lo que se puede decir de un error de herramienta sin inventar nada. */
export function deError(error: Objeto): string | null {
  switch (error.codigo) {
    case "fecha_futura":
      return "Solo tengo datos hasta hoy.";
    case "periodo_demasiado_largo":
      return "Son demasiados días para consultarlos de una vez. Pregunte por menos días.";
    case "rango_invertido": case "fecha_invalida": case "periodo_invalido":
      return 'No entendí las fechas. Escríbalas de nuevo, por ejemplo: "la semana pasada" o "en octubre".';
    case "categoria_desconocida": {
      const validas = Array.isArray(error.validas) ? error.validas.map(texto).filter(Boolean) : [];
      return validas.length > 0 ? `No conozco esa categoría. Las que hay: ${validas.join(", ")}.` : "No conozco esa categoría.";
    }
    case "categoria_dudosa":
      return categoriaDudosa(error);
    default:
      return null;
  }
}

/**
 * La pregunta que hace el servidor cuando no queda claro qué categorías abarca lo que pidió el
 * dueño (A5-09). Dice las dos lecturas con los nombres del catálogo y cómo escribir cada una.
 */
function categoriaDudosa(error: Objeto): string {
  const [solo, tambien] = [error.solo, error.tambien].map((lista) => (Array.isArray(lista) ? lista.map(texto).filter(Boolean) : []));
  if (solo!.length === 0 || tambien!.length === 0) return "No me quedó claro de qué categoría. Escríbamela con su nombre.";
  const [a, b] = [solo!.join(" y "), tambien!.join(" y ")];
  return `No me quedó claro si quiere solo ${a} o también ${b}. ` +
    `Escríbalo así: "${a.toLowerCase()} sin ${b.toLowerCase()}" o "${a.toLowerCase()} y ${b.toLowerCase()}".`;
}

// ------------------------------------------------------------------ la plantilla

export interface OpcionesPlantilla extends Detalle {
  /**
   * La respuesta de «fuera de tiempo» (spec R3). Como nadie redactó:
   *   - solo sale si hay datos de algo más que `buscar_productos`: una lista de productos
   *     sola no contesta la pregunta, y un error suelto tampoco (devuelve `null`);
   *   - la última línea avisa que puede faltar información.
   */
  fueraDeTiempo?: boolean;
}

/**
 * Arma la respuesta con los resultados de la conversación, en el orden en que se
 * pidieron. `hoy` es el día de Guatemala (`AAAA-MM-DD`). Devuelve `null` si no hay
 * nada que se pueda decir: quien llama usa entonces un texto fijo.
 *
 * «Datos hasta las…» va solo si el período incluye hoy: uno ya cerrado no cambia.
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
    const seccion = SECCIONES[r.nombre]!(r.resultado, { ...opciones, hoy }).join("\n");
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
  const hasta = elegidos.filter((r) => sinMovimientos(r.nombre, r.resultado, hoy) === null).map((r) => datosHasta(r.resultado, hoy)).find((h) => h !== null);
  if (hasta) secciones.push(`Datos hasta las ${hasta}${hasta.endsWith(".") ? "" : "."}`);
  if (fueraDeTiempo) secciones.push(TEXTOS.fueraDeTiempo);
  return secciones.join("\n");
}
