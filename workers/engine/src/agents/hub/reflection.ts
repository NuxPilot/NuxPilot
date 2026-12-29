import { asSuggestions, MAX_RULE_CHARS, plainReviewError, type ReflectionInput, removeMemoryLine, renderRules } from "../../learning/reflect";
import { clip, type SignalInput } from "../../learning/signals";
import type { ProposalView, RuleView, RunView } from "../../learning/store";
import { D1BlockProvider } from "../../memory";
import { checkDraft, type SkillDraft, type TestReport } from "../../skills/forge";
import { laterThisMorning } from "../../tasks/schedule";
import { Chat } from "../chat";
import { Reflector } from "../reflector";
import { HubService } from "./service";

/** The nightly review's notice waits until this hour, in the owner's timezone. */
const NOTICE_HOUR = 8;

/** What the assistant learned: signals, the nightly review, proposals and rules. */
export class Reflection extends HubService {
  /** From chats: a tool run, a skill run or a correction. */
  async recordSignal(input: SignalInput): Promise<void> {
    this.hub.learning.addSignal(input);
  }

  /** From the engine API when the owner rates a message: keep the exchange it was about. */
  async recordFeedback(chatId: string, messageId: string, rating: 1 | -1, comment: string | null): Promise<void> {
    let excerpt: { user: string; assistant: string } | null = null;
    try {
      if (this.chatIds().has(chatId)) excerpt = await (await this.hub.subAgent(Chat, chatId)).excerpt(messageId);
    } catch (err) {
      console.warn("[learning] no excerpt", JSON.stringify({ chatId, error: String(err) }));
    }
    this.hub.learning.addSignal({
      kind: rating > 0 ? "feedback_up" : "feedback_down",
      chatId,
      detail: { ...(excerpt ?? {}), ...(comment ? { comment: clip(comment, 600) } : {}) },
    });
  }

  chatIds(): Set<string> {
    return new Set(this.hub.sql<{ id: string }>`SELECT id FROM chat_meta`.map((r) => r.id));
  }

