import { defineConfig } from "vitest/config";

// Tests contra las APIs reales (Europe PMC, MyMemory y Jev si hay clave en .env): npm run test:live
export default defineConfig({
  test: {
    include: ["test/live/**/*.test.ts"],
    environment: "node",
    testTimeout: 180_000,
  },
});
