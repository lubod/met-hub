import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // packages of their own
    exclude: ["node_modules/**", "web/**", "contract/**", "tests/**"],
    setupFiles: ["./test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["common/**/*.ts", "server/**/*.ts"],
      exclude: ["**/*.d.ts"],
      reporter: ["text", "html"],
    },
  },
});