  /** Start a reflection run (nightly, or "Run now"). One at a time; returns the run id. */
  async startReflection(trigger: "nightly" | "manual" = "manual"): Promise<string> {
    const running = this.hub.learning.runs(5).find((r) => r.status === "running");
    if (running) {
      if (Date.now() - running.createdAt < 30 * 60_000) {
        if (trigger === "manual") throw new Error("A review is already running.");
        return running.id;
      }
      this.hub.learning.finishRun(running.id, { ok: false, error: "Timed out." });
    }
    if (trigger === "nightly" && this.hub.learning.pendingSignals() === 0) return "";
    const runId = crypto.randomUUID().slice(0, 12);
    this.hub.learning.startRun(runId, trigger);
    try {
      const reflector = await this.hub.subAgent(Reflector, `reflect-${runId}`);
      this.hub.learning.setWorkflow(runId, await reflector.begin(runId));
    } catch (err) {
      this.hub.learning.finishRun(runId, { ok: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
    void this.#forgetOldReflectors().catch(() => {});
    return runId;
  }

  /** Each run has its own Reflector conversation; keep the last few for debugging. */
  async #forgetOldReflectors() {
    for (const r of this.hub.learning.runs(50).slice(5)) {
      if (r.status !== "running" && this.hub.hasSubAgent(Reflector, `reflect-${r.id}`)) await this.hub.deleteSubAgent(Reflector, `reflect-${r.id}`);
    }
  }

  /** For the Reflector's `collect` step. */
  async collectReflection(): Promise<ReflectionInput & { upTo: number }> {
    const { signals, toolStats, upTo } = this.hub.learning.unreflected();
    return {
      signals,
      toolStats,
      upTo,
      rules: this.hub.learning.activeRules(),
      memory: await new D1BlockProvider(this.env, this.hub.name, "memory").get(),
      skills: this.hub.skillStore.active().map((s) => ({ name: s.name, description: s.draft.description, version: s.version })),
    };
  }

  /** For the Reflector: the current approved draft of a skill, or null. */
  async reflectionSkillDraft(name: string): Promise<SkillDraft | null> {
    return this.hub.skillStore.current(name)?.draft ?? null;
  }

  /**
   * A skill fix from reflection. It becomes a Skill Forge proposal only when it keeps every
   * existing fixture, keeps the same permissions, and all fixtures (old and new) pass.
   */
  async proposeSkillPatch(runId: string, name: string, input: SkillDraft, note: string, why: string, evidence: number[]): Promise<void> {
    const id = `${runId}:skill:${name}`;
    if (this.hub.learning.proposal(id)) return; // a retried step
    const cited = this.hub.learning.signalsById(evidence);
    const fail = (error: string, report?: TestReport) =>
      this.hub.learning.addProposal({ id, runId, type: "skill_patch", status: "failed", payload: { skill: name, error, ...(report ? { passed: report.passed, failed: report.failed } : {}) }, why, evidence: cited });
    const current = this.hub.skillStore.current(name);
    if (!current) return fail("the skill is no longer in use");
    let draft: SkillDraft;
    try {
      draft = checkDraft({ ...input, name, allowedHosts: current.draft.allowedHosts, secrets: current.draft.secrets });
    } catch (err) {
      console.warn("[learning] unusable fix", JSON.stringify({ runId, skill: name, error: String(err) }));
      return fail("the new version wasn't usable");
    }
    const kept = current.draft.fixtures.every((f) =>
      draft.fixtures.some((g) => g.script === f.script && JSON.stringify(g.input) === JSON.stringify(f.input) && JSON.stringify(g.expect) === JSON.stringify(f.expect) && Boolean(g.expectError) === Boolean(f.expectError)),
    );
    if (!kept) return fail("the new version left out one of the skill's tests");
    if (draft.fixtures.length <= current.draft.fixtures.length) return fail("the new version had no test for the problem");
    const report = await this.hub.forge.testDraft(draft);
    // Without its secrets a test that needs one can't pass: the owner runs those from the Skills page.
    if (report.failed && !report.withoutSecrets) return fail(`the new version failed ${report.failed} of ${report.results.length} tests`, report);
    const row = this.hub.skillStore.addVersion(draft, report, "reflection", note);
    this.hub.learning.addProposal({ id, runId, type: "skill_patch", payload: { skill: name, version: row.version, passed: report.passed, note, ...(report.failed ? { needsSecrets: true } : {}) }, why, evidence: cited });
  }

  /** The Reflector's `save` step: store proposals, mark what was read, end the run. */
  async saveReflection(
    runId: string,
    out: {
      rules: { text: string; why: string; evidence: number[] }[];
      memoryRemovals: { line: string; why: string; evidence: number[] }[];
      summary: string;
      readIds: number[];
      upTo: number;
    },
  ): Promise<{ proposals: number }> {
    const known = new Set(this.hub.learning.rules().map((r) => r.text.toLowerCase()));
    out.rules.forEach((r, i) => {
      const text = r.text.replace(/\s+/g, " ").trim().slice(0, MAX_RULE_CHARS);
      if (!text || known.has(text.toLowerCase())) return;
      this.hub.learning.addProposal({ id: `${runId}:rule:${i}`, runId, type: "rule", payload: { text }, why: r.why, evidence: this.hub.learning.signalsById(r.evidence) });
    });
    out.memoryRemovals.forEach((m, i) => {
      if (!m.line.trim()) return;
      this.hub.learning.addProposal({ id: `${runId}:memory:${i}`, runId, type: "memory_prune", payload: { line: m.line.trim() }, why: m.why, evidence: this.hub.learning.signalsById(m.evidence) });
    });
    this.hub.learning.markReflected(out.readIds, out.upTo);
    const proposals = this.#waiting(runId);
    if (this.hub.learning.finishRun(runId, { ok: true, signals: out.readIds.length, summary: asSuggestions(out.summary, proposals) }) && proposals) {
      await this.sendReviewNotice({ runId }).catch((err) => console.warn("[learning] notice failed", JSON.stringify({ runId, error: String(err) })));
    }
    this.hub.refresh();
    return { proposals };
  }

  /** Suggestions of a run the owner hasn't decided on yet. */
  #waiting(runId: string): number {
    return this.hub.learning.proposals(500).filter((p) => p.runId === runId && p.status === "proposed").length;
  }

  /**
   * Tell the owner about a review's suggestions, in Main and on their devices. "Review now" tells
   * them at once. The nightly one is held until 08:00 their time: this schedules itself for then,
   * and looks again when it runs, as the timezone may have changed and the owner may have already
   * dealt with the suggestions.
   */
  async sendReviewNotice({ runId }: { runId: string }, now = Date.now()): Promise<void> {
    const run = this.hub.learning.run(runId);
    const waiting = this.#waiting(runId);
    if (!run || !waiting) return;
    const at = run.trigger === "nightly" ? laterThisMorning(NOTICE_HOUR, await this.hub.ownerTimezone(), now) : null;
    if (at !== null) {
      await this.hub.schedule(new Date(at), "sendReviewNotice", { runId });
      return;
    }
    await this.hub.notifyOwner(`${await this.hub.assistantName()} has ${waiting} suggestion${waiting === 1 ? "" : "s"} for you to approve or reject in Learned.\n\n${run.summary ?? ""}`.trim(), { prefer: "web" });
  }

  /** From the Reflector when the workflow fails. */
  async failReflection(runId: string, error: string): Promise<void> {
    if (this.hub.learning.finishRun(runId, { ok: false, error })) console.warn("[learning] reflection failed", JSON.stringify({ runId, error }));
  }

  async learningOverview(): Promise<{ proposals: ProposalView[]; rules: RuleView[]; runs: RunView[]; pendingSignals: number }> {
    await this.#settleStuckReflection();
    return {
      proposals: this.hub.learning.proposals(),
      rules: this.hub.learning.rules(),
      runs: this.hub.learning.runs(10).map(({ workflowId: _w, ...r }) => ({ ...r, error: r.error && plainReviewError(r.error) })),
      pendingSignals: this.hub.learning.pendingSignals(),
    };
  }

  /** A run still "running" after 20 minutes: ask its workflow how it ended. */
  async #settleStuckReflection() {
    for (const r of this.hub.learning.runs(5)) {
      if (r.status !== "running" || !r.workflowId || Date.now() - r.createdAt < 20 * 60_000) continue;
      try {
        const st = await (await this.hub.subAgent(Reflector, `reflect-${r.id}`)).workflowState(r.workflowId);
        if (st.status === "errored" || st.status === "terminated") this.hub.learning.finishRun(r.id, { ok: false, error: st.error ?? `The review ${st.status}.` });
      } catch (err) {
        console.warn("[learning] could not check", JSON.stringify({ id: r.id, error: String(err) }));
      }
    }
  }

