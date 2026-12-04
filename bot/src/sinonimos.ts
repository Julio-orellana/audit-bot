// 003 · Diccionario de sinónimos (banco-preguntas.md §2 y §3).
//
// Solo datos y una función de búsqueda. Traduce el habla del bar («chelas», «cubetazo»,
// «antier») a categorías, productos, intenciones y períodos. Es determinista: no depende
// del modelo. `buscar_productos` lo aplica cuando no hay coincidencia directa
// (`herramientas/busqueda.ts`). Lo carga también el banco con Node: rutas con `.ts`.
//
// Todas las frases quedan normalizadas con `normalizar.ts` (CONTRATO §1.3: minúsculas,
// sin tildes y con espacios simples). Los destinos de producto son `nombre_busqueda` (lo
// que se le pasa a `buscar_productos`); los de categoría, el nombre del catálogo.

import { normalizar, sinPlural } from "./normalizar.ts";

export type Clase = "producto" | "intencion" | "periodo";

export interface EntradaProducto {
  /** Frases normalizadas con las que lo dicen. */
  readonly frases: readonly string[];
  /** Nombres de categoría tal como están en el catálogo. */
  readonly categorias?: readonly string[];
  /** Si preguntan por ventas, las categorías que se usan en lugar de `categorias`. */
  readonly categoriasVentas?: readonly string[];
  /** `nombre_busqueda` de los productos (se le pasan a `buscar_productos`). */
  readonly productos?: readonly string[];
  /** Hay varios productos distintos: se dan por separado o se pregunta cuál; nunca se suman. */
  readonly ambiguo?: boolean;
  /** La pista se quita si el producto que nombran la completa («cubetazos de Corona»). */
  readonly cedeAnteSuProducto?: boolean;
  /** La pista se quita si la frase nombra otro producto («Old Parr litro»). */
  readonly cedeAnteOtroProducto?: boolean;
  /** Es una forma de venderlo, no el producto: no cuenta para `cedeAnteSuProducto`. */
  readonly presentacion?: boolean;
  readonly nota?: string;
}

export type FuncionBot = "buscar_productos" | "existencias" | "ventas" | "perdidas" | "resumen" | "pendientes_revision" | "pedir_pdf";

export interface EntradaIntencion {
  readonly frases: readonly string[];
  readonly significado: string;
  /** La herramienta que contesta; `null` si ninguna: se contesta con `clave`. */
  readonly funcion: FuncionBot | null;
  /** Sin herramienta, la clave de las instrucciones que corresponde (`textos.ts`). */
  readonly clave?: "SIN_DATO" | "NO_DISPONIBLE";
  /** Con `NO_DISPONIBLE`: lo que piden que se genere o se envíe, como sale en la respuesta fija. */
  readonly formato?: string;
  readonly orden?: "mas" | "menos";
  /** La pista se quita si la frase además habla de pérdida («pisto en pérdidas»). */
  readonly cedeAntePerdidas?: boolean;
  /** La pista se quita si la frase además saluda o agradece («hola, ¿todo bien?»). */
  readonly cedeAnteSaludo?: boolean;
  readonly nota?: string;
}

/** Período en la forma de CONTRATO §4.2, solo con los campos que el diccionario fija. */
export interface PeriodoSinonimo {
  readonly tipo:
    | "hoy" | "ayer" | "hace_n_dias" | "dia_semana" | "fin_de_semana" | "esta_semana"
    | "semana_pasada" | "semana_antepasada" | "quincena" | "este_mes" | "mes_pasado" | "mes" | "ultimos_n_dias" | "futuro";
  readonly n?: number;
  readonly dia_semana?: "lunes" | "martes" | "miercoles" | "jueves" | "viernes" | "sabado" | "domingo";
  readonly mes?: number;
}

export interface EntradaPeriodo {
  readonly frases: readonly string[];
  readonly periodo: PeriodoSinonimo;
  /**
   * Solo vale si la frase no dice otra fecha ni habla del futuro («¿cómo va la venta?»).
   * Si además nombra un producto o una categoría, cambia (ver `buscarSinonimos`).
   */
  readonly soloSinOtraFecha?: boolean;
  readonly nota?: string;
}

const n = normalizar;
// Sin repetidas: «Jäger» y «jager» son la misma frase ya normalizada.
const normalizadas = (...frases: string[]): readonly string[] => [...new Set(frases.map(n))];

// ---------------------------------------------------------------------------
// §2 · Productos y categorías
// ---------------------------------------------------------------------------

