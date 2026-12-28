import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { deliverMessengerReply } from "@cloudflare/think/messengers";
import telegramMessenger from "@cloudflare/think/messengers/telegram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import { CommandDesk } from "../../src/agents/command-desk";
import { createDb, schema } from "@nuxpilot/db";
import { noteArrivals } from "../../src/channels/adapter-fixes";
import { approvePairing, requestPairing } from "../../src/channels/identity";
import { splitsLongReplies } from "../../src/channels/long-replies";
import { STOPPED_NOTE } from "../../src/agents/message-text";

// /stop from a messaging app, with a real turn on the scripted model.
const inHub = async <R>(name: string, fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, name), (hub: Hub) => fn(hub));
const context = { kind: "message", messengerId: "telegram", provider: "telegram", capabilities: {}, thread: { id: "telegram:1", providerThreadId: "1", isDirectMessage: true } } as never;

function watch(onText: () => void = () => {}) {
  const seen = { text: "", errors: [] as string[], done: 0 };
  const callback = {
    onStart: async () => {},
    onEvent: async (json: string) => {
      const c = JSON.parse(json) as { type: string; delta?: string };
      if (c.type !== "text-delta" || !c.delta) return;
      seen.text += c.delta;
      onText();
    },
    onDone: async () => void seen.done++,
    onError: async (e: string) => void seen.errors.push(e),
  } as never;
  return { seen, callback };
}

describe("Telegram delivery", () => {
  afterEach(() => vi.unstubAllGlobals());
  const telegram = () => {
    const posts: string[] = [];
    let id = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { rich_message?: { markdown: string } };
      const method = String(_url).split("/").pop()!;
      if (/^send(Rich)?Message$/.test(method)) id++;
      if (body.rich_message) posts[id - 1] = body.rich_message.markdown;
      return Response.json({ ok: true, result: { message_id: id, date: 1, chat: { id: 1, type: "private" }, text: "x" } });
    }));
    const def = splitsLongReplies(telegramMessenger({ token: "1:a", userName: "bot", secretToken: "s", delivery: { visibleSoftLimit: undefined } }));
    const adapter = def.adapter as unknown as { stream(t: string, s: AsyncIterable<string>, o: object): Promise<unknown>; postMessage(t: string, m: unknown): Promise<unknown> };
    const surface = { post: (m: unknown) => (typeof m === "object" && m && Symbol.asyncIterator in m ? adapter.stream("telegram:1", m as AsyncIterable<string>, { fallbackStreamingPlaceholderText: null }) : adapter.postMessage("telegram:1", m)) };
    const deliver = (chat: (cb: { onStart(e: object): unknown; onEvent(j: string): unknown; onDone(): unknown; onError(e: string): unknown }) => Promise<void>) =>
      deliverMessengerReply({ event: { messengerId: "telegram" }, policy: def.delivery, surface, target: { chat: (_m: unknown, cb: never) => chat(cb), cancelChat: () => {} }, userMessage: "hi" } as never);
    return { posts, deliver, calls: () => id };
  };

  it("posts nothing for a turn stopped before its first word", async () => {
    const t = telegram();
    await t.deliver(async (cb) => {
      await cb.onStart({ requestId: "r" });
      await cb.onError(STOPPED_NOTE);
    });
    expect(t.calls()).toBe(0);
  });

  it("splits a long reply between sentences", async () => {
    const t = telegram();
    const text = "The wind moves in subtle ways over the hills and far away. ".repeat(90).trim();
    await t.deliver(async (cb) => {
      await cb.onStart({ requestId: "r" });
      await cb.onEvent(JSON.stringify({ type: "text-start", id: "a" }));
      for (const w of text.match(/.{1,200}/gs)!) await cb.onEvent(JSON.stringify({ type: "text-delta", id: "a", delta: w }));
      await cb.onDone();
    });
    expect(t.posts).toHaveLength(2);
    expect(t.posts.map((p) => p.trim()).join(" ")).toBe(text);
    expect(t.posts[0]!.trim()).toMatch(/far away\.$/);
  });
});

