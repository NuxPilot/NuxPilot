import {
  type DiffLine,
  diffLines,
  type PermissionChange,
  permissionChange,
  renderSkillMd,
  type SkillDraft,
  type TestReport,
} from "./forge";

/**
 * Skill Forge storage, in the hub's SQLite. A skill points at its current (approved) version;
 * versions are immutable once written, so rolling back is moving the pointer.
 */

export type VersionStatus = "proposed" | "approved" | "rejected" | "superseded";
/** "learned": made by learn_skill from a page, PDF or repository the owner pointed to. */
export type CreatedBy = "agent" | "import" | "owner" | "reflection" | "learned";

export interface SkillRow {
  name: string;
  status: "active" | "disabled";
  current_version: number | null;
  created_at: number;
  updated_at: number;
}

export interface VersionRow {
  id: string;
  name: string;
  version: number;
  draft_json: string;
  report_json: string | null;
  status: VersionStatus;
  created_by: CreatedBy;
  note: string | null;
  created_at: number;
  decided_at: number | null;
}

export interface SkillSummary {
  name: string;
  description: string;
  /** "pending": never approved yet, only proposals. */
  status: "active" | "disabled" | "pending";
  currentVersion: number | null;
  allowedHosts: string[];
  secrets: string[];
  scripts: string[];
  versions: { version: number; status: VersionStatus; createdBy: CreatedBy; createdAt: number; passed: number; failed: number }[];
  pending: { version: number; passed: number; failed: number; createdAt: number } | null;
  updatedAt: number;
}

export interface VersionDetail {
  name: string;
  version: number;
  status: VersionStatus;
  createdBy: CreatedBy;
  note: string | null;
  createdAt: number;
  decidedAt: number | null;
  isCurrent: boolean;
  draft: SkillDraft;
  skillMd: string;
  report: TestReport | null;
  /** Against the current approved version (or empty, for a first version). */
  comparedTo: number | null;
  diff: { path: string; lines: DiffLine[]; changed: boolean }[];
  permissions: PermissionChange;
}

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: (string | number | boolean | null)[]) => T[];

export class SkillStore {
  #ready = false;
  constructor(private readonly sql: Sql) {}

