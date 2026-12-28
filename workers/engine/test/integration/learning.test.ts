import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { beforeAll, describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";
import type { SkillDraft } from "../../src/skills/forge";

// What Pilot Learned on the hub: signals, what a review reads and marks, proposals, rules,
// memory removal and tested skill fixes. The model steps of the workflow are not run here.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));

beforeAll(async () => {
  await createDb(env.DB)
    .insert(schema.user)
    .values(["learn-a", "learn-b", "learn-c", "learn-d", "learn-e", "learn-f", "learn-g"].map((id) => ({ id, name: id, email: `${id}@nuxpilot.test` })))
    .onConflictDoNothing();
});

const save = (hub: Hub, runId: string, over: Partial<Parameters<Hub["saveReflection"]>[1]> = {}) =>
  hub.saveReflection(runId, { rules: [], memoryRemovals: [], summary: "s", readIds: [], upTo: 0, ...over });

describe("signals and reviews", () => {
  it("reads interesting signals, counts tool use, and marks exactly what it read", async () => {
    await inHub("learn-a", async (hub) => {
      await hub.recordSignal({ kind: "tool_ok", chatId: "c", tool: "web_fetch" });
      await hub.recordSignal({ kind: "tool_error", chatId: "c", tool: "web_fetch", detail: { error: "403" } });
      await hub.recordSignal({ kind: "correction", chatId: "c", detail: { owner: "No, in GBP" } });
      await hub.recordFeedback("gone-chat", "m1", -1, "too long");

      const input = await hub.collectReflection();
      expect(input.signals.map((s) => s.kind)).toEqual(["tool_error", "correction", "feedback_down"]);
      expect(input.signals[2]!.detail).toEqual({ comment: "too long" });
      expect(input.toolStats).toEqual([{ tool: "web_fetch", ok: 1, failed: 1 }]);
      expect((await hub.learningOverview()).pendingSignals).toBe(3);

      // A signal that arrives after the review read is left for the next one.
      await hub.recordSignal({ kind: "tool_error", chatId: "c", tool: "browser", detail: { error: "timeout" } });
      hub.learning.startRun("r1", "manual");
      await save(hub, "r1", { readIds: input.signals.map((s) => s.id), upTo: input.upTo, summary: "Looked at 3." });
      const next = await hub.collectReflection();
      expect(next.signals.map((s) => s.tool)).toEqual(["browser"]);
      expect(next.toolStats).toEqual([{ tool: "browser", ok: 0, failed: 1 }]);
      const [run] = (await hub.learningOverview()).runs;
      expect(run).toMatchObject({ id: "r1", status: "done", signals: 3, summary: "Looked at 3." });
    });
  });

  it("skips the nightly review when there is nothing new, and runs one at a time", async () => {
    await inHub("learn-b", async (hub) => {
      expect(await hub.startReflection("nightly")).toBe("");
      hub.learning.startRun("busy", "manual");
      await expect(hub.startReflection("manual")).rejects.toThrow(/already running/);
    });
  });
});

describe("when the owner hears about a review", () => {
  const rule = { text: "Give prices in GBP.", why: "You asked twice.", evidence: [] };
  const held = async (hub: Hub) => (await hub.listSchedules()).filter((s) => s.callback === "sendReviewNotice");
  /** A timezone where it is now the given hour, so the test holds whenever it runs. */
  const zoneAtHour = (hour: number) => {
    let ahead = (hour - new Date().getUTCHours() + 24) % 24;
    if (ahead > 14) ahead -= 24;
    return ahead === 0 ? "Etc/GMT" : `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
  };
  const recordNotices = (hub: Hub) => {
    const sent: string[] = [];
    hub.notifyOwner = async (text) => {
      sent.push(text);
      return { web: true, messenger: null, problems: [] };
    };
    return sent;
  };

  it("holds the nightly notice until 08:00, tells at once after Review now, and never holds a reminder", async () => {
    await inHub("learn-e", async (hub) => {
      const sent = recordNotices(hub);
      await hub.setTimezone(zoneAtHour(3));

      hub.learning.startRun("night", "nightly");
      await save(hub, "night", { rules: [rule], summary: "Web search isn't working." });
      expect(sent).toEqual([]);
      const timers = await held(hub);
      expect(timers).toHaveLength(1);
      const wait = timers[0]!.time * 1000 - Date.now();
      expect(wait).toBeGreaterThan(4 * 3_600_000 - 60_000);
      expect(wait).toBeLessThanOrEqual(5 * 3_600_000);

      // Same hour of the night: these are not held.
      hub.learning.startRun("asked", "manual");
      await save(hub, "asked", { rules: [rule], summary: "Asked for." });
      expect(sent).toEqual([expect.stringMatching(/has 1 suggestion for you to approve or reject in Learned\.\n\nAsked for\./)]);
      const task = await hub.createTask({ title: "Pills", kind: "reminder", body: "Take the pills", repeat: "every day at 03:30" });
      await hub.runTask(task.id, "k1");
      expect(sent[1]).toBe("Reminder: Take the pills");

      // Morning comes: the held notice goes out.
      await hub.setTimezone(zoneAtHour(8));
      await hub.sendReviewNotice({ runId: "night" });
      expect(sent[2]).toMatch(/has 1 suggestion for you to approve or reject in Learned\.\n\nWeb search isn't working\./);
    });
  });

  it("never says a suggestion is already in place", async () => {
    await inHub("learn-g", async (hub) => {
      const sent = recordNotices(hub);
      hub.learning.startRun("claims", "manual");
      await save(hub, "claims", { rules: [rule], summary: "You asked for prices in GBP. I've noted that as a standing rule." });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("You asked for prices in GBP. I have a suggestion for you: approve it in Learned if you want it.");
      expect((await hub.learningOverview()).runs[0]!.summary).not.toContain("noted");
    });
  });

  it("says nothing in the morning when the suggestions are already dealt with", async () => {
    await inHub("learn-f", async (hub) => {
      const sent = recordNotices(hub);
      await hub.setTimezone(zoneAtHour(3));
      hub.learning.startRun("night", "nightly");
      await save(hub, "night", { rules: [rule] });
      await hub.rejectProposal("night:rule:0");
      await hub.setTimezone(zoneAtHour(8));
      await hub.sendReviewNotice({ runId: "night" });
      expect(sent).toEqual([]);

      // A failed review is explained in plain words; the raw error stays in the store.
      hub.learning.startRun("broken", "nightly");
      await hub.failReflection("broken", "TypeError: x is not a function");
      const run = (await hub.learningOverview()).runs.find((r) => r.id === "broken")!;
      expect(run.error).toMatch(/^The review didn't finish/);
      expect(hub.learning.run("broken")!.error).toContain("TypeError");
    });
  });
});

describe("proposals and rules", () => {
  it("stores rule and memory proposals once, and applies them on approval", async () => {
    await inHub("learn-c", async (hub) => {
      await createDb(env.DB).insert(schema.memoryBlocks).values({ userId: "learn-c", label: "memory", content: "- lives in Leeds\n- likes tea" });
      await hub.recordSignal({ kind: "correction", chatId: "c", detail: { owner: "I moved to York" } });
      const [sig] = (await hub.collectReflection()).signals;
      hub.learning.startRun("r2", "manual");
      const out = {
        rules: [{ text: "Give prices in GBP.", why: "You asked twice.", evidence: [sig!.id, 999] }],
        memoryRemovals: [{ line: "- lives in Leeds", why: "You moved.", evidence: [sig!.id] }],
        readIds: [sig!.id],
      };
      expect(await save(hub, "r2", out)).toEqual({ proposals: 2 });
      // A retried save step adds nothing.
      await save(hub, "r2", out);
      const { proposals } = await hub.learningOverview();
      expect(proposals).toHaveLength(2);
      const rule = proposals.find((p) => p.type === "rule")!;
      expect(rule.evidence.map((e) => e.id)).toEqual([sig!.id]);

      await hub.approveProposal(rule.id, "Give prices in GBP unless asked otherwise.");
      expect(await hub.learnedRules()).toBe("1. Give prices in GBP unless asked otherwise.");
      const [learned] = (await hub.learningOverview()).rules;
      expect(learned!.provenance).toMatchObject({ source: "reflection", proposalId: rule.id, why: "You asked twice." });

      const prune = proposals.find((p) => p.type === "memory_prune")!;
      await hub.approveProposal(prune.id);
      const block = await createDb(env.DB).query.memoryBlocks.findFirst({ where: (m, { eq }) => eq(m.userId, "learn-c") });
      expect(block!.content).toBe("- likes tea");
      await expect(hub.approveProposal(prune.id)).rejects.toThrow(/not waiting/);

      // A rule already learned is not proposed again.
      hub.learning.startRun("r3", "manual");
      expect(await save(hub, "r3", { rules: [{ text: "give prices in gbp unless asked otherwise.", why: "", evidence: [] }] })).toEqual({ proposals: 0 });

      await hub.setRuleActive(learned!.id, false);
      expect(await hub.learnedRules()).toBeNull();
      const own = await hub.addRule("  Reply in British English. ");
      expect(own).toMatchObject({ text: "Reply in British English.", provenance: { source: "owner" } });
      await hub.deleteRule(own.id);
      await expect(hub.addRule(" ")).rejects.toThrow(/empty/);
    });
  });
});

const SKILL = (over: Partial<SkillDraft> = {}): SkillDraft => ({
  name: "shout",
  description: "Turn text into upper case when the owner wants something shouted.",
  instructions: "Run scripts/shout.js with { text }.",
  scripts: [{ path: "scripts/shout.js", content: "export default async function run(i) { return { text: i.text.toUpperCase() }; }" }],
  references: [],
  allowedHosts: [],
  secrets: [],
  fixtures: [{ name: "hello", script: "scripts/shout.js", input: { text: "hi" }, expect: { text: "HI" } }],
  ...over,
});

describe("skill fixes", () => {
  it("only proposes a fix that keeps the old fixtures, adds one, and passes them all", async () => {
    await inHub("learn-d", async (hub) => {
      await hub.proposeSkill(SKILL(), null);
      await hub.approveSkill("shout", 1);
      await hub.recordSignal({ kind: "skill_error", chatId: "c", tool: "run_skill_script", skill: "shout", detail: { error: "Cannot read properties of undefined" } });
      const [sig] = (await hub.collectReflection()).signals;
      hub.learning.startRun("r4", "manual");
      const fixed = "export default async function run(i) { return { text: String(i.text ?? '').toUpperCase() }; }";
      const missing = { name: "missing", script: "scripts/shout.js", input: {}, expect: { text: "" } };

      // Dropped the old fixture.
      await hub.proposeSkillPatch("r4", "shout", SKILL({ scripts: [{ path: "scripts/shout.js", content: fixed }], fixtures: [missing] }), "n", "p", [sig!.id]);
      expect(hub.learning.proposal("r4:skill:shout")).toMatchObject({ status: "failed", payload: { error: expect.stringMatching(/left out one of the skill's tests/) } });

      // Kept it and added one, but the code is still broken: the new fixture fails.
      hub.learning.startRun("r5", "manual");
      await hub.proposeSkillPatch("r5", "shout", SKILL({ fixtures: [...SKILL().fixtures, missing] }), "n", "p", []);
      expect(hub.learning.proposal("r5:skill:shout")).toMatchObject({ status: "failed", payload: { failed: 1 } });

      // A real fix: tested, stored as a Skill Forge version, approved from the inbox.
      hub.learning.startRun("r6", "manual");
      await hub.proposeSkillPatch("r6", "shout", SKILL({ scripts: [{ path: "scripts/shout.js", content: fixed }], fixtures: [...SKILL().fixtures, missing], allowedHosts: [] }), "handle missing text", "crashes without text", [sig!.id]);
      const p = hub.learning.proposal("r6:skill:shout")!;
      expect(p).toMatchObject({ status: "proposed", payload: { skill: "shout", passed: 2, note: "handle missing text" } });
      const version = Number(p.payload.version);
      expect((await hub.skillDetail("shout", version)).createdBy).toBe("reflection");
      // Retried step: no second version.
      await hub.proposeSkillPatch("r6", "shout", SKILL(), "x", "x", []);
      expect((await hub.listSkills())[0]!.versions).toHaveLength(version);

      await hub.approveProposal(p.id);
      expect(await hub.runForgeScript("shout", "scripts/shout.js", {})).toEqual({ text: "" });
    });
  });
});
