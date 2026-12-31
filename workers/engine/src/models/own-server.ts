import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4Prompt, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { withoutEnd } from "@nuxpilot/shared";
import { extractReasoningMiddleware, type LanguageModel, wrapLanguageModel } from "ai";
import { startedStream } from "./fallback";
import { ollamaModel } from "./ollama";
import type { VendorModel } from "./vendor-models";

/**
 * Models on the owner's own server: LM Studio, Ollama, or anything else that speaks OpenAI's Chat
 * Completions. There is one server, shared by every job (Settings → Model → My own server).
 * LM Studio and Ollama are told apart because each says what a model can do and lets us choose how
 * much of a conversation it takes in; both otherwise start a model with as little as 4,096 tokens.
 */
export type ServerKind = "ollama" | "lmstudio" | "openai";

export interface OwnServer {
  /** Without a trailing slash or `/v1`. */
  url: string;
  kind: ServerKind;
  apiKey?: string | null;
}

export interface ServerModel extends VendorModel {
  /** Whether it can call tools. Undefined = the server doesn't say. */
  tools?: boolean;
}

export const SERVER_NAMES: Record<ServerKind, string> = { ollama: "Ollama", lmstudio: "LM Studio", openai: "Your server" };

/** Used until the owner picks a size. Enough for Pilot's instructions, tools and a normal chat. */
export const DEFAULT_CONTEXT = 32_768;

/**
 * Self-hosted, the engine has a separate way out that also reaches the home network
 * (selfhost/network.mjs). Only this file uses it, and only for the owner's saved address: skills,
 * connectors and web pages keep to the internet.
 */
type Way = { MODEL_SERVER?: { fetch: typeof fetch } };
export const reachesHome = (env: Env) => Boolean((env as Way).MODEL_SERVER);
export function serverFetch(env: Env): typeof fetch {
  const home = (env as Way).MODEL_SERVER;
  // Not followed: a redirect could lead to another address than the one the owner chose.
  return (input, init) => (home ? home.fetch(input, { ...init, redirect: "manual" }) : fetch(input, { ...init, redirect: "manual" }));
}

const PRIVATE = /^(localhost|.*\.(local|lan|internal|home\.arpa)|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|\[(::1|f[cd].*|fe80.*)\])$/i;

/** The address as it is saved, or an error in the owner's words. */
export function serverUrl(typed: string, home: boolean): string {
  const text = typed.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new Error("That isn't an address. It looks like http://192.168.1.50:1234.");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("The address must start with http:// or https://.");
  if (url.username || url.password) throw new Error("Leave the name and password out of the address. A key goes in its own box.");
  if (!home) {
    if (PRIVATE.test(url.hostname)) throw new Error("This NuxPilot runs on Cloudflare, which can't reach an address on your home network. Give the server a public https address, for example with a Cloudflare Tunnel, or run NuxPilot in Docker.");
    if (url.protocol !== "https:") throw new Error("Use an https:// address: your chats and key would otherwise cross the internet unprotected.");
  }
  return withoutEnd(`${url.origin}${url.pathname}`, "/").replace(/\/v1$/, "");
}

const authorization = (key?: string | null): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});

async function ask(server: Pick<OwnServer, "url" | "apiKey">, path: string, doFetch: typeof fetch, opts: { body?: unknown; timeoutMs?: number } = {}): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await doFetch(`${server.url}${path}`, {
      method: opts.body ? "POST" : "GET",
      headers: { ...authorization(server.apiKey), ...(opts.body ? { "content-type": "application/json" } : {}) },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 6_000),
    });
  } catch {
    throw unreachable(server.url);
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    throw new Error(server.apiKey ? "Your model server refused the key." : "Your model server needs a key.");
  }
  return { status: res.status, body: await res.json().catch(() => null) };
}

function unreachable(url: string): Error {
  const local = /^https?:\/\/(localhost|127\.)/.test(url) ? " In Docker, this computer's address is http://host.docker.internal instead of localhost." : "";
  return new Error(`Your model server at ${url} didn't answer. Check that the computer is on, the server is running, and it accepts connections from other devices.${local}`);
}

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((r): r is Row => Boolean(r) && typeof r === "object") : []);
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Row)[key] : undefined);

