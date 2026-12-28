import { createExecutionContext, env as testEnv, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { generateText, type UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import { partsText } from "../../src/agents/message-text";
import { EngineApi } from "../../src/rpc/engine-api";
import { loadSmallJobProfiles } from "../../src/models/profiles";
import { defaultProfile, resolveModel } from "../../src/models/registry";

// The self-hosted version (selfhost/) has no AI binding: no Workers AI and no AI Gateway.
const env = {} as Env;

describe("models without Cloudflare", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("sends the owner's own key straight to the maker", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push({ url: req.url, auth: req.headers.get("authorization") });
      return Response.json({
        id: "1", object: "chat.completion", created: 1, model: "deepseek-flash",
        choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    });
    const model = resolveModel(env, { provider: "direct_byok", vendor: "deepseek", model: "deepseek-flash", apiKey: "sk-own" }, { agent: "title" });
    expect((await generateText({ model, prompt: "Hi" })).text).toBe("Hello");
    expect(seen).toEqual([{ url: "https://api.deepseek.com/chat/completions", auth: "Bearer sk-own" }]);
  });

  it("writes titles with the chat model when no background model is set, but not on Cloudflare", async () => {
    const userId = "owner-selfhost";
    const db = createDb(testEnv.DB);
    await db.insert(schema.user).values({ id: userId, name: userId, email: `${userId}@nuxpilot.test` });
    const save = (role: "chat" | "background", model: string) =>
      db.insert(schema.modelProfiles).values({ id: `${userId}:${role}`, userId, role, label: role, provider: "gateway_catalog", model, active: true });
    const cloudflare = { DB: testEnv.DB, AI: {} } as Env;
    const own = { DB: testEnv.DB } as Env;

    await save("chat", "chat-model");
    expect((await loadSmallJobProfiles(own, userId)).main.model).toBe("chat-model");
    expect((await loadSmallJobProfiles(cloudflare, userId)).main.model).toBe(defaultProfile(cloudflare).model);
    await save("background", "cheap-model");
    expect((await loadSmallJobProfiles(own, userId)).main.model).toBe("cheap-model");
    expect((await loadSmallJobProfiles(cloudflare, userId)).main.model).toBe("cheap-model");
  });

  it("says what to do when no key is set up, once the model is used", async () => {
    // Not before: every chat makes the default model first, then switches to the owner's.
    const model = resolveModel(env, { provider: "workers_ai", model: "@cf/x/y" });
    await expect(generateText({ model, prompt: "Hi" })).rejects.toThrow(/Add an API key .+ Settings → Model/);
  });

  it("answers a whole chat with the owner's key", async () => {
    const userId = "owner-selfhost-chat";
    const db = createDb(testEnv.DB);
    await db.insert(schema.user).values({ id: userId, name: userId, email: `${userId}@nuxpilot.test` });
    const key = await new EngineApi(createExecutionContext(), testEnv).saveCredential({ userId, name: "llm:chat", kind: "llm", secret: "sk-own" });
    await db.insert(schema.modelProfiles).values({
      id: `${userId}:chat`, userId, role: "chat", label: "chat", provider: "direct_byok", vendor: "deepseek", model: "deepseek-flash", credentialId: key.id, active: true,
    });
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "deepseek-flash", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (!req.url.startsWith("https://api.deepseek.com/")) return new Response("no", { status: 404 });
      return new Response(`${chunk({ role: "assistant", content: "Hello from DeepSeek" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    const shared = testEnv as unknown as { AI?: unknown };
    const ai = shared.AI;
    try {
      delete shared.AI;
      await runInDurableObject(await getAgentByName(testEnv.Hub, userId), async (hub: Hub) => {
        delete (hub as unknown as { env: { AI?: unknown } }).env.AI;
        const chat = await hub.subAgent(Chat, "main");
        const errors: string[] = [];
        await chat.chat("Hello", { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async (e: string) => void errors.push(e) } as never);
        expect(errors).toEqual([]);
        const last = ((await chat.getMessages()) as unknown as UIMessage[]).at(-1)!;
        expect(partsText(last)).toBe("Hello from DeepSeek");
      });
    } finally {
      shared.AI = ai;
    }
  });
});
