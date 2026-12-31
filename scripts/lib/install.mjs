// What `pnpm nuxpilot setup` and `deploy` do. Everything that touches Cloudflare, the disk or the
// user goes through a context object (realContext), so the tests run without an account.
//
// An install's own details live in .nuxpilot/ (gitignored), never in tracked files:
//   settings.json  account, database id, domain, address
//   secrets.json   the secrets setup made
//   <name>/        the same two files for a copy made with --name
// Deploys use configs generated from wrangler.jsonc plus settings.json.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";

export const DEFAULT_NAME = "nuxpilot";
/** Where "Update available" looks. Each release puts this file there (.github/workflows/release.yml). */
export const RELEASES = "https://github.com/NuxPilot/NuxPilot/releases/latest/download/latest.json";

/** The name every part of an install starts with. Bucket names are the strictest: a-z, 0-9 and hyphens. */
export function cleanName(input) {
  if (input === undefined) return DEFAULT_NAME;
  if (!/^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(input)) {
    throw new Error(`"${input}" can't be used as a name. Use 2 to 40 small letters, numbers and hyphens, starting with a letter. For example: pilot-test`);
  }
  return input;
}

/** What an install's parts are called on Cloudflare. */
export const partsOf = (name) => ({ engine: `${name}-engine`, web: `${name}-web`, database: `${name}-db`, bucket: `${name}-files` });

/** The secrets of each Worker. */
const SECRETS = {
  engine: ["CREDENTIALS_KEY_V1", "SPIKE_SECRET"],
  web: ["BETTER_AUTH_SECRET", "SETUP_TOKEN"],
};

/** The JSON in a command's output, which may have notices around it. */
export function parseJson(text) {
  const lines = text.split(/\r?\n/);
  for (let from = 0; from < lines.length; from++) {
    if (!/^\s*[[{]/.test(lines[from])) continue;
    for (let to = lines.length; to > from; to--) {
      if (!/[\]}]\s*$/.test(lines[to - 1])) continue;
      try {
        return JSON.parse(lines.slice(from, to).join("\n"));
      } catch {}
    }
  }
  throw new Error(`Cloudflare's tool gave an unexpected answer:\n${text.trim()}`);
}

export function cleanDomain(input) {
  const domain = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!domain) return null;
  if (domain.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(domain)) {
    throw new Error(`"${input.trim()}" isn't a domain name. It should look like pilot.example.com`);
  }
  return domain;
}

const withDatabase = (base, settings, name) =>
  base.d1_databases.map((d) => (d.binding === "DB" ? { ...d, database_name: partsOf(name).database, database_id: settings.databaseId } : d));

/** The engine's config with this install's names and database. */
export function engineConfig(base, settings, name = DEFAULT_NAME) {
  const parts = partsOf(name);
  return {
    ...base,
    name: parts.engine,
    d1_databases: withDatabase(base, settings, name),
    r2_buckets: base.r2_buckets.map((b) => (b.binding === "FILES" ? { ...b, bucket_name: parts.bucket } : b)),
    workflows: base.workflows.map((w) => ({ ...w, name: w.name.replace(/^nuxpilot-/, `${name}-`) })),
  };
}

/** Copies on one account would share a rate limit if they shared its id, so a named copy gets its own. */
const limiterId = (id, name) => (name === DEFAULT_NAME ? id : String(10_000 + (createHash("sha256").update(`${name}:${id}`).digest().readUInt32BE(0) % 2_000_000_000)));

/** The web Worker's config (as Nuxt built it) with this install's names, database and address. */
export function webConfig(base, settings, name = DEFAULT_NAME) {
  const parts = partsOf(name);
  const config = {
    ...base,
    name: parts.web,
    d1_databases: withDatabase(base, settings, name),
    services: base.services.map((x) => (x.service === "nuxpilot-engine" ? { ...x, service: parts.engine } : x)),
    ratelimits: base.ratelimits.map((l) => ({ ...l, namespace_id: limiterId(l.namespace_id, name) })),
    // "" switches the check off. Leaving the variable out wouldn't: "keep_vars" keeps the old value.
    vars: { ...base.vars, UPDATE_MANIFEST_URL: settings.updateCheck === false ? "" : (settings.updateManifestUrl ?? RELEASES) },
  };
  if (settings.domain) {
    config.vars.BETTER_AUTH_URL = `https://${settings.domain}`;
    config.routes = [{ pattern: settings.domain, custom_domain: true }];
    config.workers_dev = false;
  }
  return config;
}

