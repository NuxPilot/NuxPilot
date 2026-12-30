import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Prompt } from "@ai-sdk/provider";
import { generateText, jsonSchema, streamText, tool } from "ai";
import { describe, expect, it } from "vitest";
import { fitted, isTooLong, type SavedSummary, turnsOf } from "../src/models/fit";

const text = (role: "user" | "assistant", t: string) => ({ role, content: [{ type: "text" as const, text: t }] });
const words = (label: string, chars: number) => `${label} ${"word ".repeat(chars / 5)}`;

/** A model that notes what it is asked, and answers a summary when asked for one. */
let models = 0;
function recorder(fail: { tooLongOnce?: boolean; noSummary?: boolean; reports?: number } = {}) {
  const asked: LanguageModelV4Prompt[] = [];
  const summaries: string[] = [];
  const answer = (o: LanguageModelV4CallOptions) => {
    const isSummary = o.prompt[0]?.role === "system" && o.prompt[0].content.startsWith("You shorten");
    if (isSummary) {
      if (fail.noSummary) throw new Error("no summary today");
      summaries.push(JSON.stringify(o.prompt.at(-1)));
      return `SUMMARY ${summaries.length}`;
    }
    asked.push(o.prompt);
    if (fail.tooLongOnce && asked.length === 1) throw new Error("the request exceeds the available context size, try increasing it");
    return "answer";
  };
  const total = fail.reports;
  const usage = { inputTokens: { total, noCache: total, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } };
  const finishReason = { unified: "stop" as const, raw: "stop" };
  const model: LanguageModelV4 = {
    specificationVersion: "v4", provider: "test", modelId: `test-${models++}`, supportedUrls: {},
    doGenerate: async (o) => ({ content: [{ type: "text", text: answer(o) }], finishReason, usage, warnings: [] }),
    doStream: async (o) => {
      const t = answer(o);
      return { stream: new ReadableStream({ start(c) {
        for (const p of [{ type: "stream-start", warnings: [] }, { type: "text-start", id: "0" }, { type: "text-delta", id: "0", delta: t }, { type: "text-end", id: "0" }, { type: "finish", finishReason, usage }] as const) c.enqueue(p as never);
        c.close();
      } }) };
    },
  };
  return { model, asked, summaries };
}

function memory() {
  let saved: SavedSummary | undefined;
  return { get: async () => saved, put: async (s: SavedSummary) => void (saved = s), now: () => saved };
}
const history = (n: number, chars = 4_000) => Array.from({ length: n }, (_, i) => [text("user", words(`question ${i}`, chars)), text("assistant", words(`reply ${i}`, chars))]).flat();
const sizeOf = (p: LanguageModelV4Prompt) => JSON.stringify(p).length / 3.2;

