import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { credentialAad, seal } from "@nuxpilot/crypto";
import { createDb, schema } from "@nuxpilot/db";
import { describe, expect, it, vi } from "vitest";
import type { Hub } from "../../src/agents/hub";
import type { SkillDraft } from "../../src/skills/forge";

// Skill Forge on the hub: proposals tested in real Dynamic Workers (Miniflare's loader), owner
// review, and what chats see and run. Writing a skill with a model is not covered here.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));

const draft = (code: string, over: Partial<SkillDraft> = {}): SkillDraft => ({
  name: "shout",
  description: "Turn text into upper case when the owner wants something shouted.",
  instructions: "Run scripts/shout.js with { text }.",
  scripts: [{ path: "scripts/shout.js", content: code }],
  references: [{ path: "references/note.md", content: "Be loud." }],
  allowedHosts: [],
  secrets: [],
  fixtures: [
    { name: "hello", script: "scripts/shout.js", input: { text: "hi" }, expect: { text: "HI" } },
    { name: "empty", script: "scripts/shout.js", input: { text: "" }, expectError: true },
  ],
  ...over,
});

const GOOD = `export default async function run(input, ctx) {
  if (!input.text) throw new Error("text is empty");
  ctx.log("note", ctx.files["references/note.md"]);
  return { text: input.text.toUpperCase() };
}`;
const BAD = `export default async function run(input) { return { text: input.text }; }`;