export const SINONIMOS_PRODUCTOS: readonly EntradaProducto[] = [
  {
    frases: normalizadas("chela", "chelas", "chelita", "birra", "fría", "frías", "helada", "cerveza"),
    categorias: ["Cervezas"],
    categoriasVentas: ["Cervezas", "Cubetazos"],
    nota: "Si preguntan por ventas se agregan los Cubetazos. BACARDY está mal clasificado en Cervezas (§9.1).",
  },
  {
    frases: normalizadas("gallo", "gallito", "gallitos", "la gallo"),
    productos: [n("gallo")],
    nota: "Producto base. En ventas incluye cubetazo gallo (×8), Michelada gallo y picositas gallo (×3).",
  },
  {
    frases: normalizadas("gallo de litro", "gallo litro", "gallo de a litro", "litro de gallo", "gallo grande"),
    productos: [n("Gallo litro")],
    nota: 'Es otro producto: nunca se suma a "gallo".',
  },
  {
    frases: normalizadas("litro"),
    productos: [n("Gallo litro")],
    cedeAnteOtroProducto: true,
    nota: 'Es otro producto: nunca se suma a "gallo".',
  },
  {
    frases: normalizadas("corona", "coronita", "coronitas"),
    productos: [n("corona")],
    nota: "Incluye corona oferta (×2), cubetazos corona (×6) y michelada corona.",
  },
  {
    frases: normalizadas("modelo", "modelita"),
    productos: [n("MODELO")],
    nota: '"michelada modelo" no descuenta Modelo (§9.3).',
  },
  { frases: normalizadas("tecate"), productos: [n("tecate")] },
  { frases: normalizadas("dorada"), productos: [n("dorada")] },
  {
    frases: normalizadas("cabro"),
    productos: [n("cabro extra"), n("cabro reserva")],
    ambiguo: true,
    nota: '"cabro" a secas: preguntar si Extra o Reserva.',
  },
  { frases: normalizadas("cabro extra"), productos: [n("cabro extra")] },
  { frases: normalizadas("cabro reserva"), productos: [n("cabro reserva")] },
  { frases: normalizadas("michelob"), productos: [n("michelob")] },
  { frases: normalizadas("montecarlo"), productos: [n("montecarlo")] },
  { frases: normalizadas("karma"), productos: [n("karma")] },
  { frases: normalizadas("vudú"), productos: [n("vudu")] },
  {
    frases: normalizadas("cubeta", "cubetazo", "cubetazos", "balde"),
    categorias: ["Cubetazos"],
    cedeAnteSuProducto: true,
    nota:
      '"cubetazos de Corona" es solo ese producto, no la categoría. "cubetazos y coronas" ' +
      "son las dos cosas.",
  },
  {
    frases: normalizadas("michelada", "micheladas", "chelada"),
    productos: [n("michelada")],
    ambiguo: true,
    presentacion: true,
    nota: 'Productos "michelada …" y "Michelada gallo". Si no dice de qué cerveza, se dan todas por separado.',
  },
  {
    frases: normalizadas("picosita", "picositas"),
    productos: [n("picosita")],
    ambiguo: true,
    presentacion: true,
    nota: 'Productos "picosita …" y "PICOSITAS". Ídem.',
  },
  {
    // «licor» es el nombre de la categoría, como «cerveza» el de Cervezas: sin la pista se
    // buscaba como un producto, no aparecía y no se consultaba nada (I11).
    frases: normalizadas("guaro", "licor", "licores"),
    categorias: ["Licores"],
    categoriasVentas: ["Licores", "Tragos"],
    nota: "Lo que queda de licor son los Licores. Al vender, también cuentan los Tragos.",
  },
  {
    frases: normalizadas("trago", "tragos", "shot", "shots", "copa"),
    categorias: ["Licores", "Tragos"],
  },
  {
    frases: normalizadas("la Quetza", "Quetzalteca", "octavo", "volteadita", "volteaditas"),
    productos: [n("QUETZALTECA")],
    nota: "Incluye VOLTEADITAS.",
  },
  {
    frases: normalizadas("Zacapa", "ron Zacapa"),
    productos: [n("Ron zacapa"), n("Ron zacapà edicion")],
    ambiguo: true,
    nota: "Son dos productos: se dan por separado.",
  },
  { frases: normalizadas("Buchanan's", "Buchanas", "buchanan"), productos: [n("Buchanas")] },
  { frases: normalizadas("Old Parr", "olpar"), productos: [n("Old parr litro")] },
  { frases: normalizadas("Jäger", "jager", "jagger"), productos: [n("jagger litro")] },
  { frases: normalizadas("Venado", "venado light"), productos: [n("Venado ligh")], nota: "Incluye peceras." },
  { frases: normalizadas("pecera", "peceras"), productos: [n("peceras")], presentacion: true },
  {
    frases: normalizadas("agua", "aguas", "agüita", "refresco", "gaseosa", "soda"),
    categorias: ["Gaseosas"],
    nota: 'En Guatemala "agua" suele ser gaseosa. Incluye "gaseosa personaL" (Gaseosa trabajador).',
  },
  {
    frases: normalizadas("marinero"),
    productos: [n("MARINERO GRANDE"), n("MARINERO PEQUEÑO")],
    ambiguo: true,
    nota: 'También la promoción "marinero grande" (§9.2): hay dos con ese nombre.',
  },
  { frases: normalizadas("Red Bull", "energizante"), productos: [n("RED BULL")] },
  { frases: normalizadas("limonada"), productos: [n("LIMONADA")] },
  {
    frases: normalizadas("cigarro", "cigarros", "puro", "cajetilla", "caja de cigarros", "Marlboro"),
    productos: [n("Cigarro")],
    nota: 'Incluye cajas ×20. "puro" delante de un nombre ("un puro gallo", "puro Bacardí") es "solo", no un cigarro.',
  },
  {
    frases: normalizadas("comida", "cocina", "platos"),
    categorias: ["Carnes", "Ceviches", "Entradas", "Tacos", "MARISCOS"],
    nota: "Se responde por categoría.",
  },
  {
    frases: normalizadas("bebida", "bebidas", "tomadera"),
    categorias: ["Cervezas", "Cubetazos", "Licores", "Tragos", "Preparadas", "Gaseosas", "Naturales"],
  },
  { frases: normalizadas("boquitas", "entradas"), categorias: ["Entradas"] },
  {
    frases: normalizadas("ceviche", "ceviches", "cevichito"),
    categorias: ["Ceviches"],
    nota: '"ceviche" a secas: todos los tamaños por separado.',
  },
  { frases: normalizadas("taco", "tacos"), categorias: ["Tacos"] },
  {
    frases: normalizadas("mariscos", "camarones", "pulpo"),
    categorias: ["MARISCOS"],
    nota: 'O el producto que nombren; "camarones" coincide con varios: se listan.',
  },
  { frases: normalizadas("hamburguesa", "burger"), productos: [n("HAMBURGUESA ESPECIAL"), n("HAMBURGUESA TRADICIONAL")], ambiguo: true },
  {
    frases: normalizadas("costilla", "costillas"),
    productos: [n("costillas"), n("costillas 1")],
    ambiguo: true,
    nota: "Ver §9.2.",
  },
  {
    frases: normalizadas("papas", "papitas", "salchipapa"),
    productos: [n("SALCHIPAPAS"), n("PORCION DE PAPAS")],
    ambiguo: true,
  },
];

// ---------------------------------------------------------------------------
// §3 · Intenciones
// ---------------------------------------------------------------------------

/** Pedir un archivo («hacé un excel»): no está en el plan y se contesta sin consultar nada. */
const archivo = (formato: string, ...frases: string[]): EntradaIntencion => ({
  frases: normalizadas(...frases),
  significado: `Piden generar o enviar ${formato}: no está en el plan`,
  funcion: null,
  clave: "NO_DISPONIBLE",
  formato,
});

