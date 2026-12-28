import { env, runInDurableObject, SELF } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";

// The owner's hub Durable Object: chat list, titles and the workspace document index.
const hubFor = (uid: string) => getAgentByName(env.Hub, uid);
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await hubFor(uid), (hub: Hub) => fn(hub));
const chats = (hub: Hub) => hub.state.chats;

describe("hub chats", () => {
  it("creates, renames and deletes chats, and keeps the main chat", async () => {
    await inHub("u-chats", async (hub) => {
      const c = await hub.createChat();
      expect(c.title).toBe("New chat");
      expect(chats(hub).some((x) => x.id === c.id)).toBe(true);

      await hub.renameChat(c.id, "  Holiday plans  ");
      expect(chats(hub).find((x) => x.id === c.id)?.title).toBe("Holiday plans");

      await hub.deleteChat(c.id);
      expect(chats(hub).some((x) => x.id === c.id)).toBe(false);
      await expect(hub.deleteChat("main")).rejects.toThrow(/cannot be deleted/);
    });
  });

  it("archives and unarchives a chat, and a new message brings it back", async () => {
    await inHub("u-archive", async (hub) => {
      const c = await hub.createChat({ title: "Old trip" });
      await hub.archiveChat(c.id);
      expect(chats(hub).find((x) => x.id === c.id)?.archivedAt).toBeTypeOf("number");

      await hub.archiveChat(c.id, false);
      expect(chats(hub).find((x) => x.id === c.id)?.archivedAt).toBeUndefined();

      await hub.archiveChat(c.id);
      await hub.recordChatTurn(c.id, { preview: "Back again", firstUserText: "" });
      expect(chats(hub).find((x) => x.id === c.id)?.archivedAt).toBeUndefined();

      await expect(hub.archiveChat("main")).rejects.toThrow(/cannot be archived/);
    });
  });

  it("titles a chat from its first message, then lets the model title replace it once", async () => {
    await inHub("u-titles", async (hub) => {
      const c = await hub.createChat();
      const first = await hub.recordChatTurn(c.id, { preview: "Water every few days.", firstUserText: "How often should I water basil?" });
      expect(first.wantTitle).toBe(true);
      expect(chats(hub).find((x) => x.id === c.id)?.title).toBe("How often should I water basil?");

      await hub.setGeneratedTitle(c.id, "Basil watering");
      expect(chats(hub).find((x) => x.id === c.id)?.title).toBe("Basil watering");
      expect((await hub.recordChatTurn(c.id, { preview: "…", firstUserText: "How often should I water basil?" })).wantTitle).toBe(false);
    });
  });

  it("never replaces a title the owner set", async () => {
    await inHub("u-owner-title", async (hub) => {
      const c = await hub.createChat();
      await hub.recordChatTurn(c.id, { preview: "x", firstUserText: "hello there" });
      await hub.renameChat(c.id, "My name");
      await hub.setGeneratedTitle(c.id, "Model name");
      expect(chats(hub).find((x) => x.id === c.id)?.title).toBe("My name");

      const named = await hub.createChat({ title: "Named at creation" });
      expect((await hub.recordChatTurn(named.id, { preview: "x", firstUserText: "hi" })).wantTitle).toBe(false);
      expect(chats(hub).find((x) => x.id === named.id)?.title).toBe("Named at creation");
    });
  });

  it("does not ask for a model title for the main chat", async () => {
    await inHub("u-main", async (hub) => {
      expect((await hub.recordChatTurn("main", { preview: "x", firstUserText: "hi" })).wantTitle).toBe(false);
    });
  });
});

