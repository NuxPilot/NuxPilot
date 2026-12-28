// The browser tests against the self-hosted server: sets E2E_SELFHOST on every platform.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const r = spawnSync(process.execPath, [cli, "test", ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, E2E_SELFHOST: "1" } });
process.exit(r.status ?? 1);
