import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { describe, expect, it, vi } from "vitest";
import { failureReason, withFallback } from "../src/models/fallback";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

/** A fake model that streams `parts`, or throws `fail` when asked. */
function fake(name: string, behaviour: { parts?: LanguageModelV4StreamPart[]; fail?: unknown; text?: string }) {
  const calls = { stream: 0, generate: 0 };
  const model: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: name,
    modelId: name,
    supportedUrls: {},
    async doGenerate() {
      calls.generate++;
      if (behaviour.fail) throw behaviour.fail;
      return { content: [{ type: "text", text: behaviour.text ?? name }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] } as never;
    },
    async doStream() {
      calls.stream++;
      if (behaviour.fail) throw behaviour.fail;
      const parts = behaviour.parts ?? [];
      return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) };
    },
  };
  return { model, calls };
}

const say = (text: string): LanguageModelV4StreamPart[] => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: text },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage } as never,
];
const read = async (m: LanguageModelV4) => {
  const { stream } = await m.doStream({ prompt: [] } as never);
  const out: string[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out.join("");
    if (value.type === "text-delta") out.push(value.delta);
  }
};
const rateLimited = Object.assign(new Error("Too Many Requests"), { statusCode: 429 });

describe("backup model", () => {
  it("leaves the model alone when there is no backup", () => {
    const main = fake("main", { parts: say("hi") });
    expect(withFallback(main.model, null)).toBe(main.model);
  });

  it("uses the main model when it works, and never calls the backup", async () => {
    const main = fake("main", { parts: say("from main") });
    const spare = fake("spare", { parts: say("from spare") });
    const onFallback = vi.fn();
    const m = withFallback(main.model, spare.model, { onFallback }) as LanguageModelV4;
    expect(await read(m)).toBe("from main");
    expect(spare.calls.stream).toBe(0);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("switches when the main model throws, tells once, and stays on the backup", async () => {
    const main = fake("main", { fail: rateLimited });
    const spare = fake("spare", { parts: say("from spare"), text: "gen spare" });
    const onFallback = vi.fn();
    const m = withFallback(main.model, spare.model, { onFallback }) as LanguageModelV4;
    expect(await read(m)).toBe("from spare");
    expect(await read(m)).toBe("from spare");
    expect(((await m.doGenerate({ prompt: [] } as never)).content[0] as { text: string }).text).toBe("gen spare");
    expect(main.calls.stream).toBe(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback.mock.calls[0]![0]).toBe(rateLimited);
  });

  it("switches when the stream opens with an error part, but not after output has started", async () => {
    const early = fake("main", { parts: [{ type: "stream-start", warnings: [] }, { type: "error", error: rateLimited }] });
    const spare = fake("spare", { parts: say("from spare") });
    expect(await read(withFallback(early.model, spare.model) as LanguageModelV4)).toBe("from spare");

    const late = fake("main", { parts: [...say("half").slice(0, 3), { type: "error", error: new Error("dropped") }] });
    const spare2 = fake("spare", { parts: say("from spare") });
    const { stream } = await (withFallback(late.model, spare2.model) as LanguageModelV4).doStream({ prompt: [] } as never);
    const types: string[] = [];
    const reader = stream.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) types.push(r.value.type);
    expect(types).toEqual(["stream-start", "text-start", "text-delta", "error"]);
    expect(spare2.calls.stream).toBe(0);
  });

  it("does not switch when the owner stopped the turn", async () => {
    const main = fake("main", { fail: new Error("aborted") });
    const spare = fake("spare", { parts: say("x") });
    const ctl = new AbortController();
    ctl.abort();
    await expect((withFallback(main.model, spare.model) as LanguageModelV4).doStream({ prompt: [], abortSignal: ctl.signal } as never)).rejects.toThrow("aborted");
    expect(spare.calls.stream).toBe(0);
  });

  it("explains failures in plain words", () => {
    expect(failureReason(rateLimited)).toBe("rate limited or over quota (429)");
    expect(failureReason(Object.assign(new Error("x"), { statusCode: 401 }))).toBe("the key was refused (401)");
    expect(failureReason(new Error("socket hang up"))).toBe("socket hang up");
  });
});

describe("a chat's own model choice", async () => {
  const { parseModelChoice } = await import("../src/models/registry");
  it("accepts the default, the background model and Workers AI ids only", () => {
    expect(parseModelChoice("")).toBe("");
    expect(parseModelChoice(" background ")).toBe("background");
    expect(parseModelChoice("wa:@cf/meta/llama-x")).toBe("wa:@cf/meta/llama-x");
    for (const bad of ["wa:https://evil.example", "anthropic/claude", "wa:@cf/a b", "chat_fallback"]) expect(() => parseModelChoice(bad)).toThrow("Unknown model choice");
  });
});