  /** Approve a proposal; a rule may be edited first. */
  async approveProposal(id: string, editedText?: string): Promise<void> {
    const p = this.hub.learning.proposal(id);
    if (!p || p.status !== "proposed") throw new Error("That suggestion is not waiting for review.");
    if (p.type === "rule") {
      this.hub.learning.addRule(editedText?.trim() || String(p.payload.text), { source: "reflection", proposalId: p.id, runId: p.runId, why: p.why, evidence: p.evidence });
    } else if (p.type === "memory_prune") {
      // Recorded in the memory timeline as a change from the nightly review (which the owner approved).
      const memory = new D1BlockProvider(this.env, this.hub.name, "memory", "review");
      const next = removeMemoryLine((await memory.get()) ?? "", String(p.payload.line));
      if (next === null) throw new Error("That line is no longer in memory.");
      await memory.set(next);
    } else {
      this.hub.skillStore.approve(String(p.payload.skill), Number(p.payload.version));
    }
    this.hub.learning.decide(id, "approved");
  }

  async rejectProposal(id: string): Promise<void> {
    const p = this.hub.learning.proposal(id);
    if (!p || p.status !== "proposed") return;
    if (p.type === "skill_patch") {
      try {
        this.hub.skillStore.reject(String(p.payload.skill), Number(p.payload.version));
      } catch {
        // Already decided on the Skills page.
      }
    }
    this.hub.learning.decide(id, "rejected");
  }

  async addRule(text: string): Promise<RuleView> {
    return this.hub.learning.addRule(text, { source: "owner" });
  }

  async updateRule(id: string, text: string): Promise<void> {
    this.hub.learning.updateRule(id, text);
  }

  async setRuleActive(id: string, active: boolean): Promise<void> {
    this.hub.learning.setRuleActive(id, active);
  }

  async deleteRule(id: string): Promise<void> {
    this.hub.learning.deleteRule(id);
  }

  /** For chats' "learned rules" context block. */
  async learnedRules(): Promise<string | null> {
    return renderRules(this.hub.learning.activeRules());
  }
}
