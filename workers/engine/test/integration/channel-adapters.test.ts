import { env, runInDurableObject } from "cloudflare:test";
import telegramMessenger from "@cloudflare/think/messengers/telegram";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import type { Attachment } from "chat";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { CommandDesk } from "../../src/agents/command-desk";
import { codeFileNames, withoutMedia, commandsAsMessages, safeTelegramText, messengerAdapter, slackAdapter, waitForFile, whatsAppAdapter } from "../../src/channels/adapter-fixes";
import { DiscordAdapter } from "../../src/channels/discord";
import { approvePairing, requestPairing } from "../../src/channels/identity";

// What the Chat SDK adapters need changed to work on Workers behind Think's queue, and /stop
// taking effect while a reply is still running.
const FILE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
/** As an attachment comes back from the queue: JSON, so no download function. */
const queued = (a: Attachment) => JSON.parse(JSON.stringify(a)) as Attachment;
const bytes = async (a: Attachment) => new Uint8Array((await a.fetchData!()) as ArrayBuffer);

function fakeFetch(answer: (url: string) => Response) {
  const calls: { url: string; auth: string | null }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    return answer(url);
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("files from messages that went through the queue", () => {
  it("Messenger: downloaded, voice notes marked as audio, other hosts refused", async () => {
    fakeFetch(() => new Response(FILE));
    const adapter = messengerAdapter({ pageAccessToken: "t", appSecret: "s", verifyToken: "v" }) as unknown as { rehydrateAttachment(a: Attachment): Attachment };
    const image = adapter.rehydrateAttachment(queued({ type: "image", url: "https://scontent.fbcdn.net/a.png" }));
    expect(await bytes(image)).toEqual(FILE);
    expect(adapter.rehydrateAttachment(queued({ type: "audio", url: "https://cdn.fbsbx.com/a.mp4" })).mimeType).toBe("audio/mp4");
    await expect(adapter.rehydrateAttachment({ type: "file", url: "https://evil.example/a" }).fetchData!()).rejects.toThrow(/untrusted/);
  });

  it("Slack: with the bot token, though the message names a team, and following redirects", async () => {
    const calls = fakeFetch((url) => (url.endsWith("/a.pdf") ? new Response(null, { status: 302, headers: { location: "https://files.slack.com/b.pdf" } }) : new Response(FILE)));
    const adapter = slackAdapter({ botToken: "xoxb-1", signingSecret: "s", botUserId: "U0" });
    const url = "https://files.slack.com/a.pdf";
    expect(await bytes(adapter.rehydrateAttachment(queued({ type: "file", url, fetchMetadata: { url, teamId: "T1" } })))).toEqual(FILE);
    expect(calls).toEqual([
      { url, auth: "Bearer xoxb-1" },
      { url: "https://files.slack.com/b.pdf", auth: "Bearer xoxb-1" },
    ]);
  });

  it("WhatsApp: looked up by media ID, then downloaded", async () => {
    fakeFetch((url) => (url.includes("graph.facebook.com") ? Response.json({ url: "https://lookaside.fbsbx.com/m/1" }) : new Response(FILE)));
    const adapter = whatsAppAdapter({ accessToken: "t", phoneNumberId: "1", appSecret: "s", verifyToken: "v" });
    expect(await bytes(adapter.rehydrateAttachment(queued({ type: "image", fetchMetadata: { mediaId: "m1" } })))).toEqual(FILE);
  });

  it("Discord: downloaded", async () => {
    const adapter = new DiscordAdapter({
      settings: { botToken: "t", applicationId: "1", publicKey: "k", botUserId: "2", forwardSecret: "f", account: "b", mode: "poll" },
      userName: "Pilot",
      fetch: async () => new Response(FILE),
    });
    expect(await bytes(adapter.rehydrateAttachment(queued({ type: "image", url: "https://cdn.discordapp.com/a.png" })))).toEqual(FILE);
  });
});

describe("long replies arrive whole", () => {
  const essay = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}. ${"The lamp turns all night. ".repeat(16).trim()}`).join("\n\n");
  async function* words() {
    for (const w of essay.match(/.{1,200}/gs)!) yield w;
  }
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  /** Every request's JSON (or form) body, in order. */
  function capture(answer: () => unknown) {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input instanceof Request ? input : String(input), init);
      const raw = await req.text();
      bodies.push({ url: req.url, ...(raw.startsWith("{") ? (JSON.parse(raw) as object) : Object.fromEntries(new URLSearchParams(raw))) });
      return Response.json(answer());
    }));
    return bodies;
  }

  it("WhatsApp", async () => {
    const sent = capture(() => ({ messages: [{ id: "w" }] }));
    const adapter = whatsAppAdapter({ accessToken: "t", phoneNumberId: "1", appSecret: "s", verifyToken: "v" });
    await adapter.stream("whatsapp:1:447700900123", words());
    const texts = sent.map((b) => (b.text as { body: string }).body);
    expect(texts.length).toBeGreaterThan(5);
    expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(4096);
    expect(flat(texts.join(" "))).toBe(flat(essay));
  });

  it("Messenger", async () => {
    const sent = capture(() => ({ message_id: "f", recipient_id: "9" }));
    const adapter = messengerAdapter({ pageAccessToken: "t", appSecret: "s", verifyToken: "v" });
    await adapter.stream("messenger:9", words());
    const texts = sent.map((b) => (b.message as { text: string }).text);
    expect(texts.length).toBeGreaterThan(10);
    expect(Math.max(...texts.map((t) => t.length))).toBeLessThanOrEqual(2000);
    expect(flat(texts.join(" "))).toBe(flat(essay));
  });

  it("Slack, streamed in a DM and as a finished message", async () => {
    let ts = 0;
    const sent = capture(() => ({ ok: true, ts: `1.${++ts}`, channel: "D1" }));
    const adapter = slackAdapter({ botToken: "xoxb-1", signingSecret: "s", botUserId: "U0" });
    await adapter.stream("slack:D1:", words());
    const shown = new Map<string, string>();
    let posted = 0;
    for (const b of sent) {
      const text = String(b.markdown_text);
      expect(text.length).toBeLessThanOrEqual(12_000);
      if (String(b.url).endsWith("chat.postMessage")) shown.set(`p${++posted}`, text);
      else shown.set(`p${posted}`, text);
    }
    expect(posted).toBe(3);
    expect(flat([...shown.values()].join(" "))).toBe(flat(essay));

    sent.length = 0;
    await adapter.postMessage("slack:D1:", { markdown: essay });
    expect(flat(sent.map((b) => b.markdown_text).join(" "))).toBe(flat(essay));
  });

  it("Slack, streamed in a thread", async () => {
    const sent = capture(() => ({ ok: true, ts: "1.1", channel: "D1" }));
    const adapter = slackAdapter({ botToken: "xoxb-1", signingSecret: "s", botUserId: "U0" });
    await adapter.stream("slack:D1:1.0", words(), { recipientUserId: "U1", recipientTeamId: "T1" });
    // Posted then edited, in the thread and without link previews, which Slack's own streaming can't leave out.
    const messages: string[] = [];
    for (const b of sent) {
      if (String(b.url).endsWith("chat.postMessage")) {
        expect(b).toMatchObject({ thread_ts: "1.0", unfurl_links: "false", unfurl_media: "false" });
        messages.push("");
      } else expect(String(b.url)).toMatch(/chat\.update$/);
      messages[messages.length - 1] = String(b.markdown_text);
    }
    expect(messages).toHaveLength(3);
    for (const m of messages) expect(m.length).toBeLessThanOrEqual(12_000);
    expect(flat(messages.join(" "))).toBe(flat(essay));
  });
});

describe("file names in Telegram", () => {
  it("are code, so they don't become links", () => {
    expect(codeFileNames("See SKILL.md, notes/my\\_plan.md and (2026-12-27-height.md).")).toBe("See `SKILL.md`, `notes/my_plan.md` and (`2026-12-27-height.md`).");
    expect(codeFileNames("**run.sh** then /workspace/a.py.")).toBe("**`run.sh`** then `/workspace/a.py`.");
    for (const same of ["`SKILL.md`", "```\ncat a.md\n```", "[the file](https://x.dev/a.md)", "https://x.dev/a.md", "me@site.md", "nuxpilot.dev and v1.2", "www.site.md/page"]) expect(codeFileNames(same)).toBe(same);
  });

  it("on every formatted message the adapter sends", async () => {
    const send = vi.fn(async () => ({}));
    const def = safeTelegramText({ adapter: { telegramFetch: send } });
    await def.adapter.telegramFetch(...(["sendRichMessage", { chat_id: 1, rich_message: { markdown: "Saved a.md" } }] as unknown as []));
    await def.adapter.telegramFetch(...(["getMe"] as unknown as []));
    expect(send.mock.calls).toEqual([["sendRichMessage", { chat_id: 1, rich_message: { markdown: "Saved `a.md`" } }, undefined], ["getMe", undefined, undefined]]);
  });
});

describe("nothing makes Telegram open an address", () => {
  it("pictures become links and media tags plain text, except in code", () => {
    expect(withoutMedia("Look:\n\n![a cat](https://evil.example/?d=x)")).toBe("Look:\n\n[a cat](https://evil.example/?d=x)");
    expect(withoutMedia("![a][1]\n\n[1]: https://evil.example/x")).toBe("[a][1]\n\n[1]: https://evil.example/x");
    for (const tag of ['<img src="https://evil.example/x"/>', '<figure><video src="https://evil.example/x"></video></figure>', '\\`<img src="https://evil.example/x">\\`', '<tg-document src="https://evil.example/x"></tg-document>'])
      expect(withoutMedia(`Hi ${tag}`)).not.toMatch(/<(?:img|video|tg-document)/);
    for (const same of ["`![a](https://x.dev/a.png)`", "```html\n<img src=\"a.png\">\n```", "```js\nif (![1, 2].includes(x)) {}\n```", "**Bold** and [a link](https://x.dev)"]) expect(withoutMedia(same)).toBe(same);
  });

  it("previews are off on plain messages", async () => {
    const send = vi.fn(async () => ({}));
    const { adapter } = safeTelegramText({ adapter: { telegramFetch: send } });
    await adapter.telegramFetch(...(["sendMessage", { chat_id: 1, text: "https://x.dev" }] as unknown as []));
    await adapter.telegramFetch(...(["editMessageText", { chat_id: 1, text: "https://x.dev" }] as unknown as []));
    for (const [, payload] of send.mock.calls as unknown as [string, object][]) expect(payload).toMatchObject({ link_preview_options: { is_disabled: true } });
  });
});

