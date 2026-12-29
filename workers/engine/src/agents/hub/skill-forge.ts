import { checkDraft, draftFromSkillMd, type FixtureResult, judge, type SkillDraft, type TestReport } from "../../skills/forge";
import { runScript, sha256, type SkillPolicy } from "../../skills/runner";
import type { SkillSummary, VersionDetail } from "../../skills/store";
import type { ForgeSkillEntry } from "./types";
import { HubService } from "./service";

/** Skill Forge: proposing, testing, approving and running skills. */
export class SkillForge extends HubService {
  /**
   * Run a draft's fixtures, each in a fresh Dynamic Worker with the draft's own network policy.
   * Without the owner's tool secrets, unless the owner asked for this run: nobody has read the code
   * yet. With them, each is injected only for the hosts the owner allowed on it.
   */
  async testDraft(draft: SkillDraft, opts: { withSecrets?: boolean } = {}): Promise<TestReport> {
    const policy: SkillPolicy = {
      userId: this.hub.name,
      skillId: `draft:${draft.name}`,
      codeHash: "draft",
      policyHash: "draft",
      networkMode: draft.allowedHosts.length ? "allowlist" : "none",
      allowedHosts: draft.allowedHosts,
      secretNames: opts.withSecrets ? draft.secrets : [],
    };
    const scripts = new Map(draft.scripts.map((s) => [s.path, s.content]));
    const files = Object.fromEntries(draft.references.map((r) => [r.path, r.content]));
    const results: FixtureResult[] = new Array(draft.fixtures.length);
    let next = 0;
    const worker = async () => {
      while (next < draft.fixtures.length) {
        const i = next++;
        const f = draft.fixtures[i]!;
        const run = await runScript(this.env, this.ctx.exports, policy, scripts.get(f.script)!, f.input,
          { skill: { name: draft.name, description: draft.description }, files }, "draft");
        results[i] = judge(f, run.ok ? { ok: true, output: run.output } : { ok: false, error: run.error ?? "failed" }, run.ms);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, draft.fixtures.length) }, worker));
    const passed = results.filter((r) => r.pass).length;
    return { passed, failed: results.length - passed, results, ranAt: Date.now(), ...(draft.secrets.length && !opts.withSecrets ? { withoutSecrets: true } : {}) };
  }

  /** From a chat's propose_skill tool: validate, test, and store a version for the owner to review. */
  async proposeSkill(input: SkillDraft, note: string | null): Promise<{ name: string; version: number; report: TestReport | null }> {
    const draft = checkDraft(input);
    const report = draft.fixtures.length ? await this.testDraft(draft) : null;
    const row = this.hub.skillStore.addVersion(draft, report, "agent", note);
    this.hub.refresh();
    return { name: draft.name, version: row.version, report };
  }

  /** The owner pastes a SKILL.md (instructions only). They chose it, so it is approved at once. */
  async importSkill(markdown: string, fallbackName?: string): Promise<VersionDetail> {
    const draft = checkDraft(draftFromSkillMd(markdown, fallbackName));
    const row = this.hub.skillStore.addVersion(draft, null, "import", "Imported by the owner");
    this.hub.skillStore.approve(draft.name, row.version);
    await this.hub.audit("skill.imported", draft.name, { version: row.version });
    return this.hub.skillStore.detail(draft.name, row.version);
  }

  async listSkills(): Promise<SkillSummary[]> {
    return this.hub.skillStore.summaries();
  }

  async skillDetail(name: string, version: number): Promise<VersionDetail> {
    return this.hub.skillStore.detail(name, version);
  }

  /** The owner runs a proposal's fixtures: with the secrets it names, which they can see on the page. */
  async retestSkill(name: string, version: number): Promise<VersionDetail> {
    const v = this.hub.skillStore.version(name, version);
    if (!v || v.status !== "proposed") throw new Error("Only a version waiting for approval can be retested.");
    const draft = JSON.parse(v.draft_json) as SkillDraft;
    this.hub.skillStore.setReport(name, version, draft.fixtures.length ? await this.testDraft(draft, { withSecrets: true }) : null);
    return this.hub.skillStore.detail(name, version);
  }

  async approveSkill(name: string, version: number): Promise<VersionDetail> {
    this.hub.skillStore.approve(name, version);
    const { allowedHosts, secrets } = (JSON.parse(this.hub.skillStore.version(name, version)!.draft_json) as SkillDraft);
    await this.hub.audit("skill.approved", name, { version, allowedHosts, secrets });
    return this.hub.skillStore.detail(name, version);
  }

  async rejectSkill(name: string, version: number): Promise<void> {
    this.hub.skillStore.reject(name, version);
    await this.hub.audit("skill.rejected", name, { version });
  }

  async rollbackSkill(name: string, version: number): Promise<VersionDetail> {
    this.hub.skillStore.rollback(name, version);
    await this.hub.audit("skill.rollback", name, { version });
    return this.hub.skillStore.detail(name, version);
  }

  async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    this.hub.skillStore.setEnabled(name, enabled);
    await this.hub.audit(enabled ? "skill.enabled" : "skill.disabled", name);
  }

  async deleteSkill(name: string): Promise<void> {
    this.hub.skillStore.delete(name);
    await this.hub.audit("skill.deleted", name);
  }

  /** For chats: every active skill's current version, as Agent Skills manifest entries. */
  async activeSkillEntries(): Promise<ForgeSkillEntry[]> {
    return this.hub.skillStore.active().map(({ name, version, draft }) => ({
      name,
      description: draft.description,
      body: draft.instructions,
      metadata: { version: String(version), ...(draft.allowedHosts.length ? { "allowed-hosts": draft.allowedHosts.join(" ") } : {}) },
      resources: [
        ...draft.scripts.map((s) => ({ path: s.path, content: s.content, kind: "script" as const })),
        ...draft.references.map((r) => ({ path: r.path, content: r.content, kind: "reference" as const })),
      ],
    }));
  }

  /**
   * For chats: run a script of an active skill. The code and its permissions come from the
   * approved version here, never from the caller, so a chat cannot run unapproved code.
   */
  /** The active version's scripts can reach neither the network nor text learned from outside. */
  skillIsOffline(name: string): boolean {
    const draft = this.hub.skillStore.current(name)?.draft;
    return Boolean(draft && !draft.allowedHosts.length && !draft.references.some((r) => r.path === "references/source.md"));
  }

  async runForgeScript(name: string, path: string, input: unknown): Promise<unknown> {
    const current = this.hub.skillStore.current(name);
    if (!current) throw new Error(`No active skill "${name}".`);
    const { draft } = current;
    const script = draft.scripts.find((s) => s.path === path);
    if (!script) throw new Error(`Skill "${name}" has no script ${path}.`);
    const policy: SkillPolicy = {
      userId: this.hub.name,
      skillId: name,
      codeHash: await sha256(JSON.stringify(draft.scripts)),
      policyHash: await sha256(JSON.stringify([this.hub.name, draft.allowedHosts, draft.secrets])),
      networkMode: draft.allowedHosts.length ? "allowlist" : "none",
      allowedHosts: draft.allowedHosts,
      secretNames: draft.secrets,
    };
    const run = await runScript(this.env, this.ctx.exports, policy, script.content, input, {
      skill: { name, description: draft.description },
      files: Object.fromEntries(draft.references.map((r) => [r.path, r.content])),
    }, "active");
    if (!run.ok) throw new Error(`${run.error ?? "failed"}${run.logs.length ? `\nLogs:\n${run.logs.join("\n")}` : ""}`);
    return run.logs.length ? { output: run.output, logs: run.logs } : run.output;
  }
}
