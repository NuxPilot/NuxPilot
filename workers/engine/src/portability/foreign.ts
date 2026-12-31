import { dropElements } from "../html";
import { pickSkillFiles, skillFolders } from "../skills/learn";

/**
 * Moving from Hermes Agent (Nous Research) or OpenClaw: read the files the owner picked from
 * their old assistant's folder and work out what can come across.
 *
 * Hermes (~/.hermes): memories/USER.md (about the owner) and memories/MEMORY.md (the agent's own
 * notes), entries separated by "§"; SOUL.md (persona); skills/<category>/<name>/SKILL.md;
 * cron/jobs.json (scheduled prompts).
 * OpenClaw (~/.openclaw/workspace): USER.md, MEMORY.md, memory/YYYY-MM-DD.md (daily logs),
 * SOUL.md, IDENTITY.md (name), AGENTS.md, skills/<name>/SKILL.md. Its scheduled jobs live in a
 * SQLite database, so they can't come across from files.
 *
 * Only files on PICK_PATTERNS are ever read; the web page applies the same list before sending,
 * so secrets (.env, auth.json, credentials) never leave the owner's computer.
 */

export type ForeignSource = "hermes" | "openclaw";
export interface ForeignFile {
  path: string;
  text: string;
}

/** Files worth reading, relative to the picked folder (after `workspace/` is taken off). */
export const PICK_PATTERNS: RegExp[] = [
  /^(SOUL|USER|MEMORY|IDENTITY|AGENTS|TOOLS|HEARTBEAT|BOOT)\.md$/,
  /^memories\/(MEMORY|USER)\.md$/,
  /^memory\/[^/]+\.md$/,
  /^cron\/jobs\.json$/,
  /^skills\/(?!\.)(?:[^/]+\/){1,4}[^/]+\.(md|markdown|txt|json|csv|js|mjs|cjs|ts|py|sh|rb|go)$/,
];
export const MAX_FILE_CHARS = 256_000;
export const MAX_FILES = 2000;
export const MAX_TOTAL_CHARS = 8_000_000;

/** A picked path as the import reads it: forward slashes, no leading folder name or `workspace/`. */
export function cleanPath(raw: string): string | null {
  const p = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!p || p.split("/").some((s) => s === ".." || s === "")) return null;
  return p.replace(/^workspace\//, "");
}

export function wanted(path: string): boolean {
  if (/(^|\/)\.(env|git|hub)(\/|$)/.test(path) || /(^|\/)profiles\//.test(path)) return false;
  return PICK_PATTERNS.some((re) => re.test(path));
}

export function detectSource(paths: string[]): ForeignSource | null {
  const has = (re: RegExp) => paths.some((p) => re.test(p));
  if (has(/^memories\/(MEMORY|USER)\.md$/) || has(/^cron\/jobs\.json$/)) return "hermes";
  if (has(/^(IDENTITY|AGENTS|USER|MEMORY)\.md$/) || has(/^memory\/\d{4}-\d{2}-\d{2}/)) return "openclaw";
  if (has(/^SOUL\.md$/) || has(/^skills\//)) return "hermes";
  return null;
}

export const SOURCE_LABEL: Record<ForeignSource, string> = { hermes: "Hermes", openclaw: "OpenClaw" };

/** Hermes memory: entries separated by a line holding only "§". */
export function splitEntries(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/^[ \t]*§[ \t]*$/m)
    .map((e) => e.trim())
    .filter((e) => e.length > 1);
}

/**
 * A Markdown file from a template, as text worth keeping: without HTML comments, the template's
 * "_(fill this in)_" prompts and lines left empty after a label. Empty when nothing real is left.
 */
export function meaningful(text: string): string {
  const lines = dropElements(text.replace(/\r\n/g, "\n"), "")
    .split("\n")
    .filter((l) => !/^\s*[-*]?\s*_\(.*\)_\s*$/.test(l) && !/^\s*[-*]\s*\*{0,2}[^:*]{1,40}\*{0,2}:\s*\*{0,2}\s*$/.test(l));
  const out = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  // Only headings left: nothing was filled in.
  return out.split("\n").every((l) => !l.trim() || /^#+\s/.test(l) || /^---+$/.test(l.trim())) ? "" : out;
}

/** OpenClaw IDENTITY.md: "- Name: Molty" (bold labels allowed). */
export function identityName(text: string): string | null {
  const m = /^\s*[-*]\s*\**\s*name\s*\**\s*:\s*\**\s*([^\n*]+?)\s*\**\s*$/im.exec(text);
  const name = m?.[1]?.trim() ?? "";
  if (!name || /[_()[\]{}]/.test(name) || name.length > 40) return null;
  return name;
}

// ---- Scheduled jobs (Hermes cron/jobs.json) -------------------------------------------------------

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const pad = (n: number) => String(n).padStart(2, "0");

function cronDays(field: string): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range) {
      for (let d = Number(range[1]); d <= Number(range[2]); d++) out.add(d % 7);
    } else if (/^\d$/.test(part)) out.add(Number(part) % 7);
    else {
      const i = DAY_NAMES.findIndex((d) => d.startsWith(part.toLowerCase()) && part.length >= 3);
      if (i < 0) return null;
      out.add(i);
    }
  }
  return [...out].sort();
}

