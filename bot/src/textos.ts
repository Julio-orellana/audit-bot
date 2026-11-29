/**
 * Respuestas fijas: se envían sin pasar por el modelo (003 spec §3).
 * Las instrucciones del modelo se agregan aquí con 003-T9 y T11.
 */
export const TEXTOS = {
  /** Mientras no exista el modelo, toda pregunta recibe este texto. */
  enPreparacion: "Estoy en preparación; pronto podré responder sus preguntas.",
  saludo:
    "¡Hola! Soy el asistente de reportes del bar. Cada mañana a las 7:00 le llega el reporte del día anterior. " +
    "Pronto también podrá preguntarme cosas como «¿cuántas cervezas hay?».",
  ayuda:
    "Cada mañana a las 7:00 le llega el reporte del día anterior. " +
    "Pronto podrá preguntarme por existencias, ventas, pérdidas y lo que hay para revisar.",
  soloTexto: "Por ahora solo entiendo mensajes de texto",
  topeDia: "Por hoy ya no puedo contestar más preguntas. Mañana a las 7:00 llega el reporte de siempre",
  topeMinuto: "Recibí muchos mensajes seguidos. Espere un minuto y vuelva a preguntar.",
  falla: "No pude consultar los datos en este momento. Intente en unos minutos",
  soloConsulta: "Solo puedo consultar. Para registrar o corregir algo, use Audit App",
} as const;
