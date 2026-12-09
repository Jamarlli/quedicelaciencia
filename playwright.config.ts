import { defineConfig } from "@playwright/test";

// Tests de navegador contra el Worker local (wrangler dev) o contra una URL desplegada:
//   npm run test:e2e                       → arranca wrangler dev (backend fake, Europe PMC real)
//   E2E_BASE_URL=https://… npm run test:e2e → contra un despliegue
const external = process.env.E2E_BASE_URL;
const port = 8788;
// Claves de prueba oficiales de Turnstile: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";
// Por defecto el Chrome instalado; E2E_BROWSER_CHANNEL=none usa el Chromium de Playwright (CI)
const channel = process.env.E2E_BROWSER_CHANNEL ?? "chrome";

export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  fullyParallel: false,
  use: {
    baseURL: external ?? `http://127.0.0.1:${port}`,
    channel: channel === "none" ? undefined : channel,
    headless: true,
    // Los tests comprueban textos en español; el idioma de la web sale del navegador (#16)
    locale: "es-ES",
  },
  webServer: external
    ? undefined
    : {
        // Base de datos local con las migraciones y claves de prueba de Turnstile (siempre pasan)
        command:
          "npx wrangler d1 migrations apply paper-jev --local && " +
          `npx wrangler dev --port ${port} --ip 127.0.0.1 --var PAPERJEV_BACKEND:fake --var ACCESS_KEY: ` +
          `--var TURNSTILE_SITE_KEY:${TURNSTILE_TEST_SITE_KEY} --var TURNSTILE_SECRET:${TURNSTILE_TEST_SECRET}`,
        url: `http://127.0.0.1:${port}/api/config`,
        timeout: 120_000,
        reuseExistingServer: false,
      },
});
