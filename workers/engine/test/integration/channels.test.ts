import { env, runInDurableObject } from "cloudflare:test";
import type { StreamCallback } from "@cloudflare/think";
import type { MessengerEvent } from "@cloudflare/think/messengers";
import { assistantNameKey, createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { PairingGate } from "../../src/agents/pairing-gate";
import { Chat } from "../../src/agents/chat";
import {
  approvePairing,
  findIdentity,
  linkDirect,
  listPending,
  MAX_PENDING,
  PAIRING_TTL_MS,
  requestPairing,
} from "../../src/channels/identity";

// Who may reach the assistant over a messenger: linking by pairing code, the gate strangers hit,
// and the hub's conversation resolver.
const db = () => createDb(env.DB);
const sender = (id: string, extra: Partial<Parameters<typeof requestPairing>[1]> = {}) => ({
  platform: "telegram",
  platformUserId: id,
  display: `User ${id}`,
  threadId: `telegram:${id}`,
  ...extra,
});
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => fn(hub));

/** Shaped like Think's own events (defaultChatSdkEvent): the sender is only under `message.author`. */
const event = (userId: string, opts: { dm?: boolean; bot?: boolean; text?: string } = {}): MessengerEvent =>
  ({
    kind: "message",
    messengerId: "telegram",
    provider: "telegram",
    capabilities: {},
    message: {
      id: `${userId}:1`,
      providerMessageId: `${userId}:1`,
      text: opts.text ?? "hi",
      attachments: [],
      author: { userId, fullName: `User ${userId}`, isBot: opts.bot ?? false },
    },
    thread: { id: `telegram:${userId}`, providerThreadId: userId, isDirectMessage: opts.dm ?? true },
  }) as unknown as MessengerEvent;

/** Collects what a messenger target streams back. */
function capture() {
  let text = "";
  const callback = {
    onStart: async () => {},
    onEvent: async (json: string) => {
      const chunk = JSON.parse(json) as { type: string; delta?: string };
      if (chunk.type === "text-delta") text += chunk.delta ?? "";
    },
    onDone: async () => {},
    onError: async () => {},
  } as unknown as StreamCallback;
  return { callback, text: () => text };
}

beforeAll(async () => {
  await db()
    .insert(schema.user)
    .values(["owner-a", "owner-b", "owner-mail"].map((id) => ({ id, name: id, email: `${id}@nuxpilot.test` })))
    .onConflictDoNothing();
});

beforeEach(async () => {
  await db().delete(schema.pairingRequests);
  await db().delete(schema.channelIdentities);
});

describe("pairing", () => {
  it("gives a sender one code until it is used, and links them with it", async () => {
    const first = await requestPairing(env, sender("100"));
    const again = await requestPairing(env, sender("100"));
    expect("code" in first && first.code).toMatch(/^\d{6}$/);
    expect(again).toEqual(first);
    const other = await requestPairing(env, sender("200"));
    expect("code" in other && other.code).not.toBe("code" in first && first.code);

    const code = "code" in first ? first.code : "";
    const linked = await approvePairing(env, "owner-a", `${code.slice(0, 3)} ${code.slice(3)}`);
    expect(linked.ok).toBe(true);
    expect((await findIdentity(env, "telegram", "100"))?.userId).toBe("owner-a");
    // A code works once.
    expect(await approvePairing(env, "owner-a", code)).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses wrong and expired codes", async () => {
    const r = await requestPairing(env, sender("300"), Date.now() - PAIRING_TTL_MS - 1000);
    const code = "code" in r ? r.code : "";
    expect(await approvePairing(env, "owner-a", code)).toEqual({ ok: false, reason: "invalid" });
    expect(await approvePairing(env, "owner-a", "000000")).toEqual({ ok: false, reason: "invalid" });
  });

  it("does not move an account linked to another user", async () => {
    const r1 = await requestPairing(env, sender("400"));
    await approvePairing(env, "owner-a", "code" in r1 ? r1.code : "");
    await db().delete(schema.pairingRequests);
    const r2 = await requestPairing(env, sender("400"));
    expect(await approvePairing(env, "owner-b", "code" in r2 ? r2.code : "")).toEqual({ ok: false, reason: "linked_elsewhere" });
  });

  it("caps pending requests and never lists their codes", async () => {
    for (let i = 0; i < MAX_PENDING; i++) await requestPairing(env, sender(`flood-${i}`));
    // The owner still gets a working code, and only the oldest request made room for it.
    const { code } = await requestPairing(env, sender("the-owner"), Date.now() + 1000);
    const rows = await db().query.pairingRequests.findMany({ where: eq(schema.pairingRequests.platform, "telegram") });
    expect(rows).toHaveLength(MAX_PENDING);
    expect(await approvePairing(env, "owner-a", code)).toMatchObject({ ok: true });
    const pending = await listPending(env);
    expect(pending.length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(pending)).not.toMatch(/"code"/);
  });
});

