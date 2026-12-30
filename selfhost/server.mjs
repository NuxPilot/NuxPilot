// Runs NuxPilot without a Cloudflare account: both Workers in Cloudflare's own open-source runtime
// (workerd, through Miniflare), with everything stored under DATA_DIR. See docs/user/22-docker.md.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { startGate } from "./gate.mjs";
import { internetOnly, modelServer } from "./network.mjs";

// The same address as in scripts/lib/install.mjs.
const RELEASES = "https://github.com/NuxPilot/NuxPilot/releases/latest/download/latest.json";
const app = join(dirname(fileURLToPath(import.meta.url)), "app");
const data = process.env.DATA_DIR || "/data";
const port = Number(process.env.PORT || 8080);
const publicUrl = (process.env.NUXPILOT_URL || "").replace(/\/+$/, "");
if (publicUrl && !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(publicUrl)) {
  console.error(`NUXPILOT_URL must start with https:// (browsers only allow secure sign-in there, or on localhost). It is: ${publicUrl}`);
  process.exit(1);
}

mkdirSync(data, { recursive: true });
const secretsFile = join(data, "secrets.json");
if (!existsSync(secretsFile)) {
  // Data without its secrets means a half-restored backup: new ones would make stored keys unreadable.
  if (existsSync(join(data, "state"))) {
    console.error(`${secretsFile} is missing but there is data beside it. Restore that file from your backup.`);
    process.exit(1);
  }
  const secret = () => randomBytes(32).toString("base64");
  const made = { CREDENTIALS_KEY_V1: secret(), BETTER_AUTH_SECRET: secret(), SETUP_TOKEN: randomBytes(12).toString("hex"), SPIKE_SECRET: secret() };
  writeFileSync(secretsFile, JSON.stringify(made, null, 2), { mode: 0o600 });
}
const secrets = JSON.parse(readFileSync(secretsFile, "utf8"));

/** Every script of a built Worker, its entry first. */
function modules(dir, entry) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.m?js$/.test(f.name))
    .map((f) => relative(dir, join(f.parentPath, f.name)).split(sep).join("/"));
  return [entry, ...files.filter((f) => f !== entry)].map((path) => ({ type: "ESModule", path: join(dir, path) }));
}

const webConfig = JSON.parse(readFileSync(join(app, "web/wrangler.json"), "utf8"));
const common = { compatibilityDate: webConfig.compatibility_date, compatibilityFlags: webConfig.compatibility_flags ?? [] };

const workers = [
  {
    ...common,
    name: webConfig.name,
    modulesRoot: join(app, "web"),
    modules: modules(join(app, "web"), "index.mjs"),
    assets: { directory: join(app, "public"), binding: "ASSETS", routerConfig: { has_user_worker: true } },
    d1Databases: { DB: "nuxpilot-db" },
    ratelimits: Object.fromEntries(webConfig.ratelimits.map((r) => [r.name, { namespace_id: r.namespace_id, simple: r.simple }])),
    serviceBindings: { ENGINE: { name: "nuxpilot-engine", entrypoint: "EngineApi" }, ENGINE_HTTP: "nuxpilot-engine" },
    bindings: { BETTER_AUTH_SECRET: secrets.BETTER_AUTH_SECRET, SETUP_TOKEN: secrets.SETUP_TOKEN, ...(publicUrl ? { BETTER_AUTH_URL: publicUrl } : {}), ...(process.env.NUXPILOT_UPDATE_CHECK === "off" ? {} : { UPDATE_MANIFEST_URL: RELEASES }) },
  },
  {
    ...common,
    name: "nuxpilot-engine",
    modulesRoot: join(app, "engine"),
    modules: modules(join(app, "engine"), "index.js"),
    d1Databases: { DB: "nuxpilot-db" },
    r2Buckets: { FILES: "nuxpilot-files" },
    durableObjects: { Hub: { className: "Hub", useSQLite: true }, DISCORD_LINK: { className: "DiscordLink", useSQLite: true } },
    workerLoaders: { LOADER: {} },
    serviceBindings: { MODEL_SERVER: modelServer },
    workflows: {
      RESEARCH_WORKFLOW: { name: "nuxpilot-research", className: "ResearchWorkflow" },
      REFLECTION_WORKFLOW: { name: "nuxpilot-reflection", className: "ReflectionWorkflow" },
    },
    bindings: {
      CREDENTIALS_KEY_CURRENT: "1",
      CREDENTIALS_KEY_V1: secrets.CREDENTIALS_KEY_V1,
      SPIKE_SECRET: secrets.SPIKE_SECRET,
      // The scripted model of the browser tests, for trying the container without a key.
      ...(process.env.NUXPILOT_TEST_MODEL === "1" ? { FAKE_MODEL: "1" } : {}),
    },
  },
];

const mf = new Miniflare(convertV4MiniflareOptions({
  host: "127.0.0.1",
  port: 0,
  logRequests: false,
  telemetry: { enabled: false },
  cf: false,
  resourcePersistencePath: join(data, "state"),
  workers: process.env.NUXPILOT_HOME_NETWORK === "allow" ? workers : internetOnly(workers),
}));

/** The migrations `wrangler d1 migrations apply` runs, recorded in the same table. */
async function migrate(db) {
  await db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
  const done = new Set((await db.prepare("SELECT name FROM d1_migrations").all()).results.map((r) => r.name));
  for (const name of readdirSync(join(app, "migrations")).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    const statements = readFileSync(join(app, "migrations", name), "utf8").split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    // One batch is one transaction: a migration applies whole or not at all.
    await db.batch([...statements.map((s) => db.prepare(s)), db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(name)]);
    console.log(`Database updated: ${name}`);
  }
}

const target = await mf.ready;
const db = await mf.getD1Database("DB", webConfig.name);
await migrate(db);
const gate = await startGate({ port, target, behindProxy: publicUrl.startsWith("https://") });
const owner = await db.prepare("SELECT value_json FROM settings WHERE key = 'owner_user_id'").first().catch(() => null);
const address = publicUrl || `http://localhost:${port}`;
console.log(`\nNuxPilot is running: ${address}`);
if (!owner) console.log(`Create your owner account at ${address}/setup\nSetup token: ${secrets.SETUP_TOKEN}\n`);

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    gate.close();
    gate.closeAllConnections();
    await mf.dispose();
    process.exit(0);
  });
}