async function signIn(ctx) {
  const who = () => {
    const r = ctx.wrangler(["whoami", "--json"]);
    try {
      return parseJson(r.out);
    } catch {
      if (r.code === 0) throw new Error(`Couldn't read the Cloudflare sign-in:\n${r.out}`);
      return { loggedIn: false };
    }
  };
  let me = who();
  if (!me.loggedIn) {
    ctx.log("Opening your browser to sign in to Cloudflare. Press Allow there.");
    ctx.wrangler(["login"], { show: true });
    me = who();
    if (!me.loggedIn) throw new Error("Not signed in to Cloudflare. Run this again to retry.");
  }
  return me.accounts ?? [];
}

async function pickAccount(ctx, accounts, saved) {
  const wanted = ctx.options.account ?? saved;
  if (wanted) {
    if (!accounts.some((a) => a.id === wanted)) throw new Error(`This Cloudflare sign-in has no access to account ${wanted}.`);
    return wanted;
  }
  if (!accounts.length) throw new Error("This Cloudflare sign-in has no accounts.");
  if (accounts.length === 1) return accounts[0].id;
  accounts.forEach((a, i) => ctx.log(`  ${i + 1}. ${a.name}`));
  if (ctx.options.yes) throw new Error(`There is more than one Cloudflare account. Add --account <id>:\n${accounts.map((a) => `  ${a.id}  ${a.name}`).join("\n")}`);
  const picked = accounts[Number(await ctx.ask("Which account should NuxPilot use? Number: ")) - 1];
  if (!picked) throw new Error("That isn't one of the numbers.");
  return picked.id;
}

function must(r, what) {
  if (r.code !== 0) throw new Error(`${what} failed:\n${r.out.trim()}`);
  return r.out;
}

function ensureDatabase(ctx, DATABASE) {
  const find = () => parseJson(must(ctx.wrangler(["d1", "list", "--json"]), "Listing databases")).find((d) => d.name === DATABASE)?.uuid;
  const existing = find();
  if (existing) {
    ctx.log(`✔ Database ${DATABASE} is there`);
    return existing;
  }
  must(ctx.wrangler(["d1", "create", DATABASE]), "Creating the database");
  const id = find();
  if (!id) throw new Error(`The database ${DATABASE} was created but isn't listed yet. Run this again in a minute.`);
  ctx.log(`✔ Created database ${DATABASE}`);
  return id;
}

function ensureBucket(ctx, BUCKET) {
  const info = ctx.wrangler(["r2", "bucket", "info", BUCKET, "--json"]);
  if (info.code === 0) return ctx.log(`✔ File storage ${BUCKET} is there`);
  if (!/code: 10006|bucket does not exist/i.test(info.out)) {
    throw new Error(`Couldn't check the file storage. If R2 is new to this account, turn it on once in the Cloudflare dashboard (R2 Object Storage), then run this again.\n${info.out.trim()}`);
  }
  must(ctx.wrangler(["r2", "bucket", "create", BUCKET]), "Creating the file storage");
  ctx.log(`✔ Created file storage ${BUCKET}`);
}

/** Names of the secrets a Worker already has, or null when there is no such Worker. */
function liveSecrets(ctx, worker) {
  const r = ctx.wrangler(["secret", "list", "--name", worker]);
  if (r.code === 0) return parseJson(r.out).map((s) => s.name);
  // Only a clear "not found" counts. Taking any other error for a new install would replace
  // CREDENTIALS_KEY_V1, and every stored key would become unreadable.
  if (/Worker "[^"]+" not found|code: 10007/.test(r.out)) return null;
  throw new Error(`Couldn't check the secrets of ${worker}:\n${r.out.trim()}`);
}

/** Secrets to upload: only what the Worker lacks, made once and kept in secrets.json. */
export function missingSecrets(live, saved, random) {
  const upload = {};
  const all = { ...saved };
  for (const [worker, names] of Object.entries(SECRETS)) {
    for (const name of names) {
      if (live[worker]?.includes(name)) continue;
      all[name] ??= random();
      (upload[worker] ??= {})[name] = all[name];
    }
  }
  return { upload, all };
}

