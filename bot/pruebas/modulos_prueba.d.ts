// Las pruebas leen algunos archivos del repositorio como texto (`?raw` de Vite).
declare module "*?raw" {
  const texto: string;
  export default texto;
}