export const SINONIMOS_INTENCIONES: readonly EntradaIntencion[] = [
  {
    // «archivo pdf» va entero: «archivo» a secas es un pedido que no está en el plan.
    frases: normalizadas("pdf", "archivo pdf", "archivo en pdf", "documento pdf", "documento en pdf"),
    significado: "Piden un PDF",
    funcion: "pedir_pdf",
    nota:
      "Llame a pedir_pdf una sola vez, aunque también diga ventas, reporte o resumen; no llame a las otras consultas. " +
      "Use las categorías de ventas. Si no nombró producto ni categoría, o dijo todo, general o completo, los dos van en null: no pregunte cuál.",
  },
  archivo("Excel", "excel", "exel", "xls", "xlsx", "hoja de cálculo"),
  archivo("gráficas", "gráfica", "gráfico", "graficame", "grafique", "graficar"),
  archivo("imágenes", "imagen", "imágenes", "foto", "captura"),
  archivo("archivos", "archivo", "documento", "csv"),
  {
    frases: normalizadas("pisto", "cuánto se hizo", "cuánto entró", "cuánto cayó", "la venta", "la caja", "cuánto se vendió"),
    significado: "Lo que vendió y también la ganancia (la palabra es ambigua; se dan las dos)",
    funcion: "resumen",
    cedeAntePerdidas: true,
  },
  {
    frases: normalizadas("cuánto se ganó", "cuánto se ha ganado", "cuánto ganamos", "cuánto hemos ganado", "cuánto quedó", "cuánto nos quedó",
      "lo que queda limpio", "utilidad", "ganancia"),
    // Sin «del día»: eso se leía como una fecha y el modelo mandaba periodo hoy (V03).
    significado: "Ganancia",
    funcion: "resumen",
  },
  {
    frases: normalizadas("cómo nos fue", "cómo estuvo", "cómo amaneció", "qué tal la noche"),
    significado: "Resumen completo",
    funcion: "resumen",
  },
  {
    frases: normalizadas(
      "se quebró", "se rompió", "se perdió", "se botó", "mermas", "pérdida",
      "se pierde", "se ha perdido", "en quebrados",
    ),
    significado: "Lo que se perdió",
    funcion: "perdidas",
  },
  {
    frases: normalizadas(
      "clavo", "clavos", "algo raro", "algo chueco", "movidas", "qué hay que revisar", "borraron",
      // Enteras: si no, el «hay» de adentro se lee como existencias.
      "algo que revisar", "hay algo que revisar",
    ),
    significado: "Para revisar",
    funcion: "pendientes_revision",
  },
  {
    frases: normalizadas("todo bien"),
    significado: "Para revisar: pregunta si hay algo pendiente, no es un saludo",
    funcion: "pendientes_revision",
    cedeAnteSaludo: true,
  },
  {
    // P05: lo que faltó en un conteo es un faltante, y va en «Para revisar» (no es lo que queda).
    // «qué falta comprar» y «cuándo fue el último conteo» tienen sus propias frases.
    frases: normalizadas(
      "faltó", "faltaron", "faltan", "falta producto", "faltante", "faltantes", "cuadró", "no cuadra", "cuadra el conteo",
    ),
    significado: "Faltantes del conteo: van en Para revisar",
    funcion: "pendientes_revision",
  },
  {
    frases: normalizadas("hay", "quedan", "tenemos", "en bodega", "cuánto queda"),
    significado: "Existencias (con un producto, primero buscar_productos)",
    funcion: "existencias",
    nota: "Si buscar_productos no encuentra el producto, dígalo y no llame a existencias.",
  },
  {
    frases: normalizadas("se está acabando", "qué hay que pedir", "qué hay que comprar", "qué falta comprar"),
    significado: "Existencias más bajas",
    funcion: "existencias",
    orden: "menos",
  },
  {
    frases: normalizadas("lo más vendido", "lo que más sale", "qué jala más"),
    significado: "Ranking",
    funcion: "ventas",
    orden: "mas",
    nota: "Sin producto ni categoría.",
  },
  {
    frases: normalizadas("lo que menos sale", "lo que no se vende", "qué se está quedando"),
    significado: "Ranking inverso",
    funcion: "ventas",
    orden: "menos",
    nota: "Sin producto ni categoría.",
  },
  {
    // C11: Audit App no guarda quién vendió ni la hora de cada venta. Sin esta pista, «¿quién
    // vendió más?» se leía como el ranking de `ventas`.
    frases: normalizadas(
      "quién vendió", "quién vende", "quién atendió", "quién despachó", "qué mesero", "qué mesera", "por mesero",
      "a qué hora se vende", "a qué hora se vendió", "a qué hora sale", "por hora",
    ),
    significado: "Ventas por persona o por hora: Audit App no las registra",
    funcion: null,
    clave: "SIN_DATO",
  },
  {
    frases: normalizadas("a cuánto lo vendemos", "qué precio tiene"),
    significado: "Precio actual",
    funcion: "buscar_productos",
    nota: "`buscar_productos` devuelve el precio.",
  },
];

// ---------------------------------------------------------------------------
// §3 · Tiempo
// ---------------------------------------------------------------------------

const DIAS_SEMANA = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"] as const;
const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
] as const;

const PERIODOS_FIJOS: readonly EntradaPeriodo[] = [
  { frases: normalizadas("hoy", "en lo que va del día"), periodo: { tipo: "hoy" } },
  {
    frases: normalizadas("anoche", "ayer"),
    periodo: { tipo: "ayer" },
    nota: '"anoche" es el día calendario de ayer (D1 = A); se aclara si hubo ventas después de medianoche.',
  },
  { frases: normalizadas("antier", "anteayer"), periodo: { tipo: "hace_n_dias", n: 2 } },
  {
    // «sábado y domingo» entero: si no, la pista sería solo el sábado.
    frases: normalizadas("el finde", "el fin de semana", "sábado y domingo", "sábado y el domingo"),
    periodo: { tipo: "fin_de_semana" },
  },
  { frases: normalizadas("esta semana", "en lo que va de la semana"), periodo: { tipo: "esta_semana" } },
  { frases: normalizadas("la semana pasada"), periodo: { tipo: "semana_pasada" } },
  {
    frases: normalizadas("la otra semana pasada", "la semana antepasada"),
    periodo: { tipo: "semana_antepasada" },
  },
  { frases: normalizadas("este mes", "en lo que va del mes"), periodo: { tipo: "este_mes" } },
  { frases: normalizadas("el mes pasado"), periodo: { tipo: "mes_pasado" } },
  { frases: normalizadas("la quincena"), periodo: { tipo: "quincena" } },
  {
    frases: normalizadas("los últimos 7 días", "la última semana"),
    periodo: { tipo: "ultimos_n_dias", n: 7 },
  },
  {
    frases: normalizadas("cómo va", "cómo van", "cómo vamos", "qué tal vamos", "cuánto va", "cuánto llevamos", "llevamos"),
    periodo: { tipo: "hoy" },
    soloSinOtraFecha: true,
    nota:
      "Sin otra fecha y sin nombrar un producto ni una categoría, es HOY: el dueño sí dijo " +
      "cuándo. Si la consulta lleva período, mande `hoy` y no null.",
  },
  {
    frases: normalizadas("la otra semana"),
    periodo: { tipo: "futuro" },
    nota: "En Guatemala es la próxima. Solo hay datos hasta hoy: no se consulta ni se hacen pronósticos.",
  },
];

