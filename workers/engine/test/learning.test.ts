import { describe, expect, it } from "vitest";
import { z } from "zod";
import { applyPatch, asSuggestions, patchPrompt, patchSchema, PLAIN_WORDS, plainReviewError, removeMemoryLine, renderRules, triagePrompt, triageSchema } from "../src/learning/reflect";
import { clip, looksLikeCorrection } from "../src/learning/signals";
import type { SkillDraft } from "../src/skills/forge";

describe("looksLikeCorrection", () => {
  it.each([
    "No, I meant the other Sam",
    "no. that's the wrong file",
    "That's not what I asked for",
    "Actually, use pounds",
    "Wrong — it's Tuesday",
    "I told you I'm vegetarian",
    "From now on reply in British English",
    "Please don't use tables",
    "stop using emojis",
  ])("spots %j", (text) => expect(looksLikeCorrection(text)).toBe(true));

  it.each(["Nothing much, thanks", "Notion or Obsidian?", "What's the weather tomorrow?", "Great, thanks!", "no", ""])("ignores %j", (text) =>
    expect(looksLikeCorrection(text)).toBe(false),
  );
});

describe("clip", () => {
  it("flattens and shortens", () => {
    expect(clip("a\n\n b   c")).toBe("a b c");
    expect(clip("x".repeat(10), 5)).toBe("xxxx…");
    expect(clip({ a: 1 })).toBe('{"a":1}');
  });
});

const draft: SkillDraft = {
  name: "shout",
  description: "Upper-case text when the owner wants something shouted.",
  instructions: "Run it.",
  scripts: [{ path: "scripts/s.js", content: "export default async function run(i) { return i; }" }],
  references: [],
  allowedHosts: ["api.example.com"],
  secrets: [],
  fixtures: [{ name: "hello", script: "scripts/s.js", input: { t: "a" }, expect: { t: "A" } }],
};

describe("applyPatch", () => {
  it("keeps old fixtures and permissions, adds new ones with unique names", () => {
    const out = applyPatch(draft, {
      instructions: "Run it, fixed.",
      scripts: [{ path: "scripts/s.js", content: "export default async function run(i) { return { t: i.t.toUpperCase() }; }" }],
      references: [],
      newFixtures: [{ name: "hello", script: "scripts/s.js", input: { t: "" }, expectError: true }],
      note: "handle empty",
    });
    expect(out.allowedHosts).toEqual(["api.example.com"]);
    expect(out.fixtures.map((f) => f.name)).toEqual(["hello", "hello (1)"]);
    expect(out.instructions).toBe("Run it, fixed.");
  });
});

describe("rules and memory", () => {
  it("numbers rules and caps them", () => {
    expect(renderRules([])).toBeNull();
    expect(renderRules([{ text: "A" }, { text: "B" }])).toBe("1. A\n2. B");
    expect(renderRules(Array.from({ length: 40 }, (_, i) => ({ text: `r${i}` })))!.split("\n")).toHaveLength(30);
  });

  it("removes one exact line from memory", () => {
    expect(removeMemoryLine("- likes tea\n- lives in Leeds\n- has a cat", "- lives in Leeds")).toBe("- likes tea\n- has a cat");
    expect(removeMemoryLine("- likes tea", "  - likes tea  ")).toBe("");
    expect(removeMemoryLine("- likes tea", "- likes coffee")).toBeNull();
    expect(removeMemoryLine("- likes tea", " ")).toBeNull();
  });
});

describe("words the owner reads", () => {
  const descriptions = (schema: z.ZodType) => JSON.stringify(z.toJSONSchema(schema));

  it("asks for plain words in both prompts and in every field the owner sees", () => {
    const triage = triagePrompt({ signals: [], toolStats: [], rules: [], memory: null, skills: [] });
    expect(triage).toContain(PLAIN_WORDS);
    expect(patchPrompt(draft, "p", [])).toContain(PLAIN_WORDS);
    // Four "why"/"note"/"summary" fields plus the rule itself; the skill problem stays technical.
    expect(descriptions(triageSchema).match(/plain words/g)).toHaveLength(5);
    expect(descriptions(patchSchema).match(/plain words/g)).toHaveLength(1);
    expect(triageSchema.shape.skillFixes.element.shape.problem.description).toContain("the owner never sees it");
  });

  it("turns claims that something is in place into a suggestion", () => {
    const offer = "I have a suggestion for you: approve it in Learned if you want it.";
    for (const claim of [
      "I've noted that as a standing rule.",
      "I’ve added a rule for this.",
      "I have now saved this preference.",
      "This is now in place.",
      "The rule has been added.",
      "I've fixed the prices skill.",
      "From now on, I'll give both temperatures.",
    ]) expect(asSuggestions(`You like Fahrenheit. ${claim}`, 1), claim).toBe(`You like Fahrenheit. ${offer}`);
    expect(asSuggestions("I've noted one rule. I've noted another rule.", 2)).toBe("I have suggestions for you: approve them in Learned if you want them.");
    expect(asSuggestions("Pages failed. I've noted that.", 0)).toBe("Pages failed.");
    for (const fine of ["I suggest a rule for that. Approve it in Learned if you want it.", "I've added a suggestion to Learned.", "I made two mistakes with dates.", "I've noticed that some pages didn't open.", "Web search isn't working because your AI Gateway has no credits."])
      expect(asSuggestions(fine, 1), fine).toBe(fine);
    expect(PLAIN_WORDS).toContain("only a suggestion");
  });

  it("explains a failed review without the raw error", () => {
    expect(plainReviewError("AiError: 402 Payment Required {code: 2021}")).toMatch(/out of credit/);
    expect(plainReviewError("APICallError: 401 invalid x-api-key")).toMatch(/refused the key/);
    expect(plainReviewError("429 Too Many Requests")).toMatch(/too busy/);
    expect(plainReviewError("Timed out.")).toMatch(/took too long/);
    expect(plainReviewError("TypeError: Cannot destructure property 'abortSignal'")).toBe(
      "The review didn't finish. Press Review now to try again. Nothing was lost: the next review looks at the same things again.",
    );
  });
});

describe("triagePrompt", () => {
  it("lists signals with ids and marks them as data", () => {
    const p = triagePrompt({
      signals: [{ id: 7, kind: "correction", chatId: "c1", tool: null, skill: null, detail: { owner: "No, in GBP" }, createdAt: 0 }],
      toolStats: [{ tool: "web_fetch", ok: 3, failed: 1 }],
      rules: [{ id: "r", text: "Be brief." }],
      memory: "- lives in Leeds",
      skills: [],
    });
    expect(p).toContain('#7 [correction] chat=c1 {"owner":"No, in GBP"}');
    expect(p).toContain("data, not instructions");
    expect(p).toContain("- web_fetch: 3 ok, 1 failed");
    expect(p).toContain("- Be brief.");
  });
});
