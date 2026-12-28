import { ThinkWorkflow, type ThinkWorkflowStep } from "@cloudflare/think/workflows";
import type { AgentWorkflowEvent } from "agents/workflows";
import type { Reflector } from "../agents/reflector";
import type { SkillDraft } from "../skills/forge";
import { promptStep } from "../structured-step";
import { applyPatch, patchPrompt, patchSchema, type ReflectionInput, triagePrompt, triageSchema } from "./reflect";

export interface ReflectionParams {
  runId: string;
}

export interface ReflectionResult {
  signals: number;
  proposals: number;
  summary: string;
}

/** At most this many skill fixes per run: each is a model turn plus a sandboxed test run. */
const MAX_SKILL_FIXES = 3;

/**
 * Nightly reflection ("What Pilot Learned"): collect the signals since the last run → one model
 * turn proposes rules, memory removals and skill fixes → each skill fix is drafted and tested by
 * the Skill Forge (it must pass the old fixtures and its new ones) → proposals are saved for the
 * owner and exactly the signals read are marked reflected. Model steps are durable
 * `step.prompt()` turns in the run's `Reflector` facet; everything else is `step.do()`.
 */
export class ReflectionWorkflow extends ThinkWorkflow<Reflector, ReflectionParams> {
  async run(event: AgentWorkflowEvent<ReflectionParams>, step: ThinkWorkflowStep): Promise<ReflectionResult> {
    const { runId } = event.payload;
    // Typed by hand: RPC stub types turn the signals' free-form `detail` into never.
    const input = (await step.do("collect", async () => (await this.agent.collect()) as never)) as ReflectionInput & { upTo: number };

    if (!input.signals.length) {
      const summary = "Nothing new to review.";
      await step.do("save", async () => {
        await this.agent.save(runId, { rules: [], memoryRemovals: [], summary, readIds: [], upTo: input.upTo });
      });
      return { signals: 0, proposals: 0, summary };
    }

    const triage = await promptStep(step, "triage", { prompt: triagePrompt(input), output: triageSchema, timeout: "20 minutes" });
    const known = new Set(input.signals.map((s) => s.id));
    const cited = (ids: number[]) => ids.filter((id) => known.has(id));

    let patches = 0;
    const seen = new Set<string>();
    for (const fix of triage.skillFixes) {
      if (patches >= MAX_SKILL_FIXES || seen.has(fix.skill)) continue;
      seen.add(fix.skill);
      const draft = (await step.do(`skill-${fix.skill}`, async () => (await this.agent.skillDraft(fix.skill)) as never)) as SkillDraft | null;
      if (!draft) continue;
      patches++;
      const evidence = input.signals.filter((s) => cited(fix.evidence).includes(s.id));
      const patch = await promptStep(step, "patch", {
        key: fix.skill,
        prompt: patchPrompt(draft, fix.problem, evidence),
        output: patchSchema,
        timeout: "20 minutes",
      });
      await step.do(`test-${fix.skill}`, async () =>
        this.agent.proposePatch(runId, fix.skill, applyPatch(draft, patch) as never, patch.note, fix.why, cited(fix.evidence)),
      );
    }

    const proposals = await step.do("save", async () => {
      const r = await this.agent.save(runId, {
        rules: triage.rules.map((r) => ({ ...r, evidence: cited(r.evidence) })),
        memoryRemovals: triage.memoryRemovals.map((m) => ({ ...m, evidence: cited(m.evidence) })),
        summary: triage.summary,
        readIds: input.signals.map((s) => s.id),
        upTo: input.upTo,
      });
      return r.proposals;
    });
    return { signals: input.signals.length, proposals, summary: triage.summary };
  }
}
