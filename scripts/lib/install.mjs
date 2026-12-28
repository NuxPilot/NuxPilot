// What `pnpm nuxpilot setup` and `deploy` do. Everything that touches Cloudflare, the disk or the
// user goes through a context object (realContext), so the tests run without an account.
//
// This install's own details live in .nuxpilot/ (gitignored), never in tracked files:
//   settings.json  account, database id, domain, address
//   secrets.json   the secrets setup made
// Deploys use configs generated from wrangler.jsonc plus settings.json.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";

const DATABASE = "nuxpilot-db";
const BUCKET = "nuxpilot-files";
const ENGINE = "nuxpilot-engine";
const WEB = "nuxpilot-web";

/** The secrets of each Worker. */
const SECRETS = {
  [ENGINE]: ["CREDENTIALS_KEY_V1", "SPIKE_SECRET"],
  [WEB]: ["BETTER_AUTH_SECRET", "SETUP_TOKEN"],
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

/** The engine's config with this install's database. */
export function engineConfig(base, settings) {
  return { ...base, d1_databases: base.d1_databases.map((d) => (d.binding === "DB" ? { ...d, database_id: settings.databaseId } : d)) };
}

/** The web Worker's config (as Nuxt built it) with this install's database and address. */
export function webConfig(base, settings) {
  const config = engineConfig(base, settings);
  const vars = { ...config.vars };
  if (settings.updateManifestUrl) vars.UPDATE_MANIFEST_URL = settings.updateManifestUrl;
  if (settings.domain) {
    vars.BETTER_AUTH_URL = `https://${settings.domain}`;
    config.routes = [{ pattern: settings.domain, custom_domain: true }];
    config.workers_dev = false;
  }
  if (Object.keys(vars).length) config.vars = vars;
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

function ensureDatabase(ctx) {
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

function ensureBucket(ctx) {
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
  ctx.log("✔ Signed in to Cloudflare");

  const live = { [ENGINE]: liveSecrets(ctx, ENGINE), [WEB]: liveSecrets(ctx, WEB) };
  const saved = ctx.read("secrets") ?? {};
  const dataKeyLost = live[ENGINE] && !live[ENGINE].includes("CREDENTIALS_KEY_V1") && !saved.CREDENTIALS_KEY_V1;
  if (dataKeyLost) ctx.log("! The engine has no CREDENTIALS_KEY_V1. A new one is made; enter your API keys and channel tokens again afterwards.");

  if (ctx.options.domain !== undefined) settings.domain = cleanDomain(ctx.options.domain);
  else if (!live[WEB] && settings.domain === undefined && !ctx.options.yes) {
    settings.domain = cleanDomain(await ctx.ask("Your own domain, such as pilot.example.com (it must be on this Cloudflare account).\nPress Enter for a free workers.dev address: "));
  }

  settings.databaseId = ensureDatabase(ctx);
  ensureBucket(ctx);
  ctx.write("settings", settings);

  const { upload, all } = missingSecrets(live, saved, ctx.random);
  // Saved before the deploy, so a setup that stops halfway carries on with the same secrets.
  if (Object.keys(upload).length) {
    ctx.write("secrets", all);
    ctx.log("✔ Made the secrets");
  }

  const url = await deploy(ctx, upload);
  if (upload[ENGINE]?.CREDENTIALS_KEY_V1) {
    ctx.log(`\nKeep a copy of this key in a password manager. Without it, stored API keys and sign-ins can't be read:\n  CREDENTIALS_KEY_V1 = ${all.CREDENTIALS_KEY_V1}`);
  }
  if (!live[WEB]) ctx.log(`\nNext: open ${url ?? "the address above"}/setup and create your owner account.\n  Setup token: ${all.SETUP_TOKEN}`);
  if (Object.keys(upload).length) ctx.log("\nThe secrets are also in .nuxpilot/secrets.json on this computer. Don't share that folder.");
}

/** Builds first, so a broken build leaves the running copy alone. Then database, engine, web. */
export async function deploy(ctx, secrets = {}) {
  const settings = ctx.read("settings");
  if (!settings?.databaseId) throw new Error("This folder isn't set up yet. Run: pnpm nuxpilot setup\n(It finds an existing NuxPilot on your account and changes none of its secrets.)");
  if (settings.accountId) ctx.account(settings.accountId);

  ctx.log("\nBuilding the web app…");
  ctx.build();
  ctx.writeConfig("engine", engineConfig(ctx.readConfig("engine"), settings));
  ctx.writeConfig("web", webConfig(ctx.readConfig("web"), settings));

  ctx.log("\nUpdating the database…");
  must(ctx.wrangler(["d1", "migrations", "apply", DATABASE, "--remote"], { in: "engine", show: true, assumeYes: true }), "Updating the database");
  ctx.log("\nDeploying the engine…");
  ctx.deployWorker("engine", secrets[ENGINE]);
  ctx.log("\nDeploying the web app…");
  const url = ctx.deployWorker("web", secrets[WEB]) ?? (settings.domain ? `https://${settings.domain}` : settings.url);
  if (url) ctx.write("settings", { ...settings, url });

  if (url) {
    ctx.log((await ctx.healthy(url)) ? `\n✔ NuxPilot is running at ${url}` : `\nDeployed to ${url}, but it doesn't answer yet. A new address can take a few minutes.`);
  } else ctx.log("\n✔ Deployed.");
  return url;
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
  const dir = join(root, ".nuxpilot");
  const engineDir = join(root, "workers/engine");
  const webDir = join(root, "apps/web");
  const place = {
    engine: { cwd: engineDir, from: join(engineDir, "wrangler.jsonc"), to: join(engineDir, "wrangler.local.json") },
    // Nuxt's build merges apps/web/wrangler.jsonc into this file, and wrangler deploys from it.
    web: { cwd: webDir, from: join(webDir, ".output/server/wrangler.json"), to: join(webDir, ".output/server/wrangler.json") },
  };
  const wranglerBin = join(dirname(createRequire(join(engineDir, "package.json")).resolve("wrangler/package.json")), "bin/wrangler.js");
  const ts = createRequire(join(webDir, "package.json"))("typescript"); // its parser reads JSONC
  const env = { ...process.env };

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
      for (let i = 0; i < 12; i++) {
        try {
          if ((await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000) })).ok) return true;
        } catch {}
        await new Promise((r) => setTimeout(r, 5000));
      }
      return false;
    },
  };
}
