import { randomBytes } from "node:crypto";
import { availableParallelism } from "node:os";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { transform } from "esbuild";
import { defineConfig, type Plugin } from "vitest/config";
// pdf.js beside the sources, as wrangler's build command puts it (wrangler.jsonc).
import "./scripts/vendor-pdfjs.mjs";

/**
 * workerd cannot run decorators (`@callable()`) yet. Wrangler's esbuild lowers them when it
 * bundles; Vite's own transform here does not, so run esbuild first on our sources that use them.
 */
function lowerDecorators(): Plugin {
  return {
    name: "nuxpilot:lower-decorators",
    enforce: "pre",
    async transform(code, id) {
      if (!/\.ts$/.test(id) || id.includes("node_modules") || !/@\w/.test(code)) return null;
      const out = await transform(code, { loader: "ts", target: "es2022", keepNames: true, sourcemap: true, sourcefile: id });
      return { code: out.code, map: out.map };
    },
  };
}

/**
 * Print logs directly. Sent through Vitest, a line logged while a test file closes fails the whole
 * run ("Closing rpc while onUserConsoleLog was pending") though every test passed. Each project
 * needs it: projects don't inherit it from the top level.
 */
const disableConsoleIntercept = true;

export default defineConfig({
  test: {
    projects: [
      // Pure helpers, in Node. The first PDF test loads all of pdf.js, over 5 s on a busy machine.
      { test: { name: "unit", include: ["test/*.test.ts"], testTimeout: 20_000, disableConsoleIntercept } },
      // The engine Worker itself, in the Workers runtime (Miniflare), from wrangler.jsonc.
      {
        plugins: [
          lowerDecorators(),
          cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            // Everything local: no Workers AI, no remote browser. Tests never call a model.
            remoteBindings: false,
            // Facet classes (chats, pairing gates) are Durable Object classes the hub spawns through
            // ctx.exports, without a binding of their own: declare them so the runtime knows.
            additionalExports: { Chat: "DurableObject", Researcher: "DurableObject", Helper: "DurableObject", Caller: "DurableObject", PairingGate: "DurableObject", CommandDesk: "DurableObject", ThinkMessengerStateAgent: "DurableObject" },
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations("../../packages/db/migrations"),
                // A throwaway key, so tests never depend on (or touch) a real one in .dev.vars.
                CREDENTIALS_KEY_CURRENT: "1",
                CREDENTIALS_KEY_V1: randomBytes(32).toString("base64"),
                TELEGRAM_BOT_TOKEN: "",
                // Tracing can't run locally; bound, every turn logs export errors (chat.ts skips it when empty).
                OTLP: "",
              },
            },
          })),
        ],
        test: {
          name: "workers",
          include: ["test/integration/**/*.test.ts"],
          // Real Durable Objects and SQLite: a few tests write hundreds of rows and pass 5 s on a busy machine.
          testTimeout: 20_000,
          disableConsoleIntercept,
          setupFiles: ["./test/integration/setup.ts"],
          // Load the engine once per worker, not once per file: that took four times as long as the
          // tests. setup.ts empties the storage between files instead.
          isolate: false,
          // Each worker loads the whole engine, so more than a few cost more than they save.
          maxWorkers: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))),
          // After the unit tests: Vitest refuses to mix groups with different worker counts.
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