/** «el viernes», «el sábado pasado» → `dia_semana` (el más reciente ya pasado). */
const PERIODOS_DIA_SEMANA: readonly EntradaPeriodo[] = DIAS_SEMANA.map(dia => ({
  frases: [n(`el ${dia}`), n(`el ${dia} pasado`)],
  periodo: { tipo: "dia_semana", dia_semana: dia },
}));

/** «en octubre» → `mes` con su número (CONTRATO §4.2: 1 = enero … 12 = diciembre). */
const PERIODOS_MES: readonly EntradaPeriodo[] = MESES.map((mes, indice) => ({
  frases: [n(`en ${mes}`)],
  periodo: { tipo: "mes", mes: indice + 1 },
}));

export const SINONIMOS_PERIODOS: readonly EntradaPeriodo[] = [...PERIODOS_FIJOS, ...PERIODOS_DIA_SEMANA, ...PERIODOS_MES];

/**
 * Preguntas sin fecha: antes de esta hora (Guatemala) → `ayer`; desde esta hora → `hoy`.
 * La aplica el servidor, no el modelo; la respuesta dice qué período usó.
 */
export const PERIODO_POR_DEFECTO = { hora_corte: 18, antes: "ayer", desde: "hoy" } as const;

// ---------------------------------------------------------------------------
// Pistas que cambian según el resto de la frase
// ---------------------------------------------------------------------------

/** Dinero o resumen («pisto», «cuánto se vendió») de un producto o categoría. */
const DINERO_DE_UN_PRODUCTO = {
  significado: "Lo vendido de ese producto o categoría (resumen es de todo el negocio y no filtra)",
  funcion: "ventas",
  nota: "Filtre por ese producto o categoría. `ventas` da unidades, importe y ganancia.",
} as const;

/** «¿cómo vamos de gaseosas?»: pregunta cuánto queda, no cuánto se vendió. */
const COMO_VAMOS_DE = {
  significado: "Cuánto queda de ese producto o categoría",
  funcion: "existencias",
  nota: "No es una venta y no lleva período.",
} as const;

/** «¿cuánto quedó de Corona?»: lo que sobra de ese producto, no la ganancia (decisión de Julio, 30/11). */
const CUANTO_QUEDO_DE = {
  significado: "Cuánto queda de ese producto o categoría",
  funcion: "existencias",
  nota: "No es la ganancia y no lleva período.",
} as const;

/** «¿cómo va la Corona?»: con producto sigue la fila V21 de banco-preguntas.md (decisión de Julio). */
const COMO_VA_UN_PRODUCTO = {
  periodo: { tipo: "este_mes" },
  nota: "Con un producto o categoría y sin otra fecha, es este mes: mande `este_mes` y no null.",
} as const;

/** «¿vendimos más que la semana antepasada?» (V05): la pregunta es por la semana pasada. */
const CONTRA_LA_ANTEPASADA = {
  periodo: { tipo: "semana_pasada" },
  nota: "La compara con la antepasada: `resumen` con `semana_pasada` ya la trae en `periodo_anterior`.",
} as const;
const COMPARADO_CON = new Set(["que", "con", "contra"]);

/** Con estas frases, seguidas de «de», preguntan lo que sobra y no la ganancia. */
const FRASES_CUANTO_QUEDO: ReadonlySet<string> = new Set(normalizadas("cuánto quedó", "cuánto nos quedó"));
const SALUDOS = /\b(?:hola|buen[oa]s|saludos|gracias)\b/;
/** Con estas frases, seguidas de «de» y un producto o categoría, preguntan cuánto queda. */
const FRASES_COMO_VAMOS: ReadonlySet<string> = new Set(normalizadas("cómo vamos", "qué tal vamos"));
/** «¿cómo va la X?»: con cualquier X que no sea la venta del día, es este mes (decisión de Julio, 30/11). */
const FRASES_COMO_VA: ReadonlySet<string> = new Set(normalizadas("cómo va", "cómo van"));
const ARTICULOS = new Set(["el", "la", "los", "las"]);
const PREGUNTA_POR_EL_ENVIO =
  /\b(?:a que hora (?:sale|llega|viene|mandan|envian)|llega|llegan|llego|llegaron|llegado|viene|vino|recib\w*|trae|dice|que es)\b/;
/** «¿Cuál es el estado de mi PDF?»: pregunta por uno ya pedido. */
export const ESTADO_DE_UN_PDF = /\b(?:estado|estatus|status|avance|progreso) (?:(?:de|del|mi|su|el|ese|reporte|archivo|en) )*pdf\b/;
const PREGUNTA = /^(?:(?:y|oiga|hola|disculpe|perdone?|buen[oa]s|dias|tardes|noches) )*(?:a )?(?:que|cual|cuales|cuant[oa]s?|cuando|donde|como|quien|quienes|por que)\b/;
/** Con esto, una pregunta también pide el PDF: «¿cuánto se vendió ayer, en PDF?». */
const EN_PDF = /\b(?:en|a) (?:(?:un|formato|archivo|documento) )*pdf\b/;
/** «No me llegó el PDF, mándemelo»: aunque hable del envío, está pidiendo uno. */
const PIDE_QUE_LO_MANDEN = /\b(?:(?:mand|pas|envi|gener|prepar|arm)[ae]me\w*|hagame\w*|haceme\w*)\b/;
/** Si algo de esto separa «cubetazos» de un producto, son dos cosas y no una. */
const SEPARADORES = new Set(["y", "e", "o", "u", "ni", "que", "contra", "versus", "vs"]);
/** «puro pisto», «puro clavo»: ahí «puro» tampoco es un cigarro. */
const TRAS_PURO = new Set(["pisto", "clavo", "clavos"]);