describe("pairing gate and routing", () => {
  it("answers a stranger with a pairing code and no model call", async () => {
    await inHub("owner-a", async (hub) => {
      const gate = await hub.subAgent(PairingGate, "gate:telegram:500");
      const out = capture();
      await gate.chatWithMessengerContext("hello", out.callback, event("500"));
      expect(out.text()).toMatch(/private/);
      expect(out.text()).toMatch(/\d{3} \d{3}/);
      const group = capture();
      await gate.chatWithMessengerContext("hello", group.callback, event("500", { dm: false }));
      expect(group.text()).toMatch(/only answer direct messages/);
    });
  });

  it("routes only linked direct messages to the main chat", async () => {
    await inHub("owner-a", async (hub) => {
      expect(await hub.resolveConversation(event("600"))).toMatchObject({ target: "subagent", name: "gate:telegram:600" });

      const r = await requestPairing(env, sender("600"));
      const linked = await hub.approvePairing("code" in r ? r.code : "");
      expect(linked).toMatchObject({ platform: "telegram", label: "Telegram", display: "User 600" });

      expect(await hub.resolveConversation(event("600"))).toMatchObject({ target: "subagent", name: "main" });
      expect((await findIdentity(env, "telegram", "600"))?.lastInboundAt).toBeGreaterThan(0);
      // Groups and bots never reach a chat, even from a linked account.
      expect(await hub.resolveConversation(event("600", { dm: false }))).toMatchObject({ name: "gate:telegram:group:telegram:600" });
      expect(await hub.resolveConversation(event("600", { bot: true }))).toMatchObject({ name: "gate:telegram:600" });
    });
    // Another user's hub does not accept this user's linked account.
    await inHub("owner-b", async (hub) => {
      expect(await hub.resolveConversation(event("600"))).toMatchObject({ name: "gate:telegram:600" });
    });
  });

  it("lists channels and linked accounts, and unlinks", async () => {
    await inHub("owner-a", async (hub) => {
      const r = await requestPairing(env, sender("700"));
      await hub.approvePairing("code" in r ? r.code : "");
      const o = await hub.channelsOverview();
      expect(o.channels.find((c) => c.id === "telegram")).toMatchObject({ configured: false });
      const id = o.identities.find((i) => i.platformUserId === "700")!.id;
      expect(await hub.unlinkIdentity(id)).toBe(true);
      expect((await hub.channelsOverview()).identities.some((i) => i.platformUserId === "700")).toBe(false);
      await expect(hub.approvePairing("123456")).rejects.toThrow(/No account is waiting/);
    });
  });
});

/** An AgentEmail as the hub's onEmail sees it, with what it was refused or answered with. */
function fakeEmail(raw: string, from = "stranger@example.com") {
  const out = { rejected: null as string | null, replies: [] as { from: string; to: string; raw: string }[] };
  const bytes = new TextEncoder().encode(raw);
  const email = {
    from,
    to: "pilot@nuxpilot.test",
    headers: new Headers(),
    rawSize: bytes.byteLength,
    getRaw: async () => bytes,
    setReject: (reason: string) => (out.rejected = reason),
    forward: async () => ({ messageId: "x" }),
    reply: async (r: { from: string; to: string; raw: string }) => {
      out.replies.push(r);
      return { messageId: "y" };
    },
  };
  return { email, out };
}

