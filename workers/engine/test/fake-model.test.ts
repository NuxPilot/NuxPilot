import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeModel, nextStep, scriptedCalls } from "../src/models/fake";

type Prompt = Parameters<typeof nextStep>[0];
const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
const result = (toolName: string, value: string) => ({
  role: "tool" as const,
  content: [{ type: "tool-result" as const, toolCallId: "1", toolName, output: { type: "text" as const, value } }],
});

describe("fake model (e2e only)", () => {
  it("echoes the owner's first line", () => {
    expect(nextStep([user("hello there\n<remind>local time</remind>")] as Prompt)).toEqual({ text: "Fake reply: hello there" });
  });

  it("calls scripted tools in order, then reports their results", () => {
    const text = 'Go [tool:read {"path":"/workspace/a.md"}] then [tool:set_context {"label":"memory"}]';
    expect(scriptedCalls(text)).toEqual([
      { toolName: "read", input: '{"path":"/workspace/a.md"}' },
      { toolName: "set_context", input: '{"label":"memory"}' },
    ]);
    expect(nextStep([user(text)] as Prompt)).toEqual({ call: { toolName: "read", input: '{"path":"/workspace/a.md"}' } });
    expect(nextStep([user(text), result("read", "file text")] as Prompt)).toEqual({ call: { toolName: "set_context", input: '{"label":"memory"}' } });
    const done = nextStep([user(text), result("read", "file text"), result("set_context", "Blocked for safety: ...")] as Prompt);
    expect(done).toEqual({ text: "Fake reply: done (read: file text; set_context: Blocked for safety: ...)" });
  });

  it("only counts tool results since the latest owner message", () => {
    const prompt = [user("[tool:read {}]"), result("read", "x"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("thanks")];
    expect(nextStep(prompt as Prompt)).toEqual({ text: "Fake reply: thanks" });
  });

  it("streams text in chunks and ends with usage", async () => {
    const { stream } = await fakeModel().doStream({ prompt: [user("hi")] } as never);
    const parts: { type: string; delta?: string }[] = [];
    for await (const p of stream as unknown as AsyncIterable<{ type: string; delta?: string }>) parts.push(p);
    expect(parts.map((p) => p.type)).toEqual(["stream-start", "text-start", "text-delta", "text-delta", "text-end", "finish"]);
    expect(parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join("")).toBe("Fake reply: hi");
  });

  it("is never switched on by a deployed config", () => {
    for (const f of ["wrangler.jsonc", "../../apps/web/wrangler.jsonc"]) expect(readFileSync(join(process.cwd(), f), "utf8")).not.toMatch(/FAKE_MODEL/);
  });
});