describe("a turn ended by /stop", () => {
  it("is marked in the conversation, and doesn't end as an empty reply", async () => {
    (env as unknown as Record<string, string>).FAKE_MODEL = "1";
    await inHub("owner-stopped", async (hub) => {
      (hub as unknown as { env: Record<string, string> }).env.FAKE_MODEL = "1";
      const { id } = await hub.createChat();
      const chat = await hub.subAgent(Chat, id);

      // After some words.
      let stopping: Promise<unknown> | undefined;
      const mid = watch(() => (stopping ??= chat.stopTurns() as unknown as Promise<unknown>));
      await chat.chatWithMessengerContext(`[slow] ${"word ".repeat(40)}`, mid.callback, context);
      await stopping;
      expect(mid.seen.text).toContain("Fake reply");
      expect((await chat.getMessages()).at(-1)).toMatchObject({ role: "assistant", parts: [{ type: "text", text: STOPPED_NOTE }] });

      // Before any.
      const early = watch();
      const turn = chat.chatWithMessengerContext(`[slow] ${"other ".repeat(40)}`, early.callback, context);
      while (!(await chat.isBusy())) await new Promise((r) => setTimeout(r, 5));
      await chat.stopTurns();
      await turn;
      expect(early.seen).toMatchObject({ text: "", errors: [STOPPED_NOTE] });
      expect((await chat.getMessages()).at(-1)).toMatchObject({ parts: [{ text: STOPPED_NOTE }] });

      // An ordinary reply gets no note.
      const plain = watch();
      await chat.chatWithMessengerContext("hello", plain.callback, context);
      expect(plain.seen).toMatchObject({ text: "Fake reply: hello", errors: [], done: 1 });
      expect(JSON.stringify((await chat.getMessages()).at(-1))).toContain("Fake reply: hello");
    });
  });

  it("counts from the moment the turn is handed over, before it runs", async () => {
    await inHub("owner-stopped", async (hub) => {
      const { id } = await hub.createChat();
      const chat = await hub.subAgent(Chat, id);
      const w = watch();
      const turn = chat.chatWithMessengerContext("[slow] an essay about lighthouses", w.callback, context);
      expect(await chat.stopTurns()).toBe(true);
      await turn;
      expect(w.seen).toMatchObject({ text: "", errors: [STOPPED_NOTE] });
      // Either it never got in, or it is marked as stopped.
      const left = await chat.getMessages();
      if (left.length) expect(left.at(-1)).toMatchObject({ parts: [{ text: STOPPED_NOTE }] });
      const next = watch();
      await chat.chatWithMessengerContext("hello", next.callback, context);
      expect(next.seen).toMatchObject({ text: "Fake reply: hello", done: 1 });
    });
  });

  it("catches a request still on its way to Main", async () => {
    await inHub("owner-stopped", async (hub) => {
      const commands = (hub as unknown as { commands: { requestArrived(p: string, id: string): void; stopMain(): Promise<boolean> } }).commands;
      const chat = await hub.subAgent(Chat, "main");
      const event = (id: string) => ({ ...(context as object), message: { id, text: "x" } }) as never;
      commands.requestArrived("telegram", "7");
      expect(await commands.stopMain()).toBe(true);
      expect(await commands.stopMain()).toBe(false);
      const w = watch();
      await chat.chatWithMessengerContext("write an essay", w.callback, event("7"));
      expect(w.seen).toMatchObject({ text: "", errors: [STOPPED_NOTE] });
      expect(await chat.getMessages()).toEqual([]);
      // One sent after the stop runs, and is then no longer waited for.
      commands.requestArrived("telegram", "8");
      const after = watch();
      await chat.chatWithMessengerContext("hello", after.callback, event("8"));
      expect(after.seen.text).toBe("Fake reply: hello");
      expect(await commands.stopMain()).toBe(false);
    });
  });

  it("catches a request Telegram delivers after the /stop sent behind it", async () => {
    await inHub("owner-stopped", async (hub) => {
      const commands = (hub as unknown as { commands: { requestArrived(p: string, id: string): void; requestStarting(p: string, ids: string[]): boolean; stopMain(): Promise<boolean>; telegramEarly(b: string, s: string): Promise<void>; runMessengerCommand(n: string, p: string): Promise<string> } }).commands;
      const settings = vi.spyOn(hub.channelStore, "telegramSettings").mockReturnValue({ token: "1:a", username: "bot", secret: "s" } as never);
      await createDb(env.DB).insert(schema.user).values({ id: "owner-stopped", name: "o", email: "owner-stopped@nuxpilot.test" }).onConflictDoNothing();
      const r = await requestPairing(env, { platform: "telegram", platformUserId: "77", display: "Me", threadId: "telegram:77" });
      await approvePairing(env, "owner-stopped", "code" in r ? r.code : "");
      await commands.telegramEarly(JSON.stringify({ message: { message_id: 21, text: "/stop", from: { id: 77 }, chat: { id: 77, type: "private" } } }), "s");
      commands.requestArrived("telegram", "77:20");
      commands.requestArrived("telegram", "77:22");
      expect(await commands.runMessengerCommand("stop", "telegram")).toBe("Stopped.");
      expect(commands.requestStarting("telegram", ["77:20"])).toBe(false);
      expect(commands.requestStarting("telegram", ["77:22"])).toBe(true);
      // The same webhook again is not a new request.
      commands.requestArrived("telegram", "77:22");
      expect(await commands.stopMain()).toBe(false);
      settings.mockRestore();
    });
  });

  it("hears of a direct message before the queue does", async () => {
    const heard: string[] = [];
    const queued: string[] = [];
    let chat: { processMessage(a: unknown, t: string, m: unknown): Promise<void> } | undefined;
    const adapter = { initialize: async (c: never) => void (chat = c), isDM: (t: string) => t === "dm" };
    noteArrivals(adapter, (m) => heard.push(m.id));
    await adapter.initialize({ processMessage: async (_a: unknown, _t: string, m: { id: string } | (() => Promise<{ id: string }>)) => void queued.push((typeof m === "function" ? await m() : m).id) } as never);
    await chat!.processMessage(adapter, "dm", { id: "1", text: "a" });
    await chat!.processMessage(adapter, "dm", async () => ({ id: "2", text: "b" }));
    await chat!.processMessage(adapter, "group", { id: "3", text: "c" });
    await chat!.processMessage({}, "dm", { id: "4", text: "d" });
    expect(heard).toEqual(["1", "2"]);
    expect(queued).toEqual(["1", "2", "3", "4"]);
  });

  it("is answered once: a /stop already answered posts nothing", async () => {
    await inHub("owner-stopped", async (hub) => {
      const desk = await hub.subAgent(CommandDesk, "commands:telegram");
      const commands = (hub as unknown as { commands: { runMessengerCommand(): Promise<string> } }).commands;
      commands.runMessengerCommand = async () => "";
      const w = watch();
      await desk.chatWithMessengerContext("", w.callback, { messengerId: "telegram", message: { text: "/stop" }, skipped: [{ text: "an essay" }] } as never);
      expect(w.seen).toMatchObject({ text: "", done: 0 });
      expect(w.seen.errors).toHaveLength(1);
    });
  });
});
