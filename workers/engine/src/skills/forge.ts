import { parseSkill } from "agents/skills";

/**
 * Skill Forge: skills Pilot writes (or the owner imports) as Agent Skills (`SKILL.md`, scripts,
 * references), each version tested against fixtures and approved by the owner before chats can
 * use it. This module holds the pure parts: checking a draft, rendering `SKILL.md`, matching
 * fixture results and diffing versions.
 */

export interface SkillFile {
  path: string;
  content: string;
}

export interface Fixture {
  name: string;
  /** Script path, e.g. "scripts/convert.js". */
  script: string;
  input: unknown;
  /** The output must contain this (objects: these keys, recursively; arrays and scalars: equal). */
  expect?: unknown;
  /** The script must throw. */
  expectError?: boolean;
}

export interface SkillDraft {
  name: string;
  description: string;
  /** Markdown instructions: when and how to use the skill and its scripts. */
  instructions: string;
  scripts: SkillFile[];
  references: SkillFile[];
  /** Exact HTTPS hostnames scripts may call. Empty: no network. */
  allowedHosts: string[];
  /** Names of the owner's tool secrets the gateway may inject. */
  secrets: string[];
  fixtures: Fixture[];
}

export interface FixtureResult {
  name: string;
  script: string;
  pass: boolean;
  ms: number;
  output?: unknown;
  error?: string;
  /** Why it failed, when the script ran but the result was wrong. */
  reason?: string;
}

export interface TestReport {
  passed: number;
  failed: number;
  results: FixtureResult[];
  ranAt: number;
  /** The skill names secrets, and these tests ran without them (nobody had read the code yet). */
  withoutSecrets?: boolean;
}

const NAME = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,62}[a-z0-9]$|^[a-z0-9]$/;
const SCRIPT_PATH = /^scripts\/[a-z0-9][a-z0-9._-]{0,60}\.(?:js|mjs)$/;
const REFERENCE_PATH = /^references\/[a-z0-9][a-z0-9._-]{0,60}\.(?:md|txt|json|csv)$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SECRET = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_SCRIPT_BYTES = 100_000;
const MAX_REFERENCE_BYTES = 200_000;

/** Throws a message the model or owner can act on. Returns the draft cleaned up. */
export function checkDraft(input: SkillDraft): SkillDraft {
  const name = input.name?.trim() ?? "";
  if (!NAME.test(name)) throw new Error("name: 1-64 lowercase letters, digits and single hyphens, e.g. currency-convert.");
  const description = input.description?.replace(/\s+/g, " ").trim() ?? "";
  if (description.length < 20) throw new Error("description: say what the skill does and when to use it (20+ characters).");
  if (description.length > 1024) throw new Error("description: at most 1024 characters.");
  const instructions = input.instructions?.trim() ?? "";
  if (!instructions) throw new Error("instructions: explain how to use the skill.");

  const scripts = (input.scripts ?? []).map((f) => ({ path: f.path.trim(), content: f.content }));
  if (scripts.length > 10) throw new Error("At most 10 scripts.");
  for (const s of scripts) {
    if (!SCRIPT_PATH.test(s.path)) throw new Error(`Script path "${s.path}": use scripts/<name>.js.`);
    if (new TextEncoder().encode(s.content).byteLength > MAX_SCRIPT_BYTES) throw new Error(`${s.path} is over 100 KB.`);
    if (!/export\s+default\s+(async\s+)?function|export\s+default\s+async\s*\(|export\s+default\s+\(?\s*async/.test(s.content)) {
      throw new Error(`${s.path} must export a default function: export default async function run(input, ctx) { … }`);
    }
  }
  const references = (input.references ?? []).map((f) => ({ path: f.path.trim(), content: f.content }));
  let refBytes = 0;
  for (const r of references) {
    if (!REFERENCE_PATH.test(r.path)) throw new Error(`Reference path "${r.path}": use references/<name>.md (or .txt, .json, .csv).`);
    refBytes += new TextEncoder().encode(r.content).byteLength;
  }
  if (refBytes > MAX_REFERENCE_BYTES) throw new Error("References add up to over 200 KB.");
  const paths = [...scripts, ...references].map((f) => f.path);
  if (new Set(paths).size !== paths.length) throw new Error("Two files have the same path.");

  const allowedHosts = [...new Set((input.allowedHosts ?? []).map((h) => h.trim().toLowerCase()))];
  if (allowedHosts.length > 10) throw new Error("At most 10 allowed hosts.");
  for (const h of allowedHosts) {
    if (!HOST.test(h) || h.endsWith(".internal") || h.endsWith(".local") || h === "localhost") {
      throw new Error(`Allowed host "${h}": give an exact public hostname like api.example.com (no scheme, path or IP).`);
    }
  }
  if (allowedHosts.length && !scripts.length) throw new Error("Allowed hosts only matter for scripts; this skill has none.");
  const secrets = [...new Set((input.secrets ?? []).map((s) => s.trim()))];
  if (secrets.length > 5) throw new Error("At most 5 secrets.");
  for (const s of secrets) if (!SECRET.test(s)) throw new Error(`Secret "${s}": use an UPPER_SNAKE_CASE name.`);
  if (secrets.length && !allowedHosts.length) throw new Error("Secrets are only sent to allowed hosts; add the host that needs it.");

  const fixtures = (input.fixtures ?? []).map((f, i) => ({ ...f, name: f.name?.trim() || `case ${i + 1}`, script: f.script?.trim() }));
  if (fixtures.length > 20) throw new Error("At most 20 fixtures.");
  for (const f of fixtures) {
    if (!scripts.some((s) => s.path === f.script)) throw new Error(`Fixture "${f.name}" names ${f.script}, which is not one of the scripts.`);
    if (f.expect === undefined && !f.expectError) throw new Error(`Fixture "${f.name}" needs expect (or expectError: true).`);
  }
  for (const s of scripts) {
    if (!fixtures.some((f) => f.script === s.path)) throw new Error(`Add at least one fixture for ${s.path}.`);
  }

  const draft = { name, description, instructions, scripts, references, allowedHosts, secrets, fixtures };
  const parsed = parseSkill(renderSkillMd(draft), { directory: name });
  if (!parsed.ok) throw new Error(`SKILL.md: ${parsed.error.message}`);
  if (parsed.warnings.length) throw new Error(`SKILL.md: ${parsed.warnings.map((w) => w.message).join("; ")}`);
  return draft;
}

/** The `SKILL.md` text for a draft. Permissions travel as metadata so the file is self-describing. */
export function renderSkillMd(d: Pick<SkillDraft, "name" | "description" | "instructions" | "allowedHosts" | "secrets">): string {
  const meta = [
    ...(d.allowedHosts.length ? [`  allowed-hosts: ${JSON.stringify(d.allowedHosts.join(" "))}`] : []),
    ...(d.secrets.length ? [`  secrets: ${JSON.stringify(d.secrets.join(" "))}`] : []),
  ];
  return [
    "---",
    `name: ${d.name}`,
    `description: ${JSON.stringify(d.description)}`,
    ...(meta.length ? ["metadata:", ...meta] : []),
    "---",
    "",
    d.instructions.trim(),
    "",
  ].join("\n");
}

/** Whether `actual` contains `expected`: object keys recursively, everything else equal. */
export function matches(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected);
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matches(actual[i], e));
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  return Object.entries(expected).every(([k, v]) => matches((actual as Record<string, unknown>)[k], v));
}