describe("hub document search", () => {
  const put = (uid: string, path: string, body: string) =>
    SELF.fetch(`http://engine/agents/hub/${uid}/files?path=${encodeURIComponent(path)}`, { method: "PUT", body });

  it("indexes workspace text files and finds them by content and name", async () => {
    await put("u-docs", "/workspace/notes/garden.md", "# Garden\n\nFeed the greenhouse tomatoes every Thursday. Codeword PEREGRINE.");
    await put("u-docs", "/workspace/notes/shopping.txt", "milk, eggs, bread");
    await put("u-docs", "/workspace/photo.png", "not really a png");

    await inHub("u-docs", async (hub) => {
      const hits = await hub.searchFiles("peregrine");
      expect(hits.map((h) => h.path)).toEqual(["/workspace/notes/garden.md"]);
      expect(hits[0]!.snippet).toContain("«PEREGRINE»");
      // The file name is searchable, but not repeated at the start of the snippet.
      expect((await hub.searchFiles("shopping")).map((h) => h.path)).toEqual(["/workspace/notes/shopping.txt"]);
      expect((await hub.searchFiles("shopping"))[0]!.snippet.startsWith("shopping.txt")).toBe(false);
      // Prefix match on the last word.
      expect((await hub.searchFiles("greenh")).length).toBe(1);
      expect(await hub.searchFiles("nothing-matches-this")).toEqual([]);

      const stats = await hub.indexStats();
      expect(stats.indexed).toBe(2);
      expect(stats.skipped).toBe(1); // the .png: unsupported type, not a problem
      expect(stats.problems).toEqual([]);
    });
  });

  it("drops deleted files and re-reads changed ones on reindex", async () => {
    await put("u-reindex", "/workspace/a.txt", "alpha version one");
    await put("u-reindex", "/workspace/b.txt", "bravo");
    await inHub("u-reindex", (hub) => hub.reindexDocuments());

    await SELF.fetch(`http://engine/agents/hub/u-reindex/files?path=${encodeURIComponent("/workspace/b.txt")}`, { method: "DELETE" });
    await put("u-reindex", "/workspace/a.txt", "alpha version two with zebra");

    await inHub("u-reindex", async (hub) => {
      const r = await hub.reindexDocuments();
      expect(r).toMatchObject({ changed: 1, removed: 1, files: 1, indexed: 1 });
      expect((await hub.searchFiles("zebra")).map((h) => h.path)).toEqual(["/workspace/a.txt"]);
      expect(await hub.searchFiles("bravo")).toEqual([]);
    });
  });
});

describe("hub projects", () => {
  it("creates a project with a folder, and puts chats in it and takes them out", async () => {
    await inHub("u-projects", async (hub) => {
      const p = await hub.createProject({ name: "  Heat pump  research ", instructions: "UK only." });
      expect(p).toMatchObject({ name: "Heat pump research", folder: "/workspace/projects/heat-pump-research", instructions: "UK only." });
      expect(await hub.workspace.fs.stat(p.folder)).toBeTruthy();
      expect(hub.state.projects.map((x) => x.id)).toEqual([p.id]);

      // A second project with the same name gets its own folder.
      const twin = await hub.createProject({ name: "Heat pump research" });
      expect(twin.folder).toBe("/workspace/projects/heat-pump-research-2");

      const c = await hub.createChat({ projectId: p.id });
      expect(hub.state.chats.find((x) => x.id === c.id)?.projectId).toBe(p.id);
      expect(await hub.projectContext(c.id)).toMatch(/project "Heat pump research"[\s\S]*\/workspace\/projects\/heat-pump-research\/[\s\S]*UK only\./);

      await hub.moveChat(c.id, twin.id);
      expect(hub.state.chats.find((x) => x.id === c.id)?.projectId).toBe(twin.id);
      await hub.moveChat(c.id, null);
      expect(hub.state.chats.find((x) => x.id === c.id)?.projectId).toBeUndefined();
      expect(await hub.projectContext(c.id)).toBe("This chat is not in a project.");

      await expect(hub.moveChat("main", p.id)).rejects.toThrow(/main chat/);
      await expect(hub.createChat({ projectId: "nope" })).rejects.toThrow(/no longer exists/);
      await expect(hub.createProject({ name: "   " })).rejects.toThrow(/name/);
    });
  });

  it("renames a project without moving its folder, and deleting it keeps chats, research and files", async () => {
    await inHub("u-projects-delete", async (hub) => {
      const p = await hub.createProject({ name: "Garden" });
      const renamed = await hub.updateProject(p.id, { name: "Allotment", instructions: "Organic only." });
      expect(renamed).toMatchObject({ name: "Allotment", folder: "/workspace/projects/garden", instructions: "Organic only." });

      const c = await hub.createChat({ projectId: p.id });
      const job = hub.researchStore.create("Which tomatoes grow best in a cold greenhouse?", null, p.id);
      expect(hub.researchStore.view(job).projectId).toBe(p.id);
      // The research job's Researcher sees the project's instructions too.
      expect(await hub.projectContext(`research-${job.id}`)).toMatch(/Organic only\./);
      await hub.workspace.fs.writeFile(`${p.folder}/plan.md`, new TextEncoder().encode("beds"));

      await hub.deleteProject(p.id);
      expect(hub.state.projects).toEqual([]);
      expect(hub.state.chats.find((x) => x.id === c.id)).toBeDefined();
      expect(hub.state.chats.find((x) => x.id === c.id)?.projectId).toBeUndefined();
      expect(hub.researchStore.get(job.id)?.project_id).toBeNull();
      expect(await hub.workspace.fs.stat(`${p.folder}/plan.md`)).toBeTruthy();
    });
  });
});

