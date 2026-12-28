import { describe, expect, it } from "vitest";
import {
  describeSource,
  draftFromModel,
  fakeSkillMd,
  htmlToText,
  looksLikeSkillMd,
  parseSource,
  pickSkillFiles,
  referencePath,
  skillFolders,
} from "../src/skills/learn";

describe("parseSource", () => {
  it("reads workspace paths, GitHub links and other links", () => {
    expect(parseSource("/workspace/uploads/guide.pdf")).toEqual({ kind: "file", path: "/workspace/uploads/guide.pdf" });
    expect(parseSource("workspace/a.md")).toEqual({ kind: "file", path: "/workspace/a.md" });
    expect(parseSource("https://github.com/acme/skills")).toEqual({ kind: "github", owner: "acme", repo: "skills", ref: null, dir: "" });
    expect(parseSource("https://github.com/acme/skills.git")).toMatchObject({ repo: "skills" });
    expect(parseSource("https://github.com/acme/skills/tree/main/skills/pdf")).toEqual({ kind: "github", owner: "acme", repo: "skills", ref: "main", dir: "skills/pdf" });
    expect(parseSource("https://github.com/acme/skills/blob/v2/skills/pdf/SKILL.md")).toEqual({ kind: "github", owner: "acme", repo: "skills", ref: "v2", dir: "skills/pdf" });
    expect(parseSource("https://example.com/guide")).toEqual({ kind: "url", url: "https://example.com/guide" });
    // A GitHub page that is not a repository is just a page.
    expect(parseSource("https://github.com/acme")).toEqual({ kind: "url", url: "https://github.com/acme" });
  });

  it("refuses what it can't read", () => {
    expect(() => parseSource("not a link")).toThrow(/web address/);
    expect(() => parseSource("ftp://example.com/x")).toThrow(/http/);
  });

  it("names sources for the owner", () => {
    expect(describeSource(parseSource("https://github.com/acme/skills/tree/main/pdf"))).toBe("github.com/acme/skills/pdf");
  });
});

describe("repositories", () => {
  const paths = ["README.md", "skills/pdf/SKILL.md", "skills/pdf/forms.md", "skills/pdf/scripts/fill.py", "skills/pdf/LICENSE.txt", "skills/docx/SKILL.md", "skills/docx/ooxml.md"];

  it("finds skill folders under a folder, top level first", () => {
    expect(skillFolders(paths, "")).toEqual(["skills/pdf", "skills/docx"].sort((a, b) => a.length - b.length || a.localeCompare(b)));
    expect(skillFolders(paths, "skills/pdf")).toEqual(["skills/pdf"]);
    expect(skillFolders(["SKILL.md", "notes.md"], "")).toEqual([""]);
  });

  it("copies text files as references and lists scripts as skipped", () => {
    const pick = pickSkillFiles(paths, "skills/pdf");
    expect(pick.references).toEqual([{ from: "skills/pdf/forms.md", to: "references/forms.md" }]);
    expect(pick.skipped).toEqual(["scripts/fill.py"]);
  });

  it("names references safely and uniquely", () => {
    const used = new Set<string>();
    expect(referencePath("docs/Forms Guide.MD", used)).toBe("references/docs-forms-guide.md");
    expect(referencePath("docs/forms guide.md", used)).toBe("references/docs-forms-guide-2.md");
    expect(referencePath("references/data.json", used)).toBe("references/data.json");
    expect(referencePath("___.md", used)).toBeNull();
  });
});

describe("drafts", () => {
  it("turns a model's SKILL.md into a draft that keeps the source", () => {
    const answer = "```markdown\n---\nname: brew-coffee\ndescription: \"Brew pour-over coffee step by step when the owner asks for coffee help.\"\n---\n\n## Steps\n1. Boil water.\n```";
    const d = draftFromModel(answer, "https://example.com/coffee", "Pour-over guide text", new Date("2026-12-25T10:00:00Z"));
    expect(d).toMatchObject({ name: "brew-coffee", scripts: [], allowedHosts: [], secrets: [], fixtures: [] });
    expect(d.instructions).toContain("Boil water");
    expect(d.references).toEqual([{ path: "references/source.md", content: "Source: https://example.com/coffee\nRead on: 2026-12-25\n\nPour-over guide text" }]);
  });

  it("refuses an answer that isn't a skill", () => {
    expect(() => draftFromModel("Sure! Here is a summary.", "x", "y")).toThrow();
  });

  it("knows a SKILL.md when it sees one", () => {
    expect(looksLikeSkillMd("---\nname: x\ndescription: y\n---\nbody")).toBe(true);
    expect(looksLikeSkillMd("# Just a guide")).toBe(false);
  });

  it("makes a predictable fake draft for the e2e engine", () => {
    const md = fakeSkillMd("# Watering Plants\nWater weekly.", null);
    expect(draftFromModel(md, "x", "y").name).toBe("watering-plants");
  });

  it("reads pages without their menus and scripts", () => {
    expect(htmlToText("<nav>Home</nav><script>x()</script><h1>Title</h1><p>One &amp; two</p>")).toBe("Title\n One & two");
  });
});
