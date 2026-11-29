import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Pruebas contra Postgres (pruebas/base.test.ts): se activan al definir la cadena
// local de Hyperdrive con el rol reportes_lector, como hace la CI. Sin ella, Hyperdrive
// recibe una cadena de mentira solo para arrancar y esas pruebas se saltan.
// PRUEBAS_BASE_ADMIN (opcional) es un usuario que NO es el lector, para probar el rechazo.
const VARIABLE_BASE = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const conBase = Boolean(process.env[VARIABLE_BASE]);
if (process.env.CI && !conBase) {
  throw new Error(`En la CI las pruebas contra Postgres son obligatorias: falta ${VARIABLE_BASE}.`);
}
process.env[VARIABLE_BASE] ||= "postgres://prueba:prueba@127.0.0.1:5432/prueba";

// Las pruebas corren dentro de workerd con la configuración de wrangler.toml, en el
// entorno `produccion`: se prueba con el modelo, los precios y los topes que tendrán los
// dueños, y de paso que ese entorno repite el KV y el Hyperdrive (wrangler no los hereda).
// Los secretos son valores de prueba inventados: nunca los reales.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml", environment: "produccion" },
      miniflare: {
        bindings: {
          TELEGRAM_BOT_TOKEN: "000000:token-de-prueba",
          TELEGRAM_WEBHOOK_SECRET: "secreto-de-prueba",
          TELEGRAM_CHAT_IDS: "5550001111, 5550002222",
          TELEGRAM_CHAT_ID_ADMIN: "5550003333",
          INTERNO_SECRETO: "interno-de-prueba",
          // Claves inventadas: el proveedor del modelo siempre está simulado (pruebas/utiles.ts).
          OPENAI_API_KEY: "clave-inventada-openai",
          ANTHROPIC_API_KEY: "clave-inventada-anthropic",
          PRUEBAS_CON_BASE: conBase ? "1" : "",
          PRUEBAS_BASE_ADMIN: process.env.PRUEBAS_BASE_ADMIN ?? "",
        },
      },
    }),
  ],
  test: {
    include: ["pruebas/**/*.test.ts"],
  },
});