describe("nothing deleted is still shown or counted", () => {
  const write = (hub: Hub, path: string, text: string) => hub.workspace.fs.writeFile(path, new TextEncoder().encode(text));

  it("leaves deleted files out of the searchable count without a reindex", async () => {
    await inHub("u-prune", async (hub) => {
      await hub.workspace.fs.mkdir("/workspace/old", { recursive: true });
      await write(hub, "/workspace/keep.md", "keep");
      await write(hub, "/workspace/old/a.md", "a");
      await write(hub, "/workspace/old/b.md", "b");
      await hub.reindexDocuments();
      expect((await hub.indexStats()).indexed).toBe(3);
      await hub.workspace.fs.rm("/workspace/old", { recursive: true, force: true });
      expect((await hub.indexStats()).indexed).toBe(1);
    });
  });

  it("shows a chat's preview as plain text", async () => {
    await inHub("u-preview", async (hub) => {
      const { id } = await hub.createChat();
      await hub.recordChatTurn(id, { preview: `## Shopping List\n\n- **Milk** ${"and more ".repeat(100)}`, firstUserText: "" });
      const preview = hub.state.chats.find((c) => c.id === id)?.preview ?? "";
      expect(preview).toMatch(/^Shopping List Milk and more/);
      expect(preview.length).toBeLessThanOrEqual(140);
    });
  });

  it("drops a cleared chat's preview", async () => {
    await inHub("u-clear", async (hub) => {
      const { id } = await hub.createChat();
      await hub.recordChatTurn(id, { preview: "something private", firstUserText: "" });
      expect(hub.state.chats.find((c) => c.id === id)?.preview).toBe("something private");
      await hub.chatCleared(id);
      const after = hub.state.chats.find((c) => c.id === id);
      expect(after).toBeDefined();
      expect(after?.preview).toBeUndefined();
    });
  });
});

