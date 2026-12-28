// Collects what the container runs into selfhost/app/: both built Workers, the web app's public
// files and the database migrations. Run the web app's build first.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const engine = join(root, "workers/engine");
const output = join(root, "apps/web/.output");
const app = join(here, "app");

if (!existsSync(join(output, "server/index.mjs"))) throw new Error("Build the web app first: pnpm --filter @nuxpilot/web build");
rmSync(app, { recursive: true, force: true });

const wrangler = join(dirname(createRequire(join(engine, "package.json")).resolve("wrangler/package.json")), "bin/wrangler.js");
const r = spawnSync(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", join(app, "engine")], { cwd: engine, stdio: "inherit", env: { ...process.env, CI: "1" } });
if (r.status !== 0) throw new Error("Building the engine failed.");
cpSync(join(output, "server"), join(app, "web"), { recursive: true, filter: (f) => !f.endsWith(".map") });
cpSync(join(output, "public"), join(app, "public"), { recursive: true });
cpSync(join(root, "packages/db/migrations"), join(app, "migrations"), { recursive: true });
