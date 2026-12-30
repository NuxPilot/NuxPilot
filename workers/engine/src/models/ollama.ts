import { APICallError, type LanguageModelV4, type LanguageModelV4CallOptions, type LanguageModelV4Prompt, type LanguageModelV4StreamPart, type LanguageModelV4ToolResultOutput } from "@ai-sdk/provider";
import { collect } from "./chatgpt";

/**
 * Ollama through its own API. Its OpenAI-style one can't be told how much context to use, and
 * drops the start of a long conversation without a word; here it is told both.
 */
export interface OllamaOptions {
  url: string;
  headers: Record<string, string>;
  model: string;
  context: number;
  /** False: answer without thinking first. Undefined: as the model normally does. */
  think?: false;
  fetch: typeof fetch;
}

interface Message { role: string; content: string; thinking?: string; images?: string[]; tool_calls?: unknown[]; tool_name?: string; tool_call_id?: string }
interface Chunk {
  message?: { content?: string; thinking?: string; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

export function ollamaModel(o: OllamaOptions): LanguageModelV4 {
  const doStream: LanguageModelV4["doStream"] = async (opts) => {
    const url = `${o.url}/api/chat`;
    const body = request(o, opts);
    const res = await o.fetch(url, { method: "POST", headers: { ...o.headers, "content-type": "application/json" }, body: JSON.stringify(body), signal: opts.abortSignal });
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      let message = text;
      try {
        message = (JSON.parse(text) as Chunk).error ?? text;
      } catch {
        // Not JSON: as it came.
      }
      throw new APICallError({ message: message.slice(0, 500) || `Ollama answered ${res.status}`, url, requestBodyValues: {}, statusCode: res.status, responseBody: text.slice(0, 2_000), isRetryable: false });
    }
    return { stream: res.body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).pipeThrough(lines()).pipeThrough(parts()) };
  };
  return {
    specificationVersion: "v4",
    provider: "ollama",
    modelId: o.model,
    supportedUrls: {},
    doStream,
    doGenerate: async (opts) => collect((await doStream(opts)).stream),
  };
}

export function request(o: Pick<OllamaOptions, "model" | "context" | "think">, opts: LanguageModelV4CallOptions) {
  const tools = opts.tools?.filter((t) => t.type === "function").map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const options = {
    num_ctx: o.context,
    num_predict: opts.maxOutputTokens,
    temperature: opts.temperature,
    top_p: opts.topP,
    top_k: opts.topK,
    seed: opts.seed,
    stop: opts.stopSequences,
  };
  return {
    model: o.model,
    messages: messages(opts.prompt),
    ...(tools?.length ? { tools } : {}),
    ...(opts.responseFormat?.type === "json" ? { format: opts.responseFormat.schema ?? "json" } : {}),
    ...(o.think === false ? { think: false } : {}),
    // An error when it doesn't fit, so the conversation can be shortened properly (fit.ts).
    truncate: false,
    shift: false,
    stream: true,
    options,
  };
}

function base64(d: Uint8Array | string): string {
  if (typeof d === "string") return d;
  let s = "";
  // In parts: a photo has more bytes than a call can have arguments.
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
  return btoa(s);
}