describe("research builds on earlier reports", () => {
  const report = (title: string, date: string, summary: string) =>
    `# ${title}\n\n> A question about ${title.toLowerCase()}?\n\n_Researched by Pilot on ${date} from 3 sources._\n\n## Summary\n\n${summary}\n\n## Findings\n\nDetail.\n`;
  const write = (hub: Hub, path: string, text: string) => hub.workspace.fs.writeFile(path, new TextEncoder().encode(text));

  it("gives a project's job the project's reports, newest first, and lists them in its chats", async () => {
    await inHub("u-prior-project", async (hub) => {
      const p = await hub.createProject({ name: "Solar" });
      await write(hub, `${p.folder}/2026-11-01-panels.md`, report("Panels", "2026-11-01", "South-facing roofs pay back in 8 years."));
      await write(hub, `${p.folder}/2026-12-01-inverters.md`, report("Inverters", "2026-12-01", "Hybrid inverters suit batteries."));
      await write(hub, `${p.folder}/notes.md`, "# Notes\n\nNot a report.");
      await hub.workspace.fs.mkdir("/workspace/research", { recursive: true });
      await write(hub, "/workspace/research/2026-10-01-solar-elsewhere.md", report("Solar elsewhere", "2026-10-01", "Not in the project."));

      const job = hub.researchStore.create("Is a home battery worth it with solar panels?", null, p.id);
      const prior = await hub.priorReports(job.id);
      expect(prior.map((r) => r.title)).toEqual(["Inverters", "Panels"]);
      expect(prior[1]).toMatchObject({ date: "2026-11-01", summary: "South-facing roofs pay back in 8 years.", path: `${p.folder}/2026-11-01-panels.md` });

      // A finished job shows up in the project's chats' context.
      hub.researchStore.finish(job.id, { ok: true, result: { title: "Batteries", summary: "Yes, often.", path: `${p.folder}/2026-12-24-batteries.md`, sources: 4 } });
      const c = await hub.createChat({ projectId: p.id });
      expect(await hub.projectContext(c.id)).toMatch(/Research reports in this project[\s\S]*- Batteries \(\d{4}-\d{2}-\d{2}\): \/workspace\/projects\/solar\/2026-12-24-batteries\.md/);
    });
  });

  it("gives a job outside projects the closest past research", async () => {
    await inHub("u-prior-search", async (hub) => {
      await hub.workspace.fs.mkdir("/workspace/research", { recursive: true });
      await write(hub, "/workspace/research/2026-12-01-sourdough.md", report("Sourdough starters", "2026-12-01", "Feed a rye starter twice a day."));
      await write(hub, "/workspace/research/2026-12-02-tyres.md", report("Winter tyres", "2026-12-02", "Worth it above 300m altitude."));
      const job = hub.researchStore.create("How do I keep a sourdough starter alive on holiday?", null);
      expect((await hub.priorReports(job.id)).map((r) => r.title)).toEqual(["Sourdough starters"]);
      expect(await hub.priorReports("missing")).toEqual([]);
    });
  });

  it("searches a project chat's own files first", async () => {
    await inHub("u-project-search", async (hub) => {
      const p = await hub.createProject({ name: "Kitchen" });
      await hub.workspace.fs.mkdir("/workspace/notes", { recursive: true });
      await write(hub, "/workspace/notes/oak.md", "Oak worktops need oiling. Oak oak oak.");
      await write(hub, `${p.folder}/worktops.md`, "Quartz or oak worktops for the kitchen.");
      const c = await hub.createChat({ projectId: p.id });
      const loose = await hub.createChat();

      const inProject = await hub.searchDocuments("oak", 5, c.id);
      expect(inProject.map((h) => [h.path, Boolean(h.inProject)])).toEqual([
        [`${p.folder}/worktops.md`, true],
        ["/workspace/notes/oak.md", false],
      ]);
      expect((await hub.searchDocuments("oak", 5, loose.id))[0]!.path).toBe("/workspace/notes/oak.md");
    });
  });
});

describe("browser site limits", () => {
  it("are saved, cleaned, and refuse nonsense", async () => {
    await runInDurableObject(await getAgentByName(env.Hub, "owner-browser-sites"), async (hub: Hub) => {
      expect(await hub.browserSites()).toEqual({ mode: "any", sites: [], cdns: true });
      expect(await hub.setBrowserSites({ mode: "only", sites: ["https://www.bbc.co.uk/news"], cdns: false })).toEqual({ mode: "only", sites: ["bbc.co.uk"], cdns: false });
      expect(await hub.browserSites()).toEqual({ mode: "only", sites: ["bbc.co.uk"], cdns: false });
      await expect(hub.setBrowserSites({ mode: "only", sites: [] })).rejects.toThrow(/at least one/);
    });
  });
});
