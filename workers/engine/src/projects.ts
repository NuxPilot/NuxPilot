/**
 * Projects group chats and research. Each has its own folder in the shared workspace
 * (/workspace/projects/<slug>) and optional instructions that every chat in it follows.
 * Rows live in the hub's SQLite; chats and research jobs point at them by id.
 */

export const PROJECTS_DIR = "/workspace/projects";
export const MAX_PROJECTS = 100;
export const MAX_INSTRUCTIONS = 4000;

export interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  instructions: string;
  created_at: number;
  updated_at: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  /** Where its files go, e.g. /workspace/projects/thesis. Fixed at creation; a rename keeps it. */
  folder: string;
  instructions: string;
  createdAt: number;
  updatedAt: number;
}

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: (string | number | boolean | null)[]) => T[];

/** Lowercase words joined by dashes, for folder names. */
export function slugify(text: string, max = 48): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max)
      .replace(/-+$/, "") || "project"
  );
}

const cleanName = (name: unknown) => String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
const cleanInstructions = (text: unknown) => String(text ?? "").trim().slice(0, MAX_INSTRUCTIONS);

export class ProjectStore {
  #ready = false;
  constructor(private readonly sql: Sql) {}

  init() {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      instructions TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`;
    this.#ready = true;
  }

  get(id: string | null | undefined): ProjectRow | null {
    if (!id) return null;
    this.init();
    return this.sql<ProjectRow>`SELECT * FROM projects WHERE id = ${id}`[0] ?? null;
  }

  all(): ProjectRow[] {
    this.init();
    return this.sql<ProjectRow>`SELECT * FROM projects ORDER BY name COLLATE NOCASE`;
  }

  /** Throws a message for the owner when the name is empty or there are too many projects. */
  create(input: { name: string; instructions?: string; id?: string; slug?: string; createdAt?: number }, now = Date.now()): ProjectRow {
    this.init();
    const name = cleanName(input.name);
    if (!name) throw new Error("Give the project a name.");
    const count = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM projects`[0]?.n ?? 0;
    if (count >= MAX_PROJECTS) throw new Error(`You have ${MAX_PROJECTS} projects already. Delete one first.`);
    const id = input.id ?? crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    const slug = this.#freeSlug(input.slug ? slugify(input.slug) : slugify(name));
    this.sql`INSERT INTO projects (id, name, slug, instructions, created_at, updated_at)
             VALUES (${id}, ${name}, ${slug}, ${cleanInstructions(input.instructions)}, ${input.createdAt ?? now}, ${now})`;
    return this.get(id)!;
  }

  update(id: string, patch: { name?: string; instructions?: string }, now = Date.now()): ProjectRow {
    const row = this.get(id);
    if (!row) throw new Error("That project no longer exists.");
    const name = patch.name === undefined ? row.name : cleanName(patch.name);
    if (!name) throw new Error("Give the project a name.");
    const instructions = patch.instructions === undefined ? row.instructions : cleanInstructions(patch.instructions);
    this.sql`UPDATE projects SET name = ${name}, instructions = ${instructions}, updated_at = ${now} WHERE id = ${id}`;
    return this.get(id)!;
  }

  delete(id: string) {
    this.init();
    this.sql`DELETE FROM projects WHERE id = ${id}`;
  }

  #freeSlug(base: string): string {
    const taken = new Set(this.sql<{ slug: string }>`SELECT slug FROM projects`.map((r) => r.slug));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }

  folder(row: ProjectRow): string {
    return `${PROJECTS_DIR}/${row.slug}`;
  }

  summary(row: ProjectRow): ProjectSummary {
    return {
      id: row.id,
      name: row.name,
      folder: this.folder(row),
      instructions: row.instructions,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

/** The "project" context block a chat sees. Plain text; changes only when the project does. */
export function projectContext(
  row: ProjectRow | null,
  folder: string | null,
  reports: { title: string; path: string; finishedAt: number | null }[] = [],
): string {
  if (!row || !folder) return "This chat is not in a project.";
  const day = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "");
  return [
    `This chat is in the owner's project "${row.name}".`,
    `Save files for this project in ${folder}/ unless the owner says otherwise. Research you start from this chat is saved there too. search_files lists this project's files first.`,
    row.instructions ? `Project instructions from the owner (follow them in this chat):\n${row.instructions}` : "",
    reports.length
      ? `Research reports in this project, newest first (open one with \`read\` when the owner asks about it or it bears on the question; build on them rather than starting over):\n${reports
          .map((r) => `- ${r.title} (${day(r.finishedAt)}): ${r.path}`)
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}
