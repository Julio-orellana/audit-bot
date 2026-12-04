// Las pruebas leen algunos archivos del repositorio como texto (`?raw` de Vite).
declare module "*?raw" {
  const texto: string;
  export default texto;
}

// `import.meta.glob` de Vite: las pruebas leen así todos los archivos de `src/` como texto.
interface ImportMeta {
  glob(patron: string, opciones: { query: "?raw"; import: "default"; eager: true }): Record<string, unknown>;
}
