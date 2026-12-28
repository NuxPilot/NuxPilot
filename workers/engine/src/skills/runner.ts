import type { GatewayProps } from "./gateway";

export interface SkillPolicy {
  /** The owner whose secrets the gateway may inject. */
  userId: string;
  skillId: string;
  codeHash: string;
  policyHash: string;
  networkMode: "none" | "allowlist";
  allowedHosts: string[];
  secretNames: string[];
}

export const SCRIPT_TIMEOUT_MS = 30_000;

/**
 * Run a skill module inside a Dynamic Worker (the Phase 0 spike shape: the module's own
 * `fetch` handler takes the input). Kept for the diagnostics endpoint.
 * - active skills: LOADER.get(cacheKey) keeps a warm isolate
 * - drafts/tests: LOADER.load() (every call is a new isolate)
 */
export async function runSkill(
  env: Env,
  exports: Cloudflare.Exports,
  policy: SkillPolicy,
  code: string,
  input: unknown,
  mode: "active" | "draft",
): Promise<unknown> {
  const worker = load(env, exports, policy, { "skill.js": code }, "skill.js", mode);
  const res = await worker.getEntrypoint().fetch("https://skill.internal/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Skill failed (${res.status}): ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * The harness around a function-style script (`export default async function run(input, ctx)`,
 * the Agent Skills shape Think uses). `ctx` has the skill's metadata and its text files; the
 * script's `fetch` goes through the Skill gateway (or nowhere). Errors come back as data.
 */
const HARNESS = `import run from "./script.js";
export default {
  async fetch(request) {
    const { input, skill, files } = await request.json();
    const logs = [];
    const log = (...a) => { if (logs.length < 50) logs.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ").slice(0, 500)); };
    try {
      const output = await run(input, { skill, files, log });
      return Response.json({ ok: true, output: output === undefined ? null : output, logs });
    } catch (e) {
      return Response.json({ ok: false, error: String((e && e.message) || e).slice(0, 2000), logs });
    }
  },
};`;

export interface ScriptRun {
  ok: boolean;
  output?: unknown;
  error?: string;
  logs: string[];
  ms: number;
}

/** Run one script of a skill. Never throws for script errors; they come back in the result. */
export async function runScript(
  env: Env,
  exports: Cloudflare.Exports,
  policy: SkillPolicy,
  script: string,
  input: unknown,
  context: { skill: { name: string; description: string }; files: Record<string, string> },
  mode: "active" | "draft",
): Promise<ScriptRun> {
  const started = Date.now();
  const worker = load(env, exports, policy, { "harness.js": HARNESS, "script.js": script }, "harness.js", mode);
  try {
    const res = await Promise.race([
      worker.getEntrypoint().fetch("https://skill.internal/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input, ...context }),
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Timed out after ${SCRIPT_TIMEOUT_MS / 1000}s`)), SCRIPT_TIMEOUT_MS)),
    ]);
    const body = (await res.json()) as { ok: boolean; output?: unknown; error?: string; logs?: string[] };
    return { ok: body.ok, output: body.output, error: body.error, logs: body.logs ?? [], ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), logs: [], ms: Date.now() - started };
  }
}

function load(
  env: Env,
  exports: Cloudflare.Exports,
  policy: SkillPolicy,
  modules: Record<string, string>,
  mainModule: string,
  mode: "active" | "draft",
) {
  const globalOutbound =
    policy.networkMode === "allowlist"
      ? exports.SkillHttpGateway({
          props: {
            userId: policy.userId,
            skillId: policy.skillId,
            allowedHosts: policy.allowedHosts,
            secretNames: policy.secretNames,
          } satisfies GatewayProps,
        })
      : null;

  const build = () => ({
    compatibilityDate: "2026-12-01",
    mainModule,
    modules,
    globalOutbound,
    env: {},
  });

  return mode === "active"
    ? env.LOADER.get(`skill:${policy.skillId}:${policy.codeHash}:${policy.policyHash}`, async () => build())
    : env.LOADER.load(build());
}

/** SHA-256 hex, for cache keys. */
export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
