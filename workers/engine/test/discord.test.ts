import { describe, expect, it, vi } from "vitest";

import {
  checkDiscordBot,
  newerId,
  nextPollDelay,
  POLL_IDLE_MS,
  decodeDiscordThread,
  DiscordAdapter,
  encodeDiscordThread,
  FORWARD_HEADER,
  postableText,
  sameSecret,
  slashCommands,
  splitForDiscord,
  verifyInteraction,
} from "../src/channels/discord";
import { checkSlack, slackManifest } from "../src/channels/slack";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

describe("Discord helpers", () => {
  it("verifies Ed25519 signatures the way Discord signs interactions", async () => {
    const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
    const sig = hex(await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode("123" + '{"type":1}')));
    expect(await verifyInteraction(pub, sig, "123", '{"type":1}')).toBe(true);
    expect(await verifyInteraction(pub, sig, "124", '{"type":1}')).toBe(false);
    expect(await verifyInteraction(pub, null, "123", "{}")).toBe(false);
    expect(await verifyInteraction("zz", sig, "123", "{}")).toBe(false);
  });

  it("splits long replies at paragraph breaks, under 2000 characters", () => {
    const para = "word ".repeat(300).trim();
    const parts = splitForDiscord(`${para}\n\n${para}\n\n${para}`);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 2000)).toBe(true);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(`${para} ${para} ${para}`);
    expect(splitForDiscord("short")).toEqual(["short"]);
  });

  it("names threads by server (or @me for DMs) and channel", () => {
    const id = encodeDiscordThread({ guildId: "@me", channelId: "42" });
    expect(id).toBe("discord:@me:42");
    expect(decodeDiscordThread(id)).toEqual({ guildId: "@me", channelId: "42" });
  });

  it("offers /ask and the chat commands everywhere", () => {
    const cmds = slashCommands();
    expect(cmds[0]).toMatchObject({ name: "ask", options: [{ name: "message", required: true }], integration_types: [0, 1], contexts: [0, 1] });
    expect(cmds.map((c) => c.name)).toEqual(expect.arrayContaining(["new", "stop", "status", "help"]));
    expect(cmds.every((c) => c.description.length <= 100)).toBe(true);
  });

  it("reads every kind of postable message, and compares secrets exactly", () => {
    expect(postableText("hi")).toBe("hi");
    expect(postableText({ markdown: "**hi**" })).toBe("**hi**");
    expect(postableText({ raw: "raw" })).toBe("raw");
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abd", "abc")).toBe(false);
    expect(sameSecret(null, "abc")).toBe(false);
  });

  it("learns the application and public key from the bot token", async () => {
    const fetcher = vi.fn(async (url: string) =>
      Response.json(url.endsWith("/users/@me") ? { id: "1", username: "pilot" } : { id: "2", verify_key: "ab".repeat(32) }),
    );
    expect(await checkDiscordBot("t", fetcher)).toEqual({ botUserId: "1", username: "pilot", applicationId: "2", publicKey: "ab".repeat(32) });
    const refused = vi.fn(async () => new Response("{}", { status: 401 }));
    await expect(checkDiscordBot("t", refused)).rejects.toThrow(/refused the bot token/);
  });
});

describe("DiscordAdapter", () => {
  const settings = { botToken: "t", applicationId: "app", publicKey: "ab".repeat(32), botUserId: "bot", forwardSecret: "s3cret", account: "@pilot", mode: "poll" as const };

  function setup() {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return Response.json({ id: `m${calls.length}` });
    });
    const processed: { threadId: string; text: string }[] = [];
    const chat = { processMessage: vi.fn(async (_a: unknown, threadId: string, m: { text: string }) => void processed.push({ threadId, text: m.text })) };
    const activity: string[] = [];
    const adapter = new DiscordAdapter({ settings, userName: "Pilot", fetch: fetcher, onActivity: (c) => activity.push(c), onStop: async () => true });
    void adapter.initialize(chat as never);
    return { adapter, calls, processed, activity };
  }

  it("takes forwarded DMs only with the secret, and skips its own messages", async () => {
    const { adapter, processed, activity } = setup();
    const message = (author: string) => ({ id: "1", channel_id: "c1", author: { id: author, username: author }, content: "hello", timestamp: new Date().toISOString() });
    const post = (secret: string, author = "owner") =>
      adapter.handleWebhook(new Request("https://x", { method: "POST", headers: { [FORWARD_HEADER]: secret }, body: JSON.stringify({ message: message(author) }) }));
    expect((await post("wrong")).status).toBe(401);
    expect((await post("s3cret")).status).toBe(200);
    expect((await post("s3cret", "bot")).status).toBe(200);
    expect(processed).toEqual([{ threadId: "discord:@me:c1", text: "hello" }]);
    expect(activity).toEqual(["c1"]);
  });

  // (Replies into an interaction are covered by test/integration/discord.test.ts.)
  it("posts a long reply as several channel messages, pinging nobody", async () => {
    const { adapter, calls } = setup();
    const long = `${"a".repeat(1500)}\n\n${"b".repeat(1500)}`;
    await adapter.postMessage("discord:@me:c1", { markdown: long });
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "https://discord.com/api/v10/channels/c1/messages"],
      ["POST", "https://discord.com/api/v10/channels/c1/messages"],
    ]);
    expect((calls[0]!.body as { allowed_mentions: unknown }).allowed_mentions).toEqual({ parse: [] });
  });
});

