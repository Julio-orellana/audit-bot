// Archivos que wrangler incrusta como texto en el build (regla `Text` de wrangler.toml).
// Workers no lee archivos en tiempo de ejecución: el texto queda dentro del Worker.
declare module "*.sql" {
  const texto: string;
  export default texto;
}

declare module "*.md" {
  const texto: string;
  export default texto;
}