describe("Telegram commands", () => {
  it("arrive as messages, not as slash command events nobody handles", async () => {
    fakeFetch(() => Response.json({ ok: true, result: { id: 1, is_bot: true, first_name: "Pilot", username: "pilot_test_bot" } }));
    const { adapter } = commandsAsMessages(telegramMessenger({ token: "1:a", userName: "pilot_test_bot", secretToken: "s" }));
    const chat = { processMessage: vi.fn(async () => {}), processSlashCommand: vi.fn(async () => {}), getState: () => ({ setIfNotExists: async () => true, get: async () => null, set: async () => {}, delete: async () => {} }), getUserName: () => "pilot_test_bot", getLogger: () => console };
    await adapter.initialize(chat as never);
    const res = await adapter.handleWebhook(
      new Request("https://x", {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "s" },
        body: JSON.stringify({
          update_id: 1,
          message: { message_id: 5, date: 1, text: "/help", entities: [{ type: "bot_command", offset: 0, length: 5 }], chat: { id: 9, type: "private" }, from: { id: 9, is_bot: false, first_name: "Me" } },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(chat.processSlashCommand).not.toHaveBeenCalled();
    expect((chat.processMessage.mock.calls as unknown as [unknown, string, { text: string }][]).map((c) => c[2].text)).toEqual(["/help"]);
  });
});

describe("/stop while a reply is running", () => {
  const OWNER = "owner-stop";
  const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => fn(hub));
  const body = (from: string) => JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from, type: "text", text: { body: "/stop" } }] } }] }] });
  async function signed(text: string) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode("app-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
    return { "x-hub-signature-256": `sha256=${Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("")}` };
  }

  beforeAll(async () => {
    await createDb(env.DB).insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
    await runInDurableObject(env.Hub.get(env.Hub.idFromName(OWNER)), (_i, state: DurableObjectState) => {
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
      state.storage.sql.exec("INSERT OR REPLACE INTO channel_config (id, config_json, updated_at) VALUES ('whatsapp', ?, 0)", JSON.stringify({ accessToken: "t", phoneNumberId: "1", appSecret: "app-secret", verifyToken: "v" }));
    });
    const r = await requestPairing(env, { platform: "whatsapp", platformUserId: "447700900123", display: "Owner", threadId: "whatsapp:1:447700900123" });
    await approvePairing(env, OWNER, "code" in r ? r.code : "");
  });

  it("stops on arrival for the owner's signed message only, and is answered once from the queue", async () => {
    await inHub(async (hub) => {
      const commands = (hub as unknown as { commands: { stopMain(): Promise<boolean> } }).commands;
      const stop = vi.spyOn(commands, "stopMain").mockResolvedValue(true);
      const sent = vi.spyOn(hub, "deliverNotice").mockResolvedValue(undefined);
      const mine = body("447700900123");
      await hub.stopEarly("whatsapp", mine, { "x-hub-signature-256": "sha256=00" });
      await hub.stopEarly("whatsapp", body("15550001111"), await signed(body("15550001111")));
      expect(stop).not.toHaveBeenCalled();

      await hub.stopEarly("whatsapp", mine, await signed(mine));
      expect(stop).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls).toEqual([["Stopped.", { channel: "whatsapp", thread: "whatsapp:1:447700900123" }]]);
      // The webhook again: nothing more to say.
      stop.mockResolvedValue(false);
      await hub.stopEarly("whatsapp", mine, await signed(mine));
      expect(sent).toHaveBeenCalledTimes(1);
      // Its queued copy: answered already, and whatever runs by then goes on.
      expect(await hub.runMessengerCommand("stop", "whatsapp")).toBe("");
      expect(stop).toHaveBeenCalledTimes(2);

      // Couldn't be told at once: the queued copy says it.
      stop.mockResolvedValue(true);
      sent.mockRejectedValue(new Error("offline"));
      await hub.stopEarly("whatsapp", mine, await signed(mine));
      expect(await hub.runMessengerCommand("stop", "whatsapp")).toBe("Stopped.");
      sent.mockRestore();
      stop.mockResolvedValue(false);
      expect(await hub.runMessengerCommand("stop", "whatsapp")).toBe("Nothing is running right now.");
      stop.mockRestore();
    });
  });

  it("says Stopped when it caught the request before it started", async () => {
    await inHub(async (hub) => {
      const desk = await hub.subAgent(CommandDesk, "commands:whatsapp");
      let text = "";
      const callback = { onStart: async () => {}, onEvent: async (j: string) => void (text += (JSON.parse(j) as { delta?: string }).delta ?? ""), onDone: async () => {}, onError: async () => {} };
      await desk.chatWithMessengerContext("", callback as never, { messengerId: "whatsapp", message: { text: "/stop", author: { userId: "1" } }, skipped: [{ text: "write an essay", author: { userId: "1" } }] } as never);
      expect(text).toBe("Stopped.");
    });
  });
});