/**
 * A 5-field cron expression as one of NuxPilot's repeats, or null when it has no equal (then the
 * job is listed as not imported, so the owner can set it up again by hand).
 */
export function cronToRepeat(expr: string): string | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return null;
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && hour === "*" && dow === "*") return Number(everyMin[1]) >= 15 ? `every ${Number(everyMin[1])} minutes` : null;
  if (/^\d+$/.test(min) && hour === "*" && dow === "*") return "every 1 hour";
  const everyHour = /^\*\/(\d+)$/.exec(hour);
  if (everyHour && /^\d+$/.test(min) && dow === "*") return `every ${Number(everyHour[1])} hours`;
  if (!/^\d+$/.test(min) || !/^\d+$/.test(hour) || Number(min) > 59 || Number(hour) > 23) return null;
  const at = `${pad(Number(hour))}:${pad(Number(min))}`;
  if (dow === "*") return `every day at ${at}`;
  const days = cronDays(dow);
  if (!days?.length) return null;
  if (days.join(",") === "1,2,3,4,5") return `every weekday at ${at}`;
  if (days.length === 7) return `every day at ${at}`;
  return `every week on ${days.map((d) => DAY_NAMES[d]).join(",")} at ${at}`;
}

/** "every 2h", "every 30m", "2h" style intervals. */
export function intervalToRepeat(text: string): string | null {
  const m = /^(?:every\s+)?(\d+)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase()[0];
  const minutes = unit === "m" ? n : unit === "h" ? n * 60 : n * 1440;
  if (minutes < 15) return null;
  if (minutes % 1440 === 0 && minutes === 1440) return null; // "every day" needs a time: unknown here
  return minutes % 60 === 0 ? `every ${minutes / 60} hours` : `every ${minutes} minutes`;
}

export interface ForeignTask {
  title: string;
  body: string;
  repeat: string | null;
  at: string | null;
  timezone: string | null;
  /** Why it can't come across; then it is only listed. */
  problem: string | null;
  schedule: string;
}

