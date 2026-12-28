import { generateText, tool } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { resolveModel } from "../src/models/registry";
import { fetchVendorModels, parseVendorModels } from "../src/models/vendor-models";

describe("listing a key's models", () => {
  it("reads each maker's format and keeps only chat models", () => {
    expect(parseVendorModels("deepseek", { data: [{ id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", context_window: 1048576, input_modalities: ["text"] }, { id: "bare" }] })).toEqual([
      { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", context: 1048576, images: false },
      { id: "bare", name: "bare", context: undefined, images: undefined },
    ]);
    expect(parseVendorModels("anthropic", { data: [{ id: "claude-x", display_name: "Claude X", max_input_tokens: 5, capabilities: { image_input: { supported: true } } }] })).toEqual([
      { id: "claude-x", name: "Claude X", context: 5, images: true },
    ]);
    // Newest first, without embeddings and the like.
    expect(parseVendorModels("openai", { data: [{ id: "gpt-old", created: 1 }, { id: "text-embedding-3", created: 9 }, { id: "gpt-new", created: 2 }] }).map((m) => m.id)).toEqual(["gpt-new", "gpt-old"]);
    expect(
      parseVendorModels("google", { models: [{ name: "models/gemini-a", displayName: "Gemini A", supportedGenerationMethods: ["generateContent"] }, { name: "models/e", supportedGenerationMethods: ["embedContent"] }] }).map((m) => m.id),
    ).toEqual(["gemini-a"]);
    expect(parseVendorModels("deepseek", null)).toEqual([]);
  });

  it("sends the key in a header and explains failures without repeating it", async () => {
    let seen: Request | undefined;
    const answer = (status: number, body: unknown) => (async (u: string, init: RequestInit) => {
      seen = new Request(u, init);
      return Response.json(body, { status });
    }) as unknown as typeof fetch;
    await fetchVendorModels("deepseek", "sk-secret", answer(200, { data: [{ id: "deepseek-flash" }] }));
    expect(seen!.url).toBe("https://api.deepseek.com/models");
    expect(seen!.headers.get("authorization")).toBe("Bearer sk-secret");

    await expect(fetchVendorModels("deepseek", "sk-secret", answer(401, {}))).rejects.toThrow("DeepSeek refused this API key");
    await expect(fetchVendorModels("google", "sk-secret", answer(400, {}))).rejects.toThrow("Google refused this API key");
    await expect(fetchVendorModels("openai", "sk-secret", answer(500, {}))).rejects.toThrow("(500)");
    const bad = await fetchVendorModels("openai", "sk-sec\nret", answer(200, {})).catch((e: Error) => e.message);
    expect(bad).toContain("doesn't look like");
    expect(bad).not.toContain("ret\n");
  });
});

describe("DeepSeek with the owner's key", () => {
  type Sent = { path: string; headers: Record<string, string>; query: Record<string, unknown> };
  function setup() {
    const sent: Sent[] = [];
    const reply = { id: "1", object: "chat.completion", created: 1, model: "deepseek-flash", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK" } }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } };
    const fetch = async (url: string, init: { headers: Record<string, string>; body: string }) => {
      sent.push({ path: new URL(url).pathname, headers: init.headers, query: JSON.parse(init.body) as Record<string, unknown> });
      return Response.json(reply);
    };
    return { sent, env: { AI: { fetch } } as unknown as Env };
  }
  const profile = { provider: "direct_byok", vendor: "deepseek", model: "deepseek-flash", apiKey: "sk-ds" } as const;

  it("goes to DeepSeek through AI Gateway, with earlier thinking passed back", async () => {
    const { env, sent } = setup();
    const { text } = await generateText({
      model: resolveModel(env, profile, { agent: "chat" }),
      tools: { look: tool({ inputSchema: z.object({}) }) },
      messages: [
        { role: "user", content: "look" },
        { role: "assistant", content: [{ type: "reasoning", text: "I should look" }, { type: "tool-call", toolCallId: "a", toolName: "look", input: {} }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "look", output: { type: "text", value: "seen" } }] },
        { role: "assistant", content: "Seen." },
        { role: "user", content: "again" },
      ],
    });
    expect(text).toBe("OK");
    expect(sent[0]!.path).toMatch(/\/ai-gateway\/gateways\/[^/]+\/deepseek\/chat\/completions$/);
    expect(new Headers(sent[0]!.headers).get("authorization")).toBe("Bearer sk-ds");
    expect(sent[0]!.query.model).toBe("deepseek-flash");
    expect(sent[0]!.query.thinking).toBeUndefined();
    const assistant = (sent[0]!.query.messages as { role: string; reasoning_content?: string }[]).filter((m) => m.role === "assistant");
    expect(assistant.map((m) => m.reasoning_content)).toEqual(["I should look", ""]);
  });

  it("doesn't think for short capped answers such as chat titles", async () => {
    const { env, sent } = setup();
    await generateText({ model: resolveModel(env, profile, { agent: "title" }), prompt: "x", maxOutputTokens: 400 });
    expect(sent[0]!.query.thinking).toEqual({ type: "disabled" });
  });
});