export function messages(prompt: LanguageModelV4Prompt): Message[] {
  const lastUser = prompt.findLastIndex((m) => m.role === "user");
  const out: Message[] = [];
  prompt.forEach((m, i) => {
    if (m.role === "system") out.push({ role: "system", content: m.content });
    else if (m.role === "user") {
      const text: string[] = [];
      const images: string[] = [];
      for (const p of m.content) {
        if (p.type === "text") text.push(p.text);
        else if (p.data.type === "text") text.push(p.data.text);
        else if (p.data.type === "data" && p.mediaType.startsWith("image")) images.push(base64(p.data.data));
      }
      out.push({ role: "user", content: text.join("\n\n"), ...(images.length ? { images } : {}) });
    } else if (m.role === "assistant") {
      const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      // Thinking belongs to the turn it was for; models are trained without the older ones.
      const thinking = i > lastUser ? m.content.map((p) => (p.type === "reasoning" ? p.text : "")).join("") : "";
      const calls = m.content.flatMap((p) => (p.type === "tool-call" ? [{ id: p.toolCallId, function: { name: p.toolName, arguments: p.input && typeof p.input === "object" ? p.input : {} } }] : []));
      out.push({ role: "assistant", content: text, ...(thinking ? { thinking } : {}), ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const p of m.content) if (p.type === "tool-result") out.push({ role: "tool", tool_name: p.toolName, tool_call_id: p.toolCallId, ...result(p.output) });
    }
  });
  return out;
}

function result(o: LanguageModelV4ToolResultOutput): { content: string; images?: string[] } {
  switch (o.type) {
    case "text":
    case "error-text":
      return { content: o.value };
    case "json":
    case "error-json":
      return { content: JSON.stringify(o.value) };
    case "execution-denied":
      return { content: o.reason ?? "The owner didn't allow this." };
    case "content": {
      const images = o.value.flatMap((p) => (p.type === "file" && p.data.type === "data" && p.mediaType.startsWith("image") ? [base64(p.data.data)] : []));
      return { content: o.value.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n"), ...(images.length ? { images } : {}) };
    }
  }
}

function lines(): TransformStream<string, string> {
  let rest = "";
  return new TransformStream({
    transform(text, out) {
      const all = (rest + text).split("\n");
      rest = all.pop()!;
      for (const l of all) if (l.trim()) out.enqueue(l);
    },
    flush(out) {
      if (rest.trim()) out.enqueue(rest);
    },
  });
}

function parts(): TransformStream<string, LanguageModelV4StreamPart> {
  let open: { type: "text" | "reasoning"; id: string } | null = null;
  let blocks = 0;
  let called = false;
  let ended = false;
  type Out = TransformStreamDefaultController<LanguageModelV4StreamPart>;
  const close = (out: Out) => {
    if (open) out.enqueue({ type: `${open.type}-end`, id: open.id });
    open = null;
  };
  const write = (out: Out, type: "text" | "reasoning", delta: string) => {
    if (open?.type !== type) {
      close(out);
      open = { type, id: String(blocks++) };
      out.enqueue({ type: `${type}-start`, id: open.id });
    }
    out.enqueue({ type: `${type}-delta`, id: open.id, delta });
  };
  return new TransformStream({
    start: (out) => out.enqueue({ type: "stream-start", warnings: [] }),
    transform(line, out) {
      const c = JSON.parse(line) as Chunk;
      if (c.error) {
        ended = true;
        out.enqueue({ type: "error", error: new Error(c.error.slice(0, 500)) });
        return;
      }
      if (c.message?.thinking) write(out, "reasoning", c.message.thinking);
      if (c.message?.content) write(out, "text", c.message.content);
      for (const call of c.message?.tool_calls ?? []) {
        if (!call.function?.name) continue;
        close(out);
        called = true;
        const args = call.function.arguments ?? {};
        out.enqueue({ type: "tool-call", toolCallId: call.id || crypto.randomUUID(), toolName: call.function.name, input: typeof args === "string" ? args : JSON.stringify(args) });
      }
      if (!c.done) return;
      close(out);
      ended = true;
      const input = c.prompt_eval_count ?? 0;
      const output = c.eval_count ?? 0;
      out.enqueue({
        type: "finish",
        finishReason: { unified: called ? "tool-calls" : c.done_reason === "length" ? "length" : "stop", raw: c.done_reason },
        usage: { inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: output, text: output, reasoning: undefined } },
      });
    },
    flush(out) {
      if (!ended) out.enqueue({ type: "error", error: new Error("Ollama stopped in the middle of its answer.") });
    },
  });
}
