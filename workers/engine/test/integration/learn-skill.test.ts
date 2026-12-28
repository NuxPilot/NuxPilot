import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";

// learn_skill on the hub: sources fetched through a fake, drafts written by a fake model. Every
// result is a proposal waiting for the owner, never an active skill.
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));

const GUIDE = `<html><head><title>Sourdough</title></head><body><nav>Menu Home Shop</nav><h1>Sourdough starter</h1>
<p>${"Feed the starter with equal weights of flour and water every day. Keep it at room temperature. ".repeat(6)}</p></body></html>`;

const SKILL_MD = `---\nname: pdf-forms\ndescription: "Fill in PDF forms when the owner asks to complete a form."\n---\n\n## Steps\n1. Read references/forms.md.\n`;

/** A fake web: URL → [status, body, content type]. Records what was asked for. */
function fakeWeb(pages: Record<string, [number, string, string?]>) {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    const page = pages[url];
    if (!page) return new Response("not found", { status: 404 });
    return new Response(page[1], { status: page[0], headers: { "content-type": page[2] ?? "text/plain" } });
  };
  return { asked, fetcher };
}

const DRAFT = (name: string) => `---\nname: ${name}\ndescription: "Keep a sourdough starter alive when the owner bakes bread."\n---\n\n## Steps\n1. Feed it daily.\n`;

describe("learn_skill", () => {
  it("writes a skill from a web page and keeps the page as a reference, waiting for approval", async () => {
    await inHub("learn-a", async (hub) => {
      const web = fakeWeb({ "https://bake.example/sourdough": [200, GUIDE, "text/html; charset=utf-8"] });
      const prompts: string[] = [];
      hub.learnFetch = web.fetcher;
      hub.skillDrafter = async (p) => (prompts.push(p), DRAFT("sourdough-starter"));

      const r = await hub.learnSkill("https://bake.example/sourdough", "keeping the starter alive", "main");
      expect(r).toEqual({ name: "sourdough-starter", version: 1, from: "https://bake.example/sourdough", imported: false, skipped: [] });
      expect(prompts[0]).toContain("The owner wants a skill for: keeping the starter alive");
      expect(prompts[0]).toContain("Feed the starter");
      expect(prompts[0]).not.toContain("Menu Home Shop");

      const d = await hub.skillDetail("sourdough-starter", 1);
      expect(d).toMatchObject({ status: "proposed", createdBy: "learned", isCurrent: false });
      expect(d.note).toMatch(/^Learned from https:\/\/bake\.example\/sourdough\. Written by Pilot from it; it came from outside/);
      expect(d.draft.references[0]!.path).toBe("references/source.md");
      expect(d.draft.references[0]!.content).toContain("Source: https://bake.example/sourdough");
      expect(d.draft.scripts).toEqual([]);
      // Called what the owner asked, when they did.
      expect(await hub.learnSkill("https://bake.example/sourdough", null, "main", "Test bread")).toMatchObject({ name: "test-bread", version: 1 });
      expect((await hub.skillDetail("test-bread", 1)).status).toBe("proposed");
      expect(await hub.activeSkillEntries()).toEqual([]);
    });
  });

  it("copies a skill from a GitHub repository as written, without its scripts", async () => {
    await inHub("learn-b", async (hub) => {
      const tree = { tree: [
        { path: "README.md", type: "blob", size: 10 },
        { path: "skills/pdf-forms/SKILL.md", type: "blob", size: 100 },
        { path: "skills/pdf-forms/forms.md", type: "blob", size: 20 },
        { path: "skills/pdf-forms/scripts/fill.py", type: "blob", size: 20 },
      ] };
      const web = fakeWeb({
        "https://api.github.com/repos/acme/kit": [200, JSON.stringify({ default_branch: "main" }), "application/json"],
        "https://api.github.com/repos/acme/kit/git/trees/main?recursive=1": [200, JSON.stringify(tree), "application/json"],
        "https://raw.githubusercontent.com/acme/kit/main/skills/pdf-forms/SKILL.md": [200, SKILL_MD],
        "https://raw.githubusercontent.com/acme/kit/main/skills/pdf-forms/forms.md": [200, "Field names live in the AcroForm."],
      });
      hub.learnFetch = web.fetcher;
      hub.skillDrafter = async () => {
        throw new Error("no model for an existing skill");
      };
      const r = await hub.learnSkill("https://github.com/acme/kit", null, "main");
      expect(r).toEqual({ name: "pdf-forms", version: 1, from: "github.com/acme/kit", imported: true, skipped: ["scripts/fill.py"] });
      const d = await hub.skillDetail("pdf-forms", 1);
      expect(d.status).toBe("proposed");
      expect(d.draft.references).toEqual([{ path: "references/forms.md", content: "Field names live in the AcroForm." }]);
      expect(d.note).toContain("Not copied (scripts need tests first): scripts/fill.py");
    });
  });

  it("asks which skill when a repository holds several, and explains a missing repository", async () => {
    await inHub("learn-c", async (hub) => {
      const tree = { tree: [{ path: "a/SKILL.md", type: "blob" }, { path: "b/SKILL.md", type: "blob" }] };
      hub.learnFetch = fakeWeb({
        "https://api.github.com/repos/acme/many/git/trees/dev?recursive=1": [200, JSON.stringify(tree), "application/json"],
      }).fetcher;
      await expect(hub.learnSkill("https://github.com/acme/many/tree/dev", null, "main")).rejects.toThrow(
        /holds 2 skills\. Learn one at a time: give its folder link, like https:\/\/github\.com\/acme\/many\/tree\/dev\/a\. The skills: a, b\./,
      );
      await expect(hub.learnSkill("https://github.com/acme/gone", null, "main")).rejects.toThrow(/Only public repositories/);
    });
  });

  it("learns from a workspace file, and refuses pages with almost no text", async () => {
    await inHub("learn-d", async (hub) => {
      await hub.codeWriteFile("/workspace/notes/skill.md", SKILL_MD);
      hub.skillDrafter = async () => {
        throw new Error("a SKILL.md needs no model");
      };
      expect(await hub.learnSkill("/workspace/notes/skill.md", null, "main")).toMatchObject({ name: "pdf-forms", imported: true });

      hub.learnFetch = fakeWeb({ "https://spa.example/": [200, "<html><body><div id=app></div></body></html>", "text/html"] }).fetcher;
      await expect(hub.learnSkill("https://spa.example/", null, "main")).rejects.toThrow(/too little text/);
      await expect(hub.learnSkill("/workspace/nope.md", null, "main")).rejects.toThrow(/No such file/);
    });
  });
});
