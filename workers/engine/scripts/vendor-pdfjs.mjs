// Copies unpdf's pdf.js build to src/vendor/, where wrangler.jsonc uploads it as its own module
// instead of bundling it. The engine imports it only when it reads a PDF, so the 1.4 MB of pdf.js
// stays out of startup (Workers limit startup time). Runs as wrangler's build command and from
// vitest.config.ts. src/vendor/ is gitignored.
import { copyFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = createRequire(join(engine, "package.json")).resolve("unpdf/pdfjs");
const to = join(engine, "src/vendor/pdfjs.mjs");
const same = (() => {
  try {
    return statSync(to).size === statSync(from).size && readFileSync(to).equals(readFileSync(from));
  } catch {
    return false;
  }
})();
if (!same) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}