// ---------------------------------------------------------------------------
// Búsqueda
// ---------------------------------------------------------------------------

export type Coincidencia =
  | { clase: "producto"; frase: string; entrada: EntradaProducto; inicio: number; fin: number }
  | { clase: "intencion"; frase: string; entrada: EntradaIntencion; inicio: number; fin: number }
  | { clase: "periodo"; frase: string; entrada: EntradaPeriodo; inicio: number; fin: number };

/** Palabras de un texto ya normalizado, sin signos de puntuación. */
function palabras(texto: string): string[] {
  return normalizar(texto).replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
}

/** Las palabras de la frase y los índices de las que vienen justo después de una coma. */
function palabrasYComas(texto: string): { lista: string[]; trasComa: Set<number> } {
  const lista: string[] = [];
  const trasComa = new Set<number>();
  for (const trozo of texto.split(",")) {
    if (lista.length) trasComa.add(lista.length);
    lista.push(...palabras(trozo));
  }
  return { lista, trasComa };
}

interface Candidata {
  clase: Clase;
  frase: string;
  palabras: string[];
  entrada: EntradaProducto | EntradaIntencion | EntradaPeriodo;
}

function candidatas(): Candidata[] {
  const lista: Candidata[] = [];
  const agregar = (clase: Clase, entradas: readonly { frases: readonly string[] }[]) => {
    for (const entrada of entradas) {
      for (const frase of entrada.frases) {
        lista.push({ clase, frase, palabras: palabras(frase).map(sinPlural), entrada: entrada as Candidata["entrada"] });
      }
    }
  };
  agregar("producto", SINONIMOS_PRODUCTOS);
  agregar("intencion", SINONIMOS_INTENCIONES);
  agregar("periodo", SINONIMOS_PERIODOS);
  // La frase más larga gana: «gallo de litro» antes que «gallo».
  return lista.sort((a, b) => b.palabras.length - a.palabras.length || b.frase.length - a.frase.length);
}

/** Palabras que ya dicen de cuándo se habla, aunque el diccionario no tenga la frase («del mes»). */
const PALABRAS_DE_FECHA = new Set([
  "semana", "semanas", "mes", "meses", "quincena", "finde", "ano", "anos", "dias",
  "ayer", "anoche", "antier", "anteayer", "manana", "pasado", "pasada",
  ...DIAS_SEMANA, "sabados", "domingos", ...MESES,
]);

/**
 * Palabras que no son el nombre de un producto: preguntas, artículos, verbos del bar y
 * momentos del día. Lo que no está aquí ni en el diccionario se toma como un nombre que el
 * diccionario no conoce («Bacardí», «Pilsener»). Se comparan también sin la «s» final.
 */
const PALABRAS_COMUNES: ReadonlySet<string> = new Set([
  "que", "cual", "cuale", "cuanto", "cuanta", "como", "cuando", "donde", "quien", "quiene",
  "el", "la", "lo", "los", "las", "un", "una", "uno", "unos", "unas", "de", "del", "al", "a", "en", "y", "e", "o", "u", "ni",
  "con", "sin", "por", "para", "mas", "meno", "muy", "ya", "aun", "todavia", "solo", "no", "si", "se", "me", "nos", "le", "les",
  "mi", "su", "este", "esta", "ese", "esa", "eso", "esto", "ahi", "aqui", "ahorita", "todo", "toda", "total", "nada", "algo",
  "hay", "queda", "quedan", "quedo", "quedaron", "tenemos", "tiene", "tienen", "hubo", "va", "van", "vamo", "lleva", "llevamo",
  "vende", "venden", "vendio", "vendieron", "vendimo", "vendido", "vender", "sale", "salen", "salio", "salieron", "salido",
  "fue", "fueron", "es", "son", "era", "bodega", "hoy", "noche", "tarde", "dia", "jornada",
  // Lo que se pregunta del negocio entero, no un producto: «¿cómo van las ventas?» es hoy.
  "venta", "caja", "pisto", "ganancia", "utilidad",
]);

/** ¿La palabra `i` del texto es un nombre que el diccionario no conoce? `cubiertas`: las que sí reconoció. */
function nombreDesconocido(texto: readonly string[], i: number, cubiertas: ReadonlySet<number>): boolean {
  const palabra = texto[i];
  if (palabra === undefined || cubiertas.has(i) || /^[0-9]+$/.test(palabra) || PALABRAS_DE_FECHA.has(palabra)) return false;
  return !PALABRAS_COMUNES.has(palabra) && !PALABRAS_COMUNES.has(sinPlural(palabra));
}

/** Las posiciones de las palabras que cubre alguna coincidencia. */
function posicionesCubiertas(encontradas: readonly Coincidencia[]): Set<number> {
  const cubiertas = new Set<number>();
  for (const c of encontradas) for (let i = c.inicio; i < c.fin; i++) cubiertas.add(i);
  return cubiertas;
}

/** La palabra que sigue a la coincidencia, saltando un «de» y un artículo: «litro de la Bacardí» → «bacardi». */
function siguienteNombre(texto: readonly string[], desde: number): number {
  let i = desde;
  if (texto[i] === "de") i++;
  if (ARTICULOS.has(texto[i] ?? "")) i++;
  return i;
}

type DeProducto = Extract<Coincidencia, { clase: "producto" }>;

const esDeProducto = (c: Coincidencia): c is DeProducto => c.clase === "producto";

/**
 * «un puro gallo», «puro Bacardí»: «puro» justo antes de un nombre es «solo», no un
 * cigarro, aunque el diccionario no conozca ese nombre. Solo es cigarro como sustantivo:
 * solo, antes de un verbo o de una fecha («¿hay puros?», «¿cuántos puros quedan?»).
 */
