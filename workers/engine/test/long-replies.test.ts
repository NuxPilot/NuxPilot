import { approvalLine, approvalPrompt, readApproval } from "@nuxpilot/shared";
import { describe, expect, it } from "vitest";
import { breakAt, splitReply, splitsLongReplies } from "../src/channels/long-replies";

async function* stream(text: string, size = 7) {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}
async function parts(source: AsyncIterable<unknown>, max?: number, from?: number) {
  const out: string[] = [];
  for await (const m of splitReply(source, max, from)) {
    let text = "";
    for await (const t of m) text += t;
    out.push(text);
  }
  return out;
}

describe("long Telegram replies", () => {
  it("leaves a reply that fits alone", async () => {
    expect(await parts(stream("Short.\n\nReply. "))).toEqual(["Short.\n\nReply. "]);
    expect(await parts(stream("x".repeat(3500)))).toEqual(["x".repeat(3500)]);
    expect(await parts(stream("  \n"))).toEqual([]);
  });

  it("ends each message at a paragraph, a sentence or a word, and loses nothing", async () => {
    const words = "The wind moves in subtle ways over the hills and far away. ".repeat(200).trim();
    const out = await parts(stream(words));
    expect(out.length).toBeGreaterThan(3);
    for (const p of out) {
      expect(p.length).toBeLessThanOrEqual(3500);
      expect(p.trimEnd()).toMatch(/\.$/);
    }
    expect(out.map((p) => p.trim()).join(" ")).toBe(words);

    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${"word ".repeat(80).trim()}`).join("\n\n");
    expect((await parts(stream(paragraphs))).every((p) => p.startsWith("Paragraph"))).toBe(true);
    expect(breakAt("one two three", 9)).toBe(7);
    expect(breakAt("abcdefghij", 4)).toBe(4);
  });

  it("closes a code block at the end of a message and opens it again in the next", async () => {
    const out = await parts(stream("```js\n" + "  call();\n".repeat(20) + "```\nDone."), 100, 60);
    for (const p of out.slice(0, -1)) expect((p.match(/```/g) ?? []).length).toBe(2);
    expect(out[1]).toMatch(/^```js\n {2}call\(\);/);
    expect(out.at(-1)).toMatch(/Done\.$/);
  });

  it("streams one Telegram message after the other", async () => {
    const sent: string[] = [];
    const adapter = {
      stream: async (_thread: string, text: AsyncIterable<string>) => {
        let all = "";
        for await (const t of text) all += t;
        if (!all) throw new Error("requires text");
        sent.push(all);
        return { id: String(sent.length) };
      },
    };
    splitsLongReplies({ adapter });
    expect(await adapter.stream("t", stream("Some words here. ".repeat(300)))).toEqual({ id: "2" });
    expect(sent).toHaveLength(2);
    await expect(adapter.stream("t", stream(""))).rejects.toThrow("requires text");
  });
});

describe("approval messages", () => {
  it("read back as a short line", () => {
    const ran = { approved: true, call: "Docs → search.all", output: "It ran:\nmany\nlines", failed: true };
    expect(readApproval(approvalPrompt(ran))).toEqual(ran);
    expect(approvalLine(ran)).toBe("Approved in Telegram: Docs → search.all (it failed)");
    const denied = { approved: false, call: "Notes → create_note" };
    expect(readApproval(approvalPrompt(denied))).toEqual(denied);
    expect(readApproval("[Approval] hello")).toBeNull();
  });
});
