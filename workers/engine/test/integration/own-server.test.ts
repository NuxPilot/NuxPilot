/* eslint-disable @typescript-eslint/no-explicit-any -- the pretend servers read whatever was sent */
import { createExecutionContext, env as testEnv, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import type { UIMessage } from "ai";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import { partsText } from "../../src/agents/message-text";
import { EngineApi } from "../../src/rpc/engine-api";

// The owner's own model server: a pretend Ollama, at a public address as on Cloudflare.
const URL_ = "https://models.example.com";

function ollama(chat: (body: any) => object[]) {
  const seen: { url: string; auth: string | null; body: any }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname, hostname } = new URL(req.url);
    if (!hostname.endsWith("example.com")) return new Response("no", { status: 404 });
    const body = req.method === "POST" ? await req.json<any>() : null;
    seen.push({ url: req.url, auth: req.headers.get("authorization"), body });
    if (pathname === "/api/version") return Response.json({ version: "1" });
    if (pathname === "/api/tags") return Response.json({ models: [{ name: "gemma4" }, { name: "old" }] });
    if (pathname === "/api/show") return Response.json({ capabilities: body.model === "old" ? ["completion"] : ["completion", "tools", "vision"], model_info: { "g.context_length": 131_072 } });
    if (pathname === "/api/ps") return Response.json({ models: [{ name: "gemma4", size: 100, size_vram: 60 }] });
    if (pathname === "/api/chat") return new Response(chat(body).map((r) => JSON.stringify(r)).join("\n"));
    return new Response("no", { status: 404 });
  });
  return seen;
}
const says = (content: string) => [{ message: { content } }, { done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 3 }];

async function owner(id: string) {
  await createDb(testEnv.DB).insert(schema.user).values({ id, name: id, email: `${id}@nuxpilot.test` });
  return new EngineApi(createExecutionContext(), testEnv);
}
const useModel = (userId: string, contextTokens: number) =>
  createDb(testEnv.DB).insert(schema.modelProfiles).values({ id: `${userId}:chat`, userId, role: "chat", label: "chat", provider: "own_server", model: "gemma4", contextTokens, active: true });

