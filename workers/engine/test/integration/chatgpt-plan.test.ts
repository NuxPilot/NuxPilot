import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import type { UIMessage } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import { partsText } from "../../src/agents/message-text";

const b64 = (v: string | ArrayBuffer) => btoa(typeof v === "string" ? v : String.fromCharCode(...new Uint8Array(v))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("the owner's ChatGPT plan", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("answers a whole chat, with the tokens encrypted in the hub", async () => {
    const userId = "owner-chatgpt";
    const db = createDb(env.DB);
    await db.insert(schema.user).values({ id: userId, name: userId, email: `${userId}@nuxpilot.test` });
    await db.insert(schema.modelProfiles).values({ id: `${userId}:chat`, userId, role: "chat", label: "chat", provider: "chatgpt_plan", model: "gpt-6.2-sol", active: true });

    const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const keys = (await crypto.subtle.generateKey({ ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
    let nonce = "";
    const sent: { auth: string | null; body: { tools?: { type: string; tools?: { name: string }[] }[]; store?: boolean } }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.url !== "https://api.openai.com/v1/responses") return new Response("no", { status: 404 });
      sent.push({ auth: req.headers.get("authorization"), body: await req.json() });
      const events = [
        { type: "response.created", response: { id: "r", created_at: 1, model: "gpt-6.2-sol" } },
        { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "m" } },
        { type: "response.output_text.delta", item_id: "m", delta: "Hello from your plan" },
        { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "m" } },
        { type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 2 } } },
      ];
      return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    });

    await runInDurableObject(await getAgentByName(env.Hub, userId), async (hub: Hub, state) => {
      hub.chatGptFetch = async (url) => {
        if (url.endsWith("jwks.json")) return Response.json({ keys: [{ ...jwk, kid: "k" }] });
        const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: "https://auth.openai.com", aud: "oaiapp_1", nonce, sub: "u", email: "me@example.com", exp: Date.now() / 1000 + 600 }))}`;
        const idToken = `${body}.${b64(await crypto.subtle.sign(rsa, keys.privateKey, new TextEncoder().encode(body)))}`;
        return Response.json({ access_token: "secret-access", refresh_token: "secret-refresh", id_token: idToken, expires_in: 3600, scope: "chatgpt.tokens.use.direct" });
      };
      const q = new URL(await hub.connectChatGpt()).searchParams;
      nonce = q.get("nonce")!;
      await hub.finishChatGpt(`http://127.0.0.1:47615/auth/callback?code=c&state=${q.get("state")}&client_id=oaiapp_1`);
      const stored = JSON.stringify([...(await state.storage.list({ prefix: "chatgpt/" })).entries()]);
      expect(stored).toContain("chatgpt/connection");
      expect(stored).not.toContain("secret-");

      const chat = await hub.subAgent(Chat, "main");
      const errors: string[] = [];
      await chat.chat("Hello", { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async (e: string) => void errors.push(e) } as never);
      expect(errors).toEqual([]);
      expect(partsText(((await chat.getMessages()) as unknown as UIMessage[]).at(-1)!)).toBe("Hello from your plan");
    });
    const turn = sent.find((s) => s.body.tools)!;
    expect(turn).toMatchObject({ auth: "Bearer secret-access", body: { store: false } });
    // Every tool of the assistant is in the group; one outside it would be refused.
    expect(turn.body.tools!.map((t) => t.type)).toEqual(["namespace"]);
    expect(turn.body.tools![0]!.tools!.length).toBeGreaterThan(5);
  });

  it("can search the web on a self-hosted copy, and offers no browser there", async () => {
    const userId = "owner-selfhost-tools";
    const db = createDb(env.DB);
    await db.insert(schema.user).values({ id: userId, name: userId, email: `${userId}@nuxpilot.test` });
    await db.insert(schema.modelProfiles).values({ id: `${userId}:chat`, userId, role: "chat", label: "chat", provider: "chatgpt_plan", model: "gpt-6.2-sol", active: true });
    const sent: { instructions?: string; input?: unknown; tools?: { tools: { name: string }[] }[] }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.url.endsWith("/v1/responses")) sent.push(await req.json());
      return new Response("no", { status: 400 });
    });
    // As selfhost/server.mjs binds it: neither Workers AI nor Browser Run.
    const bound = env as unknown as Record<string, unknown>;
    const { AI, BROWSER } = bound;
    delete bound.AI;
    delete bound.BROWSER;
    try {
      await runInDurableObject(await getAgentByName(env.Hub, userId), async (hub: Hub) => {
        hub.chatGpt.access = async () => "token";
        const chat = await hub.subAgent(Chat, "main");
        await chat.chat("Hello", { onStart: async () => {}, onEvent: async () => {}, onDone: async () => {}, onError: async () => {} } as never);
      });
    } finally {
      Object.assign(bound, { AI, BROWSER });
    }
    const turn = sent.find((s) => s.tools)!;
    const names = turn.tools![0]!.tools.map((t) => t.name);
    expect(names).toContain("web_search");
    expect(names).not.toContain("web_fetch");
    expect(names).not.toContain("browser");
    expect(JSON.stringify(turn)).toContain("no web_fetch and no browser");
  });
});
