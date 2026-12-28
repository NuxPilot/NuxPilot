import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";

// The hub's download route: reports and chats as documents, projects as zips.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));
const download = (hub: Hub, uid: string, q: Record<string, string>) =>
  hub.onRequest(new Request(`https://x/agents/hub/${uid}/download?${new URLSearchParams(q)}`));

const REPORT = "# Tomato varieties\n\nGrow **Sungold**.\n\n## Sources\n\n1. [RHS](https://www.rhs.org.uk/tomatoes)\n";

describe("export downloads", () => {
  it("converts a workspace report to Markdown, HTML and Word", async () => {
    await inHub("ex-file", async (hub) => {
      await hub.workspace.fs.mkdir("/workspace/research", { recursive: true });
      await hub.workspace.fs.writeFile("/workspace/research/tomatoes.md", new TextEncoder().encode(REPORT));

      const html = await download(hub, "ex-file", { kind: "file", ref: "/workspace/research/tomatoes.md", format: "html", inline: "1" });
      expect(html.status).toBe(200);
      expect(html.headers.get("content-type")).toMatch(/text\/html/);
      expect(html.headers.get("content-disposition")).toMatch(/^inline; filename="tomatoes.html"/);
      expect(html.headers.get("content-security-policy")).toMatch(/default-src 'none'.*sandbox/);
      const page = await html.text();
      expect(page).toContain("<title>Tomato varieties</title>");
      expect(page).toContain("<strong>Sungold</strong>");

      const docx = await download(hub, "ex-file", { kind: "file", ref: "/workspace/research/tomatoes.md", format: "docx" });
      expect(docx.headers.get("content-disposition")).toMatch(/^attachment; filename="tomatoes.docx"/);
      const parts = unzipSync(new Uint8Array(await docx.arrayBuffer()));
      expect(strFromU8(parts["word/document.xml"]!)).toContain("Sungold");

      const md = await download(hub, "ex-file", { kind: "file", ref: "research/tomatoes.md", format: "md" });
      expect(await md.text()).toBe(REPORT);
    });
  });

  it("refuses what it can't convert, with a reason", async () => {
    await inHub("ex-errors", async (hub) => {
      await hub.workspace.fs.mkdir("/workspace", { recursive: true });
      await hub.workspace.fs.writeFile("/workspace/photo.png", new Uint8Array([1, 2, 3]));
      const cases: [Record<string, string>, number, RegExp][] = [
        [{ kind: "file", ref: "/workspace/photo.png", format: "pdf" }, 400, /Only Markdown/],
        [{ kind: "file", ref: "/workspace/missing.md", format: "docx" }, 404, /no longer exists/],
        [{ kind: "file", ref: "/workspace/x.md", format: "exe" }, 400, /Choose one of/],
        [{ kind: "chat", ref: "nope", format: "md" }, 404, /chat no longer exists/],
        [{ kind: "project", ref: "nope" }, 404, /project no longer exists/],
        [{ kind: "other", ref: "x", format: "md" }, 400, /file, a chat or a project/],
      ];
      for (const [q, status, message] of cases) {
        const res = await download(hub, "ex-errors", q);
        expect(res.status, JSON.stringify(q)).toBe(status);
        expect(((await res.json()) as { error: string }).error).toMatch(message);
      }
      // Paths cannot climb out of the workspace.
      const res = await download(hub, "ex-errors", { kind: "file", ref: "/workspace/../../etc/passwd.md", format: "md" });
      expect(res.status).toBe(404);
    });
  });

  it("exports a chat transcript and a whole project", async () => {
    await inHub("ex-project", async (hub) => {
      const p = await hub.createProject({ name: "Greenhouse", instructions: "Organic only." });
      const c = await hub.createChat({ title: "Seed order", projectId: p.id });
      await (await hub.subAgent(Chat, c.id)).addMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "Which tomatoes?" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Try Sungold." }] },
      ] as never);
      await hub.workspace.fs.writeFile(`${p.folder}/2026-12-24-tomatoes.md`, new TextEncoder().encode(REPORT));

      const chat = await (await download(hub, "ex-project", { kind: "chat", ref: c.id, format: "md" })).text();
      expect(chat).toContain("### You\n\nWhich tomatoes?");
      expect(chat).toContain("### Pilot\n\nTry Sungold.");

      const res = await download(hub, "ex-project", { kind: "project", ref: p.id });
      expect(res.headers.get("content-type")).toBe("application/zip");
      expect(res.headers.get("content-disposition")).toMatch(/filename="greenhouse-\d{4}-\d{2}-\d{2}\.zip"/);
      const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
      expect(Object.keys(zip)).toEqual(expect.arrayContaining(["files/2026-12-24-tomatoes.md", "chats/seed-order.md", "sources.bib", "project.json"]));
      expect(JSON.parse(strFromU8(zip["sources.json"]!))).toEqual([expect.objectContaining({ url: "https://www.rhs.org.uk/tomatoes" })]);
    });
  });

  it("says what to set up before it can send an export", async () => {
    await inHub("ex-send", async (hub) => {
      expect(await hub.exportDestinations()).toEqual({ email: false, telegram: false });
      await expect(hub.sendExport("chat", "main", "md", "email")).rejects.toThrow(/Email isn't set up/);
      await expect(hub.sendExport("chat", "main", "md", "telegram")).rejects.toThrow(/Telegram isn't connected/);
      await expect(hub.sendExport("chat", "main", "md", "fax" as never)).rejects.toThrow(/email or Telegram/);
    });
  });
});
