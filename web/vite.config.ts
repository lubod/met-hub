import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vitest/config";

/** Writes sw.js with the list of built files. A new build gives it a new cache name, which drops the old files. */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => /\.(js|css)$/.test(f)).sort().map((f) => `/${f}`);
      const version = createHash("sha256").update(files.join()).digest("hex").slice(0, 12);
      const source = fs.readFileSync(path.join(import.meta.dirname, "src/sw.js"), "utf8")
        .replace("__VERSION__", version)
        .replace("[/* __FILES__ */]", JSON.stringify(files));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

const backend = process.env.BACKEND ?? "http://127.0.0.1:8089";

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  server: { proxy: { "/api": backend, "/events": backend } },
  test: { include: ["test/**/*.test.ts"] },
});
