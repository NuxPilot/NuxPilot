import { NOTICE_PREFERENCES, repeatText } from "@nuxpilot/shared";
import { formatLocal, nextRun, parseOnce, parseRepeat, validTimezone } from "./schedule";

/**
 * Tasks the owner schedules: a **reminder** delivers fixed text with no model call; a **task**
 * runs its instructions in its own `Mission` (one per task, so a daily briefing keeps its own
 * history) and delivers the answer. Both go out through `Hub.notifyOwner`.
 *
 * Stored in the hub's SQLite. Recurring ones are armed by Think's scheduled tasks
 * (`Hub.getScheduledTasks`), one-offs by the Agents SDK `schedule(Date)`.
 */

export const MAX_TASKS = 50;
export type TaskKind = "reminder" | "task";

export interface TaskRow {
  id: string;
  title: string;
  kind: TaskKind;
  body: string;
  repeat: string | null;
  at: number | null;
  timezone: string;
  deliver_to: string;
  enabled: number;
  created_at: number;
  updated_at: number;
  last_run_at: number | null;
  last_status: "ok" | "error" | "running" | null;
  last_result: string | null;
  last_key: string | null;
  once_schedule_id: string | null;
}

export interface TaskView {
  id: string;
  title: string;
  kind: TaskKind;
  body: string;
  /** Think's phrase, e.g. "every weekday at 08:00"; null for a one-off. */
  repeat: string | null;
  /** One-off time (ms); null when recurring. */
  at: number | null;
  timezone: string;
  deliverTo: string;
  enabled: boolean;
  /** A one-off that has run. */
  done: boolean;
  nextRunAt: number | null;
  /** The next run in words, in the task's timezone. */
  nextRunText: string | null;
  createdAt: number;
  lastRunAt: number | null;
  lastStatus: TaskRow["last_status"];
  lastResult: string | null;
}

export interface TaskInput {
  title: string;
  kind: TaskKind;
  body: string;
  /** Recurring phrase, or… */
  repeat?: string | null;
  /** …a one-off time: ISO with zone, or local "YYYY-MM-DDTHH:MM" in `timezone`. */
  at?: string | null;
  timezone?: string | null;
  deliverTo?: string | null;
}

/** A tagged-template SQL function, as `Agent.sql`. */
type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: (string | number | boolean | null)[]) => T[];

export class TaskStore {
  #ready = false;
  constructor(private readonly sql: Sql) {}

