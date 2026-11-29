import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// El Worker todavía no consulta la base; Hyperdrive solo necesita una cadena local
// para arrancar. Si alguien ya definió la variable (Postgres local), se respeta.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
  "postgres://prueba:prueba@127.0.0.1:5432/prueba";

// Las pruebas corren dentro de workerd con la configuración de wrangler.toml.
// Los secretos son valores de prueba inventados: nunca los reales.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          TELEGRAM_BOT_TOKEN: "000000:token-de-prueba",
          TELEGRAM_WEBHOOK_SECRET: "secreto-de-prueba",
          TELEGRAM_CHAT_IDS: "5550001111, 5550002222",
          TELEGRAM_CHAT_ID_ADMIN: "5550003333",
          INTERNO_SECRETO: "interno-de-prueba",
        },
      },
    }),
  ],
  test: {
    include: ["pruebas/**/*.test.ts"],
  },
});
