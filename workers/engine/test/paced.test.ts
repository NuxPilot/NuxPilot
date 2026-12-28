import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import { batched } from "../src/models/paced";

type Part = LanguageModelV4StreamPart;
const text = (delta: string, id = "t"): Part => ({ type: "text-delta", id, delta });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function collect(stream: ReadableStream<Part>) {
  const out: Part[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value);
  }
}

describe("batched", () => {
  it("joins fragments of the same text, keeping order and everything else as it was", async () => {
    const signed: Part = { type: "reasoning-delta", id: "r", delta: "", providerMetadata: { anthropic: { signature: "s" } } };
    const parts: Part[] = [
      { type: "reasoning-start", id: "r" },
      { type: "reasoning-delta", id: "r", delta: "hm" },
      { type: "reasoning-delta", id: "r", delta: "m" },
      signed,
      { type: "reasoning-end", id: "r" },
      { type: "text-start", id: "t" },
      text("a"),
      text("b"),
      text("c", "other"),
      { type: "text-end", id: "t" },
    ];
    const source = new ReadableStream<Part>({
      start(c) {
        for (const p of parts) c.enqueue(p);
        c.close();
      },
    });
    expect(await collect(batched(source))).toEqual([
      parts[0],
      { type: "reasoning-delta", id: "r", delta: "hmm" },
      signed,
      parts[4],
      parts[5],
      text("ab"),
      text("c", "other"),
      parts[9],
    ]);
  });

  it("doesn't hold back a slow model's text", async () => {
    const source = new ReadableStream<Part>({
      async start(c) {
        c.enqueue(text("first"));
        await wait(300);
        c.enqueue(text("second"));
        c.close();
      },
    });
    const reader = batched(source).getReader();
    const early = await Promise.race([reader.read(), wait(200)]);
    expect(early).toEqual({ done: false, value: text("first") });
    expect((await reader.read()).value).toEqual(text("second"));
  });

  it("stops an endless stream, and passes on a failure after the text before it", async () => {
    let cancelled = false;
    const endless = new ReadableStream<Part>({
      pull: (c) => c.enqueue(text("x")),
      cancel: () => {
        cancelled = true;
      },
    });
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error("stopped")), 60);
    await expect(collect(batched(endless, stop.signal))).rejects.toThrow("stopped");
    expect(cancelled).toBe(true);

    let n = 0;
    const failing = new ReadableStream<Part>({
      pull(c) {
        if (n++ === 0) c.enqueue(text("some"));
        else c.error(new Error("line dropped"));
      },
    });
    const reader = batched(failing).getReader();
    expect((await reader.read()).value).toEqual(text("some"));
    await expect(reader.read()).rejects.toThrow("line dropped");
  });
});
