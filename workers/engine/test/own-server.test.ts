/* eslint-disable @typescript-eslint/no-explicit-any -- the pretend servers read whatever was sent */
import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";
import { generateText, jsonSchema, streamText, tool } from "ai";
import { beforeEach, describe, expect, it } from "vitest";
import { detectServer, forgetReady, listServerModels, type OwnServer, ownServerModel, plainRequest, ready, serverUrl, unfitFor } from "../src/models/own-server";

type Call = { method: string; path: string; body: any; auth: string | null };

/** A pretend server: answers by "METHOD /path". LM Studio answers 200 with an error to anything else. */
function pretend(routes: Record<string, (body: any) => unknown>, unknown: () => Response = () => new Response("404 page not found", { status: 404 })) {
  const calls: Call[] = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, path: url.pathname, body, auth: new Headers(init?.headers).get("authorization") });
    const answer = routes[`${method} ${url.pathname}`]?.(body);
    if (answer === undefined) return unknown();
    return answer instanceof Response ? answer : Response.json(answer);
  }) as typeof fetch;
  return { calls, doFetch };
}

const lmModel = (o: object = {}) => ({ type: "llm", key: "google/gemma-4", display_name: "Gemma 4", max_context_length: 131_072, loaded_instances: [] as object[], capabilities: { vision: true, trained_for_tool_use: true }, ...o });
const ndjson = (...rows: object[]) => new Response(rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const LM: OwnServer = { url: "http://lm:1234", kind: "lmstudio" };
const OLLAMA: OwnServer = { url: "http://ollama:11434", kind: "ollama" };

beforeEach(() => forgetReady());

describe("the server's address", () => {
  it("is tidied, and kept off addresses that can't work", () => {
    expect(serverUrl(" 192.168.1.50:1234/v1/ ", true)).toBe("http://192.168.1.50:1234");
    expect(serverUrl("https://openrouter.ai/api/v1", false)).toBe("https://openrouter.ai/api");
    expect(() => serverUrl("http://192.168.1.50:1234", false)).toThrow(/can't reach an address on your home network/);
    expect(() => serverUrl("https://desktop.local", false)).toThrow(/home network/);
    expect(() => serverUrl("http://models.example.com", false)).toThrow(/https/);
    expect(() => serverUrl("http://me:secret@host", true)).toThrow(/out of the address/);
    expect(() => serverUrl("ftp://host", true)).toThrow(/http/);
  });
});

describe("telling servers apart", () => {
  it("knows LM Studio, Ollama and anything OpenAI-compatible", async () => {
    const lm = pretend({ "GET /api/v1/models": () => ({ models: [lmModel()] }) }, () => Response.json({ error: "Unexpected endpoint" }));
    expect(await detectServer(LM, lm.doFetch)).toBe("lmstudio");
    expect(await detectServer(OLLAMA, pretend({ "GET /api/version": () => ({ version: "0.20.0" }) }).doFetch)).toBe("ollama");
    expect(await detectServer(LM, pretend({ "GET /v1/models": () => ({ data: [] }) }).doFetch)).toBe("openai");
    await expect(detectServer(LM, pretend({}).doFetch)).rejects.toThrow(/isn't LM Studio, Ollama/);
  });

  it("says when the key is refused or the computer is off", async () => {
    const refuse = pretend({}, () => new Response("no", { status: 401 }));
    await expect(detectServer(LM, refuse.doFetch)).rejects.toThrow("needs a key");
    await expect(detectServer({ ...LM, apiKey: "k" }, refuse.doFetch)).rejects.toThrow("refused the key");
    const off = (async () => { throw new TypeError("connect timed out"); }) as unknown as typeof fetch;
    await expect(detectServer(LM, off)).rejects.toThrow(/Check that the computer is on/);
  });
});

describe("what each model can do", () => {
  it("comes from Ollama one model at a time, without the ones that can't chat", async () => {
    const can: Record<string, string[]> = { "gemma4:12b": ["completion", "vision", "tools"], "old:7b": ["completion"], "embed": ["embedding"] };
    const s = pretend({
      "GET /api/tags": () => ({ models: Object.keys(can).map((name) => ({ name })) }),
      "POST /api/show": (b) => ({ capabilities: can[b.model], model_info: { "gemma4.context_length": 262_144 } }),
    });
    const models = await listServerModels(OLLAMA, s.doFetch);
    expect(models).toEqual([
      { id: "gemma4:12b", name: "gemma4:12b", context: 262_144, images: true, tools: true },
      { id: "old:7b", name: "old:7b", context: 262_144, images: false, tools: false },
    ]);
    expect(unfitFor("chat", models[0]!)).toBeNull();
    expect(unfitFor("chat", models[1]!)).toMatch(/can't use tools/);
    expect(unfitFor("chat", { id: "s", name: "s", tools: true, context: 8_192 })).toMatch(/only 8K/);
    expect(unfitFor("vision", models[1]!)).toMatch(/can't see pictures/);
    // A server that doesn't say: the test finds out.
    expect(unfitFor("background", { id: "x", name: "x" })).toBeNull();
  });
});

describe("LM Studio's context size", () => {
  it("loads a model that isn't loaded, with the size the owner chose, and remembers it", async () => {
    const s = pretend({ "GET /api/v1/models": () => ({ models: [lmModel()] }), "POST /api/v1/models/load": (b) => ({ instance_id: "google/gemma-4", load_config: { context_length: b.context_length } }) });
    expect(await ready(LM, "google/gemma-4", 32_768, s.doFetch)).toEqual({ id: "google/gemma-4", context: 32_768, fresh: true });
    await ready(LM, "google/gemma-4", 32_768, s.doFetch);
    expect(s.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/v1/models", "POST /api/v1/models/load"]);
  });

  it("loads it again when it runs with less, but keeps a larger one and uses only what the owner chose", async () => {
    const loaded = (n: number) => pretend({
      "GET /api/v1/models": () => ({ models: [lmModel({ loaded_instances: [{ id: "g:1", config: { context_length: n } }] })] }),
      "POST /api/v1/models/unload": () => ({ instance_id: "g:1" }),
      "POST /api/v1/models/load": (b) => ({ instance_id: "g:2", load_config: { context_length: b.context_length } }),
    });
    const small = loaded(4_096);
    expect(await ready(LM, "google/gemma-4", 32_768, small.doFetch)).toEqual({ id: "g:2", context: 32_768, fresh: true });
    expect(small.calls.map((c) => c.body)).toEqual([null, { instance_id: "g:1" }, { model: "google/gemma-4", context_length: 32_768, echo_load_config: true }]);
    forgetReady();
    const large = loaded(65_536);
    expect(await ready(LM, "google/gemma-4", 32_768, large.doFetch)).toEqual({ id: "g:1", context: 32_768 });
    expect(large.calls).toHaveLength(1);
    // Save and test: the owner just chose the size.
    forgetReady();
    expect(await ready(LM, "google/gemma-4", 32_768, large.doFetch, true)).toEqual({ id: "g:2", context: 32_768, fresh: true });
  });

  it("works with what it got when there was memory for less, and says why loading failed", async () => {
    const less = pretend({ "GET /api/v1/models": () => ({ models: [lmModel()] }), "POST /api/v1/models/load": () => ({ instance_id: "g", load_config: { context_length: 12_000 } }) });
    expect((await ready(LM, "google/gemma-4", 32_768, less.doFetch)).context).toBe(12_000);
    forgetReady();
    const fail = pretend({ "GET /api/v1/models": () => ({ models: [lmModel()] }), "POST /api/v1/models/load": () => Response.json({ error: { message: "not enough memory" } }, { status: 500 }) });
    await expect(ready(LM, "google/gemma-4", 32_768, fail.doFetch)).rejects.toThrow("couldn't load google/gemma-4: not enough memory");
  });
});

describe("answers", () => {
  const save = tool({ description: "Save", inputSchema: jsonSchema<{ code: string }>({ type: "object", properties: { code: { type: "string" } } }) });

  it("from Ollama: with the context size, no silent cutting, thinking, tools and usage", async () => {
    const s = pretend({
      "GET /api/version": () => ({ version: "1" }),
      "POST /api/chat": () => ndjson(
        { message: { role: "assistant", content: "", thinking: "Hmm" } },
        { message: { role: "assistant", content: "Sav" } },
        { message: { role: "assistant", content: "ing" } },
        { message: { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "save", arguments: { code: "42" } } }] } },
        { done: true, done_reason: "stop", prompt_eval_count: 120, eval_count: 9 },
      ),
    });
    const r = streamText({ model: ownServerModel({ ...OLLAMA, apiKey: "k" }, "gemma4", 32_768, "chat", s.doFetch), system: "Be kind.", prompt: "Save 42", tools: { save } });
    expect(await r.text).toBe("Saving");
    expect(await r.reasoningText).toBe("Hmm");
    expect((await r.toolCalls)[0]).toMatchObject({ toolCallId: "c1", toolName: "save", input: { code: "42" } });
    expect(await r.finishReason).toBe("tool-calls");
    expect(await r.usage).toMatchObject({ inputTokens: 120, outputTokens: 9 });
    const sent = s.calls.at(-1)!;
    expect(sent.auth).toBe("Bearer k");
    expect(sent.body).toMatchObject({ model: "gemma4", truncate: false, options: { num_ctx: 32_768 }, messages: [{ role: "system", content: "Be kind." }, { role: "user", content: "Save 42" }] });
    expect(sent.body.tools[0].function.name).toBe("save");
    expect(sent.body).not.toHaveProperty("think");
  });

  it("carry earlier tool calls and pictures to Ollama in its own form", async () => {
    const s = pretend({ "GET /api/version": () => ({ version: "1" }), "POST /api/chat": () => ndjson({ message: { content: "ok" } }, { done: true, done_reason: "stop" }) });
    await generateText({
      model: ownServerModel(OLLAMA, "gemma4", 8_192, "title", s.doFetch),
      maxOutputTokens: 200,
      messages: [
        { role: "user", content: [{ type: "text", text: "Look" }, { type: "image", image: new Uint8Array([1, 2, 3]), mediaType: "image/png" }] },
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "a", toolName: "save", input: { code: "1" } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "save", output: { type: "json", value: { saved: true } } }] },
      ],
    });
    const { body } = s.calls.at(-1)!;
    expect(body.messages).toEqual([
      { role: "user", content: "Look", images: ["AQID"] },
      { role: "assistant", content: "", tool_calls: [{ id: "a", function: { name: "save", arguments: { code: "1" } } }] },
      { role: "tool", tool_name: "save", tool_call_id: "a", content: '{"saved":true}' },
    ]);
    // A short job: no thinking, which would use up its small limit.
    expect(body.think).toBe(false);
    expect(body.options.num_predict).toBe(4_000);
  });

  it("from LM Studio, by the name of the loaded copy, with thinking taken out of the text", async () => {
    const s = pretend({
      "GET /api/v1/models": () => ({ models: [lmModel({ loaded_instances: [{ id: "g:2", config: { context_length: 40_000 } }] })] }),
      "POST /v1/chat/completions": () => ({ id: "1", object: "chat.completion", created: 1, model: "g:2", choices: [{ index: 0, message: { role: "assistant", content: "<think>Hmm</think>Hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
    });
    expect((await generateText({ model: ownServerModel({ ...LM, apiKey: "sk" }, "google/gemma-4", 32_768, "chat", s.doFetch), prompt: "Hi" })).text).toBe("Hello");
    expect(s.calls.at(-1)).toMatchObject({ path: "/v1/chat/completions", auth: "Bearer sk", body: { model: "g:2" } });
  });

  it("from LM Studio, without thinking for a title or a summary, or the usual way when that fails", async () => {
    const models = { "GET /api/v1/models": () => ({ models: [lmModel({ loaded_instances: [{ id: "g:2", config: { context_length: 40_000 } }], capabilities: { reasoning: { allowed_options: ["off", "on"], default: "on" } } })] }) };
    const usual = { "POST /v1/chat/completions": () => ({ id: "1", object: "chat.completion", created: 1, model: "g:2", choices: [{ index: 0, message: { role: "assistant", content: "Usual" }, finish_reason: "stop" }] }) };
    const s = pretend({ ...models, ...usual, "POST /api/v1/chat": () => ({ output: [{ type: "message", content: "Boats" }], stats: { input_tokens: 9, total_output_tokens: 2 } }) });
    const title = await generateText({ model: ownServerModel(LM, "google/gemma-4", 32_768, "title", s.doFetch), instructions: "Name it", prompt: "Hi" });
    expect([title.text, title.usage.inputTokens, title.usage.outputTokens]).toEqual(["Boats", 9, 2]);
    expect(s.calls.at(-1)!.body).toMatchObject({ model: "g:2", input: "Hi", system_prompt: "Name it", reasoning: "off", store: false });
    const chat = ownServerModel(LM, "google/gemma-4", 32_768, "chat", s.doFetch);
    expect((await generateText({ model: chat, prompt: "Hi", reasoning: "none" })).text).toBe("Boats");
    expect((await generateText({ model: chat, prompt: "Hi" })).text).toBe("Usual");
    forgetReady();
    const old = pretend({ ...models, ...usual, "POST /api/v1/chat": () => Response.json({ error: { message: "no such setting" } }, { status: 400 }) });
    expect((await generateText({ model: ownServerModel(LM, "google/gemma-4", 32_768, "title", old.doFetch), prompt: "Hi" })).text).toBe("Usual");
    expect(old.calls.at(-1)!.body).not.toHaveProperty("reasoning_effort");
  });

  it("from LM Studio, also when it dropped the model and loaded it with its own small context", async () => {
    let size = 24_576;
    let quiet = 0;
    const tooSmall = { error: { message: "The request (14124 tokens) exceeds the available context size (8192 tokens)" } };
    const s = pretend({
      "GET /api/v1/models": () => ({ models: [lmModel({ loaded_instances: size ? [{ id: "g", config: { context_length: size } }] : [], capabilities: { reasoning: { allowed_options: ["off", "on"] } } })] }),
      "POST /api/v1/models/unload": () => ((size = 0), {}),
      "POST /api/v1/models/load": (b) => ((size = b.context_length), { instance_id: "g", load_config: { context_length: size } }),
      // It falls over during the first long question, and comes back smaller.
      "POST /api/v1/chat": () => (quiet++, (size = 8_192), { error: { message: "terminated" } }),
      "POST /v1/chat/completions": (b) => {
        if (size < 24_576) return b.stream ? new Response(`data: ${JSON.stringify(tooSmall)}\n\n`, { headers: { "content-type": "text/event-stream" } }) : Response.json({ error: tooSmall.error.message }, { status: 400 });
        const message = { role: "assistant", content: "Fine" };
        if (!b.stream) return { id: "1", object: "chat.completion", created: 1, model: "g", choices: [{ index: 0, message, finish_reason: "stop" }] };
        return new Response(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "g", choices: [{ index: 0, delta: message, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
      },
    });
    const model = ownServerModel(LM, "google/gemma-4", 24_576, "chat", s.doFetch);
    expect((await generateText({ model, prompt: "Shorten", reasoning: "none", maxRetries: 0 })).text).toBe("Fine");
    expect(size).toBe(24_576);
    await generateText({ model, prompt: "Shorten", reasoning: "none", maxRetries: 0 });
    expect(quiet).toBe(1);

    // Dropped between two messages: noticed from the error, for both kinds of answer.
    size = 8_192;
    expect(await streamText({ model, prompt: "Hi", maxRetries: 0 }).text).toBe("Fine");
    size = 8_192;
    expect((await generateText({ model, prompt: "Hi", maxRetries: 0 })).text).toBe("Fine");
  });

  it("report LM Studio's errors in words", async () => {
    const models = { "GET /api/v1/models": () => ({ models: [lmModel({ loaded_instances: [{ id: "g", config: { context_length: 32_768 } }] })] }) };
    const why = async (answer: () => Response) => {
      forgetReady();
      const model = ownServerModel(LM, "google/gemma-4", 32_768, "chat", pretend({ ...models, "POST /v1/chat/completions": answer }).doFetch);
      let said: unknown;
      await streamText({ model, prompt: "Hi", maxRetries: 0, onError: ({ error }) => void (said = error) }).consumeStream();
      return String(said);
    };
    expect(await why(() => new Response(`data: ${JSON.stringify({ error: { message: "out of memory" } })}\n\n`, { headers: { "content-type": "text/event-stream" } }))).toBe("Error: out of memory");
    expect(await why(() => Response.json({ error: "no such model" }, { status: 400 }))).toContain("no such model");
  });

  it("report what Ollama says went wrong, also halfway", async () => {
    const version = { "GET /api/version": () => ({ version: "1" }) };
    const refused = pretend({ ...version, "POST /api/chat": () => Response.json({ error: '"old" does not support tools' }, { status: 400 }) });
    await expect(generateText({ model: ownServerModel(OLLAMA, "old", 8_192, "chat", refused.doFetch), prompt: "Hi" })).rejects.toThrow("does not support tools");
    const cut = pretend({ ...version, "POST /api/chat": () => ndjson({ message: { content: "Hel" } }) });
    await expect(generateText({ model: ownServerModel(OLLAMA, "m", 8_192, "chat", cut.doFetch), prompt: "Hi" })).rejects.toThrow("stopped in the middle");
  });
});

it("asks for a certain tool by offering only that one, and never sends two user messages in a row", () => {
  const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] });
  const t = (name: string) => ({ type: "function" as const, name, inputSchema: { type: "object" as const } });
  const r = plainRequest({ prompt: [{ role: "system", content: "A" }, user("one"), user("two"), { role: "system", content: "B" }], tools: [t("x"), t("answer")], toolChoice: { type: "tool", toolName: "answer" } } as LanguageModelV4CallOptions);
  expect(r.prompt.map((m) => m.role)).toEqual(["system", "user"]);
  expect(r.prompt[0]!.content).toBe("A\n\nB");
  expect(JSON.stringify(r.prompt[1])).toMatch(/one.*two.*calling the tool answer/);
  expect(r.tools!.map((x) => x.name)).toEqual(["answer"]);
  expect(r.toolChoice).toEqual({ type: "required" });
  expect(plainRequest({ prompt: [user("hi")], tools: [t("x")], toolChoice: { type: "none" } } as LanguageModelV4CallOptions).tools).toBeUndefined();
});
