import { MAX_SIGNALS, type SignalView } from "./reflect";
import type { SignalInput } from "./signals";

/**
 * "What Pilot Learned", in the hub's SQLite: signals from every chat, reflection runs, the
 * proposals they made, and the rules the owner approved. Reflection marks reflected exactly the
 * signals it read (by id), so a run that fails leaves them for the next one.
 */

export type ProposalType = "rule" | "memory_prune" | "skill_patch";
export type ProposalStatus = "proposed" | "approved" | "rejected" | "failed";

export interface ProposalRow {
  id: string;
  run_id: string;
  type: ProposalType;
  status: ProposalStatus;
  payload_json: string;
  why: string;
  evidence_json: string;
  created_at: number;
  decided_at: number | null;
}

export interface ProposalView {
  id: string;
  runId: string;
  type: ProposalType;
  status: ProposalStatus;
  why: string;
  /** rule: { text }; memory_prune: { line }; skill_patch: { skill, version, passed } or { skill, error } */
  payload: Record<string, unknown>;
  evidence: SignalView[];
  createdAt: number;
  decidedAt: number | null;
}

export interface RuleView {
  id: string;
  text: string;
  active: boolean;
  provenance: { proposalId?: string; runId?: string; why?: string; evidence?: SignalView[]; source: "reflection" | "owner" };
  createdAt: number;
}

export interface RunView {
  id: string;
  trigger: "nightly" | "manual";
  status: "running" | "done" | "error";
  signals: number;
  proposals: number;
  summary: string | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
}

const OK_KINDS = ["tool_ok", "skill_ok"];
const MAX_ACTIVE_RULES = 30;

type Sql = <T = Record<string, string | number | boolean | null>>(strings: TemplateStringsArray, ...values: (string | number | boolean | null)[]) => T[];

export class LearningStore {
  #ready = false;
  #inserts = 0;
  constructor(private readonly sql: Sql) {}

  #init() {
    if (this.#ready) return;
    this.sql`CREATE TABLE IF NOT EXISTS signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      tool TEXT,
      skill TEXT,
      detail_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      reflected_at INTEGER
    )`;
    this.sql`CREATE INDEX IF NOT EXISTS signals_unreflected ON signals (reflected_at, id)`;
    this.sql`CREATE TABLE IF NOT EXISTS reflection_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL,
      signals INTEGER NOT NULL DEFAULT 0,
      summary TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      finished_at INTEGER
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS learning_proposals (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      why TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      decided_at INTEGER
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS learned_rules (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      provenance_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`;
    this.#ready = true;
  }

  // ---- Signals ----------------------------------------------------------------------------