function sinPuroIntensificador(
  encontradas: Coincidencia[], texto: readonly string[], trasComa: ReadonlySet<number>, cubiertas: ReadonlySet<number>,
): Coincidencia[] {
  return encontradas.filter(c => {
    if (c.clase !== "producto" || c.frase !== "puro" || trasComa.has(c.fin)) return true;
    const sigue = ARTICULOS.has(texto[c.fin] ?? "") ? c.fin + 1 : c.fin;
    if (TRAS_PURO.has(texto[sigue] ?? "")) return false;
    if (nombreDesconocido(texto, sigue, cubiertas)) return false;
    // «puros Marlboro» sigue siendo un cigarro: es la misma entrada.
    // `c.fin` cubre «la gallo», que trae el artículo en la frase.
    return !encontradas.some(
      o => o.clase === "producto" && (o.inicio === c.fin || o.inicio === sigue) && o.entrada !== c.entrada,
    );
  });
}

/**
 * «litro» a secas es Gallo litro, salvo junto a otro producto; el gallo y la cerveza no son
 * «otro». También cuenta un nombre que el diccionario no conoce, justo antes o después
 * («Bacardí litro», «litros de Bacardí»; decisión de Julio, 30/11).
 */
function sinLitroDeOtro(encontradas: Coincidencia[], texto: readonly string[], cubiertas: ReadonlySet<number>): Coincidencia[] {
  const esOtro = ({ entrada }: DeProducto) =>
    !entrada.cedeAnteOtroProducto &&
    entrada.productos?.join() !== n("gallo") &&
    entrada.categorias?.join() !== "Cervezas";
  const hayOtro = encontradas.filter(esDeProducto).some(esOtro);
  const antes = (c: Coincidencia) => (texto[c.inicio - 1] === "de" ? c.inicio - 2 : c.inicio - 1);
  const junto = (c: Coincidencia) =>
    nombreDesconocido(texto, antes(c), cubiertas) || nombreDesconocido(texto, siguienteNombre(texto, c.fin), cubiertas);
  return encontradas.filter(c => !(c.clase === "producto" && c.entrada.cedeAnteOtroProducto && (hayOtro || junto(c))));
}

/** «cubetazos de Corona» es solo Corona; «cubetazos y coronas» son las dos cosas. */
function sinCategoriaCompletada(
  encontradas: Coincidencia[], texto: readonly string[], trasComa: ReadonlySet<number>,
): Coincidencia[] {
  const productos = encontradas
    .filter(esDeProducto)
    .filter(c => Boolean(c.entrada.productos?.length) && !c.entrada.presentacion);
  const unidos = (a: Coincidencia, b: Coincidencia) => {
    const [primero, segundo] = a.inicio < b.inicio ? [a, b] : [b, a];
    for (let i = primero.fin; i <= segundo.inicio; i++) {
      if (trasComa.has(i)) return false;
      if (i < segundo.inicio && SEPARADORES.has(texto[i]!)) return false;
    }
    return true;
  };
  return encontradas.filter(
    c => !(c.clase === "producto" && c.entrada.cedeAnteSuProducto && productos.some(p => unidos(c, p))),
  );
}

/**
 * «¿faltan cervezas?» (P05): lo que hay para revisar no se filtra por producto. Con la pista de
 * la categoría, el modelo consultaba las existencias.
 */
function sinProductoPorRevisar(encontradas: Coincidencia[]): Coincidencia[] {
  const intenciones = encontradas.filter(c => c.clase === "intencion");
  const soloRevisar = intenciones.length > 0 && intenciones.every(c => c.entrada.funcion === "pendientes_revision");
  return soloRevisar ? encontradas.filter(c => c.clase !== "producto") : encontradas;
}

/**
 * Quita o cambia las pistas que el resto de la frase contradice. Compara entradas de
 * cualquier clase (el período de «cómo va» depende de si nombran un producto), así que
 * recibe las coincidencias de todas. Las palabras de la pista quitada no pasan a otra.
 */
