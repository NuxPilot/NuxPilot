import { generateText, jsonSchema, streamText, tool } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatGptModel, planError } from "../src/models/chatgpt";
import { ChatGptSignIn } from "../src/models/chatgpt-signin";

const b64 = (v: string | ArrayBuffer) => Buffer.from(v as string).toString("base64url");
const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

/** OpenAI's sign-in server, as its docs describe it. */
async function fakeOpenAi() {
  const keys = (await crypto.subtle.generateKey({ ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const seen: { url: string; form: URLSearchParams }[] = [];
  const fake = { seen, nonce: "", exchange: null as null | Response, sub: "user-1", aud: "oaiapp_1", scope: "openid chatgpt.tokens.use.direct", refresh: null as null | Response, n: 0 };
  const idToken = async () => {
    const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: "https://auth.openai.com", aud: fake.aud, nonce: fake.nonce, sub: fake.sub, email: "me@example.com", exp: Date.now() / 1000 + 600 }))}`;
    return `${body}.${b64(await crypto.subtle.sign(rsa, keys.privateKey, new TextEncoder().encode(body)))}`;
  };
  const doFetch = async (url: string, init?: RequestInit) => {
    if (url.endsWith("jwks.json")) return Response.json({ keys: [{ ...jwk, kid: "k" }] });
    const form = new URLSearchParams(String(init?.body ?? ""));
    seen.push({ url, form });
    if (url.endsWith("/revoke")) return new Response(null);
    if (url.endsWith("/models")) {
      return Response.json({ models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" }, { slug: "hidden", visibility: "hide" }] });
    }
    if (form.get("grant_type") === "refresh_token" && fake.refresh) return fake.refresh;
    if (form.get("grant_type") === "authorization_code" && fake.exchange) return fake.exchange;
    fake.n++;
    return Response.json({ access_token: `access-${fake.n}`, refresh_token: `refresh-${fake.n}`, id_token: await idToken(), expires_in: 3600, scope: fake.scope });
  };
  return { fake, doFetch };
}

async function setup() {
  const { fake, doFetch } = await fakeOpenAi();
  const kept = new Map<string, unknown>();
  const store = {
    get: async <T>(k: string) => structuredClone(kept.get(k)) as T | undefined,
    put: async (k: string, v: unknown) => void kept.set(k, structuredClone(v)),
    delete: async (k: string) => void kept.delete(k),
  };
  const clock = { now: Date.now() };
  const signIn = new ChatGptSignIn(store, doFetch, () => clock.now);
  const begin = async (other = false) => {
    const q = new URL(await signIn.start(other)).searchParams;
    fake.nonce = q.get("nonce")!;
    return q;
  };
  const back = (q: URLSearchParams, extra = "&client_id=oaiapp_1") => `http://127.0.0.1:47615/auth/callback?code=c&state=${q.get("state")}${extra}`;
  return { fake, kept, clock, signIn, begin, back };
}

describe("Sign in with ChatGPT", () => {
  it("registers once, then reuses its client id and host id", async () => {
    const { fake, signIn, begin, back } = await setup();
    const first = await begin();
    expect(first.get("client_id")).toBe("dynamic_agent_client");
    expect(first.get("ext_agent_host_id")).toMatch(/^urn:uuid:/);
    expect(await signIn.finish(back(first))).toEqual({ connected: true, email: "me@example.com" });
    const exchange = fake.seen[0]!.form;
    expect(exchange.get("client_id")).toBe("oaiapp_1");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(exchange.get("code_verifier")!));
    expect(b64(digest)).toBe(first.get("code_challenge"));
    expect((await signIn.models()).map((m) => m.id)).toEqual(["gpt-6.2-sol"]);

    expect(await signIn.disconnect()).toBe(true);
    expect(await signIn.status()).toEqual({ connected: false, email: "me@example.com" });
    const again = await begin();
    expect(again.get("client_id")).toBe("oaiapp_1");
    expect(again.get("agent_name_hint")).toBeNull();
    expect(again.get("ext_agent_host_id")).toBe(first.get("ext_agent_host_id"));
    expect((await signIn.finish(back(again, ""))).connected).toBe(true);
    expect((await begin(true)).get("client_id")).toBe("dynamic_agent_client");
  });

  it("refuses a wrong address, an old or reused sign-in, a forged token and a missing permission", async () => {
    const { fake, signIn, begin, back } = await setup();
    await expect(signIn.finish("hello")).rejects.toThrow(/whole address/);
    let q = await begin();
    await expect(signIn.finish(back(new URLSearchParams("state=other")))).rejects.toThrow(/too old or wasn't started here/);
    fake.nonce = "someone else's";
    await expect(signIn.finish(back(q))).rejects.toThrow(/could not be verified/);
    await expect(signIn.finish(back(q))).rejects.toThrow(/already used. The first time: .*could not be verified/);
    q = await begin();
    fake.aud = "another-app";
    await expect(signIn.finish(back(q))).rejects.toThrow(/could not be verified/);
    fake.aud = "oaiapp_1";
    q = await begin();
    await expect(signIn.finish(`http://127.0.0.1:47615/auth/callback?error=access_denied&state=${q.get("state")}`)).rejects.toThrow(/cancelled/);
    q = await begin();
    fake.scope = "openid";
    await expect(signIn.finish(back(q))).rejects.toThrow(/without letting NuxPilot use/);
    expect((await signIn.status()).connected).toBe(false);
  });

  it("signs in again with the same registration when OpenAI refuses the first code", async () => {
    const { fake, signIn, begin, back } = await setup();
    fake.exchange = Response.json({ error: "invalid_grant" }, { status: 400 });
    await expect(signIn.finish(back(await begin()))).rejects.toThrow(/sign in once more/);
    expect(await signIn.status()).toEqual({ connected: false, email: null });
    fake.exchange = null;
    const again = await begin();
    expect(again.get("client_id")).toBe("oaiapp_1");
    expect(again.has("login_hint")).toBe(false);
    expect(await signIn.finish(back(again, ""))).toEqual({ connected: true, email: "me@example.com" });
  });

  it("still accepts a sign-in left open in another tab after the button was pressed again", async () => {
    const { fake, signIn, begin, back } = await setup();
    const first = await begin();
    const nonce = fake.nonce;
    await begin();
    fake.nonce = nonce;
    expect((await signIn.finish(back(first))).connected).toBe(true);
  });

  it("refreshes once for requests at the same time, and keeps the connection through an outage", async () => {
    const { fake, clock, signIn, begin, back } = await setup();
    await signIn.finish(back(await begin()));
    expect(await signIn.access()).toBe("access-1");
    clock.now += 3600_000;
    expect(await Promise.all([signIn.access(), signIn.access()])).toEqual(["access-2", "access-2"]);
    expect(fake.seen.filter((s) => s.form.get("grant_type") === "refresh_token")).toHaveLength(1);

    clock.now += 3600_000;
    fake.refresh = Response.json({}, { status: 503 });
    await expect(signIn.access()).rejects.toThrow(/Try again/);
    expect((await signIn.status()).connected).toBe(true);
    fake.refresh = Response.json({ error: { code: "refresh_token_expired" } }, { status: 401 });
    await expect(signIn.access()).rejects.toThrow(/has ended/);
    expect((await signIn.status()).connected).toBe(false);
  });
});