export async function setup(ctx) {
  ctx.log("\nNuxPilot setup. It needs a Cloudflare account on the Workers Paid plan ($5 a month).\n");
  const accounts = await signIn(ctx);
  const settings = ctx.read("settings") ?? {};
  settings.accountId = await pickAccount(ctx, accounts, settings.accountId);
  ctx.account(settings.accountId);
  ctx.log(`✔ Signed in to Cloudflare (${accounts.find((a) => a.id === settings.accountId)?.name ?? settings.accountId})`);

  const parts = partsOf(ctx.name);
  const live = { engine: liveSecrets(ctx, parts.engine), web: liveSecrets(ctx, parts.web) };
  // Not made from this folder: say so before putting this folder's code over it.
  if ((live.engine || live.web) && !settings.databaseId && !ctx.options.yes) {
    const answer = await ctx.ask(`This Cloudflare account already has a NuxPilot called "${ctx.name}". Its data and secrets stay as they are, and this folder's code replaces the version it runs.\nTo make a separate copy instead, answer n and add --name, such as --name pilot-test.\nUse the existing one? (y/n): `);
    if (!/^y(es)?$/i.test(answer.trim())) throw new Error("Stopped. Nothing was changed.");
  }
  const saved = ctx.read("secrets") ?? {};
  const dataKeyLost = live.engine && !live.engine.includes("CREDENTIALS_KEY_V1") && !saved.CREDENTIALS_KEY_V1;
  if (dataKeyLost) ctx.log("! The engine has no CREDENTIALS_KEY_V1. A new one is made; enter your API keys and channel tokens again afterwards.");

  if (ctx.options.domain !== undefined) settings.domain = cleanDomain(ctx.options.domain);
  else if (!live.web && settings.domain === undefined && !ctx.options.yes) {
    settings.domain = cleanDomain(await ctx.ask("Your own domain, such as pilot.example.com (it must be on this Cloudflare account).\nPress Enter for a free workers.dev address: "));
  }

  settings.databaseId = ensureDatabase(ctx, parts.database);
  ensureBucket(ctx, parts.bucket);
  ctx.write("settings", settings);

  const { upload, all } = missingSecrets(live, saved, ctx.random);
  // Saved before the deploy, so a setup that stops halfway carries on with the same secrets.
  if (Object.keys(upload).length) {
    ctx.write("secrets", all);
    ctx.log("✔ Made the secrets");
  }

  const url = await deploy(ctx, upload);
  if (upload.engine?.CREDENTIALS_KEY_V1) {
    ctx.log(`\nKeep a copy of this key in a password manager. Without it, stored API keys and sign-ins can't be read:\n  CREDENTIALS_KEY_V1 = ${all.CREDENTIALS_KEY_V1}`);
  }
  if (!live.web) ctx.log(`\nNext: open ${url ?? "the address above"}/setup and create your owner account.\n  Setup token: ${all.SETUP_TOKEN}\nIf the page isn't found, wait a minute and refresh: a new address takes a moment to work everywhere.`);
  if (Object.keys(upload).length) ctx.log(`\nThe secrets are also in ${ctx.folder}/secrets.json on this computer. Don't share that folder.`);
}

/** Builds first, so a broken build leaves the running copy alone. Then database, engine, web. */
export async function deploy(ctx, secrets = {}) {
  const settings = ctx.read("settings");
  if (!settings?.databaseId) throw new Error("This folder isn't set up yet. Run: pnpm nuxpilot setup" + (ctx.name === DEFAULT_NAME ? "" : ` --name ${ctx.name}`) + "\n(It finds an existing NuxPilot on your account and changes none of its secrets.)");
  if (settings.accountId) ctx.account(settings.accountId);

  ctx.log("\nBuilding the web app…");
  ctx.build();
  ctx.writeConfig("engine", engineConfig(ctx.readConfig("engine"), settings, ctx.name));
  ctx.writeConfig("web", webConfig(ctx.readConfig("web"), settings, ctx.name));

  ctx.log("\nUpdating the database…");
  must(ctx.wrangler(["d1", "migrations", "apply", partsOf(ctx.name).database, "--remote"], { in: "engine", show: true, assumeYes: true }), "Updating the database");
  ctx.log("\nDeploying the engine…");
  ctx.deployWorker("engine", secrets.engine);
  ctx.log("\nDeploying the web app…");
  const url = ctx.deployWorker("web", secrets.web) ?? (settings.domain ? `https://${settings.domain}` : settings.url);
  if (url) ctx.write("settings", { ...settings, url });

  if (url) {
    ctx.log((await ctx.healthy(url)) ? `\n✔ NuxPilot is running at ${url}` : `\nDeployed to ${url}, but it doesn't answer yet. A new address can take a few minutes.`);
  } else ctx.log("\n✔ Deployed.");
  return url;
}

/**
 * Whether a new address works. For the first minute or two it can answer one moment and be "not
 * found" the next, so one good answer isn't enough: it takes several in a row.
 */