/** Which server answers at this address. LM Studio answers 200 to anything, so the shape decides. */
export async function detectServer(server: Pick<OwnServer, "url" | "apiKey">, doFetch: typeof fetch): Promise<ServerKind> {
  const lm = await ask(server, "/api/v1/models", doFetch);
  if (rows(field(lm.body, "models")).some((m) => str(m.key))) return "lmstudio";
  if (str(field((await ask(server, "/api/version", doFetch)).body, "version"))) return "ollama";
  if (Array.isArray(field((await ask(server, "/v1/models", doFetch)).body, "data"))) return "openai";
  if (Array.isArray(field(lm.body, "models"))) throw new Error("LM Studio has no models yet. Download one there first.");
  throw new Error("Something answered at that address, but it isn't LM Studio, Ollama or another OpenAI-compatible server.");
}

/** The chat models the server has, with what it says about each. */
export async function listServerModels(server: OwnServer, doFetch: typeof fetch): Promise<ServerModel[]> {
  if (server.kind === "lmstudio") return parseLmStudio((await ask(server, "/api/v1/models", doFetch)).body);
  if (server.kind === "openai") return parseOpenAi((await ask(server, "/v1/models", doFetch)).body);
  const names = rows(field((await ask(server, "/api/tags", doFetch)).body, "models")).map((m) => str(m.name)).filter((n) => n !== undefined);
  const out: ServerModel[] = [];
  // A few at a time: some people keep a hundred models.
  for (let i = 0; i < names.length; i += 5) {
    const part = await Promise.all(names.slice(i, i + 5).map(async (id) => parseOllama(id, (await ask(server, "/api/show", doFetch, { body: { model: id } })).body)));
    out.push(...part.filter((m) => m !== null));
  }
  return out;
}

export function parseLmStudio(body: unknown): ServerModel[] {
  return rows(field(body, "models"))
    .filter((m) => m.type === "llm" && str(m.key))
    .map((m) => ({
      id: String(m.key),
      name: str(m.display_name) ?? String(m.key),
      context: num(m.max_context_length),
      images: field(m.capabilities, "vision") as boolean | undefined,
      tools: field(m.capabilities, "trained_for_tool_use") as boolean | undefined,
    }));
}

/** Null: not a chat model. */
export function parseOllama(id: string, show: unknown): ServerModel | null {
  const can = field(show, "capabilities");
  const info = (field(show, "model_info") ?? {}) as Row;
  const context = num(Object.entries(info).find(([k]) => k.endsWith(".context_length"))?.[1]);
  if (!Array.isArray(can)) return { id, name: id, context };
  if (!can.includes("completion")) return null;
  return { id, name: id, context, images: can.includes("vision"), tools: can.includes("tools") };
}

export function parseOpenAi(body: unknown): ServerModel[] {
  return rows(field(body, "data"))
    .filter((m) => str(m.id) && !/embed/i.test(String(m.id)))
    .map((m) => ({
      id: String(m.id),
      name: str(m.name) ?? String(m.id),
      // vLLM and OpenRouter each have a word for it.
      context: num(m.max_model_len) ?? num(m.context_length),
      ...(Array.isArray(m.supported_parameters) ? { tools: m.supported_parameters.includes("tools") } : {}),
    }));
}

/** The assistant's instructions and tools take 7K (Gemma 4, measured) to 12K tokens before anyone says a word. */
const LEAST_CONTEXT = 16_384;

/** Why this model can't do this job, or null. Everything but describing pictures needs tools. */
export function unfitFor(role: string, m: ServerModel): string | null {
  if (role === "vision") return m.images === false ? "It can't see pictures." : null;
  if (m.tools === false) return "It can't use tools, which the assistant needs for memory, files, tasks and search.";
  if (m.context && m.context < LEAST_CONTEXT) return `It takes in only ${Math.round(m.context / 1024)}K tokens at once. The assistant's instructions and tools need about half of that or more.`;
  return null;
}