const sse = (...events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const created = { type: "response.created", response: { id: "r", created_at: 1, model: "gpt-6.2-sol" } };
const completed = { type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 2 } } };
const answer = (text: string) => [
  created,
  { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "m" } },
  { type: "response.output_text.delta", item_id: "m", delta: text },
  { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "m" } },
  completed,
];

describe("a model on the ChatGPT plan", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const serve = (...answers: Response[]) => {
    const sent: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
      return answers.shift()!;
    });
    return sent;
  };
  const weather = tool({ description: "Weather", inputSchema: jsonSchema({ type: "object", properties: {} }), execute: async () => "sunny" });

  it("sends only what the plan accepts, and gives a whole answer to callers that don't stream", async () => {
    const sent = serve(sse(...answer("Hello")));
    const r = await generateText({ model: chatGptModel("gpt-6.2-sol", async () => "t"), system: "Be kind", prompt: "Hi", maxOutputTokens: 200, temperature: 0.2 });
    expect(r.text).toBe("Hello");
    expect(r.usage).toMatchObject({ inputTokens: 5, outputTokens: 2 });
    expect(sent[0]).toMatchObject({ url: "https://api.openai.com/v1/responses", auth: "Bearer t", body: { model: "gpt-6.2-sol", store: false, stream: true } });
    for (const field of ["max_output_tokens", "temperature", "top_p", "metadata", "truncation", "user"]) expect(sent[0]!.body).not.toHaveProperty(field);
    expect(JSON.stringify(sent[0]!.body.input)).not.toContain('"role":"system"');
  });

  it("puts tools in a group, and earlier calls with them", async () => {
    const sent = serve(sse(...answer("Sunny")));
    const r = streamText({
      model: chatGptModel("gpt-6.2-sol", async () => "t"),
      tools: { weather },
      messages: [
        { role: "user", content: "Weather?" },
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName: "weather", input: {} }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "weather", output: { type: "text", value: "sunny" } }] },
      ],
    });
    expect(await r.text).toBe("Sunny");
    expect(sent[0]!.body.tools).toMatchObject([{ type: "namespace", name: "nuxpilot", tools: [{ type: "function", name: "weather" }] }]);
    expect(sent[0]!.body.input).toContainEqual(expect.objectContaining({ type: "function_call", name: "weather", namespace: "nuxpilot" }));
  });

  it("runs a tool the model asks for", async () => {
    const call = { type: "function_call", id: "f", call_id: "c1", name: "weather", namespace: "nuxpilot", arguments: "{}" };
    serve(sse(created, { type: "response.output_item.added", output_index: 0, item: call }, { type: "response.output_item.done", output_index: 0, item: { ...call, status: "completed" } }, completed));
    const r = await generateText({ model: chatGptModel("gpt-6.2-sol", async () => "t"), tools: { weather }, prompt: "Weather?" });
    expect(r.toolResults).toMatchObject([{ toolName: "weather", output: "sunny" }]);
  });

  it("gets a new token once when the old one is refused", async () => {
    const sent = serve(new Response("no", { status: 401 }), sse(...answer("Hi")));
    const model = chatGptModel("gpt-6.2-sol", async (refused) => (refused === "old" ? "new" : "old"));
    expect((await generateText({ model, prompt: "Hi" })).text).toBe("Hi");
    expect(sent.map((s) => s.auth)).toEqual(["Bearer old", "Bearer new"]);
  });

  it("says in plain words that the plan's limit is reached, without trying again", async () => {
    const sent = serve(Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "x" } }, { status: 429 }));
    await expect(generateText({ model: chatGptModel("gpt-6.2-sol", async () => "t"), prompt: "Hi" })).rejects.toThrow(/usage limit is reached/);
    expect(sent).toHaveLength(1);
    expect(planError({ code: "other" })).toBeNull();
  });
});
