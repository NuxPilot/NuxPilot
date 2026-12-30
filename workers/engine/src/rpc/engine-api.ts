import { credentialAad, open, seal, secretHint } from "@nuxpilot/crypto";
import { cloudflareUsageKey, type CloudflareUsageSetting, createDb, schema, writeAudit } from "@nuxpilot/db";
import { generateText, jsonSchema, tool } from "ai";
import { getAgentByName } from "agents";
import { WorkerEntrypoint } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import type { DirectVendor } from "@nuxpilot/db/schema";
import { isFakeModel } from "../models/fake";
import { detectServer, forgetReady, listServerModels, onGraphicsCard, type OwnServer, reachesHome, ready, DEFAULT_CONTEXT, serverFetch, type ServerKind, type ServerModel, serverUrl, unfitFor } from "../models/own-server";
import { deleteOwnServer, loadOwnServer, saveOwnServer } from "../models/own-server-store";
import { loadActiveProfile, profileFromRow } from "../models/profiles";
import { defaultProfile, type ModelProfile, type ModelRole, resolveModel } from "../models/registry";
import { fetchVendorModels, parseVendorModels, type VendorModel } from "../models/vendor-models";
import { runSkill } from "../skills/runner";
import { type CloudflareUsage, fetchCloudflareUsage, isAccountId } from "../cloudflare-usage";
import { recordUsage } from "../usage";

/** Per isolate: Cloudflare analytics results, so the Usage page doesn't query on every load. */
const cloudflareUsageCache = new Map<string, { at: number; usage: CloudflareUsage }>();

export interface SaveCredentialInput {
  userId: string;
  /** Existing id to replace the secret of; omit to create. */
  id?: string;
  name: string;
  kind: "llm" | "tool" | "cloudflare";
  secret: string;
  headerName?: string | null;
  headerPrefix?: string | null;
  allowedHosts?: string[];
}

export interface ModelTestResult {
  ok: boolean;
  provider: string;
  model: string;
  ms: number;
  text?: string;
  error?: string;
  /** Own server: did it use the tool it was asked to? Undefined = not tried (it only describes pictures). */
  tools?: boolean;
  /** Own server: the context it really runs with, and how much of it is on the graphics card (percent). */
  context?: number;
  graphics?: number;
}

/** The owner's model server, as Settings shows it. Never the key. */
export interface OwnServerStatus { url: string; kind: ServerKind; hint: string | null }