function sinContradicciones(
  todas: Coincidencia[], texto: readonly string[], trasComa: ReadonlySet<number>,
): Coincidencia[] {
  // El orden importa: un «puro» o un «litro» descartado ya no cuenta como producto.
  const cubiertas = posicionesCubiertas(todas);
  const encontradas = sinProductoPorRevisar(sinCategoriaCompletada(
    sinLitroDeOtro(sinPuroIntensificador(todas, texto, trasComa, cubiertas), texto, cubiertas), texto, trasComa,
  ));
  const productos = encontradas.filter(esDeProducto);
  const hablaDePerdidas = encontradas.some(c => c.clase === "intencion" && c.entrada.funcion === "perdidas");
  const diceFecha = (sinContar: readonly string[] = []) =>
    texto.some(palabra => PALABRAS_DE_FECHA.has(palabra) || /^[0-9]+$/.test(palabra)) ||
    encontradas.some(
      c => c.clase === "periodo" && !c.entrada.soloSinOtraFecha && !sinContar.includes(c.entrada.periodo.tipo),
    );
  const diceOtraFecha = diceFecha();
  // «¿cómo vamos de gaseosas hoy?» sigue siendo cuánto queda: «hoy» no lo cambia.
  const diceOtroDia = diceFecha(["hoy"]);
  const preguntaCuantoQueda = (c: Coincidencia) => {
    if (diceOtroDia || !FRASES_COMO_VAMOS.has(c.frase) || texto[c.fin] !== "de") return false;
    const sigue = ARTICULOS.has(texto[c.fin + 1] ?? "") ? c.fin + 2 : c.fin + 1;
    // `fin + 1` cubre «la gallo» y «la Quetza», que traen el artículo en la frase.
    return productos.some(p => p.inicio === sigue || p.inicio === c.fin + 1);
  };
  /** «¿cuánto quedó de Corona?», «¿cuánto quedó de Bacardí?»: pregunta lo que sobra. */
  const preguntaLoQueSobra = (c: Coincidencia) => {
    if (diceOtroDia || !FRASES_CUANTO_QUEDO.has(c.frase) || texto[c.fin] !== "de") return false;
    const sigue = siguienteNombre(texto, c.fin);
    return productos.some(p => p.inicio === sigue || p.inicio === c.fin + 1) || nombreDesconocido(texto, sigue, cubiertas);
  };
  /** «¿cómo va la Pilsener?»: un nombre tras el artículo, aunque el diccionario no lo conozca, y que no sea la venta. */
  const nombraAlgoQueVa = (c: Coincidencia) =>
    FRASES_COMO_VA.has(c.frase) && ARTICULOS.has(texto[c.fin] ?? "") && nombreDesconocido(texto, c.fin + 1, cubiertas);

  // «¿a qué hora llega el PDF?» pregunta por el reporte de cada mañana: no pide que se genere uno.
  const hablaDelEnvio = PREGUNTA_POR_EL_ENVIO.test(texto.join(" "));
  const pideOtro = PIDE_QUE_LO_MANDEN.test(texto.join(" "));
  // «¿cuántos PDF puedo pedir?» pregunta algo de los PDF: tampoco pide uno (A4b-10).
  const preguntaPorPdf = ESTADO_DE_UN_PDF.test(texto.join(" ")) || (empiezaPreguntando(texto) && !EN_PDF.test(texto.join(" ")));

  return encontradas.flatMap((c): Coincidencia[] => {
    if (c.clase === "intencion") {
      if (c.entrada.clave === "NO_DISPONIBLE" && hablaDelEnvio) return [];
      if (c.entrada.funcion === "pedir_pdf" && (hablaDelEnvio || preguntaPorPdf) && !pideOtro) return [];
      if (c.entrada.cedeAntePerdidas && hablaDePerdidas) return [];
      if (c.entrada.cedeAnteSaludo && SALUDOS.test(texto.join(" "))) return [];
      if (preguntaLoQueSobra(c)) return [{ ...c, entrada: { frases: c.entrada.frases, ...CUANTO_QUEDO_DE } }];
      if (c.entrada.funcion !== "resumen" || productos.length === 0) return [c];
      return [{ ...c, entrada: { frases: c.entrada.frases, ...DINERO_DE_UN_PRODUCTO } }];
    }
    if (c.clase === "periodo" && c.entrada.periodo.tipo === "semana_antepasada" && COMPARADO_CON.has(texto[c.inicio - 1] ?? "")) {
      return [{ ...c, entrada: { ...c.entrada, ...CONTRA_LA_ANTEPASADA } }];
    }
    if (c.clase === "producto" || !c.entrada.soloSinOtraFecha) return [c];
    if (preguntaCuantoQueda(c)) {
      return [{ ...c, clase: "intencion", entrada: { frases: c.entrada.frases, ...COMO_VAMOS_DE } }];
    }
    // «¿cuánto vamos…?», «va a costar»: «va a» + un verbo habla del futuro, no de hoy.
    const vaA = texto[c.fin] === "a" && /(ar|er|ir)$/.test(texto[c.fin + 1] ?? "");
    if (diceOtraFecha || vaA) return [];
    if (productos.length === 0 && !nombraAlgoQueVa(c)) return [c];
    return [{ ...c, entrada: { ...c.entrada, ...COMO_VA_UN_PRODUCTO } }];
  });
}

const TODAS: readonly Clase[] = ["producto", "intencion", "periodo"];
const CANDIDATAS = candidatas();

/**
 * Busca en `texto` las frases del diccionario. Ignora mayúsculas, tildes, signos y plurales
 * simples. Cada palabra del texto cuenta en una sola coincidencia y gana la frase más larga;
 * después se quitan o cambian las pistas que el resto de la frase contradice. `clases` solo
 * filtra la salida: las reglas miran la frase entera. Devuelve las coincidencias en el orden
 * en que aparecen. No consulta nada.
 */
export function buscarSinonimos(texto: string, clases: readonly Clase[] = TODAS): Coincidencia[] {
  const { lista: palabrasTexto, trasComa } = palabrasYComas(texto);
  const base = palabrasTexto.map(sinPlural);
  const usadas = new Array<boolean>(base.length).fill(false);
  const encontradas: Coincidencia[] = [];
  for (const candidata of CANDIDATAS) {
    const largo = candidata.palabras.length;
    for (let inicio = 0; inicio + largo <= base.length; inicio++) {
      if (usadas.slice(inicio, inicio + largo).some(Boolean)) continue;
      if (candidata.palabras.every((palabra, i) => base[inicio + i] === palabra)) {
        for (let i = inicio; i < inicio + largo; i++) usadas[i] = true;
        encontradas.push({
          clase: candidata.clase,
          frase: candidata.frase,
          entrada: candidata.entrada,
          inicio,
          fin: inicio + largo,
        } as Coincidencia);
      }
    }
  }
  return sinContradicciones(encontradas, palabrasTexto, trasComa)
    .filter(c => clases.includes(c.clase))
    .sort((a, b) => a.inicio - b.inicio);
}

/** Atajo: solo las coincidencias de producto o categoría. */
export function buscarProductoOCategoria(texto: string): Extract<Coincidencia, { clase: "producto" }>[] {
  return buscarSinonimos(texto, ["producto"]) as Extract<Coincidencia, { clase: "producto" }>[];
}

/**
 * Lo que el dueño pide generar o enviar y no está en el plan («Excel», «gráficas»…), o `null`
 * si no pide nada de eso. El PDF sí se genera (`pidePdf`). Se contesta con una respuesta fija, sin modelo (`textos.ts`).
 */
export function formatoPedido(texto: string): string | null {
  for (const c of buscarSinonimos(texto, ["intencion"])) {
    if (c.clase === "intencion" && c.entrada.formato !== undefined) return c.entrada.formato;
  }
  return null;
}

/** «mándeme otro», «haceme uno»: pide que se lo manden, aunque también diga que no llegó. */
export const pideQueLoManden = (texto: string) => PIDE_QUE_LO_MANDEN.test(palabras(texto).join(" "));

/** «¿cuántos…?», «¿cuál es…?»: el mensaje es una pregunta, no un pedido. */
export const empiezaPreguntando = (lista: readonly string[]) => PREGUNTA.test(lista.join(" "));

/** ¿El dueño pide un PDF? «¿A qué hora llega el PDF?» no pide ninguno. */
export function pidePdf(texto: string): boolean {
  return buscarSinonimos(texto, ["intencion"]).some((c) => c.clase === "intencion" && c.entrada.funcion === "pedir_pdf");
}