// ---- Getting a model ready ---------------------------------------------------------------------

export interface Ready {
  /** What to ask the server for: LM Studio has a name for each loaded copy. */
  id: string;
  /** How many tokens it really takes in. */
  context: number;
  /** LM Studio: this model can be told not to think. */
  quiet?: boolean;
  /** LM Studio: it had to be loaded for this. */
  fresh?: boolean;
}

const READY_MS = 60_000;
const readyNow = new Map<string, { at: number; value: Promise<Ready> }>();
/** What LM Studio really gave when asked for more: it loads with less when memory is short. */
const granted = new Map<string, number>();
/** Models that failed when told not to think: asked the usual way from then on. */
const noisy = new Set<string>();

/**
 * Checks that the server is on, so a computer that is asleep hands over to the backup within
 * seconds, and that the model is loaded with enough context. Remembered for a minute.
 * `exact`: the owner just chose this size, so a copy loaded with more is loaded again too, which
 * frees graphics memory. Otherwise it stays, as another job or app may need it, and we use less of it.
 */
export function ready(server: OwnServer, model: string, wanted: number, doFetch: typeof fetch, exact = false): Promise<Ready> {
  const key = [server.url, server.kind, model, wanted].join(" ");
  const known = readyNow.get(key);
  if (known && Date.now() - known.at < READY_MS) return known.value;
  const value = makeReady(server, model, wanted, doFetch, exact);
  readyNow.set(key, { at: Date.now(), value });
  value.catch(() => readyNow.delete(key));
  return value;
}

/** Settings changed or a test starts: look again. */
export const forgetReady = () => {
  readyNow.clear();
  granted.clear();
  noisy.clear();
};

async function makeReady(server: OwnServer, model: string, wanted: number, doFetch: typeof fetch, exact: boolean): Promise<Ready> {
  if (server.kind !== "lmstudio") {
    // Ollama is told the size with each request.
    await ask(server, server.kind === "ollama" ? "/api/version" : "/v1/models", doFetch);
    return { id: model, context: wanted };
  }
  const found = rows(field((await ask(server, "/api/v1/models", doFetch)).body, "models")).find((m) => m.key === model);
  if (!found) throw new Error(`LM Studio doesn't have ${model} any more. Choose another model in Settings → Model.`);
  const want = Math.min(wanted, num(found.max_context_length) ?? wanted);
  const place = `${server.url} ${model}`;
  const loaded = rows(found.loaded_instances).map((i) => ({ id: String(i.id), context: num(field(i.config, "context_length")) ?? 0 }));
  const enough = loaded.find((i) => (exact ? i.context === want : i.context >= Math.min(want, granted.get(place) ?? want)));
  const thinking = field(field(found.capabilities, "reasoning"), "allowed_options");
  const quiet = Array.isArray(thinking) && thinking.includes("off") ? { quiet: true } : {};
  if (enough) return { id: enough.id, context: Math.min(enough.context, want), ...quiet };
  // Usually loaded with LM Studio's own 4,096. A second copy might not fit beside it.
  for (const i of loaded) await ask(server, "/api/v1/models/unload", doFetch, { body: { instance_id: i.id }, timeoutMs: 60_000 });
  const r = await ask(server, "/api/v1/models/load", doFetch, { body: { model, context_length: want, echo_load_config: true }, timeoutMs: 5 * 60_000 });
  if (r.status >= 400) throw new Error(`LM Studio couldn't load ${model}: ${errorIn(r.body) ?? `error ${r.status}`}`);
  const context = num(field(field(r.body, "load_config"), "context_length")) ?? want;
  granted.set(place, context);
  return { id: str(field(r.body, "instance_id")) ?? model, context, ...quiet, fresh: true };
}

export function errorIn(body: unknown): string | undefined {
  const e = field(body, "error");
  return (str(e) ?? str(field(e, "message")))?.slice(0, 300);
}

