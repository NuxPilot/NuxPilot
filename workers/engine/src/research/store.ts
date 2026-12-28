import { NOTICE_PREFERENCES } from "@nuxpilot/shared";
import type { ResearchProgress, ResearchResult } from "./report";

/** Deep research jobs, in the hub's SQLite. The work itself runs in `ResearchWorkflow`. */

export const MAX_RUNNING = 3;

export interface ResearchRow {
  id: string;
  question: string;
  deliver_to: string;
  status: "running" | "done" | "error" | "stopped";
  stage: string | null;
  workflow_id: string | null;
  created_at: number;
  finished_at: number | null;
  title: string | null;
  summary: string | null;
  path: string | null;
  sources: number | null;
  error: string | null;
  project_id: string | null;
  /** The chat it was asked for in; null from the Tasks page. */
  chat_id: string | null;
}

export interface ResearchView {
  id: string;
  question: string;
  deliverTo: string;
  status: ResearchRow["status"];
  /** "Investigating 2 of 4: …" while running. */
  stage: string | null;
  createdAt: number;
  finishedAt: number | null;
  title: string | null;
  summary: string | null;
  path: string | null;
  sources: number | null;
  error: string | null;
  /** The project it belongs to, if any; its report is saved in that project's folder. */
  projectId: string | null;
}

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: (string | number | boolean | null)[]) => T[];

/** The progress line shown while a job runs. */
export function stageText(p: ResearchProgress): string {
  if (p.stage === "planning") return "Planning";
  if (p.stage === "writing") return "Writing the report";
  const n = (p.done ?? 0) + 1;
  return `Investigating ${n} of ${p.total ?? "?"}${p.current ? `: ${p.current.slice(0, 120)}` : ""}`;
}

export class ResearchStore {
  #ready = false;
  constructor(private readonly sql: Sql) {}

  #init() {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS research (
      id TEXT PRIMARY KEY,
      question TEXT NOT NULL,
      deliver_to TEXT NOT NULL DEFAULT 'auto',
      status TEXT NOT NULL,
      stage TEXT,
      workflow_id TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER,
      title TEXT,
      summary TEXT,
      path TEXT,
      sources INTEGER,
      error TEXT
    )`;
    // Added with projects: older hubs need the column.
    if (!this.sql<{ name: string }>`PRAGMA table_info(research)`.some((c) => c.name === "project_id")) {
      this.sql`ALTER TABLE research ADD COLUMN project_id TEXT`;
    }
    if (!this.sql<{ name: string }>`PRAGMA table_info(research)`.some((c) => c.name === "chat_id")) {
      this.sql`ALTER TABLE research ADD COLUMN chat_id TEXT`;
    }
    this.#ready = true;
  }

  get(id: string): ResearchRow | null {
    this.#init();
    return this.sql<ResearchRow>`SELECT * FROM research WHERE id = ${id}`[0] ?? null;
  }

  all(): ResearchRow[] {
    this.#init();
    return this.sql<ResearchRow>`SELECT * FROM research ORDER BY created_at DESC LIMIT 100`;
  }

  /** Check a request and record it as running. Throws a message for the owner or model. */
  create(question: string, deliverTo: string | null, projectId: string | null = null, chatId: string | null = null, now = Date.now()): ResearchRow {
    this.#init();
    const q = question?.trim();
    if (!q || q.length < 10) throw new Error("Ask a fuller question (at least a sentence).");
    if (q.length > 2000) throw new Error("Keep the question under 2000 characters.");
    const to = deliverTo?.trim() || "auto";
    if (!(NOTICE_PREFERENCES as readonly string[]).includes(to)) throw new Error(`Deliver to one of: ${NOTICE_PREFERENCES.join(", ")}.`);
    const running = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM research WHERE status = 'running'`[0]?.n ?? 0;
    if (running >= MAX_RUNNING) throw new Error(`${MAX_RUNNING} research jobs are already running. Wait for one to finish or stop one.`);
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    this.sql`INSERT INTO research (id, question, deliver_to, status, stage, created_at, project_id, chat_id)
             VALUES (${id}, ${q}, ${to}, 'running', 'Starting', ${now}, ${projectId}, ${chatId})`;
    return this.get(id)!;
  }

  started(id: string, workflowId: string) {
    this.sql`UPDATE research SET workflow_id = ${workflowId} WHERE id = ${id}`;
  }

  progress(id: string, p: ResearchProgress) {
    this.sql`UPDATE research SET stage = ${stageText(p)} WHERE id = ${id} AND status = 'running'`;
  }

  /** False when the job is not running any more (already finished, stopped or deleted). */
  finish(id: string, outcome: { ok: true; result: ResearchResult } | { ok: false; error: string }, now = Date.now()): boolean {
    const row = this.get(id);
    if (!row || row.status !== "running") return false;
    if (outcome.ok) {
      const r = outcome.result;
      this.sql`UPDATE research SET status = 'done', stage = NULL, finished_at = ${now}, title = ${r.title}, summary = ${r.summary},
               path = ${r.path}, sources = ${r.sources} WHERE id = ${id}`;
    } else {
      this.sql`UPDATE research SET status = 'error', stage = NULL, finished_at = ${now}, error = ${outcome.error.slice(0, 2000)} WHERE id = ${id}`;
    }
    return true;
  }

  stop(id: string, now = Date.now()) {
    this.sql`UPDATE research SET status = 'stopped', stage = NULL, finished_at = ${now} WHERE id = ${id} AND status = 'running'`;
  }

  delete(id: string) {
    this.sql`DELETE FROM research WHERE id = ${id}`;
  }

  /** A project's finished reports, newest first. */
  projectReports(projectId: string, limit = 10): { title: string; path: string; finishedAt: number | null }[] {
    this.#init();
    return this.sql<{ title: string; path: string; finished_at: number | null }>`
      SELECT title, path, finished_at FROM research
      WHERE project_id = ${projectId} AND status = 'done' AND path IS NOT NULL
      ORDER BY finished_at DESC LIMIT ${limit}`.map((r) => ({ title: r.title ?? r.path, path: r.path, finishedAt: r.finished_at }));
  }

  /** A deleted project's jobs stay listed, outside any project. */
  clearProject(projectId: string) {
    this.#init();
    this.sql`UPDATE research SET project_id = NULL WHERE project_id = ${projectId}`;
  }

  view(r: ResearchRow): ResearchView {
    return {
      id: r.id,
      question: r.question,
      deliverTo: r.deliver_to,
      status: r.status,
      stage: r.stage,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
      title: r.title,
      summary: r.summary,
      path: r.path,
      sources: r.sources,
      error: r.error,
      projectId: r.project_id ?? null,
    };
  }
}
