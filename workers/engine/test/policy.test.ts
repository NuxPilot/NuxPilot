import { describe, expect, it } from "vitest";
import { channelLabel, channelPolicy, noticeTargets, pickNoticeTarget, windowOpen, withoutApprovalTools } from "../src/channels/policy";
import { formatCode, normalizeCode, randomCode } from "../src/channels/identity";

describe("channel policy", () => {
  it("gives each platform its own rules, and a default for unknown ones", () => {
    expect(channelPolicy("telegram").instructions).toMatch(/Telegram/);
    expect(channelPolicy("x").instructions).toMatch(/costs API credits/);
    expect(channelPolicy("slack").instructions).toMatch(/Slack/);
    expect(channelPolicy("discord").instructions).toMatch(/2000 characters/);
    expect(channelPolicy("signal").instructions).toMatch(/messaging app/);
    for (const p of ["telegram", "slack"]) expect(channelPolicy(p).instructions).toMatch(/approval/);
    for (const p of ["telegram", "email"]) expect(channelPolicy(p).instructions).toMatch(/never write an address for it/);
    expect(channelLabel("whatsapp")).toBe("WhatsApp");
  });

  it("drops tools that wait for an approval", () => {
    const tools = { read: { needsApproval: false }, write: { needsApproval: true }, plain: {} };
    expect(Object.keys(withoutApprovalTools(tools as never))).toEqual(["read", "plain"]);
  });
});

describe("pairing codes", () => {
  it("are six digits, shown in two groups, typed loosely", () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(/^\d{6}$/);
    expect(formatCode("048213")).toBe("048 213");
    expect(normalizeCode(" 048-213 ")).toBe("048213");
  });
});

describe("messages Pilot starts", () => {
  const now = Date.UTC(2026, 11, 23, 12);
  const h = 60 * 60 * 1000;
  const accounts = [
    { platform: "telegram", threadId: "t1", lastInboundAt: now - 48 * h },
    { platform: "whatsapp", threadId: "w1", lastInboundAt: now - 2 * h },
    { platform: "messenger", threadId: "m1", lastInboundAt: now - 30 * h },
  ];
  const all = ["telegram", "whatsapp", "messenger"];

  it("respects the 24-hour window where a platform has one", () => {
    expect(windowOpen("whatsapp", now - 2 * h, now)).toBe(true);
    expect(windowOpen("whatsapp", now - 24 * h, now)).toBe(false);
    expect(windowOpen("whatsapp", null, now)).toBe(false);
    expect(windowOpen("telegram", now - 900 * h, now)).toBe(true);
  });

  it("picks the most recent reachable account, or the preferred one, or none", () => {
    expect(pickNoticeTarget(accounts, "auto", all, now)?.platform).toBe("whatsapp");
    expect(pickNoticeTarget(accounts, "telegram", all, now)?.platform).toBe("telegram");
    // Messenger's window closed 6 hours ago: falls back to the most recent reachable account.
    expect(pickNoticeTarget(accounts, "messenger", all, now)?.platform).toBe("whatsapp");
    // The preferred platform first, then the rest by recency.
    expect(noticeTargets(accounts, "telegram", all, now).map((a) => a.platform)).toEqual(["telegram", "whatsapp"]);
    expect(noticeTargets(accounts, "web", all, now)).toEqual([]);
    expect(pickNoticeTarget(accounts, "web", all, now)).toBeNull();
    // Only connected platforms count.
    expect(pickNoticeTarget(accounts, "auto", ["telegram"], now)?.platform).toBe("telegram");
    expect(pickNoticeTarget([], "auto", all, now)).toBeNull();
  });
});