describe("the owner's own model server", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("is saved once it answers, with its key encrypted, which only goes to that address", async () => {
    const seen = ollama(() => says("ok"));
    const engine = await owner("own-1");
    await expect(engine.connectOwnServer("own-1", { url: "http://192.168.1.5:11434" })).rejects.toThrow(/home network/);
    expect(await engine.ownServer("own-1")).toBeNull();
    expect(await engine.connectOwnServer("own-1", { url: `${URL_}/v1`, apiKey: "secret-key-1234" })).toEqual({ url: URL_, kind: "ollama", hint: expect.stringContaining("1234") });
    const db = createDb(testEnv.DB);
    expect(JSON.stringify([await db.query.credentials.findMany(), await db.query.settings.findMany()])).not.toContain("secret-key");
    const models = await engine.ownServerModels("own-1", "chat");
    expect(models.map((m) => [m.id, Boolean(m.unfit)])).toEqual([["gemma4", false], ["old", true]]);

    // Same address, no key typed: kept. Another address: never sent there.
    seen.length = 0;
    await engine.connectOwnServer("own-1", { url: URL_ });
    expect(seen.every((s) => s.auth === "Bearer secret-key-1234")).toBe(true);
    seen.length = 0;
    expect((await engine.connectOwnServer("own-1", { url: "https://other.example.com" })).hint).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.auth === null)).toBe(true);
    expect(await db.query.credentials.findMany({ where: eq(schema.credentials.userId, "own-1") })).toEqual([]);

    await engine.forgetOwnServer("own-1");
    expect(await engine.ownServer("own-1")).toBeNull();
  });

  it("is tested with a real tool call", async () => {
    let useIt = true;
    ollama((b) => {
      const code = /code (\d+)/.exec(b.messages.at(-1).content)?.[1];
      return useIt ? [{ message: { content: "", tool_calls: [{ function: { name: "save_code", arguments: { code } } }] } }, { done: true, done_reason: "stop" }] : says(`save_code(${code})`);
    });
    const engine = await owner("own-2");
    await engine.connectOwnServer("own-2", { url: URL_ });
    await useModel("own-2", 16_384);
    expect(await engine.testModel("own-2", { role: "chat" })).toMatchObject({ ok: true, tools: true, context: 16_384, graphics: 60 });
    useIt = false;
    expect(await engine.testModel("own-2", { role: "chat" })).toMatchObject({ ok: true, tools: false });
  });

  it("answers a chat longer than its context, and the owner still sees all of it", async () => {
    const seen = ollama((b) => says(String(b.messages[0].content).startsWith("You shorten") ? "The owner likes teal." : "Teal it is"));
    const engine = await owner("own-3");
    await engine.connectOwnServer("own-3", { url: URL_ });
    await useModel("own-3", 32_768);
    await runInDurableObject(await getAgentByName(testEnv.Hub, "own-3"), async (hub: Hub) => {
      const chat = await hub.subAgent(Chat, "long");
      const long = "My favourite colour is teal. ".repeat(320);
      await chat.addMessages(Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", parts: [{ type: "text", text: `${i}: ${long}` }] })) as never);
      const errors: string[] = [];
      await chat.chat("Which colour?", { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async (e: string) => void errors.push(e) } as never);
      expect(errors).toEqual([]);
      const all = (await chat.getMessages()) as unknown as UIMessage[];
      expect(all).toHaveLength(26);
      expect(partsText(all[0])).toContain("0: My favourite");
      expect(partsText(all.at(-1))).toBe("Teal it is");
    });
    const chats = seen.filter((s) => s.body?.messages && s.body.tools);
    expect(chats).toHaveLength(1);
    expect(seen.find((s) => String(s.body?.messages?.[0].content).startsWith("You shorten"))!.body.think).toBe(false);
    const { messages, tools, options } = chats[0]!.body;
    expect(options.num_ctx).toBe(32_768);
    expect(JSON.stringify(messages)).toContain("The owner likes teal.");
    const size = (JSON.stringify(messages).length + JSON.stringify(tools).length) / 3.2;
    expect(size).toBeLessThan(32_768);
    // What Pilot takes before a word is said. The sizes offered in Settings and the guide rely on this.
    expect((messages[0].content.length + JSON.stringify(tools).length) / 3.2).toBeLessThan(14_000);
  });

  it("finds what a summary left out in the chat itself", async () => {
    const asked: string[] = [];
    ollama((b) => {
      if (String(b.messages[0].content).startsWith("You shorten")) return says("The owner sent notes.");
      const last = b.messages.at(-1);
      if (last.role === "tool") return asked.push(last.content), says("BLUE HERON");
      return [{ message: { content: "", tool_calls: [{ function: { name: "search_chats", arguments: { query: "harbour code word" } } }] } }, { done: true, done_reason: "stop" }];
    });
    const engine = await owner("own-6");
    await engine.connectOwnServer("own-6", { url: URL_ });
    await useModel("own-6", 32_768);
    await runInDurableObject(await getAgentByName(testEnv.Hub, "own-6"), async (hub: Hub) => {
      const { id } = await hub.createChat();
      const chat = await hub.subAgent(Chat, id);
      const filler = "Nobody minded much. ".repeat(400);
      const events = { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async () => {} } as never;
      const add = (from: number, n: number) => chat.addMessages(Array.from({ length: n }, (_, i) => ({ id: `m${from + i}`, role: i % 2 ? "assistant" : "user", parts: [{ type: "text", text: `${from + i}: ${filler}${from + i ? "" : "The harbour project's code word is BLUE HERON. "}${filler.slice(0, 2_000)}` }] })) as never);
      await add(0, 2);
      // Everything fits: the model has the words itself, so this chat isn't searched.
      await chat.chat("What is the code word?", events);
      expect(asked[0]).toContain("No past conversations mention");
      await add(10, 24);
      await chat.chat("What is the code word?", events);
      expect(asked[1]).toContain("BLUE HERON");
    });
  });

  it("saves the file it said it saved", async () => {
    const path = "/workspace/packing.md";
    const seen = ollama((b) => {
      const last = String(b.messages.at(-1).content);
      if (b.messages.at(-1).role === "tool") return says("It's saved now.");
      if (last.includes("there is no such file")) return [{ message: { content: "", tool_calls: [{ function: { name: "write", arguments: { path, content: "Towel" } } }] } }, { done: true, done_reason: "stop" }];
      return says(`I've saved your list at \`${path}\`.`);
    });
    const engine = await owner("own-5");
    await engine.connectOwnServer("own-5", { url: URL_ });
    await useModel("own-5", 32_768);
    await runInDurableObject(await getAgentByName(testEnv.Hub, "own-5"), async (hub: Hub) => {
      const chat = await hub.subAgent(Chat, "list");
      const errors: string[] = [];
      await chat.chat("Save me a packing list", { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async (e: string) => void errors.push(e) } as never);
      expect(errors).toEqual([]);
      const reply = ((await chat.getMessages()) as unknown as UIMessage[]).at(-1)!;
      expect(partsText(reply)).toBe(`I've saved your list at \`${path}\`.It's saved now.`);
      expect(reply.parts.some((p) => p.type === "tool-write" && p.state === "output-available")).toBe(true);
      expect(await hub.workspace.fs.readFile(path, "utf8")).toBe("Towel");
    });
    expect(seen.filter((s) => s.body?.messages && s.body.tools)).toHaveLength(3);
  });

  it("leaves the reply to the backup when the computer is off", async () => {
    ollama(() => says("From the backup"));
    const engine = await owner("own-4");
    await engine.connectOwnServer("own-4", { url: URL_ });
    await useModel("own-4", 32_768);
    const key = await engine.saveCredential({ userId: "own-4", name: "llm:chat_fallback", kind: "llm", secret: "sk" });
    await createDb(testEnv.DB).insert(schema.modelProfiles).values({ id: "own-4:chat_fallback", userId: "own-4", role: "chat_fallback", label: "b", provider: "direct_byok", vendor: "deepseek", model: "deepseek-flash", credentialId: key.id, active: true });
    const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "d", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new Request(input, init).url;
      if (url.startsWith(URL_)) throw new TypeError("network connection lost");
      if (!url.startsWith("https://api.deepseek.com/")) return new Response("no", { status: 404 });
      return new Response(`${chunk({ role: "assistant", content: "From the backup" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    const shared = testEnv as unknown as { AI?: unknown };
    const ai = shared.AI;
    try {
      delete shared.AI;
      await runInDurableObject(await getAgentByName(testEnv.Hub, "own-4"), async (hub: Hub) => {
        delete (hub as unknown as { env: { AI?: unknown } }).env.AI;
        const chat = await hub.subAgent(Chat, "main");
        await chat.chat("Hello", { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async () => {} } as never);
        expect(partsText(((await chat.getMessages()) as unknown as UIMessage[]).at(-1)!)).toBe("From the backup");
      });
    } finally {
      shared.AI = ai;
    }
  });
});