// ---------------------------------------------------------------------------
// Lo que la pregunta no dice: el servidor se lo señala al modelo (`textos.ts`)
// ---------------------------------------------------------------------------

/** Además de las de `PALABRAS_DE_FECHA`: palabras que también dicen de cuándo se habla. */
const OTRAS_DE_FECHA: ReadonlySet<string> = new Set([
  "hoy", "noche", "tarde", "madrugada", "dia", "jornada", "fecha", "turno", "ahorita", "temporada", "vez",
  "ultimo", "ultima", "anterior", "primero", "primera", "quincena", "finde", "fin",
]);

/**
 * ¿La pregunta dice de cuándo habla? Una frase de período del diccionario, un número o
 * una palabra de fecha («semana», «sábado», «noche»). Ante la duda dice que sí: el servidor
 * solo le recuerda al modelo el período nulo cuando la pregunta no trae nada de esto.
 */
export function diceCuando(texto: string): boolean {
  const lista = palabras(texto);
  const deFecha = (p: string) => PALABRAS_DE_FECHA.has(p) || OTRAS_DE_FECHA.has(p);
  if (lista.some((p) => /[0-9]/.test(p) || deFecha(p) || deFecha(sinPlural(p)))) return true;
  return buscarSinonimos(texto, ["periodo"]).length > 0;
}

const CUANTO: ReadonlySet<string> = new Set(["cuanto", "cuanta", "cuantos", "cuantas"]);
/** Verbos con que se pregunta en el bar; con uno, la pregunta ya dice qué quiere saber. */
const VERBOS: ReadonlySet<string> = new Set([
  "se", "hay", "habia", "hubo", "queda", "quedan", "quedo", "quedaron", "tenemos", "tiene", "tienen", "teniamo",
  "va", "van", "vamo", "lleva", "llevan", "llevamo", "vende", "venden", "vendio", "vendieron", "vendimo", "vendido", "vender",
  "sale", "salen", "salio", "salieron", "salido", "fue", "fueron", "es", "son", "era", "cuesta", "cuestan", "vale", "valen",
  "cobra", "cobran", "cobramo", "perdio", "perdieron", "quebro", "quebraron", "falta", "faltan", "falto", "faltaron",
  "ha", "han", "hemo", "entro", "cayo", "gano", "ganamo", "ganado", "ganaron", "hizo", "pidieron", "pidio", "compro", "compraron", "despacho", "movio",
]);
const TERMINACION_VERBAL = /(?:aron|ieron|amos|imos|ando|iendo)$/;

/**
 * «¿cuántos gallos?», «¿cuánto Zacapa?»: empieza con «cuánto», es corta, no tiene verbo
 * ni fecha y el diccionario no ve ninguna intención. No dice si es lo vendido o lo que
 * queda (las preguntas sin verbo de banco-preguntas.md, decisión de Julio del 29/11).
 */
export function cuantoSinVerbo(texto: string): boolean {
  const lista = palabras(texto);
  if (lista.length < 2 || lista.length > 5 || !CUANTO.has(lista[0]!)) return false;
  if (lista.some((p) => VERBOS.has(p) || VERBOS.has(sinPlural(p)) || TERMINACION_VERBAL.test(p))) return false;
  if (diceCuando(texto)) return false;
  return buscarSinonimos(texto, ["intencion"]).length === 0;
}

/** Además de las frases del diccionario: cualquier forma de preguntar por la ganancia. */
const DE_GANANCIA = /\b(?:gano|ganamos|ganado|ganaron|ganancias?|utilidad(?:es)?)\b/;
export const preguntaGanancia = (texto: string): boolean => DE_GANANCIA.test(palabras(texto).join(" "));

const DE_LO_ANTERIOR: ReadonlySet<string> = new Set(["esa", "esas", "ese", "esos", "eso", "estas", "estos", "ellas", "ellos"]);

/** «¿cuánto se ganó con esas?»: habla de lo que ya se consultó. «Esa semana» o «ese día» son fechas. */
export function hablaDeLoAnterior(texto: string): boolean {
  const deFecha = (p: string) => PALABRAS_DE_FECHA.has(p) || OTRAS_DE_FECHA.has(p);
  return palabras(texto).some((p, i, lista) => DE_LO_ANTERIOR.has(p) && !deFecha(lista[i + 1] ?? "") && !deFecha(sinPlural(lista[i + 1] ?? "")));
}

/** Cortesías y pedidos («hola, ¿me podés decir…?»): no cambian lo que se pregunta. */
const CORTESIAS: ReadonlySet<string> = new Set([
  "hola", "buena", "buenas", "bueno", "buenos", "favor", "porfa", "porfavor", "gracia", "gracias", "oiga", "disculpe", "fijate", "vo", "vos",
  "puede", "pode", "podes", "podria", "decir", "dar", "ver", "saber", "quiero", "quisiera", "necesito",
  "dame", "deme", "decime", "digame", "dime", "mandame", "mande", "pasame", "reporte", "resumen", "negocio", "bar",
  "unidad", "unidade", "unidades", "producto", "cosa", "cosas",
]);

/**
 * Las palabras de la pregunta que el servidor no entiende por sí solo: ni están en el
 * diccionario, ni son de las de siempre («cuántos», «se vendieron», «ayer»), ni un número.
 * Con alguna («promedio», «negra», «conteo»), puede estar preguntando otra cosa.
 */
export function palabrasSinEntender(texto: string): string[] {
  const lista = palabras(texto);
  const cubiertas = posicionesCubiertas(buscarSinonimos(texto));
  const conocida = (p: string) => /^[0-9]+$/.test(p) || PALABRAS_COMUNES.has(p) || VERBOS.has(p) || CORTESIAS.has(p)
    || PALABRAS_DE_FECHA.has(p) || OTRAS_DE_FECHA.has(p);
  return lista.filter((p, i) => !cubiertas.has(i) && !conocida(p) && !conocida(sinPlural(p)));
}

/** Las palabras de la pregunta, normalizadas. */
export const palabrasDe = palabras;

/** Las que no forman parte de ninguna frase del diccionario («no» en «lo que no sale» sí la forma). */
export function palabrasSueltas(texto: string): string[] {
  const cubiertas = posicionesCubiertas(buscarSinonimos(texto));
  return palabras(texto).filter((_, i) => !cubiertas.has(i));
}
