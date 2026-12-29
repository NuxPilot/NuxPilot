// Starts a throwaway instance for the end-to-end tests: the engine with the fake model, then the
// built web app, on their own ports, state folder and wrangler registry, so they run without a
// Cloudflare login (as in CI) and next to normal dev servers.
//
// - State: <repo>/.wrangler/e2e/ (wiped on every start).
// - The engine runs from a generated config without the `ai` and `browser` bindings (both need
//   Cloudflare's remote services) or `otlp` (no local collector). The fake model replaces AI; the browser tool isn't exercised.
// - Secrets are random per run and passed with --var; nothing here is real.
// - Needs `nuxt build` first (pnpm test:e2e does it).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ENGINE_PORT, INSPECTOR_PORT, STATE_DIR, WEB_PORT } from "./slot.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const engineDir = join(root, "workers/engine");
const webDir = join(root, "apps/web");
const base = join(root, STATE_DIR);
const state = join(base, "state");
const config = join(base, "config");
const logs = join(base, "logs");

rmSync(base, { recursive: true, force: true });
if (process.env.E2E_SELFHOST) {
  // The same tests against the self-hosted server (selfhost/). An empty setup token keeps /setup
  // open on localhost, as in the instance below.
  const secret = () => randomBytes(32).toString("base64");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "secrets.json"), JSON.stringify({ CREDENTIALS_KEY_V1: secret(), BETTER_AUTH_SECRET: secret(), SETUP_TOKEN: "", SPIKE_SECRET: secret() }));
  Object.assign(process.env, { DATA_DIR: state, PORT: String(WEB_PORT), NUXPILOT_TEST_MODEL: "1" });
  await import("../../../selfhost/server.mjs");
  await new Promise(() => {});
}
for (const d of [state, config, logs]) mkdirSync(d, { recursive: true });

// Engine config without the remote-only bindings. TypeScript's parser reads JSONC.
const ts = createRequire(join(webDir, "package.json"))("typescript");
const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(join(engineDir, "wrangler.jsonc"), "utf8"));
if (parsed.error) throw new Error("cannot parse workers/engine/wrangler.jsonc");
const engineConfig = { ...parsed.config };
delete engineConfig.ai;
delete engineConfig.browser;
delete engineConfig.otlp; // can't export locally; only adds noise and SQLITE_BUSY lines
const engineConfigFile = join(engineDir, "wrangler.e2e.json"); // next to wrangler.jsonc so relative paths hold; gitignored
writeFileSync(engineConfigFile, JSON.stringify(engineConfig, null, 2));

const env = { ...process.env, XDG_CONFIG_HOME: config, CI: "1", WRANGLER_SEND_METRICS: "false" };
delete env.CLOUDFLARE_API_TOKEN;
delete env.CLOUDFLARE_ACCOUNT_ID;
// Run wrangler's own script with this Node: no shell, the same on every platform.
const wranglerDir = dirname(createRequire(join(engineDir, "package.json")).resolve("wrangler/package.json"));
const wrangler = (args) => [join(wranglerDir, "bin/wrangler.js"), ...args];

const migrate = spawnSync(process.execPath, wrangler(["d1", "migrations", "apply", "nuxpilot-db", "--local", "--persist-to", state, "-c", "wrangler.e2e.json"]), {
  cwd: engineDir,
  env,
  encoding: "utf8",
});
if (migrate.status !== 0) {
  console.error(migrate.stdout, migrate.stderr);
  throw new Error("D1 migrations failed");
}

const children = [];
function start(name, cwd, args, ready) {
  const log = createWriteStream(join(logs, `${name}.log`));
  const child = spawn(process.execPath, wrangler(args), { cwd, env });
  children.push(child);
  return new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} did not start; see ${STATE_DIR}/logs/${name}.log`)), 120_000);
    const onData = (buf) => {
      const text = buf.toString();
      log.write(text);
      if (process.env.E2E_VERBOSE) process.stdout.write(`[${name}] ${text}`);
      if (ready.test(text)) {
        clearTimeout(timer);
        resolveReady();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} exited (${code}); see ${STATE_DIR}/logs/${name}.log`));
    });
  });
}

function stopAll() {
  for (const c of children) {
    if (c.exitCode !== null || !c.pid) continue;
    // wrangler starts workerd as a grandchild; on Windows only a tree kill reaches it.
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore" });
    else c.kill("SIGTERM");
  }
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => (stopAll(), process.exit(0)));
process.on("exit", stopAll);

const secret = () => randomBytes(32).toString("base64");
try {
  await start(
    "engine",
    engineDir,
    ["dev", "-c", "wrangler.e2e.json", "--port", String(ENGINE_PORT), "--inspector-port", String(INSPECTOR_PORT), "--persist-to", state,
      "--var", "FAKE_MODEL:1", "--var", "CREDENTIALS_KEY_CURRENT:1", "--var", `CREDENTIALS_KEY_V1:${secret()}`],
    /Ready on/,
  );
  await start(
    "web",
    webDir,
    ["dev", "--port", String(WEB_PORT), "--inspector-port", String(INSPECTOR_PORT + 1), "--persist-to", state,
      "--var", `BETTER_AUTH_SECRET:${secret()}`, "--var", `BETTER_AUTH_URL:http://localhost:${WEB_PORT}`],
    /Ready on/,
  );
  console.log(`e2e instance ready on http://localhost:${WEB_PORT}`);
} catch (err) {
  console.error(String(err));
  stopAll();
  process.exit(1);
}
// Playwright stops this process when the run ends.
setInterval(() => {}, 1 << 30);
