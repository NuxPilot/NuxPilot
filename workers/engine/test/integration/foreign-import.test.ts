import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createDb, getAssistantName, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Hub, ForeignPreview, ForeignReport } from "../../src/agents/hub";

// Moving from Hermes or OpenClaw: a preview first, then only what the owner ticked comes across.
const OWNER = "owner-foreign";
const db = () => createDb(env.DB);
const block = async (label: string) =>
  (await db().query.memoryBlocks.findFirst({ where: and(eq(schema.memoryBlocks.userId, OWNER), eq(schema.memoryBlocks.label, label)) }))?.content ?? "";
const post = async <T>(body: unknown) => {
  const res = await SELF.fetch(`http://engine/agents/hub/${OWNER}/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as T & { error?: string } };
};

const HERMES = [
  { path: "memories/USER.md", text: "Lives in Leeds\n§\nPrefers short answers" },
  { path: "memories/MEMORY.md", text: "The NAS is at 192.168.1.5" },
  { path: "SOUL.md", text: "You are calm and kind." },
  { path: "skills/news/daily-brief/SKILL.md", text: "---\nname: daily-brief\ndescription: Writes a short morning brief from the news.\n---\n\nRead three sources and summarise." },
  { path: "skills/news/daily-brief/references/sources.md", text: "BBC, Reuters" },
  {
    path: "cron/jobs.json",
    text: JSON.stringify([
      { name: "Morning brief", prompt: "Brief me on the news", schedule: { kind: "cron", expr: "0 8 * * *" } },
      { name: "Rent", prompt: "Remind me about rent", schedule: { kind: "cron", expr: "0 9 1 * *" } },
    ]),
  },
];

beforeAll(async () => {
  await db().insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
  await db().insert(schema.memoryBlocks).values({ userId: OWNER, label: "memory", content: "- Lives in Leeds", updatedBy: "owner" });
});

describe("import from Hermes", () => {
  it("previews without changing anything", async () => {
    const { status, body } = await post<ForeignPreview>({ files: HERMES });
    expect(status).toBe(200);
    expect(body.source).toBe("Hermes");
    expect(body.aboutYou).toEqual(["- Prefers short answers"]); // "Lives in Leeds" is already known
    expect(body.notes).toEqual(["- The NAS is at 192.168.1.5"]);
    expect(body.persona).toBe("You are calm and kind.");
    expect(body.skills).toEqual([{ name: "daily-brief", description: "Writes a short morning brief from the news.", references: 1, skipped: 0, exists: false, problem: null }]);
    expect(body.tasks.map((t) => [t.title, t.becomes, Boolean(t.problem)])).toEqual([
      ["Morning brief", "every day at 08:00", false],
      ["Rent", null, true],
    ]);
    expect(await block("memory")).toBe("- Lives in Leeds");
  });

  it("brings across what was ticked: facts and notes added, a skill to approve, a paused task, the files", async () => {
    const { body: r } = await post<ForeignReport>({ files: HERMES, apply: { aboutYou: true, notes: true, persona: false, skills: true, tasks: true, files: true } });
    expect(r).toMatchObject({ source: "Hermes", facts: 1, notes: 1, persona: false, skills: 1, tasks: 1, files: 3 });
    expect(await block("memory")).toBe("- Lives in Leeds\n- Prefers short answers");
    expect(await block("notes")).toBe("- The NAS is at 192.168.1.5");
    expect(await block("instructions")).toBe("");

    await runInDurableObject(await getAgentByName(env.Hub, OWNER), async (hub: Hub) => {
      const skill = hub.skillStore.versions("daily-brief")[0]!;
      expect(skill.status).toBe("proposed");
      expect(skill.note).toMatch(/Imported from Hermes/);
      const tasks = await hub.listTasks();
      expect(tasks.map((t) => [t.title, t.enabled])).toEqual([["Morning brief", false]]);
      expect(await hub.files.readText("/workspace/imported/hermes/SOUL.md")).toBe("You are calm and kind.");
    });

    // Again: nothing doubles up.
    const { body: again } = await post<ForeignReport>({ files: HERMES, apply: { aboutYou: true, notes: true, skills: true, tasks: true, files: true } });
    expect(again).toMatchObject({ facts: 0, notes: 0, skills: 0, tasks: 0, files: 0 });
  });

  it("takes the OpenClaw name and persona when ticked, and refuses a folder that is neither", async () => {
    const files = [
      { path: "workspace/IDENTITY.md", text: "- Name: Molty" },
      { path: "workspace/SOUL.md", text: "Warm, a little playful." },
      { path: "workspace/AGENTS.md", text: "Be careful with email." },
    ];
    const { body: r } = await post<ForeignReport>({ files, apply: { name: true, persona: true } });
    expect(r).toMatchObject({ source: "OpenClaw", name: "Molty", persona: true });
    expect(await getAssistantName(db(), OWNER)).toBe("Molty");
    expect(await block("instructions")).toBe("## From OpenClaw (its SOUL.md)\nWarm, a little playful.");

    const bad = await post({ files: [{ path: "notes.txt", text: "x" }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Hermes or OpenClaw/);
  });
});