/** Ollama only: how much of the loaded model is on the graphics card, in percent. */
export async function onGraphicsCard(server: OwnServer, model: string, doFetch: typeof fetch): Promise<number | undefined> {
  if (server.kind !== "ollama") return undefined;
  const running = rows(field((await ask(server, "/api/ps", doFetch)).body, "models")).find((m) => m.name === model || m.model === model);
  const size = num(running?.size);
  return size ? Math.round((100 * (num(running?.size_vram) ?? 0)) / size) : undefined;
}

// ---- The model ---------------------------------------------------------------------------------

/** Jobs with a small output limit, which a model that thinks first would use up before answering. */
const SHORT_JOBS = new Set(["title", "vision", "settings-test", "learn"]);

export function ownServerModel(server: OwnServer, modelId: string, context: number, agent: string | undefined, doFetch: typeof fetch): LanguageModel {
  const short = SHORT_JOBS.has(agent ?? "");
  const isQuiet = (o: LanguageModelV4CallOptions) => short || o.reasoning === "none";
  const place = `${server.url} ${modelId}`;
  const inner = (now: Ready, o: LanguageModelV4CallOptions): LanguageModelV4 => {
    if (server.kind === "ollama") {
      return ollamaModel({ url: server.url, headers: authorization(server.apiKey), model: now.id, context: now.context, think: isQuiet(o) ? false : undefined, fetch: doFetch });
    }
    const model = createOpenAICompatible({ name: "own-server", baseURL: `${server.url}/v1`, ...(server.apiKey ? { apiKey: server.apiKey } : {}), includeUsage: true, fetch: doFetch })(now.id);
    // Some servers leave the thinking in the text.
    return wrapLanguageModel({ model, middleware: extractReasoningMiddleware({ tagName: "think" }) }) as LanguageModelV4;
  };
  // Not every server knows the word for "don't think", so it isn't sent along.
  const plain = (o: LanguageModelV4CallOptions) => ({ ...plainRequest(o, short), reasoning: undefined });
  /**
   * LM Studio can drop a model (a crash, its own unloading), and then loads it by itself for the
   * next request, with its default context instead of ours. So after a failure we look again, and
   * when the model had to be loaded, the request is sent once more.
   */
  const send = async <T>(o: LanguageModelV4CallOptions, run: (now: Ready) => PromiseLike<T>): Promise<T> => {
    const now = await ready(server, modelId, context, doFetch);
    try {
      return await run(now);
    } catch (err) {
      if (o.abortSignal?.aborted) throw err;
      if (server.kind !== "lmstudio") throw asError(err);
      readyNow.clear();
      const again = await ready(server, modelId, context, doFetch);
      if (!again.fresh) throw asError(err);
      console.warn("[own-server] the model was no longer loaded as we left it; loaded it again", String(asError(err)));
      return await Promise.resolve(run(again)).catch((e) => {
        throw asError(e);
      });
    }
  };
  return {
    specificationVersion: "v4",
    provider: "own-server",
    modelId,
    supportedUrls: {},
    doGenerate: async (o) => {
      if (server.kind === "lmstudio" && isQuiet(o) && !noisy.has(place)) {
        const now = await ready(server, modelId, context, doFetch);
        const answer = now.quiet ? await withoutThinking(server, now.id, plain(o), doFetch) : null;
        if (answer === "failed") {
          noisy.add(place);
          readyNow.clear();
        } else if (answer) return answer;
      }
      return send(o, (now) => inner(now, o).doGenerate(plain(o)));
    },
    doStream: async (o) => {
      const r = await send(o, (now) => startedStream(inner(now, o), plain(o)));
      const readable = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform: (part, out) => out.enqueue(part.type === "error" ? { ...part, error: asError(part.error) } : part),
      });
      return { ...r, stream: r.stream.pipeThrough(readable) };
    },
  };
}

