import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanDomain, deploy, deployedUrl, parseJson, setup, webConfig } from "./install.mjs";

const BASE = { name: "x", d1_databases: [{ binding: "DB", database_id: "tracked" }] };

/** A pretend Cloudflare account. `secrets` maps an existing Worker to its secret names. */
function fake({ options = { yes: true }, files = {}, secrets = {}, database = false, bucket = false, answers = [], accounts = [{ id: "a1", name: "Me" }], fail = () => null } = {}) {
  const calls = [];
  const state = { files: structuredClone(files), configs: {}, uploads: {}, log: [], calls };
  let n = 0;
  const ok = (v) => ({ code: 0, out: typeof v === "string" ? v : JSON.stringify(v) });
  const ctx = {
    options,
    log: (t) => state.log.push(t),
    random: () => `random${++n}`,
    account: (id) => (state.account = id),
    ask: async () => answers.shift() ?? "",
    read: (k) => structuredClone(state.files[k] ?? null),
    write: (k, v) => (state.files[k] = structuredClone(v)),
    readConfig: () => structuredClone(BASE),
    writeConfig: (k, v) => (state.configs[k] = v),
    build: () => calls.push("build"),
    healthy: async () => true,
    deployWorker(which, up) {
      calls.push(`deploy ${which}`);
      const broken = fail(`deploy ${which}`);
      if (broken) throw new Error(broken);
      if (up) state.uploads[which] = up;
      return which === "web" ? "https://nuxpilot-web.me.workers.dev" : undefined;
    },
    wrangler(args) {
      const line = args.join(" ");
      calls.push(line);
      const broken = fail(line);
      if (broken) return { code: 1, out: broken };
      if (line.startsWith("whoami")) return ok({ loggedIn: true, accounts });
      if (line.startsWith("d1 list")) return ok(database ? [{ name: "nuxpilot-db", uuid: "db1" }] : []);
      if (line.startsWith("d1 create")) return ((database = true), ok("created"));
      if (line.startsWith("r2 bucket info")) return bucket ? ok({}) : { code: 1, out: "The specified bucket does not exist. [code: 10006]" };
      if (line.startsWith("secret list")) return secrets[args.at(-1)] ? ok(secrets[args.at(-1)].map((name) => ({ name }))) : { code: 1, out: `Worker "${args.at(-1)}" not found.` };
      return ok("");
    },
  };
  return { ctx, state };
}

const LIVE = { "nuxpilot-engine": ["CREDENTIALS_KEY_V1", "SPIKE_SECRET"], "nuxpilot-web": ["BETTER_AUTH_SECRET", "SETUP_TOKEN"] };

test("a new install makes everything, in order, and says what to do next", async () => {
  const { ctx, state } = fake();
  await setup(ctx);
  assert.deepEqual(state.calls.slice(-4), ["build", "d1 migrations apply nuxpilot-db --remote", "deploy engine", "deploy web"]);
  assert.ok(state.calls.includes("r2 bucket create nuxpilot-files"));
  assert.deepEqual(Object.keys(state.uploads.engine), ["CREDENTIALS_KEY_V1", "SPIKE_SECRET"]);
  assert.deepEqual(Object.keys(state.uploads.web), ["BETTER_AUTH_SECRET", "SETUP_TOKEN"]);
  assert.equal(new Set(Object.values(state.files.secrets)).size, 4);
  assert.equal(state.configs.engine.d1_databases[0].database_id, "db1");
  assert.equal(state.configs.web.d1_databases[0].database_id, "db1");
  assert.match(state.log.join("\n"), new RegExp(`/setup[^]*Setup token: ${state.files.secrets.SETUP_TOKEN}`));
});

test("on an existing install no secret is made, uploaded or replaced", async () => {
  const { ctx, state } = fake({ secrets: LIVE, database: true, bucket: true });
  await setup(ctx);
  assert.deepEqual(state.uploads, {});
  assert.equal(state.files.secrets, undefined);
  assert.ok(!state.calls.some((c) => c.includes("create")));
});

test("when the secrets can't be checked, setup stops instead of replacing them", async () => {
  const { ctx, state } = fake({ fail: (l) => (l.startsWith("secret list") ? "fetch failed" : null) });
  await assert.rejects(setup(ctx), /Couldn't check the secrets/);
  assert.equal(state.files.secrets, undefined);
  assert.ok(!state.calls.includes("deploy engine"));
});

test("a setup that stopped halfway carries on with the same secrets", async () => {
  const first = fake({ fail: (l) => (l === "deploy web" ? "no" : null) });
  await assert.rejects(setup(first.ctx));
  const made = first.state.files.secrets;
  const second = fake({ files: first.state.files, secrets: { "nuxpilot-engine": LIVE["nuxpilot-engine"] }, database: true, bucket: true });
  await setup(second.ctx);
  assert.deepEqual(second.state.files.secrets, made);
  assert.equal(second.state.uploads.engine, undefined);
  assert.equal(second.state.uploads.web.SETUP_TOKEN, made.SETUP_TOKEN);
});

test("with several accounts it asks, or wants --account", async () => {
  const accounts = [{ id: "a1", name: "One" }, { id: "a2", name: "Two" }];
  const asked = fake({ accounts, options: {}, answers: ["2", ""] });
  await setup(asked.ctx);
  assert.equal(asked.state.account, "a2");
  await assert.rejects(setup(fake({ accounts }).ctx), /--account/);
});

test("deploy needs a setup first, and a failed migration deploys nothing", async () => {
  await assert.rejects(deploy(fake().ctx), /nuxpilot setup/);
  const { ctx, state } = fake({ files: { settings: { databaseId: "db1" } }, fail: (l) => (l.includes("migrations") ? "bad" : null) });
  await assert.rejects(deploy(ctx), /Updating the database failed/);
  assert.ok(!state.calls.some((c) => c.startsWith("deploy")));
});

test("a domain sets the route and the sign-in address; without one neither is touched", () => {
  const c = webConfig(BASE, { databaseId: "d", domain: "pilot.example.com" });
  assert.deepEqual(c.routes, [{ pattern: "pilot.example.com", custom_domain: true }]);
  assert.equal(c.vars.BETTER_AUTH_URL, "https://pilot.example.com");
  assert.deepEqual(Object.keys(webConfig(BASE, { databaseId: "d" })), ["name", "d1_databases"]);
  assert.equal(cleanDomain(" https://Pilot.Example.com/ "), "pilot.example.com");
  assert.equal(cleanDomain(""), null);
  for (const bad of ["localhost", "a b.com", "x.com/path", "-a.com"]) assert.throws(() => cleanDomain(bad));
});

test("reads wrangler's output", () => {
  assert.deepEqual(parseJson('[notice] hello\n[\n {"a": 1}\n]\nbye'), [{ a: 1 }]);
  assert.throws(() => parseJson("nothing"), /unexpected answer/);
  const event = (targets) => JSON.stringify({ type: "deploy", targets });
  assert.equal(deployedUrl(`${JSON.stringify({ type: "x" })}\n${event(["https://a.b.workers.dev"])}\n`), "https://a.b.workers.dev");
  assert.equal(deployedUrl(event(["pilot.example.com (custom domain)"])), "https://pilot.example.com");
  assert.equal(deployedUrl(""), undefined);
});
