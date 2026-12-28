import { fitSnapshot, MAX_SHARE_BYTES } from "@nuxpilot/db";
import { CHANNEL_IDS, NOTICE_PREFERENCES } from "@nuxpilot/shared";
import { describe, expect, it } from "vitest";
import { webhookChannel } from "../src/channels/policy";
import { hasFact } from "../src/memory";

describe("webhookChannel", () => {
  it("accepts exactly the known channels' webhook paths", () => {
    for (const id of CHANNEL_IDS) expect(webhookChannel(`/messengers/${id}/webhook`)).toBe(id === "email" ? null : id);
    for (const p of ["/messengers/a/webhook", "/messengers/telegram/webhook/", "/messengers/telegram/webhook/files", "/messengers/telegram/files", "/x/messengers/telegram/webhook", "/messengers/toString/webhook"]) {
      expect(webhookChannel(p), p).toBeNull();
    }
  });
});

describe("hasFact", () => {
  it("compares whole lines", () => {
    expect(hasFact("- dislikes tea\n- Lives in Leeds.", "likes tea")).toBe(false);
    expect(hasFact("- dislikes tea\n- Lives in Leeds.", "lives in  Leeds")).toBe(true);
    expect(hasFact("", "likes tea")).toBe(false);
  });
});

it("a shared chat is limited by bytes, whatever its script", () => {
  const messages = Array.from({ length: 400 }, () => ({ role: "user" as const, text: "漢".repeat(3000) }));
  const s = fitSnapshot({ title: "t", assistant: "Pilot", startedAt: 0, messages });
  const bytes = new TextEncoder().encode(JSON.stringify(s)).byteLength;
  expect(s.truncated).toBe(true);
  expect(bytes).toBeLessThanOrEqual(MAX_SHARE_BYTES);
  expect(bytes).toBeGreaterThan(MAX_SHARE_BYTES * 0.9);
});

it("notices can go to every channel", () => {
  expect(NOTICE_PREFERENCES).toEqual(["auto", "web", "telegram", "whatsapp", "messenger", "x", "slack", "discord", "email"]);
});