export async function answersSteadily(check, wait, { inARow = 5, tries = 30 } = {}) {
  for (let i = 0, good = 0; i < tries; i++) {
    good = (await check()) ? good + 1 : 0;
    if (good === inARow) return true;
    await wait();
  }
  return false;
}

/** The address in the events wrangler writes to WRANGLER_OUTPUT_FILE_PATH. */
export function deployedUrl(events) {
  for (const line of events.split("\n").reverse()) {
    if (!line.trim()) continue;
    const e = JSON.parse(line);
    const target = e.type === "deploy" && e.targets?.find((t) => !/^schedule:|\s->\s/.test(t));
    if (target) return `https://${target.replace(/^https?:\/\//, "").replace(/ .*$/, "").replace(/\/+$/, "")}`;
  }
  return undefined;
}

export function realContext(root, options) {
  const name = cleanName(options.name);
  const folder = name === DEFAULT_NAME ? ".nuxpilot" : `.nuxpilot/${name}`;
  const dir = join(root, folder);
  const engineDir = join(root, "workers/engine");
  const webDir = join(root, "apps/web");
  const place = {
    engine: { cwd: engineDir, from: join(engineDir, "wrangler.jsonc"), to: join(engineDir, "wrangler.local.json") },
    // Nuxt's build merges apps/web/wrangler.jsonc into this file, and wrangler deploys from it.
    web: { cwd: webDir, from: join(webDir, ".output/server/wrangler.json"), to: join(webDir, ".output/server/wrangler.json") },
  };
  const wranglerBin = join(dirname(createRequire(join(engineDir, "package.json")).resolve("wrangler/package.json")), "bin/wrangler.js");
  const ts = createRequire(join(webDir, "package.json"))("typescript"); // its parser reads JSONC
  // Without its banner, wrangler also leaves out its advice to install another tool.
  const env = { ...process.env, WRANGLER_HIDE_BANNER: "true" };

  function wrangler(args, { in: where, show = false, assumeYes = !show, extraEnv = {} } = {}) {
    const at = where ? place[where] : { cwd: root };
    const r = spawnSync(process.execPath, [wranglerBin, ...args, ...(at.to ? ["-c", at.to] : [])], {
      cwd: at.cwd,
      env: { ...env, ...(assumeYes ? { CI: "1" } : {}), ...extraEnv },
      encoding: "utf8",
      stdio: show ? "inherit" : ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) throw r.error;
    return { code: r.status ?? 1, out: show ? "See the message above." : r.status === 0 ? r.stdout : `${r.stdout}\n${r.stderr}` };
  }

  function save(file, value) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, file), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  }

  return {
    options,
    name,
    folder,
    wrangler,
    log: (text) => console.log(text),
    random: () => randomBytes(32).toString("base64"),
    account: (id) => (env.CLOUDFLARE_ACCOUNT_ID = id),
    async ask(question) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
    read: (name) => (existsSync(join(dir, `${name}.json`)) ? JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) : null),
    write: (name, value) => save(`${name}.json`, value),
    readConfig(which) {
      const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(place[which].from, "utf8"));
      if (error) throw new Error(`Can't read ${place[which].from}`);
      return config;
    },
    writeConfig: (which, config) => writeFileSync(place[which].to, JSON.stringify(config, null, 2)),
    build() {
      const r = spawnSync("pnpm --filter @nuxpilot/web build", { cwd: root, shell: true, stdio: "inherit" });
      if (r.status !== 0) throw new Error("The build failed, so nothing was deployed. The reason is above.");
    },
    deployWorker(which, secrets) {
      const events = join(dir, "deploy-events.ndjson");
      const upload = join(dir, "upload.json");
      rmSync(events, { force: true });
      if (secrets) save("upload.json", secrets);
      try {
        const r = wrangler(["deploy", ...(secrets ? ["--secrets-file", upload] : [])], { in: which, show: true, extraEnv: { WRANGLER_OUTPUT_FILE_PATH: events } });
        if (r.code !== 0) {
          throw new Error("The deploy failed. The reason is above. If it mentions a plan, Worker Loaders or limits, check that this account is on the Workers Paid plan. Then run the same command again: it carries on where it stopped.");
        }
        return existsSync(events) ? deployedUrl(readFileSync(events, "utf8")) : undefined;
      } finally {
        rmSync(events, { force: true });
        rmSync(upload, { force: true });
      }
    },
    async healthy(url) {
      const check = async () => {
        try {
          return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) })).ok;
        } catch {
          return false;
        }
      };
      return answersSteadily(check, () => new Promise((r) => setTimeout(r, 2000)));
    },
  };
}