  addSignal(s: SignalInput, now = Date.now()) {
    this.#init();
    this.sql`INSERT INTO signals (kind, chat_id, tool, skill, detail_json, created_at)
             VALUES (${s.kind}, ${s.chatId}, ${s.tool ?? null}, ${s.skill ?? null}, ${JSON.stringify(s.detail ?? {})}, ${now})`;
    if (++this.#inserts % 100 === 0) this.prune(now);
  }

  /** Reflected signals go after 30 days, plain successes after 7, and never more than 20,000 rows. */
  prune(now = Date.now()) {
    this.#init();
    this.sql`DELETE FROM signals WHERE reflected_at IS NOT NULL AND created_at < ${now - 30 * 86_400_000}`;
    this.sql`DELETE FROM signals WHERE kind IN ('tool_ok', 'skill_ok') AND created_at < ${now - 7 * 86_400_000}`;
    this.sql`DELETE FROM signals WHERE id <= (SELECT MAX(id) - 20000 FROM signals)`;
  }

  /**
   * What the next reflection reads: the interesting unreflected signals (oldest first, capped)
   * and per-tool counts of everything unreflected up to the newest one read.
   */
  unreflected(limit = MAX_SIGNALS): { signals: SignalView[]; toolStats: { tool: string; ok: number; failed: number }[]; upTo: number } {
    this.#init();
    const rows = this.sql<{ id: number; kind: string; chat_id: string; tool: string | null; skill: string | null; detail_json: string; created_at: number }>`
      SELECT * FROM signals WHERE reflected_at IS NULL AND kind NOT IN ('tool_ok', 'skill_ok') ORDER BY id LIMIT ${limit}`;
    const upTo = this.sql<{ m: number | null }>`SELECT MAX(id) AS m FROM signals WHERE reflected_at IS NULL`[0]?.m ?? 0;
    const capped = rows.length === limit ? rows[rows.length - 1]!.id : upTo;
    const stats = this.sql<{ tool: string; ok: number; failed: number }>`
      SELECT COALESCE(skill, tool) AS tool,
             SUM(CASE WHEN kind IN ('tool_ok', 'skill_ok') THEN 1 ELSE 0 END) AS ok,
             SUM(CASE WHEN kind IN ('tool_error', 'skill_error') THEN 1 ELSE 0 END) AS failed
      FROM signals WHERE reflected_at IS NULL AND id <= ${capped} AND (tool IS NOT NULL OR skill IS NOT NULL)
      GROUP BY COALESCE(skill, tool) ORDER BY failed DESC, ok DESC LIMIT 40`;
    return {
      signals: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        chatId: r.chat_id,
        tool: r.tool,
        skill: r.skill,
        detail: JSON.parse(r.detail_json) as Record<string, unknown>,
        createdAt: r.created_at,
      })),
      toolStats: stats.map((s) => ({ tool: s.tool, ok: Number(s.ok), failed: Number(s.failed) })),
      upTo: capped,
    };
  }

  /** Mark exactly what a run read: the listed signals, and the successes it counted (id ≤ upTo). */
  markReflected(ids: number[], upTo: number, now = Date.now()) {
    this.#init();
    for (const id of ids) this.sql`UPDATE signals SET reflected_at = ${now} WHERE id = ${id} AND reflected_at IS NULL`;
    this.sql`UPDATE signals SET reflected_at = ${now} WHERE reflected_at IS NULL AND kind IN ('tool_ok', 'skill_ok') AND id <= ${upTo}`;
    // Failures the run counted but did not read (past the cap) stay for the next run.
  }

  pendingSignals(): number {
    this.#init();
    return this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM signals WHERE reflected_at IS NULL AND kind NOT IN ('tool_ok', 'skill_ok')`[0]?.n ?? 0;
  }

  signalsById(ids: number[]): SignalView[] {
    this.#init();
    const out: SignalView[] = [];
    for (const id of ids.slice(0, 20)) {
      const r = this.sql<{ id: number; kind: string; chat_id: string; tool: string | null; skill: string | null; detail_json: string; created_at: number }>`
        SELECT * FROM signals WHERE id = ${id}`[0];
      if (r) out.push({ id: r.id, kind: r.kind, chatId: r.chat_id, tool: r.tool, skill: r.skill, detail: JSON.parse(r.detail_json), createdAt: r.created_at });
    }
    return out;
  }

  // ---- Runs -------------------------------------------------------------------------------

  startRun(id: string, trigger: RunView["trigger"], now = Date.now()) {
    this.#init();
    this.sql`INSERT INTO reflection_runs (id, trigger, status, created_at) VALUES (${id}, ${trigger}, 'running', ${now})`;
  }

  setWorkflow(id: string, workflowId: string) {
    this.sql`UPDATE reflection_runs SET workflow_id = ${workflowId} WHERE id = ${id}`;
  }

  /** Record the end of a run once; false if it had already ended. */
  finishRun(id: string, outcome: { ok: true; signals: number; summary: string } | { ok: false; error: string }, now = Date.now()): boolean {
    this.#init();
    const row = this.sql<{ status: string }>`SELECT status FROM reflection_runs WHERE id = ${id}`[0];
    if (!row || row.status !== "running") return false;
    if (outcome.ok) {
      this.sql`UPDATE reflection_runs SET status = 'done', signals = ${outcome.signals}, summary = ${outcome.summary}, finished_at = ${now} WHERE id = ${id}`;
    } else {
      this.sql`UPDATE reflection_runs SET status = 'error', error = ${outcome.error.slice(0, 2000)}, finished_at = ${now} WHERE id = ${id}`;
    }
    return true;
  }

  run(id: string): (RunView & { workflowId: string | null }) | null {
    return this.runs(200).find((r) => r.id === id) ?? null;
  }

  runs(limit = 10): (RunView & { workflowId: string | null })[] {
    this.#init();
    const rows = this.sql<{ id: string; workflow_id: string | null; trigger: string; status: string; signals: number; summary: string | null; error: string | null; created_at: number; finished_at: number | null; proposals: number }>`
      SELECT r.*, (SELECT COUNT(*) FROM learning_proposals p WHERE p.run_id = r.id) AS proposals
      FROM reflection_runs r ORDER BY r.created_at DESC LIMIT ${limit}`;
    return rows.map((r) => ({
      id: r.id,
      workflowId: r.workflow_id,
      trigger: r.trigger as RunView["trigger"],
      status: r.status as RunView["status"],
      signals: r.signals,
      proposals: Number(r.proposals),
      summary: r.summary,
      error: r.error,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    }));
  }

  // ---- Proposals --------------------------------------------------------------------------

  /** Idempotent by id, so a retried step does not add a proposal twice. */
  addProposal(p: { id: string; runId: string; type: ProposalType; status?: ProposalStatus; payload: Record<string, unknown>; why: string; evidence: SignalView[] }, now = Date.now()) {
    this.#init();
    this.sql`INSERT OR IGNORE INTO learning_proposals (id, run_id, type, status, payload_json, why, evidence_json, created_at)
             VALUES (${p.id}, ${p.runId}, ${p.type}, ${p.status ?? "proposed"}, ${JSON.stringify(p.payload)}, ${p.why}, ${JSON.stringify(p.evidence)}, ${now})`;
  }

  proposal(id: string): ProposalView | null {
    this.#init();
    const r = this.sql<ProposalRow>`SELECT * FROM learning_proposals WHERE id = ${id}`[0];
    return r ? view(r) : null;
  }

  proposals(limit = 100): ProposalView[] {
    this.#init();
    return this.sql<ProposalRow>`SELECT * FROM learning_proposals ORDER BY CASE status WHEN 'proposed' THEN 0 ELSE 1 END, created_at DESC LIMIT ${limit}`.map(view);
  }

  decide(id: string, status: "approved" | "rejected", now = Date.now()) {
    this.sql`UPDATE learning_proposals SET status = ${status}, decided_at = ${now} WHERE id = ${id}`;
  }

  // ---- Rules ------------------------------------------------------------------------------

  addRule(text: string, provenance: RuleView["provenance"], now = Date.now()): RuleView {
    this.#init();
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) throw new Error("The rule is empty.");
    if (clean.length > 300) throw new Error("Keep a rule under 300 characters.");
    const active = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM learned_rules WHERE active = 1`[0]?.n ?? 0;
    if (active >= MAX_ACTIVE_RULES) throw new Error(`There are already ${MAX_ACTIVE_RULES} active rules. Switch one off first.`);
    const id = crypto.randomUUID();
    this.sql`INSERT INTO learned_rules (id, text, active, provenance_json, created_at) VALUES (${id}, ${clean}, 1, ${JSON.stringify(provenance)}, ${now})`;
    return this.rules().find((r) => r.id === id)!;
  }

  rules(): RuleView[] {
    this.#init();
    return this.sql<{ id: string; text: string; active: number; provenance_json: string; created_at: number }>`
      SELECT * FROM learned_rules ORDER BY active DESC, created_at`.map((r) => ({
      id: r.id,
      text: r.text,
      active: Boolean(r.active),
      provenance: JSON.parse(r.provenance_json) as RuleView["provenance"],
      createdAt: r.created_at,
    }));
  }

  activeRules(): { id: string; text: string }[] {
    this.#init();
    return this.sql<{ id: string; text: string }>`SELECT id, text FROM learned_rules WHERE active = 1 ORDER BY created_at LIMIT ${MAX_ACTIVE_RULES}`;
  }

  setRuleActive(id: string, active: boolean) {
    this.#init();
    if (active) {
      const n = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM learned_rules WHERE active = 1`[0]?.n ?? 0;
      if (n >= MAX_ACTIVE_RULES) throw new Error(`There are already ${MAX_ACTIVE_RULES} active rules.`);
    }
    this.sql`UPDATE learned_rules SET active = ${active ? 1 : 0} WHERE id = ${id}`;
  }

  updateRule(id: string, text: string) {
    this.#init();
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 300) throw new Error("A rule is 1 to 300 characters.");
    this.sql`UPDATE learned_rules SET text = ${clean} WHERE id = ${id}`;
  }

  deleteRule(id: string) {
    this.#init();
    this.sql`DELETE FROM learned_rules WHERE id = ${id}`;
  }
}

function view(r: ProposalRow): ProposalView {
  return {
    id: r.id,
    runId: r.run_id,
    type: r.type,
    status: r.status,
    why: r.why,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    evidence: JSON.parse(r.evidence_json) as SignalView[],
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  };
}

export { OK_KINDS };