  #init() {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS forge_skills (
      name TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'active',
      current_version INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS forge_versions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      draft_json TEXT NOT NULL,
      report_json TEXT,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      note TEXT,
      created_at INTEGER NOT NULL,
      decided_at INTEGER,
      UNIQUE (name, version)
    )`;
    this.#ready = true;
  }

  skill(name: string): SkillRow | null {
    this.#init();
    return this.sql<SkillRow>`SELECT * FROM forge_skills WHERE name = ${name}`[0] ?? null;
  }

  version(name: string, version: number): VersionRow | null {
    this.#init();
    return this.sql<VersionRow>`SELECT * FROM forge_versions WHERE name = ${name} AND version = ${version}`[0] ?? null;
  }

  versions(name: string): VersionRow[] {
    this.#init();
    return this.sql<VersionRow>`SELECT * FROM forge_versions WHERE name = ${name} ORDER BY version DESC`;
  }

  /** The approved version chats use, for active skills only. */
  current(name: string): { skill: SkillRow; version: VersionRow; draft: SkillDraft } | null {
    const skill = this.skill(name);
    if (!skill || skill.status !== "active" || skill.current_version === null) return null;
    const version = this.version(name, skill.current_version);
    return version ? { skill, version, draft: JSON.parse(version.draft_json) as SkillDraft } : null;
  }

  /** Every active skill's current version. */
  active(): { name: string; version: number; draft: SkillDraft }[] {
    this.#init();
    const rows = this.sql<{ name: string; version: number; draft_json: string }>`
      SELECT v.name, v.version, v.draft_json FROM forge_skills s
      JOIN forge_versions v ON v.name = s.name AND v.version = s.current_version
      WHERE s.status = 'active' ORDER BY s.name`;
    return rows.map((r) => ({ name: r.name, version: r.version, draft: JSON.parse(r.draft_json) as SkillDraft }));
  }

  /** Store a new version. Earlier pending proposals of the same skill are superseded by it. */
  addVersion(draft: SkillDraft, report: TestReport | null, createdBy: CreatedBy, note: string | null, now = Date.now()): VersionRow {
    this.#init();
    const max = this.sql<{ v: number | null }>`SELECT MAX(version) AS v FROM forge_versions WHERE name = ${draft.name}`[0]?.v ?? 0;
    const version = max + 1;
    this.sql`UPDATE forge_versions SET status = 'superseded', decided_at = ${now} WHERE name = ${draft.name} AND status = 'proposed'`;
    this.sql`INSERT INTO forge_versions (id, name, version, draft_json, report_json, status, created_by, note, created_at)
             VALUES (${crypto.randomUUID()}, ${draft.name}, ${version}, ${JSON.stringify(draft)}, ${report ? JSON.stringify(report) : null},
                     'proposed', ${createdBy}, ${note}, ${now})`;
    return this.version(draft.name, version)!;
  }

  setReport(name: string, version: number, report: TestReport | null) {
    this.#init();
    this.sql`UPDATE forge_versions SET report_json = ${report ? JSON.stringify(report) : null} WHERE name = ${name} AND version = ${version}`;
  }

/** From an import: a whole skill with its versions, as exported. */
  restore(skill: SkillRow, versions: VersionRow[]) {
    this.#init();
    for (const v of versions) {
      if (v.name !== skill.name) continue;
      this.sql`INSERT OR IGNORE INTO forge_versions (id, name, version, draft_json, report_json, status, created_by, note, created_at, decided_at)
               VALUES (${crypto.randomUUID()}, ${v.name}, ${Number(v.version)}, ${String(v.draft_json)}, ${v.report_json ?? null}, ${v.status},
                       ${v.created_by}, ${v.note ?? null}, ${Number(v.created_at)}, ${v.decided_at ?? null})`;
    }
    if (skill.current_version !== null && versions.some((v) => v.version === skill.current_version && v.status === "approved")) {
      this.sql`INSERT OR IGNORE INTO forge_skills (name, status, current_version, created_at, updated_at)
               VALUES (${skill.name}, ${skill.status === "disabled" ? "disabled" : "active"}, ${Number(skill.current_version)}, ${Number(skill.created_at)}, ${Date.now()})`;
    }
  }

    approve(name: string, version: number, now = Date.now()) {
    const v = this.version(name, version);
    if (!v) throw new Error("No such version.");
    if (v.status !== "proposed") throw new Error(`Version ${version} is ${v.status}, not waiting for approval.`);
    const report = v.report_json ? (JSON.parse(v.report_json) as TestReport) : null;
    if (report && report.failed > 0) throw new Error("Its tests fail. Ask your assistant to fix them, then review the new version.");
    this.sql`UPDATE forge_versions SET status = 'approved', decided_at = ${now} WHERE id = ${v.id}`;
    this.sql`INSERT INTO forge_skills (name, status, current_version, created_at, updated_at) VALUES (${name}, 'active', ${version}, ${now}, ${now})
             ON CONFLICT(name) DO UPDATE SET current_version = excluded.current_version, status = 'active', updated_at = excluded.updated_at`;
  }

  reject(name: string, version: number, now = Date.now()) {
    const v = this.version(name, version);
    if (!v || v.status !== "proposed") throw new Error("That version is not waiting for approval.");
    this.sql`UPDATE forge_versions SET status = 'rejected', decided_at = ${now} WHERE id = ${v.id}`;
  }

  /** Point the skill at an earlier approved version. */
  rollback(name: string, version: number, now = Date.now()) {
    const v = this.version(name, version);
    if (!v || v.status !== "approved") throw new Error("Only an approved version can be made current.");
    this.sql`UPDATE forge_skills SET current_version = ${version}, updated_at = ${now} WHERE name = ${name}`;
  }

  setEnabled(name: string, enabled: boolean, now = Date.now()) {
    if (!this.skill(name)) throw new Error("No approved skill by that name.");
    this.sql`UPDATE forge_skills SET status = ${enabled ? "active" : "disabled"}, updated_at = ${now} WHERE name = ${name}`;
  }

  delete(name: string) {
    this.#init();
    this.sql`DELETE FROM forge_versions WHERE name = ${name}`;
    this.sql`DELETE FROM forge_skills WHERE name = ${name}`;
  }

  /** Every skill with versions, newest activity first. */
  summaries(): SkillSummary[] {
    this.#init();
    const names = this.sql<{ name: string; at: number }>`SELECT name, MAX(created_at) AS at FROM forge_versions GROUP BY name ORDER BY at DESC`;
    return names.map(({ name }) => {
      const skill = this.skill(name);
      const versions = this.versions(name);
      const shown = (skill?.current_version !== null && skill?.current_version !== undefined
        ? versions.find((v) => v.version === skill.current_version)
        : undefined) ?? versions[0]!;
      const draft = JSON.parse(shown.draft_json) as SkillDraft;
      const counts = (v: VersionRow) => {
        const r = v.report_json ? (JSON.parse(v.report_json) as TestReport) : null;
        return { passed: r?.passed ?? 0, failed: r?.failed ?? 0 };
      };
      const pending = versions.find((v) => v.status === "proposed");
      return {
        name,
        description: draft.description,
        status: skill ? skill.status : "pending",
        currentVersion: skill?.current_version ?? null,
        allowedHosts: draft.allowedHosts,
        secrets: draft.secrets,
        scripts: draft.scripts.map((s) => s.path),
        versions: versions.map((v) => ({ version: v.version, status: v.status, createdBy: v.created_by, createdAt: v.created_at, ...counts(v) })),
        pending: pending ? { version: pending.version, createdAt: pending.created_at, ...counts(pending) } : null,
        updatedAt: Math.max(skill?.updated_at ?? 0, versions[0]!.created_at),
      };
    });
  }

  detail(name: string, version: number): VersionDetail {
    const v = this.version(name, version);
    if (!v) throw new Error("No such version.");
    const draft = JSON.parse(v.draft_json) as SkillDraft;
    const skill = this.skill(name);
    const currentNo = skill?.current_version ?? null;
    const base = currentNo !== null && currentNo !== version ? this.version(name, currentNo) : null;
    const before = base ? (JSON.parse(base.draft_json) as SkillDraft) : null;
    const files = (d: SkillDraft | null) =>
      new Map<string, string>(d ? [["SKILL.md", renderSkillMd(d)], ...[...d.scripts, ...d.references].map((f) => [f.path, f.content] as [string, string])] : []);
    const a = files(before);
    const b = files(draft);
    const paths = [...new Set([...b.keys(), ...a.keys()])];
    return {
      name,
      version,
      status: v.status,
      createdBy: v.created_by,
      note: v.note,
      createdAt: v.created_at,
      decidedAt: v.decided_at,
      isCurrent: currentNo === version,
      draft,
      skillMd: renderSkillMd(draft),
      report: v.report_json ? (JSON.parse(v.report_json) as TestReport) : null,
      comparedTo: base ? base.version : null,
      diff: paths.map((path) => {
        const lines = diffLines(a.get(path) ?? "", b.get(path) ?? "");
        return { path, lines, changed: lines.some((l) => l.op !== " ") };
      }),
      permissions: permissionChange(before, draft),
    };
  }
}