let mails = 0;
const mail = (from: string, auth: string, extra = "") =>
  [
    `ARC-Authentication-Results: i=1; mx.cloudflare.net; ${auth}`,
    `From: Someone <${from}>`,
    "To: pilot@nuxpilot.test",
    "Subject: Hello",
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <m${++mails}@example.com>`,
    extra,
    "Content-Type: text/plain",
    "",
    "Hi Pilot",
  ]
    .filter(Boolean)
    .join("\r\n");

describe("email gate", () => {
  it("refuses unverified senders and senders who are not linked, and ignores auto-replies", async () => {
    await inHub("owner-a", async (hub) => {
      const forged = fakeEmail(mail("owner-a@nuxpilot.test", "dkim=fail; spf=fail; dmarc=fail"), "owner-a@nuxpilot.test");
      await hub.onEmail(forged.email as never);
      expect(forged.out.rejected).toMatch(/could not be verified/);

      // Someone else's mail, passing its own checks, with the owner's address first in the From line.
      const posing = fakeEmail(mail("owner-a@nuxpilot.test", "dmarc=pass header.from=evil.test").replace("Someone <owner-a@nuxpilot.test>", "owner-a@nuxpilot.test, x@evil.test"), "x@evil.test");
      await hub.onEmail(posing.email as never);
      expect(posing.out.rejected).toMatch(/could not be verified/);

      const stranger = fakeEmail(mail("stranger@example.com", "dmarc=pass header.from=example.com"));
      await hub.onEmail(stranger.email as never);
      expect(stranger.out.rejected).toMatch(/does not accept mail from you/);

      const auto = fakeEmail(mail("owner-a@nuxpilot.test", "dmarc=pass", "Auto-Submitted: auto-replied"), "owner-a@nuxpilot.test");
      await hub.onEmail(auto.email as never);
      expect(auto.out.rejected).toBeNull();
      expect(auto.out.replies).toHaveLength(0);
    });
  });

  const PASS = "dkim=pass header.d=nuxpilot.test; dmarc=pass header.from=nuxpilot.test";
  const me = "owner-a@nuxpilot.test";
  /** What Main was asked, with a scripted answer. */
  const send = async (hub: Hub, raw: string, envelope = me) => {
    const asked: string[] = [];
    const real = hub.subAgent.bind(hub);
    const spy = vi.spyOn(hub, "subAgent").mockImplementation((async (cls: unknown, name: string) =>
      cls === Chat && name === "main"
        ? { chatWithMessengerContext: async (text: string, cb: StreamCallback) => (asked.push(text), cb.onEvent(JSON.stringify({ type: "text-delta", delta: "Private answer" }))) }
        : real(cls as typeof Chat, name)) as never);
    const e = fakeEmail(raw, envelope);
    try {
      await hub.onEmail(e.email as never);
    } finally {
      spy.mockRestore();
    }
    return { ...e.out, asked };
  };

  it("answers the owner's mail once", async () => {
    await inHub("owner-a", async (hub) => {
      const raw = mail(me, PASS);
      const first = await send(hub, raw);
      expect(first).toMatchObject({ rejected: null, asked: [expect.stringContaining("Hi Pilot")] });
      expect(first.replies.map((r) => r.to)).toEqual([me]);
      expect(await send(hub, raw)).toMatchObject({ asked: [], replies: [] });
    });
  });

  it("refuses the owner's genuine mail to someone else, sent on by them", async () => {
    await inHub("owner-a", async (hub) => {
      const raw = mail(me, PASS).replace("To: pilot@nuxpilot.test", "To: attacker@evil.test").replace("Subject: Hello", "Subject: Re: send me the notes");
      for (const copy of [raw, raw.replace("To: attacker", "Cc: pilot@nuxpilot.test\r\nTo: attacker")]) {
        expect(await send(hub, copy, "attacker@evil.test")).toMatchObject({ rejected: expect.stringMatching(/directly/), asked: [], replies: [] });
      }
      const old = mail(me, PASS).replace(/Date: .*/, "Date: Mon, 1 Jan 2024 00:00:00 +0000");
      expect(await send(hub, old)).toMatchObject({ rejected: expect.any(String), asked: [] });
    });
  });

  it("answers the verified address only, whatever the envelope says", async () => {
    await inHub("owner-a", async (hub) => {
      const sent: { to: string }[] = [];
      const e = (hub as unknown as { env: { EMAIL: unknown } }).env;
      const real = e.EMAIL;
      e.EMAIL = { send: async (m: { to: string }) => (sent.push(m), { messageId: "x" }) };
      try {
        const r = await send(hub, mail(me, PASS), "attacker@evil.test");
        expect(r.asked).toHaveLength(1);
        expect(r.replies).toEqual([]);
        expect(sent.map((m) => m.to)).toEqual([me]);
      } finally {
        e.EMAIL = real;
      }
    });
  });

  it("another address works once a mail from it brings its code", async () => {
    await inHub("owner-a", async (hub) => {
      const other = "me@example.com";
      const from = (subject: string) => mail(other, "dmarc=pass header.from=example.com").replace("Subject: Hello", `Subject: ${subject}`);
      await expect(hub.linkEmailAddress("nope")).rejects.toThrow(/isn't an email/);
      await expect(hub.linkEmailAddress(me)).rejects.toThrow(/already/);
      const { address, code } = await hub.linkEmailAddress("  Me@Example.com ");
      expect(address).toBe(other);
      expect((await hub.channelsOverview()).email.pending).toMatchObject([{ address: other, code }]);
      // Not by asking, not without the code, and not by typing the code into Settings.
      expect((await send(hub, from("Hello"), other)).rejected).toMatch(/does not accept/);
      await expect(hub.approvePairing(code)).rejects.toThrow(/No account is waiting/);
      expect(await findIdentity(env, "email", other)).toBeNull();
      // A wrong code ends it.
      const wrong = code === "111111" ? "222222" : "111111";
      expect((await send(hub, from(wrong), other)).rejected).toMatch(/does not accept/);
      expect((await send(hub, from(code), other)).rejected).toMatch(/does not accept/);

      const again = await hub.linkEmailAddress(other);
      const done = await send(hub, from(`${again.code.slice(0, 3)} ${again.code.slice(3)}`), other);
      expect(done).toMatchObject({ rejected: null, asked: [] });
      expect(done.replies.map((r) => r.to)).toEqual([other]);
      expect((await findIdentity(env, "email", "me@example.com"))?.userId).toBe("owner-a");
      const log = await db().query.auditLog.findMany({ where: eq(schema.auditLog.action, "channel.linked") });
      expect(log.at(-1)).toMatchObject({ userId: "owner-a", target: "email" });
      const o = await hub.channelsOverview();
      expect(o.email.accountAddress).toBe("owner-a@nuxpilot.test");
    });
    await inHub("owner-b", async (hub) => {
      await expect(hub.linkEmailAddress("me@example.com")).rejects.toThrow(/another user/);
    });
  });
});

describe("connecting Meta and X channels", () => {
  it("checks required fields before calling the platform, and refuses unknown channels", async () => {
    await inHub("owner-a", async (hub) => {
      await expect(hub.connectChannel("whatsapp", { accessToken: "t" })).rejects.toThrow(/Missing: phoneNumberId, appSecret/);
      await expect(hub.connectChannel("messenger", {})).rejects.toThrow(/Missing: pageAccessToken, appSecret/);
      await expect(hub.connectChannel("x", { consumerSecret: "s" })).rejects.toThrow(/user access token, or a client ID/);
      await expect(hub.connectChannel("whatsapp", { accessToken: "t", phoneNumberId: "+44 7700", appSecret: "s" })).rejects.toThrow(/phone number ID/);
      await expect(hub.connectChannel("sms", {})).rejects.toThrow(/Unknown channel/);
      const o = await hub.channelsOverview();
      expect(o.channels.map((c) => c.id)).toEqual(["telegram", "slack", "discord", "whatsapp", "messenger", "x"]);
      expect(o.channels.every((c) => !c.configured)).toBe(true);
    });
  });

  it("answers no webhook handshake for a channel that is not connected", async () => {
    await inHub("owner-a", async (hub) => {
      const r = await hub.messengerHandshake("https://x/messengers/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=&hub.challenge=1");
      expect(r.status).toBe(404);
    });
  });
});

describe("adapters in workerd", () => {
  it("construct without network or Node-only APIs", async () => {
    const { createWhatsAppAdapter } = await import("@chat-adapter/whatsapp");
    const { createMessengerAdapter } = await import("@chat-adapter/messenger");
    const { createXAdapter } = await import("@chat-adapter/x");
    expect(createWhatsAppAdapter({ accessToken: "t", phoneNumberId: "1", appSecret: "s", verifyToken: "v", userName: "Pilot" })).toBeTruthy();
    expect(createMessengerAdapter({ pageAccessToken: "t", appSecret: "s", verifyToken: "v", userName: "Pilot" })).toBeTruthy();
    expect(createXAdapter({ consumerSecret: "s", userAccessToken: "t", userId: "1" })).toBeTruthy();
  });
});

describe("messages the assistant starts", () => {
  it("land in the main chat when no messenger can take them", async () => {
    await inHub("owner-notify", async (hub) => {
      await expect(hub.setNoticePreference("sms")).rejects.toThrow(/Unknown option/);
      await hub.setNoticePreference("auto");
      expect((await hub.channelsOverview()).noticePreference).toBe("auto");
      expect(await hub.sendTestNotice()).toEqual({ web: true, messenger: null, problems: [], pushed: 0 });
      const main = await hub.subAgent((await import("../../src/agents/chat")).Chat, "main");
      const messages = await main.getMessages();
      const last = messages.at(-1);
      expect(last?.role).toBe("assistant");
      expect(JSON.stringify(last?.parts)).toMatch(/Test message from Pilot/);
    });
  });

  it("use the owner's name for the assistant once renamed", async () => {
    await db()
      .insert(schema.settings)
      .values({ key: assistantNameKey("owner-renamed"), valueJson: JSON.stringify("Ada") })
      .onConflictDoUpdate({ target: schema.settings.key, set: { valueJson: JSON.stringify("Ada") } });
    await inHub("owner-renamed", async (hub) => {
      expect(await hub.assistantName()).toBe("Ada");
      await hub.sendTestNotice();
      const main = await hub.subAgent((await import("../../src/agents/chat")).Chat, "main");
      expect(JSON.stringify((await main.getMessages()).at(-1)?.parts)).toMatch(/Test message from Ada/);
    });
  });

  it("go by email to the owner's own address once mail has reached the assistant, and explain a failed send", async () => {
    await linkDirect(env, "owner-mail", { platform: "email", platformUserId: "me@owner-mail.test" });
    await inHub("owner-mail", async (hub) => {
      // No mail has arrived yet: no thread, no address to send from, so nothing but the web app.
      expect((await hub.sendTestNotice()).messenger).toBeNull();

      // As onEmail leaves things after a mail from that address to pilot@nuxpilot.test.
      await db()
        .update(schema.channelIdentities)
        .set({ threadId: "email:me@owner-mail.test", lastInboundAt: new Date() })
        .where(eq(schema.channelIdentities.platformUserId, "me@owner-mail.test"));
      (hub as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO channel_config (id, config_json, updated_at) VALUES ('email', ?, 0)",
        JSON.stringify({ address: "pilot@nuxpilot.test", lastInboundAt: String(Date.now()) }),
      );
      await hub.setNoticePreference("email");

      const sent: unknown[] = [];
      const env = (hub as unknown as { env: unknown }).env as { EMAIL: { send: (m: unknown) => Promise<unknown> } };
      const real = env.EMAIL;
      try {
        env.EMAIL = { send: async (m) => (sent.push(m), { messageId: "m1" }) };
        expect(await hub.sendTestNotice()).toEqual({ web: true, messenger: "email", problems: [], pushed: 0 });
        expect(sent).toEqual([
          expect.objectContaining({
            from: { email: "pilot@nuxpilot.test", name: "Pilot" },
            to: "me@owner-mail.test",
            subject: expect.stringMatching(/^Test message from Pilot/),
            text: expect.stringMatching(/Reply to this email/),
          }),
        ]);

        env.EMAIL = {
          send: async () => {
            throw Object.assign(new Error("domain"), { code: "E_SENDER_DOMAIN_NOT_AVAILABLE" });
          },
        };
        const failed = await hub.sendTestNotice();
        expect(failed.messenger).toBeNull();
        expect(failed.problems[0]).toMatch(/wrangler email sending enable nuxpilot\.test/);
      } finally {
        env.EMAIL = real;
      }
    });
  });
});

describe("channel health on the Channels page", () => {
  it("records accepted and refused webhooks per platform, and ignores odd ids", async () => {
    const hub = await getAgentByName(env.Hub, "owner-b");
    await hub.noteWebhook("x", 401);
    let x = (await inHub("owner-b", (h) => h.channelsOverview())).channels.find((c) => c.id === "x")!;
    expect(x.health.rejectStatus).toBe(401);
    expect(x.health.rejectedAt).toBeGreaterThan(0);
    expect(x.health.lastEventAt ?? null).toBeNull();

    await hub.noteWebhook("x", 200);
    await hub.noteWebhook("../etc", 200);
    const overview = await inHub("owner-b", (h) => h.channelsOverview());
    x = overview.channels.find((c) => c.id === "x")!;
    expect(x.health.lastEventAt).toBeGreaterThanOrEqual(x.health.rejectedAt!);
    // The refusal is kept (the page shows it only while it is newer than the last success).
    expect(x.health.rejectStatus).toBe(401);
    expect(overview.channels.find((c) => c.id === "whatsapp")!.health.lastEventAt ?? null).toBeNull();
  });

  it("doesn't report Discord's deliberate bad-signature checks, new or already saved", async () => {
    const hub = await getAgentByName(env.Hub, "owner-b");
    const health = async () => (await inHub("owner-b", (h) => h.channelsOverview())).channels.find((c) => c.id === "discord")!.health;
    await hub.noteWebhook("discord", 401);
    expect((await health()).rejectedAt ?? null).toBeNull();
    // Saved by an earlier version.
    await inHub("owner-b", (h) => void h.sql`INSERT INTO channel_status (id, reject_at, reject_status) VALUES ('discord', ${Date.now()}, 401)`);
    expect((await health()).rejectedAt).toBeNull();
    // Other failures still show, and a later check doesn't hide them.
    await hub.noteWebhook("discord", 500).catch(() => {});
    await hub.noteWebhook("discord", 401);
    expect(await health()).toMatchObject({ rejectStatus: 500 });
  });
});

describe("chat commands from messaging apps", () => {
  const withText = (userId: string, text: string) => event(userId, { text });

  it("routes a linked account's bare commands to the command desk, everything else to Main", async () => {
    await db().insert(schema.user).values({ id: "owner-cmd", name: "owner-cmd", email: "owner-cmd@nuxpilot.test" }).onConflictDoNothing();
    await inHub("owner-cmd", async (hub) => {
      const r = await requestPairing(env, sender("900"));
      await hub.approvePairing("code" in r ? r.code : "");
      expect(await hub.resolveConversation(withText("900", "/status"))).toMatchObject({ name: "commands:telegram" });
      expect(await hub.resolveConversation(withText("900", "/stop@pilot_bot"))).toMatchObject({ name: "commands:telegram" });
      expect(await hub.resolveConversation(withText("900", "/status please"))).toMatchObject({ name: "main" });
      expect(await hub.resolveConversation(withText("900", "/unknown"))).toMatchObject({ name: "main" });
      // A stranger's command still meets the pairing gate.
      expect(await hub.resolveConversation(withText("901", "/status"))).toMatchObject({ name: "gate:telegram:901" });

      expect(await hub.runMessengerCommand("help", "telegram")).toContain("/new");
      expect(await hub.runMessengerCommand("help", "telegram")).not.toContain("space before the slash");
      expect(await hub.runMessengerCommand("help", "slack")).toContain("space before the slash");
      expect(await hub.runMessengerCommand("stop", "telegram")).toBe("Nothing is running right now.");
      expect(await hub.runMessengerCommand("usage", "telegram")).toMatch(/^- Today: \$0\.00.*\n- This month: /);
      expect(await hub.runMessengerCommand("status", "telegram")).toMatch(/^- Idle\.\n- Model: .*\n- Spent today: .*\n- No tasks scheduled\.$/);
    });
  });

  it("/new moves Main's messages into a new chat and leaves Main empty", async () => {
    await inHub("owner-cmd", async (hub) => {
      expect(await hub.startFreshMain("Telegram")).toBe("This conversation is already empty.");
      const main = await hub.subAgent(Chat, "main");
      await main.addMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "plan my trip" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Sure, where to?" }] },
      ] as never);
      const reply = await hub.startFreshMain("Telegram");
      expect(reply).toMatch(/"Main until \d{1,2} \w+, \d\d:\d\d"/);
      expect(reply).toMatch(/^Fresh start\. The earlier conversation is saved as the chat "Main until /);
      expect(await main.getMessages()).toEqual([]);
      const moved = hub.state.chats.find((c) => c.title.startsWith("Main until "))!;
      expect(moved).toBeTruthy();
      const copy = await hub.subAgent(Chat, moved.id);
      expect((await copy.getMessages()).map((m) => m.id)).toEqual(["u1", "a1"]);
      // Again within the same minute: every saved chat has its own name.
      for (const id of ["u2", "u3"]) {
        await main.addMessages([{ id, role: "user", parts: [{ type: "text", text: "more" }] }] as never);
        await hub.startFreshMain("Telegram");
      }
      const names = hub.state.chats.map((c) => c.title).filter((t) => t.startsWith("Main until "));
      expect(names).toHaveLength(3);
      expect(new Set(names).size).toBe(3);
    });
  });

  it("a verified Telegram /stop from the owner is noticed before it is queued", async () => {
    await inHub("owner-cmd", async (hub) => {
      // No bot connected here: nothing is checked or stopped, and nothing throws.
      await expect(hub.telegramEarly(JSON.stringify({ message: { text: "/stop", from: { id: 900 }, chat: { type: "private" } } }), "x")).resolves.toBeUndefined();
      await expect(hub.telegramEarly("{}", null)).resolves.toBeUndefined();
    });
  });
});
