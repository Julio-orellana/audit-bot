// Vite entrega el texto de un archivo con el sufijo `?raw` (lo usan las pruebas del banco).
declare module "*?raw" {
  const contenido: string;
  export default contenido;
}
