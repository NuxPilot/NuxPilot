import { env, runInDurableObject } from "cloudflare:test";
import { assistantNameKey, createDb, getToolRules, schema, setToolRules } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import { readZip } from "../../src/portability/bundle";

// Export from one owner's hub and import into another: what comes across, what is kept, and that
// a second import adds nothing.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));
const db = () => createDb(env.DB);

beforeAll(async () => {
  await db().insert(schema.user).values(["bk-a", "bk-b", "bk-c", "bk-d", "bk-e", "bk-f", "bk-g", "bk-h"].map((id) => ({ id, name: id, email: `${id}@nuxpilot.test` }))).onConflictDoNothing();
});

describe("backup", () => {
  // Two full export/import round trips: slower than most tests when the suite runs in parallel.
  it("exports everything that is the owner's and imports it elsewhere, merging", { timeout: 20_000 }, async () => {
    const zip = await inHub("bk-a", async (hub) => {
      await hub.setTimezone("Europe/London");
      await db().insert(schema.memoryBlocks).values([
        { userId: "bk-a", label: "memory", content: "- lives in York" },
        { userId: "bk-a", label: "instructions", content: "Be brief." },
      ]);
      await hub.addRule("Give prices in GBP.");
      await hub.createTask({ title: "Brief", kind: "task", body: "AI news", repeat: "every day at 08:00" });
      await hub.proposeSkill({
        name: "shout",
        description: "Turn text into upper case when the owner wants something shouted.",
        instructions: "Run it.",
        scripts: [{ path: "scripts/s.js", content: "export default async function run(i) { return { t: i.t.toUpperCase() }; }" }],
        references: [],
        allowedHosts: [],
        secrets: [],
        fixtures: [{ name: "a", script: "scripts/s.js", input: { t: "a" }, expect: { t: "A" } }],
      }, null);
      await hub.approveSkill("shout", 1);
      const chat = await hub.createChat({ title: "Trip" });
      await (await hub.subAgent(Chat, chat.id)).addMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "Plan a trip" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Sure." }] },
      ] as never);
      await hub.workspace.fs.mkdir("/workspace/notes", { recursive: true });
      await hub.workspace.fs.writeFile("/workspace/notes/a.txt", new TextEncoder().encode("hello"));

      const res = await hub.onRequest(new Request("https://x/agents/hub/bk-a/export"));
      expect(res.headers.get("content-disposition")).toMatch(/assistant-export-\d{4}-\d{2}-\d{2}\.zip/);
      return new Uint8Array(await res.arrayBuffer());
    });

    const b = readZip(zip);
    expect(b.manifest.counts).toMatchObject({ files: 1, skills: 1, tasks: 1, rules: 1 });
    expect(b.chats.find((c) => c.title === "Trip")!.messages).toHaveLength(2);
    // Nothing secret: no credentials, no channel tokens.
    expect(JSON.stringify(b.settings)).not.toMatch(/token|secret/i);

    await inHub("bk-b", async (hub) => {
      await db().insert(schema.memoryBlocks).values({ userId: "bk-b", label: "memory", content: "- lives in Leeds" });
      const res = await hub.onRequest(new Request("https://x/agents/hub/bk-b/import", { method: "POST", body: zip }));
      const report = (await res.json()) as Record<string, unknown>;
      expect(report).toMatchObject({ files: 1, skills: 1, tasks: 1, rules: 1, messages: 2 });
      expect((report.memory as string[]).join(" ")).toMatch(/memory: kept yours.*instructions: restored|instructions: restored.*memory: kept yours/);

      expect(await hub.ownerTimezone()).toBe("Europe/London");
      const mem = await db().query.memoryBlocks.findMany({ where: eq(schema.memoryBlocks.userId, "bk-b") });
      expect(Object.fromEntries(mem.map((m) => [m.label, m.content]))).toEqual({ memory: "- lives in Leeds", instructions: "Be brief." });
      expect(await hub.learnedRules()).toBe("1. Give prices in GBP.");
      expect(await hub.runForgeScript("shout", "scripts/s.js", { t: "x" })).toEqual({ t: "X" });
      expect(Object.keys(hub.getScheduledTasks())).toHaveLength(2);
      expect((await hub.listTasks())[0]).toMatchObject({ title: "Brief", enabled: true });
      const trip = hub.state.chats.find((c) => c.title === "Trip")!;
      expect(await (await hub.subAgent(Chat, trip.id)).getMessages()).toHaveLength(2);
      expect(new TextDecoder().decode(await new Response(await hub.workspace.fs.readFile("/workspace/notes/a.txt")).arrayBuffer())).toBe("hello");

      // Importing again adds nothing.
      const again = (await (await hub.onRequest(new Request("https://x/agents/hub/bk-b/import", { method: "POST", body: zip }))).json()) as Record<string, number>;
      expect(again).toMatchObject({ chats: 0, messages: 0, files: 0, filesSkipped: 1, skills: 0, tasks: 0, rules: 0 });

      const bad = await hub.onRequest(new Request("https://x/agents/hub/bk-b/import", { method: "POST", body: "nope" }));
      expect(bad.status).toBe(400);
    });
  });

  it("carries projects and which chats are in them", async () => {
    const zip = await inHub("bk-c", async (hub) => {
      const p = await hub.createProject({ name: "Thesis", instructions: "Cite papers." });
      const c = await hub.createChat({ title: "Lit review", projectId: p.id });
      await hub.archiveChat(c.id);
      await hub.workspace.fs.writeFile(`${p.folder}/notes.md`, new TextEncoder().encode("# Notes"));
      return new Uint8Array(await (await hub.onRequest(new Request("https://x/agents/hub/bk-c/export"))).arrayBuffer());
    });
    expect(readZip(zip).projects).toEqual([expect.objectContaining({ name: "Thesis", slug: "thesis", instructions: "Cite papers." })]);

    await inHub("bk-d", async (hub) => {
      const report = (await (await hub.onRequest(new Request("https://x/agents/hub/bk-d/import", { method: "POST", body: zip }))).json()) as Record<string, number>;
      expect(report).toMatchObject({ projects: 1 });
      const [p] = hub.state.projects;
      expect(p).toMatchObject({ name: "Thesis", folder: "/workspace/projects/thesis", instructions: "Cite papers." });
      expect(hub.state.chats.find((c) => c.title === "Lit review")).toMatchObject({ projectId: p!.id, archivedAt: expect.any(Number) });
      expect(await hub.workspace.fs.stat("/workspace/projects/thesis/notes.md")).toBeTruthy();
    });
  });

  it("carries the owner's settings, never a key, and keeps what is already set", async () => {
    await db().insert(schema.credentials).values({ id: "bk-key", userId: "bk-g", name: "llm:chat", kind: "llm", ciphertext: "sealed-bytes", iv: "iv", keyVersion: 1, hint: "9999" });
    await db().insert(schema.modelProfiles).values([
      { id: "bk-g:chat", userId: "bk-g", role: "chat", label: "chat model", provider: "direct_byok", model: "deepseek-chat", vendor: "deepseek", credentialId: "bk-key", active: true },
      { id: "bk-g:background", userId: "bk-g", role: "background", label: "background model", provider: "workers_ai", model: "@cf/test/model", active: true },
    ]);
    await db().insert(schema.budgets).values([
      { userId: "bk-g", dailyUsd: 2, monthlyUsd: null, hardStop: true },
      { userId: "bk-h", dailyUsd: 5, monthlyUsd: 50, hardStop: false },
    ]);
    await db().insert(schema.settings).values({ key: assistantNameKey("bk-g"), valueJson: '"Jeeves"' });
    await setToolRules(db(), "bk-g", { delete: "deny" });
    const old = Date.UTC(2026, 0, 5);
    const zip = await inHub("bk-g", async (hub) => {
      await hub.setTimezone("Asia/Tokyo");
      await hub.setBrowserSites({ mode: "only", sites: ["example.com"], cdns: true });
      await hub.setNoticePreference("email");
      const chat = await hub.createChat({ title: "Old one" });
      await (await hub.subAgent(Chat, chat.id)).addMessages([{ id: "o1", role: "user", parts: [{ type: "text", text: "From January" }] }] as never);
      hub.sql`UPDATE chat_meta SET created_at = ${old}, updated_at = ${old} WHERE id = ${chat.id}`;
      return new Uint8Array(await (await hub.onRequest(new Request("https://x/agents/hub/bk-g/export"))).arrayBuffer());
    });
    const b = readZip(zip);
    expect(b.preferences!.models).toHaveLength(2);
    expect(JSON.stringify(b)).not.toMatch(/sealed-bytes|bk-key|9999/);

    await inHub("bk-h", async (hub) => {
      const post = async () => (await (await hub.onRequest(new Request("https://x/agents/hub/bk-h/import", { method: "POST", body: zip }))).json()) as { settings: string[]; notes: string[] };
      const report = await post();
      expect(report.settings).toEqual(expect.arrayContaining(["assistant name", "timezone", "tool rules", "browser sites", "where notices go"]));
      expect(report.settings).not.toContain("spending limits");
      expect(report.notes.join(" ")).toMatch(/chat: DeepSeek deepseek-chat/);
      expect(await hub.assistantName()).toBe("Jeeves");
      expect(await hub.ownerTimezone()).toBe("Asia/Tokyo");
      expect(await hub.browserSites()).toMatchObject({ mode: "only", sites: ["example.com"] });
      expect(await getToolRules(db(), "bk-h")).toEqual({ delete: "deny" });
      expect(await db().query.budgets.findFirst({ where: eq(schema.budgets.userId, "bk-h") })).toMatchObject({ dailyUsd: 5, monthlyUsd: 50 });
      // A model that needs a key must not be switched on without one: every chat would fail.
      expect(await db().query.modelProfiles.findFirst({ where: eq(schema.modelProfiles.id, "bk-h:chat") })).toBeUndefined();
      expect(hub.state.chats.find((c) => c.title === "Old one")).toMatchObject({ createdAt: old, updatedAt: old, preview: "From January" });
      expect((await post()).settings).toEqual([]);
    });
  });

  it("reads and imports many chats a few per request, and a step can be repeated", { timeout: 60_000 }, async () => {
    const zip = await inHub("bk-e", async (hub) => {
      for (let i = 0; i < 11; i++) {
        const c = await hub.createChat({ title: `Chat ${i}` });
        await (await hub.subAgent(Chat, c.id)).addMessages([{ id: `m${i}`, role: "user", parts: [{ type: "text", text: `Hello ${i}` }] }] as never);
      }
      const prepare = async () => (await (await hub.onRequest(new Request("https://x/agents/hub/bk-e/export?prepare=1"))).json()) as { ready: number; total: number };
      const total = hub.state.chats.length;
      expect(await prepare()).toEqual({ ready: 5, total });
      expect(await prepare()).toEqual({ ready: 10, total });
      expect(await prepare()).toEqual({ ready: total, total });
      return new Uint8Array(await (await hub.onRequest(new Request("https://x/agents/hub/bk-e/export"))).arrayBuffer());
    });
    expect(readZip(zip).chats.filter((c) => c.messages.length === 1)).toHaveLength(11);

    await inHub("bk-f", async (hub) => {
      const post = (query: string, body?: Uint8Array) => hub.onRequest(new Request(`https://x/agents/hub/bk-f/import?${query}`, { method: "POST", body }));
      const { job, total } = (await (await post("steps=1", zip)).json()) as { job: string; total: number };
      let last: { left: number; report?: Record<string, number> } = { left: total };
      let steps = 0;
      while (!last.report) {
        last = (await (await post(`job=${job}`)).json()) as typeof last;
        steps++;
      }
      expect(steps).toBe(Math.ceil(total / 5));
      expect(last.report).toMatchObject({ messages: 11 });
      expect(hub.state.chats.filter((c) => /^Chat \d+$/.test(c.title))).toHaveLength(11);
      // Its last answer lost and asked for again: the same report, nothing added twice.
      expect(await (await post(`job=${job}`)).json()).toEqual(last);
      expect((await post("job=unknown")).status).toBe(410);
    });
  });
});