describe("skill forge", () => {
  it("tests proposals in a sandbox and only approves passing ones", async () => {
    await inHub("forge-a", async (hub) => {
      const bad = await hub.proposeSkill(draft(BAD), "first try");
      expect(bad.version).toBe(1);
      expect(bad.report).toMatchObject({ passed: 0, failed: 2 });
      await expect(hub.approveSkill("shout", 1)).rejects.toThrow(/tests fail/);

      const good = await hub.proposeSkill(draft(GOOD), "fixed");
      expect(good).toMatchObject({ version: 2, report: { passed: 2, failed: 0 } });
      // The newer proposal replaces the older pending one.
      expect((await hub.skillDetail("shout", 1)).status).toBe("superseded");
      expect(await hub.activeSkillEntries()).toEqual([]);

      const detail = await hub.approveSkill("shout", 2);
      expect(detail).toMatchObject({ status: "approved", isCurrent: true });
      const [entry] = await hub.activeSkillEntries();
      expect(entry).toMatchObject({ name: "shout", body: "Run scripts/shout.js with { text }.", metadata: { version: "2" } });
      expect(entry!.resources.map((r) => [r.path, r.kind])).toEqual([["scripts/shout.js", "script"], ["references/note.md", "reference"]]);

      expect(await hub.runForgeScript("shout", "scripts/shout.js", { text: "yo" })).toEqual({ output: { text: "YO" }, logs: ["note Be loud."] });
      await expect(hub.runForgeScript("shout", "scripts/shout.js", { text: "" })).rejects.toThrow(/text is empty/);
      await expect(hub.runForgeScript("shout", "scripts/nope.js", {})).rejects.toThrow(/no script/);
    });
  });

  it("tests a proposal without the owner's secrets until the owner runs the tests", async () => {
    const uid = "forge-secrets";
    const db = createDb(env.DB);
    await db.insert(schema.user).values({ id: uid, name: uid, email: `${uid}@nuxpilot.test` }).onConflictDoNothing();
    await db.insert(schema.credentials).values({
      id: "cred-1", userId: uid, name: "API_KEY", kind: "tool", headerName: "x-key", headerPrefix: null, allowedHostsJson: '["api.test.com"]', hint: "…ue",
      ...(await seal(env as never, "real-value", credentialAad(uid, "cred-1"))),
    });
    const sent: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      const key = new Headers(init.headers).get("x-key");
      sent.push(key);
      return new Response("{}", { status: key ? 200 : 401 });
    });
    try {
      await inHub(uid, async (hub) => {
        const code = `export default async function run() { return { status: (await fetch("https://api.test.com/")).status }; }`;
        const r = await hub.proposeSkill(draft(code, { allowedHosts: ["api.test.com"], secrets: ["API_KEY"], fixtures: [{ name: "ok", script: "scripts/shout.js", input: {}, expect: { status: 200 } }] }), null);
        expect(sent).toEqual([null]);
        expect(r.report).toMatchObject({ failed: 1, withoutSecrets: true });
        const again = await hub.retestSkill("shout", 1);
        expect(sent).toEqual([null, "real-value"]);
        expect(again.report).toMatchObject({ passed: 1, failed: 0 });
        expect(again.report).not.toHaveProperty("withoutSecrets");
        await hub.approveSkill("shout", 1);
      });
    } finally {
      vi.unstubAllGlobals();
    }
    const log = await db.query.auditLog.findMany();
    expect(log.find((l) => l.userId === uid && l.action === "skill.approved")).toMatchObject({ target: "shout", detailJson: expect.stringContaining("API_KEY") });
  });

  it("diffs against the current version and rolls back", async () => {
    await inHub("forge-b", async (hub) => {
      await hub.proposeSkill(draft(GOOD), null);
      await hub.approveSkill("shout", 1);
      const v2 = draft(GOOD.replace("toUpperCase()", 'toUpperCase() + "!"'), {
        fixtures: [
          { name: "hello", script: "scripts/shout.js", input: { text: "hi" }, expect: { text: "HI!" } },
        ],
      });
      await hub.proposeSkill(v2, "add a bang");
      const d = await hub.skillDetail("shout", 2);
      expect(d.comparedTo).toBe(1);
      const script = d.diff.find((f) => f.path === "scripts/shout.js")!;
      expect(script.changed).toBe(true);
      expect(script.lines.filter((l) => l.op !== " ").map((l) => l.op)).toEqual(["-", "+"]);
      expect(d.diff.find((f) => f.path === "SKILL.md")!.changed).toBe(false);

      await hub.approveSkill("shout", 2);
      expect(await hub.runForgeScript("shout", "scripts/shout.js", { text: "a" })).toMatchObject({ output: { text: "A!" } });
      await hub.rollbackSkill("shout", 1);
      expect(await hub.runForgeScript("shout", "scripts/shout.js", { text: "a" })).toMatchObject({ output: { text: "A" } });

      await hub.setSkillEnabled("shout", false);
      expect(await hub.activeSkillEntries()).toEqual([]);
      await expect(hub.runForgeScript("shout", "scripts/shout.js", { text: "a" })).rejects.toThrow(/No active skill/);
      const [summary] = await hub.listSkills();
      expect(summary).toMatchObject({ name: "shout", status: "disabled", currentVersion: 1, pending: null });
      expect(summary!.versions.map((v) => v.status)).toEqual(["approved", "approved"]);
    });
  });

  it("blocks the network unless a host is allowed, and then allows only that host", async () => {
    await inHub("forge-c", async (hub) => {
      const fetcher = (host: string) =>
        `export default async function run() { const r = await fetch("https://${host}/"); return { status: r.status }; }`;
      const one = (code: string, over: Partial<SkillDraft> = {}) =>
        draft(code, { name: "fetcher", references: [], fixtures: [{ name: "f", script: "scripts/shout.js", input: {}, expectError: true }], ...over });

      // No hosts: no network at all, so fetch throws.
      const none = await hub.proposeSkill(one(fetcher("example.com")), null);
      expect(none.report!.results[0]).toMatchObject({ pass: true });

      // An allowed host, but the script fetches another: the gateway refuses it (403, not a throw).
      const other = await hub.proposeSkill(
        one(fetcher("evil.example.net"), {
          allowedHosts: ["api.example.com"],
          fixtures: [{ name: "f", script: "scripts/shout.js", input: {}, expect: { status: 403 } }],
        }),
        null,
      );
      expect(other.report!.results[0]).toMatchObject({ pass: true, output: { status: 403 } });
    });
  });

  it("refuses bad drafts before running anything, and imports SKILL.md as instructions", async () => {
    await inHub("forge-d", async (hub) => {
      await expect(hub.proposeSkill(draft(GOOD, { fixtures: [] }), null)).rejects.toThrow(/at least one fixture/);
      expect(await hub.listSkills()).toEqual([]);

      const md = "---\nname: tone-guide\ndescription: How the owner likes emails written, for drafting any email.\n---\n\nShort sentences. No exclamation marks.\n";
      const imported = await hub.importSkill(md);
      expect(imported).toMatchObject({ name: "tone-guide", version: 1, status: "approved", createdBy: "import", report: null });
      expect((await hub.activeSkillEntries()).map((e) => e.name)).toEqual(["tone-guide"]);
      await expect(hub.importSkill("no frontmatter")).rejects.toThrow(/Not a valid SKILL.md/);

      await hub.deleteSkill("tone-guide");
      expect(await hub.listSkills()).toEqual([]);
    });
  });
});
