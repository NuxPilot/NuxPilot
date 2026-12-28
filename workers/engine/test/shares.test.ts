import { fitSnapshot, MAX_SHARE_BYTES, shareExpiry } from "@nuxpilot/db";
import { describe, expect, it } from "vitest";

describe("fitSnapshot", () => {
  const base = { title: "T", assistant: "Pilot", startedAt: 0 };

  it("keeps everything that fits, dropping empty turns", () => {
    const s = fitSnapshot({ ...base, messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "  " }, { role: "assistant", text: "hello" }] });
    expect(s).toEqual({ ...base, truncated: false, messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] });
  });

  it("keeps the newest turns when the chat is too long", () => {
    const big = "x".repeat(200_000);
    const messages = Array.from({ length: 8 }, (_, i) => ({ role: "user" as const, text: `${i}${big}` }));
    const s = fitSnapshot({ ...base, messages });
    expect(s.truncated).toBe(true);
    expect(s.messages.length).toBe(4);
    expect(s.messages.at(-1)!.text.startsWith("7")).toBe(true);
    expect(JSON.stringify(s).length).toBeLessThanOrEqual(MAX_SHARE_BYTES);
  });
});

describe("shareExpiry", () => {
  it("allows 1, 7 or 30 days, or none", () => {
    expect(shareExpiry(null)).toBeNull();
    expect(shareExpiry(7, 1000)!.getTime()).toBe(1000 + 7 * 86_400_000);
    expect(() => shareExpiry(2)).toThrow();
    expect(() => shareExpiry("7")).toThrow();
  });
});