/** Judge one fixture from what the script returned or threw. */
export function judge(f: Fixture, run: { ok: true; output: unknown } | { ok: false; error: string }, ms: number): FixtureResult {
  const base = { name: f.name, script: f.script, ms };
  if (!run.ok) {
    return f.expectError ? { ...base, pass: true, error: run.error } : { ...base, pass: false, error: run.error, reason: "The script threw." };
  }
  if (f.expectError) return { ...base, pass: false, output: run.output, reason: "Expected an error, but it returned." };
  return matches(run.output, f.expect)
    ? { ...base, pass: true, output: run.output }
    : { ...base, pass: false, output: run.output, reason: `Expected output containing ${JSON.stringify(f.expect).slice(0, 300)}.` };
}

export interface DiffLine {
  op: " " | "+" | "-";
  text: string;
}

/** A line diff (LCS). Fine for files of a few thousand lines. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  if (a.length * b.length > 4_000_000) return [...a.map((text) => ({ op: "-" as const, text })), ...b.map((text) => ({ op: "+" as const, text }))];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: " ", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: "-", text: a[i++]! });
    else out.push({ op: "+", text: b[j++]! });
  }
  while (i < a.length) out.push({ op: "-", text: a[i++]! });
  while (j < b.length) out.push({ op: "+", text: b[j++]! });
  return out;
}

export interface PermissionChange {
  addedHosts: string[];
  removedHosts: string[];
  addedSecrets: string[];
  removedSecrets: string[];
}

/** What a new version may do that the current one may not (and the reverse). */
export function permissionChange(
  current: Pick<SkillDraft, "allowedHosts" | "secrets"> | null,
  next: Pick<SkillDraft, "allowedHosts" | "secrets">,
): PermissionChange {
  const was = current ?? { allowedHosts: [], secrets: [] };
  const minus = (x: string[], y: string[]) => x.filter((v) => !y.includes(v));
  return {
    addedHosts: minus(next.allowedHosts, was.allowedHosts),
    removedHosts: minus(was.allowedHosts, next.allowedHosts),
    addedSecrets: minus(next.secrets, was.secrets),
    removedSecrets: minus(was.secrets, next.secrets),
  };
}

/**
 * Read an external `SKILL.md` (Agent Skills from elsewhere) as an instructions-only draft.
 * Scripts and permissions are not imported: Pilot can add and test them as a new version.
 */
export function draftFromSkillMd(markdown: string, fallbackName?: string): SkillDraft {
  const parsed = parseSkill(markdown, fallbackName ? { directory: fallbackName } : undefined);
  if (!parsed.ok) throw new Error(`Not a valid SKILL.md: ${parsed.error.message}`);
  const s = parsed.value;
  return checkDraft({
    name: String(s.name),
    description: s.description,
    instructions: s.body,
    scripts: [],
    references: [],
    allowedHosts: [],
    secrets: [],
    fixtures: [],
  });
}