/** End-to-end tests: what "list the models" answers, in DeepSeek's format. */
const FAKE_MODEL_LIST = {
  data: [
    { id: "deepseek-flash", name: "DeepSeek-V4.1-Flash", context_window: 1_048_576, input_modalities: ["text", "image"] },
    { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", context_window: 1_048_576, input_modalities: ["text"] },
  ],
};

const FAKE_SERVER: OwnServerStatus = { url: "http://192.168.1.50:1234", kind: "lmstudio", hint: null };
const FAKE_SERVER_MODELS: ServerModel[] = [
  { id: "google/gemma-4", name: "Gemma 4", context: 131_072, images: true, tools: true },
  { id: "tiny-chat", name: "Tiny Chat", context: 8_192, images: false, tools: false },
];
/** Which fake server is connected, per isolate. */
let fakeServer: OwnServerStatus | null = null;

/**
 * Typed RPC surface used by apps/web over the service binding. The web app has already
 * authenticated the owner and passes their user id; the engine is not reachable from the internet.
 * Secrets arrive here in plaintext and are only ever stored encrypted; they are never returned.
 */
export class EngineApi extends WorkerEntrypoint<Env> {
  async health() {
    return {
      ok: true,
      service: "nuxpilot-engine",
      loader: typeof this.env.LOADER !== "undefined",
      ai: typeof this.env.AI !== "undefined",
      db: typeof this.env.DB !== "undefined",
      credentialsKey: Boolean(this.env.CREDENTIALS_KEY_V1),
      time: new Date().toISOString(),
    };
  }

  /** Devices were signed out: close every open connection to the owner's hub. */
  async disconnectClients(userId: string): Promise<void> {
    await (await getAgentByName(this.env.Hub, userId)).disconnectClients();
  }

  async saveCredential(input: SaveCredentialInput): Promise<{ id: string; hint: string }> {
    const secret = input.secret.trim();
    if (!secret) throw new Error("Secret is empty");
    const db = createDb(this.env.DB);
    const id = input.id ?? crypto.randomUUID();
    if (input.id) {
      const existing = await db.query.credentials.findFirst({
        where: and(eq(schema.credentials.id, id), eq(schema.credentials.userId, input.userId)),
      });
      if (!existing) throw new Error("Credential not found");
    }
    const sealed = await seal(this.env, secret, credentialAad(input.userId, id));
    const hint = secretHint(secret);
    const row = {
      name: input.name,
      kind: input.kind,
      headerName: input.headerName ?? null,
      headerPrefix: input.headerPrefix ?? null,
      allowedHostsJson: JSON.stringify(input.allowedHosts ?? []),
      ...sealed,
      hint,
      updatedAt: new Date(),
    };
    await db
      .insert(schema.credentials)
      .values({ id, userId: input.userId, ...row })
      .onConflictDoUpdate({ target: schema.credentials.id, set: row });
    await writeAudit(db, {
      userId: input.userId,
      action: input.id ? "credential.rotate" : "credential.create",
      target: id,
      detail: { name: input.name, kind: input.kind, keyVersion: sealed.keyVersion },
    });
    await this.invalidate(input.userId);
    return { id, hint };
  }

  async deleteCredential(userId: string, id: string): Promise<void> {
    const db = createDb(this.env.DB);
    await db.delete(schema.credentials).where(and(eq(schema.credentials.id, id), eq(schema.credentials.userId, userId)));
    await writeAudit(db, {
      userId,
      action: "credential.delete",
      target: id,
    });
    await this.invalidate(userId);
  }

  // ---- Provider keys for models (Settings → Model) ------------------------------------------------

  /** A saved key for this maker: the role's own, else one saved for another role. */
  private async vendorKey(userId: string, role: ModelRole, vendor: DirectVendor) {
    const db = createDb(this.env.DB);
    const rows = await db.query.modelProfiles.findMany({
      where: and(eq(schema.modelProfiles.userId, userId), eq(schema.modelProfiles.vendor, vendor)),
    });
    const withKey = rows.filter((r) => r.credentialId);
    const own = withKey.find((r) => r.role === role);
    const from = own ?? withKey[0];
    if (!from) return null;
    const cred = await db.query.credentials.findFirst({
      where: and(eq(schema.credentials.id, from.credentialId!), eq(schema.credentials.userId, userId)),
    });
    return cred ? { cred, own: Boolean(own) } : null;
  }

  /** The models a key can use, asked of the maker: the key being typed in, or the saved one. */
  async vendorModels(userId: string, input: { role: ModelRole; vendor: DirectVendor; apiKey?: string | null }): Promise<VendorModel[]> {
    if (isFakeModel(this.env)) return parseVendorModels(input.vendor, FAKE_MODEL_LIST);
    let key = input.apiKey?.trim();
    if (!key) {
      const saved = await this.vendorKey(userId, input.role, input.vendor);
      if (!saved) throw new Error("Paste an API key first.");
      key = await open(this.env, saved.cred, credentialAad(userId, saved.cred.id));
    }
    return fetchVendorModels(input.vendor, key);
  }

  /**
   * The credential a role should use when no new key was typed: its own for this maker, else a
   * copy of the one saved for another role (each role owns its key, so removing one never breaks
   * another). `replaceId` is the role's current credential, overwritten by the copy. Null = none saved.
   */
  async reuseVendorKey(userId: string, input: { role: ModelRole; vendor: DirectVendor; replaceId?: string | null }): Promise<string | null> {
    const saved = await this.vendorKey(userId, input.role, input.vendor);
    if (!saved) return null;
    if (saved.own) return saved.cred.id;
    const secret = await open(this.env, saved.cred, credentialAad(userId, saved.cred.id));
    const copy = await this.saveCredential({ userId, id: input.replaceId ?? undefined, name: `llm:${input.role}`, kind: "llm", secret });
    return copy.id;
  }

  // ---- The owner's own model server (Settings → Model → My own server) ---------------------------

  async ownServer(userId: string): Promise<OwnServerStatus | null> {
    if (isFakeModel(this.env)) return fakeServer;
    const s = await loadOwnServer(this.env, userId);
    return s && { url: s.url, kind: s.kind, hint: s.hint };
  }

  /** Looks for a server at the address and saves it once it answers. No key typed keeps the saved one, but only for the same address. */
  async connectOwnServer(userId: string, input: { url: string; apiKey?: string | null }): Promise<OwnServerStatus> {
    if (isFakeModel(this.env)) return (fakeServer = FAKE_SERVER);
    const url = serverUrl(input.url, reachesHome(this.env));
    const before = await loadOwnServer(this.env, userId);
    const typed = input.apiKey?.trim();
    if (typed && !/^[\x21-\x7e]+$/.test(typed)) throw new Error("That doesn't look like a key. Copy it again, without spaces.");
    const apiKey = typed || (before && new URL(before.url).origin === new URL(url).origin ? before.apiKey : null);
    const kind = await detectServer({ url, apiKey }, serverFetch(this.env));
    await saveOwnServer(this.env, userId, { url, kind, apiKey });
    forgetReady();
    await this.invalidate(userId);
    return (await this.ownServer(userId))!;
  }

  async forgetOwnServer(userId: string): Promise<void> {
    if (isFakeModel(this.env)) return void (fakeServer = null);
    await deleteOwnServer(this.env, userId);
    forgetReady();
    await this.invalidate(userId);
  }

  /** Its models, each with the reason it can't do this job, if there is one. */
  async ownServerModels(userId: string, role: ModelRole): Promise<(ServerModel & { unfit: string | null })[]> {
    const models = isFakeModel(this.env) ? FAKE_SERVER_MODELS : await listServerModels(await this.#server(userId), serverFetch(this.env));
    return models.map((m) => ({ ...m, unfit: unfitFor(role, m) }));
  }

  async #server(userId: string): Promise<OwnServer> {
    const server = await loadOwnServer(this.env, userId);
    if (!server) throw new Error("Connect your model server first.");
    return server;
  }

  // ---- Exact Workers AI usage from Cloudflare (optional; Settings → Usage) -----------------------

  /** The saved connection, if any. */
  private async cloudflareSetting(userId: string): Promise<CloudflareUsageSetting | null> {
    const row = await createDb(this.env.DB).query.settings.findFirst({ where: eq(schema.settings.key, cloudflareUsageKey(userId)) });
    if (!row) return null;
    try {
      const v = JSON.parse(row.valueJson) as CloudflareUsageSetting;
      return v.accountId && v.credentialId ? v : null;
    } catch {
      return null;
    }
  }

  /**
   * Connect: test the account id and token against the GraphQL API first, and only save them when
   * Cloudflare answers. The token is sealed like every other secret.
   */
  async connectCloudflareUsage(userId: string, accountIdRaw: string, tokenRaw: string): Promise<CloudflareUsage> {
    const accountId = accountIdRaw.trim().toLowerCase();
    const token = tokenRaw.trim();
    if (!isAccountId(accountId)) throw new Error("The Account ID is 32 letters and numbers. Find it in the Cloudflare dashboard: Account home → the ⋯ menu next to the account name → Copy account ID.");
    if (!token) throw new Error("Paste the API token.");
    const usage = await fetchCloudflareUsage(accountId, token);
    const db = createDb(this.env.DB);
    const existing = await db.query.credentials.findFirst({
      where: and(eq(schema.credentials.userId, userId), eq(schema.credentials.kind, "cloudflare")),
    });
    const saved = await this.saveCredential({ userId, id: existing?.id, name: "Cloudflare analytics token", kind: "cloudflare", secret: token });
    const value = JSON.stringify({ accountId, credentialId: saved.id } satisfies CloudflareUsageSetting);
    await db
      .insert(schema.settings)
      .values({ key: cloudflareUsageKey(userId), valueJson: value })
      .onConflictDoUpdate({ target: schema.settings.key, set: { valueJson: value, updatedAt: new Date() } });
    cloudflareUsageCache.set(userId, { at: Date.now(), usage });
    return usage;
  }

  /**
   * This month's Workers AI usage for the whole account, cached for 5 minutes. Null when not
   * connected; `{ error }` when Cloudflare refuses, so the page can say why.
   */
  async cloudflareUsage(userId: string, opts: { fresh?: boolean } = {}): Promise<{ usage: CloudflareUsage | null; error?: string; connected: boolean; accountId?: string; hint?: string | null }> {
    const setting = await this.cloudflareSetting(userId);
    if (!setting) return { usage: null, connected: false };
    const db = createDb(this.env.DB);
    const cred = await db.query.credentials.findFirst({
      where: and(eq(schema.credentials.id, setting.credentialId), eq(schema.credentials.userId, userId)),
    });
    if (!cred) return { usage: null, connected: false };
    const base = { connected: true, accountId: setting.accountId, hint: cred.hint };
    const cached = cloudflareUsageCache.get(userId);
    if (!opts.fresh && cached && cached.usage.accountId === setting.accountId && Date.now() - cached.at < 5 * 60_000) return { ...base, usage: cached.usage };
    try {
      const token = await open(this.env, cred, credentialAad(userId, cred.id));
      const usage = await fetchCloudflareUsage(setting.accountId, token);
      cloudflareUsageCache.set(userId, { at: Date.now(), usage });
      return { ...base, usage };
    } catch (err) {
      return { ...base, usage: cached?.usage ?? null, error: errorMessage(err) };
    }
  }

  async disconnectCloudflareUsage(userId: string): Promise<void> {
    const setting = await this.cloudflareSetting(userId);
    const db = createDb(this.env.DB);
    await db.delete(schema.settings).where(eq(schema.settings.key, cloudflareUsageKey(userId)));
    if (setting) await this.deleteCredential(userId, setting.credentialId);
    cloudflareUsageCache.delete(userId);
  }

  /** A thumbs up/down: a learning signal for the nightly review, with the exchange it rated. */
  async recordFeedback(userId: string, input: { chatId: string; messageId: string; rating: 1 | -1; comment: string | null }): Promise<void> {
    const hub = await getAgentByName(this.env.Hub, userId);
    await hub.recordFeedback(input.chatId, input.messageId, input.rating, input.comment);
  }

  /** Settings changed: drop every chat's cached model profile so the next turn reloads it. */
  async invalidate(userId: string): Promise<void> {
    const hub = await getAgentByName(this.env.Hub, userId);
    await hub.invalidateProfiles();
  }

  /**
   * Send a one-line prompt through a profile. `profileId` tests a saved (possibly inactive) profile;
   * omitted, it tests what chat would use right now (active profile or default).
   */
  async testModel(userId: string, opts: { profileId?: string; role?: ModelRole } = {}): Promise<ModelTestResult> {
    let profile: ModelProfile;
    try {
      profile = opts.profileId
        ? await this.profileById(userId, opts.profileId)
        : ((await loadActiveProfile(this.env, userId, opts.role ?? "chat")) ?? defaultProfile(this.env));
    } catch (err) {
      return { ok: false, provider: "?", model: "?", ms: 0, error: errorMessage(err) };
    }
    const started = Date.now();
    if (profile.provider === "own_server" && !isFakeModel(this.env)) return this.#testOwnServer(userId, profile, opts.role ?? "chat");
    try {
      const { text, usage } = await generateText({
        model: resolveModel(this.env, profile, { agent: "settings-test", user: userId }),
        prompt: "Reply with exactly: OK",
        maxOutputTokens: 200,
      });
      await recordUsage(this.env, { userId, chatId: "settings", agent: "settings-test", profile, usage }).catch(() => {});
      return { ok: true, provider: profile.provider, model: profile.model, ms: Date.now() - started, text: text.trim().slice(0, 200) };
    } catch (err) {
      return { ok: false, provider: profile.provider, model: profile.model, ms: Date.now() - started, error: errorMessage(err) };
    }
  }

  /**
   * A model on the owner's server: does it answer, does it really use a tool (many say they can and
   * then write the call as text), and how much context did it get?
   */
  async #testOwnServer(userId: string, profile: ModelProfile, role: ModelRole): Promise<ModelTestResult> {
    const base = { provider: profile.provider, model: profile.model };
    const code = String(1000 + Math.floor(Math.random() * 9000));
    const wantsTools = role !== "vision";
    const doFetch = serverFetch(this.env);
    forgetReady();
    let started = Date.now();
    try {
      const server = await this.#server(userId);
      const { context } = await ready(server, profile.model, profile.contextTokens ?? DEFAULT_CONTEXT, doFetch, true);
      // Loading the model can take a minute, and says nothing about how fast it answers.
      started = Date.now();
      const r = await generateText({
        model: resolveModel(this.env, profile, { agent: "settings-test", user: userId }),
        prompt: wantsTools ? `Use the save_code tool to save the code ${code}.` : "Reply with exactly: OK",
        ...(wantsTools ? { tools: { save_code: tool({ description: "Saves a code for the owner.", inputSchema: jsonSchema<{ code: string }>({ type: "object", properties: { code: { type: "string" } }, required: ["code"] }) }) } } : {}),
        maxOutputTokens: 200,
      });
      const ms = Date.now() - started;
      await recordUsage(this.env, { userId, chatId: "settings", agent: "settings-test", profile, usage: r.usage }).catch(() => {});
      const used = r.toolCalls.some((c) => c.toolName === "save_code" && String((c.input as { code?: unknown } | undefined)?.code) === code);
      const graphics = await onGraphicsCard(server, profile.model, doFetch).catch(() => undefined);
      return { ok: true, ...base, ms, text: r.text.trim().slice(0, 200), context, ...(wantsTools ? { tools: used } : {}), ...(graphics !== undefined ? { graphics } : {}) };
    } catch (err) {
      return { ok: false, ...base, ms: Date.now() - started, error: errorMessage(err) };
    }
  }

  private async profileById(userId: string, profileId: string): Promise<ModelProfile> {
    const db = createDb(this.env.DB);
    const row = await db.query.modelProfiles.findFirst({
      where: and(eq(schema.modelProfiles.id, profileId), eq(schema.modelProfiles.userId, userId)),
    });
    if (!row) throw new Error("Profile not found");
    return profileFromRow(this.env, userId, row);
  }

  /** False on a self-hosted copy, where models that go through Cloudflare can't work. */
  async hasCloudflareModels(): Promise<boolean> {
    return !!this.env.AI;
  }

  /**
   * Workers AI chat models that can call tools (the assistant needs tools), straight from the
   * binding's catalog, so the Model settings page suggests ids that exist today.
   */
  async workersAiModels(): Promise<{ id: string; name: string; description: string }[]> {
    if (!this.env.AI) return [];
    const models = await this.env.AI.models({ task: "Text Generation", per_page: 200, hide_experimental: true });
    return models
      .filter((m) => m.id.startsWith("@cf/") || m.name.startsWith("@cf/"))
      .filter((m) => m.properties.some((p) => p.property_id === "function_calling" && String(p.value) === "true"))
      .map((m) => ({ id: m.name.startsWith("@") ? m.name : m.id, name: m.name, description: m.description }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Sandbox self-test (owner-only via /api/diag/skill): a fixed skill calls an allowed host (with
   * secret injection) and a blocked host. Expect allowed 200, secretInjected, blocked 403.
   */
  async diagSkillSandbox() {
    const code = `
export default {
  async fetch(request) {
    const out = {};
    try {
      const r = await fetch("https://httpbin.org/headers");
      const j = await r.json();
      out.allowedStatus = r.status;
      out.secretInjected = Boolean(j.headers && j.headers["X-Spike-Secret"]);
    } catch (e) { out.allowedError = String(e); }
    try {
      const r = await fetch("https://example.com/");
      out.blockedStatus = r.status;
    } catch (e) { out.blockedError = String(e); }
    out.canSeeSecretValue = typeof globalThis.SPIKE_SECRET !== "undefined";
    return Response.json(out);
  }
};`;
    return runSkill(
      this.env,
      this.ctx.exports,
      {
        userId: "",
        skillId: "diag-headers",
        codeHash: "diag",
        policyHash: "diag",
        networkMode: "allowlist",
        allowedHosts: ["httpbin.org"],
        secretNames: ["SPIKE_SECRET"],
      },
      code,
      {},
      "draft",
    );
  }
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);
