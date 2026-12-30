import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4Prompt } from "@ai-sdk/provider";
import { isStepCount, jsonSchema, streamText, tool } from "ai";
import { describe, expect, it } from "vitest";
import { type Claim, emptyClaim, keepingItsWord } from "../src/models/claims";

const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
const call = (toolName: string, input: object) => ({ type: "tool-call" as const, toolCallId: "1", toolName, input });
const none = { exists: async () => false };
const LIST = "I've created a packing list and saved it as a file.\n\nYou can find the list at `/workspace/packing.md`.";

describe("a reply that says something was saved", () => {
  const claim = (reply: string, prompt: LanguageModelV4Prompt = [user("Save me a list")], o = none): Promise<Claim | null> => emptyClaim(reply, prompt, o);

  it("is caught when no tool did it", async () => {
    expect(await claim(LIST)).toEqual({ kind: "file", path: "/workspace/packing.md" });
    expect(await claim("Die Liste liegt unter /workspace/liste.md.")).toEqual({ kind: "file", path: "/workspace/liste.md" });
    expect(await claim("I've saved the list as a file for you.")).toEqual({ kind: "file" });
    expect(await claim("I saved it to packing.md")).toEqual({ kind: "file" });
    expect(await claim("Noted: your favorite car is a Skoda.")).toEqual({ kind: "memory" });
    expect(await claim("I've added that to my memory.")).toEqual({ kind: "memory" });
  });

  it("is left alone when it is true, or says no such thing", async () => {
    expect(await claim(LIST, [user("x")], { exists: async () => true })).toBeNull();
    const wrote: LanguageModelV4Prompt = [user("x"), { role: "assistant", content: [call("write", { path: "/workspace/packing.md" })] }];
    expect(await claim(LIST, wrote)).toBeNull();
    expect(await claim("Noted: you like tea.", [user("x"), { role: "assistant", content: [call("set_context", {})] }])).toBeNull();
    for (const fine of ["Files live in /workspace/ or /workspace/uploads.", "Here is a list.", "Your notes mention a file.", "Noted. What next?", "I can save it as a file if you like."]) expect(await claim(fine), fine).toBeNull();
  });

  it("isn't excused by a save in an earlier reply", async () => {
    const before: LanguageModelV4Prompt = [user("x"), { role: "assistant", content: [call("set_context", {})] }, { role: "assistant", content: [{ type: "text", text: "Noted: tea." }] }, user("And coffee")];
    expect(await claim("Noted: you like coffee.", before)).toEqual({ kind: "memory" });
  });
});

describe("the check during a reply", () => {
  const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } };
  const stop = { unified: "stop" as const, raw: "stop" };
  /** Streams `says` in turn, and answers our note with `mends`. */
  function model(says: string[], mends: LanguageModelV4Content[]) {
    const notes: LanguageModelV4CallOptions[] = [];
    let n = 0;
    const m: LanguageModelV4 = {
      specificationVersion: "v4", provider: "test", modelId: "t", supportedUrls: {},
      doGenerate: async (o) => (notes.push(o), { content: mends, finishReason: stop, usage, warnings: [] }),
      doStream: async () => {
        const delta = says[n++]!;
        return { stream: new ReadableStream({ start(c) {
          for (const p of [{ type: "stream-start", warnings: [] }, { type: "text-start", id: "0" }, { type: "text-delta", id: "0", delta }, { type: "text-end", id: "0" }, { type: "finish", finishReason: stop, usage }] as const) c.enqueue(p as never);
          c.close();
        } }) };
      },
    };
    return { m, notes };
  }
  async function run(m: LanguageModelV4, withTool = true) {
    const saved: string[] = [];
    const write = tool({ inputSchema: jsonSchema<{ path: string }>({ type: "object", properties: { path: { type: "string" } } }), execute: async ({ path }) => (saved.push(path), "ok") });
    const r = streamText({ model: keepingItsWord(m, none), prompt: "Save me a list", stopWhen: isStepCount(5), ...(withTool ? { tools: { write } } : {}) });
    await r.consumeStream();
    return { saved, steps: await r.steps };
  }

  it("has the model save it after all, and counts what that cost", async () => {
    const { m, notes } = model([LIST, "Saved."], [{ type: "text", text: "Sorry!" }, { type: "tool-call", toolCallId: "w", toolName: "write", input: '{"path":"/workspace/packing.md"}' }]);
    const { saved, steps } = await run(m);
    expect(saved).toEqual(["/workspace/packing.md"]);
    expect(steps.map((s) => s.text)).toEqual([LIST, "Saved."]);
    expect(steps[0]!.usage.inputTokens).toBe(20);
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes[0]!.prompt.at(-1))).toContain("there is no such file");
  });

  it("says so when it still doesn't, or can't", async () => {
    const stubborn = model([LIST], [{ type: "text", text: "OK" }]);
    expect((await run(stubborn.m)).steps.map((s) => s.text)).toEqual([`${LIST}\n\nNote from NuxPilot: there is no file at /workspace/packing.md. If you wanted one, ask again.`]);
    const without = model([LIST], []);
    expect((await run(without.m, false)).steps[0]!.text).toContain("there is no file at");
    expect(without.notes).toHaveLength(0);
  });
});
