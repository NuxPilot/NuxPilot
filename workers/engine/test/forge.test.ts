import { describe, expect, it } from "vitest";
import { checkDraft, diffLines, draftFromSkillMd, judge, matches, permissionChange, renderSkillMd, type SkillDraft } from "../src/skills/forge";

const base = (over: Partial<SkillDraft> = {}): SkillDraft => ({
  name: "word-count",
  description: "Count the words in a piece of text when the owner asks how long something is.",
  instructions: "Run scripts/count.js with { text }.",
  scripts: [{ path: "scripts/count.js", content: "export default async function run(input) { return { words: input.text.split(/\\s+/).length }; }" }],
  references: [],
  allowedHosts: [],
  secrets: [],
  fixtures: [{ name: "two", script: "scripts/count.js", input: { text: "a b" }, expect: { words: 2 } }],
  ...over,
});

describe("checkDraft", () => {
  it("accepts a valid draft and tidies it", () => {
    const d = checkDraft(base({ description: "  Count   the words in text, when asked how long it is. ", allowedHosts: ["API.Example.com"] }));
    expect(d.description).toBe("Count the words in text, when asked how long it is.");
    expect(d.allowedHosts).toEqual(["api.example.com"]);
  });

  it("accepts an instructions-only skill", () => {
    expect(() => checkDraft(base({ scripts: [], fixtures: [] }))).not.toThrow();
  });

  it.each([
    [{ name: "Word Count" }, /name/],
    [{ name: "word--count" }, /name/],
    [{ description: "too short" }, /description/],
    [{ instructions: "  " }, /instructions/],
    [{ scripts: [{ path: "count.js", content: "export default function run() {}" }] }, /scripts\/<name>\.js/],
    [{ scripts: [{ path: "scripts/count.js", content: "module.exports = () => 1" }] }, /default function/],
    [{ references: [{ path: "refs/a.md", content: "x" }] }, /references\//],
    [{ allowedHosts: ["https://api.example.com"] }, /exact public hostname/],
    [{ allowedHosts: ["10.0.0.1"] }, /exact public hostname/],
    [{ allowedHosts: ["localhost"] }, /exact public hostname/],
    [{ allowedHosts: ["db.internal"] }, /exact public hostname/],
    [{ secrets: ["API_KEY"] }, /allowed hosts/],
    [{ allowedHosts: ["api.example.com"], secrets: ["api-key"] }, /UPPER_SNAKE/],
    [{ fixtures: [] }, /at least one fixture/],
    [{ fixtures: [{ name: "x", script: "scripts/other.js", input: {}, expect: 1 }] }, /not one of the scripts/],
    [{ fixtures: [{ name: "x", script: "scripts/count.js", input: {} }] }, /needs expect/],
  ] as [Partial<SkillDraft>, RegExp][])("rejects %o", (over, message) => {
    expect(() => checkDraft(base(over))).toThrow(message);
  });

  it("rejects hosts on a skill without scripts", () => {
    expect(() => checkDraft(base({ scripts: [], fixtures: [], allowedHosts: ["api.example.com"] }))).toThrow(/only matter for scripts/);
  });

  it("rejects duplicate paths", () => {
    const s = base().scripts[0]!;
    expect(() => checkDraft(base({ scripts: [s, s] }))).toThrow(/same path/);
  });
});

describe("renderSkillMd", () => {
  it("round-trips through draftFromSkillMd with permissions as metadata", () => {
    const md = renderSkillMd(base({ allowedHosts: ["api.example.com"], secrets: ["EXAMPLE_KEY"] }));
    expect(md).toContain('allowed-hosts: "api.example.com"');
    expect(md).toContain('secrets: "EXAMPLE_KEY"');
    const back = draftFromSkillMd(md);
    expect(back.name).toBe("word-count");
    expect(back.instructions).toBe("Run scripts/count.js with { text }.");
    // Imports are instructions only: permissions are not carried over.
    expect(back.allowedHosts).toEqual([]);
  });

  it("quotes descriptions that YAML would misread", () => {
    const d = checkDraft(base({ description: "Convert: GBP to USD # at today's rate, when asked." }));
    expect(draftFromSkillMd(renderSkillMd(d)).description).toBe(d.description);
  });
});

describe("draftFromSkillMd", () => {
  it("rejects text without frontmatter", () => {
    expect(() => draftFromSkillMd("just some text")).toThrow(/Not a valid SKILL.md/);
  });
});

describe("matches and judge", () => {
  it("matches objects as subsets and arrays exactly", () => {
    expect(matches({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 2 } })).toBe(true);
    expect(matches({ a: 1 }, { a: "1" })).toBe(false);
    expect(matches([1, 2], [1])).toBe(false);
    expect(matches([{ a: 1, b: 2 }], [{ a: 1 }])).toBe(true);
    expect(matches(null, {})).toBe(false);
    expect(matches("x", "x")).toBe(true);
  });

  it("judges outputs and errors", () => {
    const f = base().fixtures[0]!;
    expect(judge(f, { ok: true, output: { words: 2, chars: 3 } }, 5).pass).toBe(true);
    expect(judge(f, { ok: true, output: { words: 3 } }, 5)).toMatchObject({ pass: false, reason: expect.stringContaining("Expected") });
    expect(judge(f, { ok: false, error: "boom" }, 5)).toMatchObject({ pass: false, error: "boom" });
    const e = { ...f, expect: undefined, expectError: true };
    expect(judge(e, { ok: false, error: "bad input" }, 5).pass).toBe(true);
    expect(judge(e, { ok: true, output: 1 }, 5).pass).toBe(false);
  });
});

describe("diffLines and permissionChange", () => {
  it("diffs by line", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
      { op: " ", text: "a" },
      { op: "-", text: "b" },
      { op: "+", text: "x" },
      { op: " ", text: "c" },
    ]);
    expect(diffLines("", "a")).toEqual([{ op: "+", text: "a" }]);
  });

  it("reports added and removed permissions", () => {
    expect(permissionChange({ allowedHosts: ["a.com"], secrets: [] }, { allowedHosts: ["b.com"], secrets: ["K_EY"] })).toEqual({
      addedHosts: ["b.com"],
      removedHosts: ["a.com"],
      addedSecrets: ["K_EY"],
      removedSecrets: [],
    });
    expect(permissionChange(null, { allowedHosts: [], secrets: [] }).addedHosts).toEqual([]);
  });
});