  #init() {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      repeat TEXT,
      at INTEGER,
      timezone TEXT NOT NULL,
      deliver_to TEXT NOT NULL DEFAULT 'auto',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_run_at INTEGER,
      last_status TEXT,
      last_result TEXT,
      last_key TEXT,
      once_schedule_id TEXT
    )`;
    this.#ready = true;
  }

/** From an import: the row as exported (no schedule armed yet; the hub arms it). */
  restore(t: TaskRow) {
    this.#init();
    this.sql`INSERT OR IGNORE INTO tasks (id, title, kind, body, repeat, at, timezone, deliver_to, enabled, created_at, updated_at, last_run_at, last_status, last_result)
             VALUES (${t.id}, ${t.title}, ${t.kind}, ${t.body}, ${t.repeat ?? null}, ${t.at ?? null}, ${t.timezone}, ${t.deliver_to ?? "auto"},
                     ${t.enabled ? 1 : 0}, ${t.created_at}, ${Date.now()}, ${t.last_run_at ?? null}, ${t.last_status ?? null}, ${t.last_result ?? null})`;
  }

    get(id: string): TaskRow | null {
    this.#init();
    return this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${id}`[0] ?? null;
  }

  all(): TaskRow[] {
    this.#init();
    return this.sql<TaskRow>`SELECT * FROM tasks ORDER BY created_at`;
  }

  /** Enabled recurring tasks: what Think should keep armed. */
  recurring(): TaskRow[] {
    this.#init();
    return this.sql<TaskRow>`SELECT * FROM tasks WHERE enabled = 1 AND repeat IS NOT NULL ORDER BY created_at`;
  }

  /**
   * Check input and turn it into a row's schedule fields. Throws a message meant for the person
   * (or model) who asked.
   */
  validate(input: TaskInput, ownerTimezone: string, now = Date.now()) {
    const title = input.title?.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!title) throw new Error("A task needs a short title.");
    if (input.kind !== "reminder" && input.kind !== "task") throw new Error('Kind must be "reminder" or "task".');
    const body = input.body?.trim();
    if (!body) throw new Error(input.kind === "reminder" ? "What should the reminder say?" : "What should your assistant do?");
    if (body.length > 4000) throw new Error("Keep the text under 4000 characters.");
    const timezone = input.timezone?.trim() || ownerTimezone;
    if (!validTimezone(timezone)) throw new Error(`"${timezone}" isn't a timezone. Use an IANA name like Europe/London.`);
    const deliverTo = input.deliverTo?.trim() || "auto";
    if (!(NOTICE_PREFERENCES as readonly string[]).includes(deliverTo)) {
      throw new Error(`Deliver to one of: ${NOTICE_PREFERENCES.join(", ")}.`);
    }
    const hasRepeat = Boolean(input.repeat?.trim());
    const hasAt = Boolean(input.at?.trim());
    if (hasRepeat === hasAt) throw new Error("Give either a repeat schedule or a one-off time, not both.");
    let repeat: string | null = null;
    let at: number | null = null;
    if (hasRepeat) {
      const r = parseRepeat(input.repeat!);
      if (!r.ok) throw new Error(r.error);
      repeat = r.value.schedule;
    } else {
      const r = parseOnce(input.at!, timezone, now);
      if (!r.ok) throw new Error(r.error);
      at = r.value;
    }
    return { title, kind: input.kind, body, timezone, deliverTo, repeat, at };
  }

  insert(fields: ReturnType<TaskStore["validate"]>, now = Date.now()): TaskRow {
    this.#init();
    const n = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM tasks WHERE enabled = 1`[0]?.n ?? 0;
    if (n >= MAX_TASKS) throw new Error(`You have ${MAX_TASKS} active tasks already. Delete or pause one first.`);
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    this.sql`INSERT INTO tasks (id, title, kind, body, repeat, at, timezone, deliver_to, enabled, created_at, updated_at)
             VALUES (${id}, ${fields.title}, ${fields.kind}, ${fields.body}, ${fields.repeat}, ${fields.at}, ${fields.timezone},
                     ${fields.deliverTo}, 1, ${now}, ${now})`;
    return this.get(id)!;
  }

  replace(id: string, fields: ReturnType<TaskStore["validate"]>, now = Date.now()) {
    this.sql`UPDATE tasks SET title = ${fields.title}, kind = ${fields.kind}, body = ${fields.body}, repeat = ${fields.repeat},
             at = ${fields.at}, timezone = ${fields.timezone}, deliver_to = ${fields.deliverTo}, enabled = 1,
             updated_at = ${now} WHERE id = ${id}`;
  }

  setEnabled(id: string, enabled: boolean, now = Date.now()) {
    this.sql`UPDATE tasks SET enabled = ${enabled ? 1 : 0}, updated_at = ${now} WHERE id = ${id}`;
  }

  setOnceSchedule(id: string, scheduleId: string | null) {
    this.sql`UPDATE tasks SET once_schedule_id = ${scheduleId} WHERE id = ${id}`;
  }

  /** Claim an occurrence. False when this occurrence already ran (delivery is at-least-once). */
  begin(id: string, key: string, now = Date.now()): boolean {
    const row = this.get(id);
    if (!row || row.last_key === key) return false;
    this.sql`UPDATE tasks SET last_key = ${key}, last_run_at = ${now}, last_status = 'running' WHERE id = ${id}`;
    return true;
  }

  finish(id: string, status: "ok" | "error", result: string) {
    const row = this.get(id);
    if (!row) return;
    // A one-off is finished after its run; it stays listed as done.
    const enabled = row.repeat ? row.enabled : 0;
    this.sql`UPDATE tasks SET last_status = ${status}, last_result = ${result.slice(0, 2000)}, enabled = ${enabled} WHERE id = ${id}`;
  }

  delete(id: string) {
    this.sql`DELETE FROM tasks WHERE id = ${id}`;
  }

  view(row: TaskRow, now = Date.now()): TaskView {
    const done = !row.repeat && row.enabled === 0 && row.last_run_at !== null;
    let nextRunAt: number | null = null;
    if (row.enabled) {
      if (row.repeat) {
        const r = parseRepeat(row.repeat);
        if (r.ok) nextRunAt = nextRun(r.value, row.timezone, now, row.updated_at);
      } else {
        nextRunAt = row.at;
      }
    }
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      body: row.body,
      repeat: row.repeat,
      at: row.at,
      timezone: row.timezone,
      deliverTo: row.deliver_to,
      enabled: Boolean(row.enabled),
      done,
      nextRunAt,
      nextRunText: nextRunAt ? formatLocal(nextRunAt, row.timezone) : null,
      createdAt: row.created_at,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      lastResult: row.last_result,
    };
  }
}

/** One line per task, for the model's list_tasks tool. */
export function describeTasks(views: TaskView[]): string {
  if (!views.length) return "No scheduled tasks.";
  return views
    .map((t) => {
      const when = t.repeat ? `${repeatText(t.repeat)} (${t.timezone})` : t.done ? "done" : `once, ${t.nextRunText}`;
      const state = t.done ? "" : t.enabled ? (t.nextRunText ? `; next ${t.nextRunText}` : "") : "; paused";
      return `- [${t.id}] ${t.title} — ${t.kind}, ${when}${state}; deliver to ${t.deliverTo}`;
    })
    .join("\n");
}