/** What the server said went wrong, in words: some errors arrive as bare objects, or as just "Bad Request". */
function asError(err: unknown): Error {
  if (!(err instanceof Error)) return new Error(str(err) ?? errorIn({ error: err }) ?? `Your model server reported an error: ${(JSON.stringify(err) ?? "").slice(0, 300)}`);
  const body = (err as { responseBody?: string }).responseBody;
  if (!body) return err;
  try {
    const said = errorIn(JSON.parse(body));
    if (said) err.message = said;
  } catch {
    // Not JSON: its message stays.
  }
  return err;
}

/**
 * One question to LM Studio through its own API, the only one where thinking can be turned off.
 * It takes plain text and no tools of ours. Null: this question doesn't fit it. Either way, ask the usual way then.
 */
async function withoutThinking(server: OwnServer, model: string, o: LanguageModelV4CallOptions, doFetch: typeof fetch): Promise<LanguageModelV4GenerateResult | null | "failed"> {
  const system = o.prompt.find((m) => m.role === "system");
  const [question, ...more] = o.prompt.filter((m) => m.role !== "system");
  if (o.tools?.length || o.responseFormat?.type === "json" || more.length || question?.role !== "user") return null;
  const said = question.content.map((p) => (p.type === "text" ? p.text : null));
  if (said.includes(null)) return null;
  let body: unknown;
  try {
    const res = await doFetch(`${server.url}/api/v1/chat`, {
      method: "POST",
      headers: { ...authorization(server.apiKey), "content-type": "application/json" },
      body: JSON.stringify({ model, input: said.join("\n\n"), system_prompt: system?.content, reasoning: "off", store: false, temperature: o.temperature, max_output_tokens: o.maxOutputTokens }),
      signal: o.abortSignal,
    });
    body = await res.json();
  } catch (err) {
    if (o.abortSignal?.aborted) throw err;
    return "failed";
  }
  const text = rows(field(body, "output")).map((p) => (p.type === "message" ? (str(p.content) ?? "") : "")).join("").trim();
  if (!text) {
    console.warn("[own-server] no answer without thinking", errorIn(body) ?? "");
    return "failed";
  }
  const input = num(field(field(body, "stats"), "input_tokens"));
  const output = num(field(field(body, "stats"), "total_output_tokens"));
  return {
    content: [{ type: "text", text }],
    finishReason: { unified: "stop", raw: undefined },
    usage: { inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: output, text: output, reasoning: undefined } },
    warnings: [],
  };
}

/**
 * A request in the form every local model takes: one system message at the start, no two user
 * messages in a row (many chat templates refuse them), and a tool that must be used as the only
 * one on offer, since these servers can't be told to use a certain one.
 */
export function plainRequest(o: LanguageModelV4CallOptions, short = false): LanguageModelV4CallOptions {
  const system = o.prompt.filter((m) => m.role === "system").map((m) => m.content);
  const prompt: LanguageModelV4Prompt = system.length ? [{ role: "system", content: system.join("\n\n") }] : [];
  for (const m of o.prompt) {
    if (m.role === "system") continue;
    const last = prompt.at(-1);
    if (m.role === "user" && last?.role === "user") prompt[prompt.length - 1] = { role: "user", content: [...last.content, ...m.content] };
    else prompt.push(m);
  }
  const choice = o.toolChoice;
  const only = choice?.type === "tool" ? choice.toolName : null;
  const tools = choice?.type === "none" ? undefined : only ? o.tools?.filter((t) => t.name === only) : o.tools;
  if (only || choice?.type === "required") {
    const say = { type: "text" as const, text: only ? `Answer by calling the tool ${only}, not in plain text.` : "Answer by calling one of the tools, not in plain text." };
    const last = prompt.at(-1);
    if (last?.role === "user") prompt[prompt.length - 1] = { ...last, content: [...last.content, say] };
    else prompt.push({ role: "user", content: [say] });
  }
  return {
    ...o,
    prompt,
    tools: tools?.length ? tools : undefined,
    toolChoice: only || choice?.type === "required" ? { type: "required" } : undefined,
    ...(short && o.maxOutputTokens ? { maxOutputTokens: Math.max(o.maxOutputTokens, 4_000) } : {}),
  };
}
