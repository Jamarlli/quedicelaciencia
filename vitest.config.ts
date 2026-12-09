import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/live/**"],
    environment: "node",
    restoreMocks: true,
    // Varios ficheros levantan su D1 local (Miniflare) a la vez: arrancar puede tardar más de 10 s
    hookTimeout: 60_000,
    testTimeout: 20_000,
  },
});