describe("a streamed Discord reply", () => {
  const settings = { botToken: "t", applicationId: "app", publicKey: "ab".repeat(32), botUserId: "bot", forwardSecret: "s", account: "@pilot", mode: "poll" as const };
  const essay = Array.from({ length: 13 }, (_, i) => `Paragraph ${i}. ${"Ferries cross the water. ".repeat(16).trim()}`).join("\n\n");
  async function* words(text: string) {
    for (const w of text.match(/.{1,40}/gs)!) yield w;
  }
  /** Discord's side: the messages as they end up. */
  function fake(refuse: (method: string, path: string) => boolean = () => false) {
    const shown = new Map<string, string>();
    const paths: string[] = [];
    const adapter = new DiscordAdapter({
      settings,
      userName: "Pilot",
      fetch: async (url, init) => {
        const path = new URL(url).pathname.replace("/api/v10", "");
        const { content } = JSON.parse(String(init?.body ?? "{}")) as { content: string };
        paths.push(`${init?.method} ${path}`);
        if (refuse(init!.method!, path)) return Response.json({ message: "no" }, { status: 500 });
        if (content.length > 2000) return Response.json({ message: "too long" }, { status: 400 });
        const id = init?.method === "POST" ? `m${shown.size}` : path.split("/").pop()!.replace("@original", "m0");
        shown.set(id, content);
        return Response.json({ id });
      },
    });
    return { adapter, shown, paths };
  }

  it("arrives whole, in several messages", async () => {
    expect(essay.length).toBeGreaterThan(5000);
    const { adapter, shown } = fake();
    await adapter.stream("discord:@me:c1", words(essay));
    const parts = [...shown.values()];
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.map((p) => p.trim()).join("\n\n")).toBe(essay);
  });

  it("posts a part again when its last edit is refused", async () => {
    const { adapter, shown } = fake((method) => method === "PATCH");
    await adapter.stream("discord:@me:c1", words(essay));
    for (const p of essay.split("\n\n")) expect([...shown.values()].join("\n")).toContain(p);
  });

  it("stays in the interaction it answers", async () => {
    const { adapter, shown, paths } = fake();
    const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    settings.publicKey = hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
    const body = JSON.stringify({ id: "5", type: 2, context: 1, token: "tok", channel_id: "c1", user: { id: "u", username: "u" }, data: { name: "ask", options: [{ name: "message", value: "hi" }] } });
    const sig = hex(await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode("1" + body)));
    await adapter.initialize({ processMessage: async () => {} } as never);
    expect((await adapter.handleWebhook(new Request("https://x", { method: "POST", headers: { "x-signature-ed25519": sig, "x-signature-timestamp": "1" }, body }))).status).toBe(200);
    await adapter.stream("discord:@me:c1", words(essay));
    expect(paths[0]).toBe("PATCH /webhooks/app/tok/messages/@original");
    expect(paths.every((p) => p.includes("/webhooks/app/tok"))).toBe(true);
    expect([...shown.values()].map((p) => p.trim()).join("\n\n")).toBe(essay);
  });
});

describe("DiscordLink timing", () => {
  it("checks often while talking, then less", () => {
    const now = 10_000_000;
    expect(nextPollDelay(now - 10_000, now)).toBe(4_000);
    expect(nextPollDelay(now - 5 * 60_000, now)).toBe(15_000);
    expect(nextPollDelay(now - 60 * 60_000, now)).toBe(POLL_IDLE_MS);
  });

  it("orders Discord ids beyond what a double can hold", () => {
    expect(newerId("1300000000000000002", "1300000000000000001")).toBe(true);
    expect(newerId("1300000000000000001", "1300000000000000001")).toBe(false);
    expect(newerId("5", undefined)).toBe(true);
  });
});

describe("Slack", () => {
  it("checks the bot token and names the account", async () => {
    const ok = vi.fn(async () => Response.json({ ok: true, user: "pilot", user_id: "U1", team: "Home" }));
    expect(await checkSlack("xoxb-1", ok)).toEqual({ botUserId: "U1", account: "@pilot in Home" });
    await expect(checkSlack("xoxp-1", ok)).rejects.toThrow(/bot token/);
    const bad = vi.fn(async () => Response.json({ ok: false, error: "invalid_auth" }));
    await expect(checkSlack("xoxb-1", bad)).rejects.toThrow(/refused/);
  });

  it("writes a manifest with the events URL and DM scopes", () => {
    const m = slackManifest("https://app.example/messengers/slack/webhook", "Pilot") as { settings: { event_subscriptions: { request_url: string; bot_events: string[] } }; oauth_config: { scopes: { bot: string[] } } };
    expect(m.settings.event_subscriptions).toEqual({ request_url: "https://app.example/messengers/slack/webhook", bot_events: ["message.im", "app_mention"] });
    expect(m.oauth_config.scopes.bot).toEqual(expect.arrayContaining(["chat:write", "im:history"]));
  });
});
