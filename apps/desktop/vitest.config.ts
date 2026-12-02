import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // e2e/*.test.ts : fonctions pures du lanceur des tests d'interface
    // (garde-fous), sans navigateur ; les parcours Playwright sont en
    // *.spec.ts et ne passent jamais par Vitest.
    include: ["src/renderer/**/*.test.ts", "src/main/**/*.test.ts", "e2e/**/*.test.ts"]
  }
});