describe("a conversation and the model's context", () => {
  it("goes out as it is when it fits, or when the size isn't known", async () => {
    for (const context of [100_000, null]) {
      const r = recorder();
      const messages = [...history(4), text("user", "now")];
      await generateText({ model: fitted(r.model, { context: async () => context, store: memory() }), messages });
      expect(r.summaries).toHaveLength(0);
      expect(r.asked[0]).toHaveLength(9);
    }
  });

  it("has its older part summarised when it doesn't, and that summary is used again", async () => {
    const r = recorder();
    const store = memory();
    const model = fitted(r.model, { context: async () => 16_000, store });
    const past = history(8);
    const one = streamText({ model, system: "Be kind.", messages: [...past, text("user", "the newest question")] });
    expect(await one.text).toBe("answer");
    const calls = r.summaries.length;
    expect(calls).toBeGreaterThan(0);
    expect(r.summaries[0]).toContain("question 0");
    const sent = r.asked[0]!;
    expect(sizeOf(sent)).toBeLessThan(16_000 * 0.75);
    expect(sent[0]).toMatchObject({ role: "system", content: "Be kind." });
    expect(JSON.stringify(sent[1])).toContain(`SUMMARY ${calls}`);
    expect(sent[1]!.role).toBe("user");
    expect(JSON.stringify(sent.at(-1))).toContain("the newest question");
    // Two user messages in a row break many local models.
    expect(sent.every((m, i) => i === 0 || m.role !== "user" || sent[i - 1]!.role !== "user")).toBe(true);

    await generateText({ model, messages: [...past, text("user", "the newest question"), text("assistant", "answer"), text("user", "and then?")] });
    expect(r.summaries).toHaveLength(calls);
    expect(JSON.stringify(r.asked[1])).toContain(`SUMMARY ${calls}`);

    // Much later: the old summary goes into the new one.
    await generateText({ model, messages: [...past, ...history(8).map((m) => ({ ...m })), text("user", "last")] });
    expect(r.summaries.length).toBeGreaterThan(calls);
    expect(r.summaries[calls]).toContain(`SUMMARY ${calls}`);
  });

  it("is summarised from every word the owner wrote, and says where the rest can be found", async () => {
    const r = recorder();
    const long = (i: number, fact = "") => text("user", `${words(`part ${i}`, 8_000)}${fact}${words("", 8_000)}`);
    const messages = [long(1, "The code word is BLUE HERON."), text("assistant", "ok"), long(2), text("assistant", "ok"), long(3), text("assistant", "ok"), long(4), text("assistant", "ok"), text("user", "What is the code word?")];
    const search_chats = tool({ inputSchema: jsonSchema({ type: "object", properties: {} }) });
    await generateText({ model: fitted(r.model, { context: async () => 16_000, store: memory() }), messages, tools: { search_chats } });
    expect(r.summaries.join()).toContain("BLUE HERON");
    // One part at a time, each well within the context.
    expect(r.summaries.length).toBeGreaterThan(1);
    for (const s of r.summaries) expect(s.length / 3.2).toBeLessThan(16_000 * 0.7);
    expect(JSON.stringify(r.asked[0])).toContain("look for it with search_chats");
  });

  it("isn't mixed up with another branch of the chat", async () => {
    const r = recorder();
    const store = memory();
    const model = fitted(r.model, { context: async () => 16_000, store });
    await generateText({ model, messages: [...history(8), text("user", "x")] });
    const calls = r.summaries.length;
    const edited = [text("user", words("something else", 4_000)), ...history(8).slice(1)];
    await generateText({ model, messages: [...edited, text("user", "x")] });
    expect(r.summaries[calls]).toContain("something else");
    expect(r.summaries[calls]).not.toContain("SUMMARY");
  });

  it("within one long turn, has its older tool results cut", async () => {
    const r = recorder();
    const step = (i: number) => [
      { role: "assistant" as const, content: [{ type: "tool-call" as const, toolCallId: `c${i}`, toolName: "web_fetch", input: {} }] },
      { role: "tool" as const, content: [{ type: "tool-result" as const, toolCallId: `c${i}`, toolName: "web_fetch", output: { type: "text" as const, value: words(`page ${i}`, 20_000) } }] },
    ];
    await generateText({ model: fitted(r.model, { context: async () => 16_000, store: memory() }), messages: [text("user", "read these"), ...[1, 2, 3].flatMap(step)] });
    const sent = r.asked[0]!;
    expect(sizeOf(sent)).toBeLessThan(16_000);
    expect(sent.filter((m) => m.role === "tool")).toHaveLength(3);
    expect(JSON.stringify(sent)).toContain("Shortened to fit");
    expect(JSON.stringify(sent.at(-1)).length).toBeGreaterThan(JSON.stringify(sent[2]).length * 5);
  });

  it("is tried once more, smaller, when the server still finds it too long", async () => {
    const r = recorder({ tooLongOnce: true });
    const one = await generateText({ model: fitted(r.model, { context: async () => 16_000, store: memory() }), messages: [...history(4), text("user", "x")], maxRetries: 0 });
    expect(one.text).toBe("answer");
    expect(sizeOf(r.asked[1]!)).toBeLessThan(sizeOf(r.asked[0]!));
  });

  it("is summarised later once the model counts fewer tokens than we do", async () => {
    // About 21K by our count, for a model with room for 16K, that then turns out to count half.
    const messages = [...history(4, 6_000), text("user", "x")];
    const r = recorder({ reports: 2_000 });
    const model = fitted(r.model, { context: async () => 16_000, store: memory() });
    await generateText({ model, messages: [text("user", words("first", 12_800))] });
    await generateText({ model, messages });
    expect(r.summaries).toHaveLength(0);
    const cautious = recorder();
    await generateText({ model: fitted(cautious.model, { context: async () => 16_000, store: memory() }), messages });
    expect(cautious.summaries.length).toBeGreaterThan(0);
  });

  it("is still answered when no summary can be made", async () => {
    const r = recorder({ noSummary: true });
    const store = memory();
    const one = await generateText({ model: fitted(r.model, { context: async () => 16_000, store }), messages: [...history(8), text("user", "x")] });
    expect(one.text).toBe("answer");
    expect(JSON.stringify(r.asked[0])).toContain("earlier messages were left out");
    // Not kept, so the next message tries again.
    expect(store.now()).toBeUndefined();
  });

  it("gets a plain error when even the instructions don't fit", async () => {
    const r = recorder();
    await expect(generateText({ model: fitted(r.model, { context: async () => 4_096, store: memory() }), system: words("rules", 20_000), prompt: "hi" })).rejects.toThrow(/Choose a larger context size/);
  });
});

it("recognises the servers' own words for too long", () => {
  for (const m of [
    "the request exceeds the available context size, try increasing it",
    "Trying to keep the first 9000 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough: context overflow",
    "This model's maximum context length is 8192 tokens",
    "input length exceeds the context length",
    "prompt is too long: 210000 tokens",
  ]) expect(isTooLong(new Error(m)), m).toBe(true);
  for (const m of ["rate limited", '"x" does not support tools', "Your model server refused the key."]) expect(isTooLong(new Error(m)), m).toBe(false);
});

it("counts a turn from what the owner wrote", () => {
  expect(turnsOf([text("user", "a"), text("user", "a reminder"), text("assistant", "b"), text("user", "c")]).map((t) => t.length)).toEqual([3, 1]);
});
