import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Pure helpers of the web app, in Node. Pages and routes are covered by the browser tests (e2e/).
export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./app", import.meta.url)),
      "cloudflare:workers": fileURLToPath(new URL("./test/workers-stub.ts", import.meta.url)),
    },
  },
  test: { include: ["test/**/*.test.ts"] },
});