export function parseHermesJobs(text: string, now = Date.now()): ForeignTask[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const root = raw as { jobs?: unknown; timezone?: unknown };
  const jobs = Array.isArray(raw) ? raw : Array.isArray(root?.jobs) ? root.jobs : [];
  const tz = typeof root?.timezone === "string" ? root.timezone : null;
  const out: ForeignTask[] = [];
  for (const j of jobs as Record<string, unknown>[]) {
    if (!j || typeof j !== "object") continue;
    const prompt = typeof j.prompt === "string" ? j.prompt.trim() : "";
    if (!prompt) continue;
    if (j.state === "completed") continue;
    const s = (j.schedule ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const shown = str(s.display) || str(s.expr) || str(s.value) || (typeof j.schedule === "string" ? j.schedule : "") || "unknown";
    const title = (str(j.name) || prompt.split("\n")[0]!).slice(0, 80);
    const skills = Array.isArray(j.skills) ? j.skills.filter((x): x is string => typeof x === "string") : typeof j.skill === "string" ? [j.skill] : [];
    const body = (skills.length ? `${prompt}\n\n(In Hermes this used the skill${skills.length > 1 ? "s" : ""} ${skills.join(", ")}.)` : prompt).slice(0, 4000);
    let repeat: string | null = null;
    let at: string | null = null;
    let problem: string | null = null;
    const kind = str(s.kind);
    const runAt = str(s.run_at) || str(s.at) || str(j.run_at) || (kind === "once" ? str(j.next_run_at) : "");
    if (kind === "cron" || (!kind && /^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(shown))) {
      repeat = cronToRepeat(str(s.expr) || shown);
      if (!repeat) problem = `NuxPilot can't repeat on "${shown}" yet`;
    } else if (kind === "interval" || /^every\s/i.test(shown)) {
      const minutes = typeof s.minutes === "number" ? s.minutes : typeof s.seconds === "number" ? s.seconds / 60 : null;
      repeat = minutes ? intervalToRepeat(`${Math.round(minutes)}m`) : intervalToRepeat(shown);
      if (!repeat) problem = `NuxPilot can't repeat on "${shown}" yet (it needs 15 minutes or more, or a time of day)`;
    } else if (runAt) {
      const t = Date.parse(runAt);
      if (!Number.isFinite(t) || t <= now) problem = "its one-off time has passed";
      else at = new Date(t).toISOString();
    } else problem = `its schedule "${shown}" isn't one NuxPilot understands`;
    out.push({ title, body, repeat, at, timezone: tz, problem, schedule: shown });
  }
  return out.slice(0, 50);
}

// ---- The whole plan --------------------------------------------------------------------------------

export interface ForeignSkill {
  folder: string;
  markdown: string;
  references: { path: string; content: string }[];
  skipped: string[];
}

export interface ForeignPlan {
  source: ForeignSource;
  /** Facts about the owner, for "About you". */
  aboutYou: string[];
  /** The old assistant's own working notes. */
  notes: string[];
  /** Its persona (SOUL.md), for the owner's standing instructions. */
  persona: string | null;
  /** Its name (OpenClaw IDENTITY.md). */
  name: string | null;
  skills: ForeignSkill[];
  tasks: ForeignTask[];
  /** Copied into Files so they can be searched: daily logs, AGENTS.md and the originals. */
  files: { path: string; text: string }[];
  remarks: string[];
}

export function planForeignImport(input: ForeignFile[], now = Date.now()): ForeignPlan | { error: string } {
  const files = new Map<string, string>();
  let total = 0;
  for (const f of input.slice(0, MAX_FILES)) {
    const path = typeof f?.path === "string" ? cleanPath(f.path) : null;
    if (!path || !wanted(path) || typeof f.text !== "string") continue;
    total += f.text.length;
    if (total > MAX_TOTAL_CHARS) return { error: "That folder has too much in it to import at once (over 8 MB of text)." };
    files.set(path, f.text.slice(0, MAX_FILE_CHARS));
  }
  const paths = [...files.keys()];
  const source = detectSource(paths);
  if (!source) {
    return { error: "This doesn't look like a Hermes or OpenClaw folder. Pick ~/.hermes for Hermes, or ~/.openclaw/workspace for OpenClaw." };
  }
  const label = SOURCE_LABEL[source];
  const get = (p: string) => files.get(p) ?? "";
  const plan: ForeignPlan = { source, aboutYou: [], notes: [], persona: null, name: null, skills: [], tasks: [], files: [], remarks: [] };
  const archive = (p: string) => {
    const text = get(p);
    if (text.trim()) plan.files.push({ path: `imported/${source}/${p}`, text });
  };

  if (source === "hermes") {
    plan.aboutYou = splitEntries(get("memories/USER.md"));
    plan.notes = splitEntries(get("memories/MEMORY.md"));
    for (const p of ["memories/USER.md", "memories/MEMORY.md", "SOUL.md"]) archive(p);
    if (files.has("cron/jobs.json")) plan.tasks = parseHermesJobs(get("cron/jobs.json"), now);
  } else {
    const user = meaningful(get("USER.md"));
    const memory = meaningful(get("MEMORY.md"));
    if (user) plan.aboutYou.push(user);
    if (memory) plan.aboutYou.push(memory);
    plan.name = identityName(get("IDENTITY.md"));
    for (const p of paths.filter((p) => /^(USER|MEMORY|IDENTITY|AGENTS|TOOLS|HEARTBEAT|BOOT|SOUL)\.md$/.test(p) || /^memory\//.test(p)).sort()) archive(p);
    const logs = paths.filter((p) => /^memory\//.test(p)).length;
    if (logs) plan.remarks.push(`${logs} daily log${logs === 1 ? "" : "s"} from memory/ go into Files, where the assistant can search them.`);
    plan.remarks.push("OpenClaw keeps scheduled jobs in its database, not in files. List them with `openclaw cron list` and set them up again in Tasks.");
  }
  const soul = meaningful(get("SOUL.md"));
  if (soul) plan.persona = soul;

  // Skills: each folder with a SKILL.md, with its text files as references.
  const skillPaths = paths.filter((p) => p.startsWith("skills/"));
  for (const folder of skillFolders(skillPaths, "skills")) {
    if (folder === "skills") continue;
    // A skill inside another skill's folder belongs to it.
    if (plan.skills.some((s) => folder.startsWith(`${s.folder}/`))) continue;
    const pick = pickSkillFiles(skillPaths, folder);
    plan.skills.push({
      folder,
      markdown: get(`${folder}/SKILL.md`),
      references: pick.references.map((r) => ({ path: r.to, content: get(r.from) })),
      skipped: pick.skipped,
    });
  }
  if (plan.skills.some((s) => s.skipped.length)) plan.remarks.push("Skill scripts aren't copied: NuxPilot's skills run JavaScript it tests first. The instructions and reference files come across.");
  if (source === "hermes" && plan.tasks.length) plan.remarks.push(`Scheduled jobs come across paused, so nothing runs before you look at it in Tasks. Where ${label} delivered them is not copied: they go where your other notices go.`);
  return plan;
}

/** Entries not already in a block (case and spacing ignored), as "- entry" lines. */
export function newEntries(block: string, entries: string[]): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/^[-*]\s*/, "").trim();
  const have = norm(block);
  const out: string[] = [];
  for (const e of entries) {
    const n = norm(e);
    if (!n || have.includes(n) || out.some((o) => norm(o) === n)) continue;
    out.push(e.includes("\n") ? e : `- ${e.replace(/^[-*]\s*/, "")}`);
  }
  return out;
}