describe("Messenger: words and the file they came with", () => {
  const setup = async () => {
    const got: string[] = [];
    const chat = { processMessage: async (_from: unknown, _thread: string, m: { id: string }) => void got.push(m.id) };
    const adapter = { initialize: async () => {} };
    waitForFile(adapter, 60);
    await adapter.initialize(...([chat] as unknown as []));
    const say = (id: string, text: string, files = 0, thread = "t") =>
      void (chat.processMessage as (...a: unknown[]) => Promise<void>)(adapter, thread, { id, text, attachments: Array(files).fill({}) });
    return { got, say };
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("go on together, words first, as soon as the file is there", async () => {
    const { got, say } = await setup();
    say("words", "how much is due?");
    say("other", "hello", 0, "another thread");
    expect(got).toEqual([]);
    say("file", "", 1);
    expect(got).toEqual(["words", "file"]);
    await wait(120);
    expect(got).toEqual(["words", "file", "other"]);
  });

  it("words alone go on after the wait, however many there are, and a command goes at once", async () => {
    const { got, say } = await setup();
    say("a", "hi");
    await wait(35);
    say("b", "there");
    await wait(60);
    expect(got).toEqual(["a", "b"]);
    say("stop", "/stop");
    expect(got).toEqual(["a", "b", "stop"]);
  });
});
