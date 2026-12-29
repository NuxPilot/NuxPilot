import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4GenerateResult, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { type LanguageModel, wrapLanguageModel } from "ai";

/** Gives a working access token. `refused`: the one OpenAI just turned down. */
export type AccessToken = (refused?: string) => Promise<string>;

/** OpenAI wants an app's own tools inside a named group on this route. */
const TOOLS = { name: "nuxpilot", description: "The assistant's tools." };

/**
 * A model paid for by the owner's ChatGPT plan: OpenAI's normal Responses API with an access token
 * from ChatGptSignIn, and the limits of that route (…/siwc/token-sharing-open-source/preview-limitations):
 * always streamed, never stored, no output limit or temperature, tools in a group. It goes straight
 * to OpenAI, never through AI Gateway, so the token is seen by no one else.
 */
export function chatGptModel(modelId: string, access: AccessToken): LanguageModel {
  const direct = createOpenAI({ apiKey: "set-per-request", fetch: planFetch(access) }).responses(modelId);
  return wrapLanguageModel({
    model: direct,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => planParams(params),
      wrapGenerate: async ({ doStream }) => collect((await doStream()).stream),
      wrapStream: async ({ doStream }) => {
        const result = await doStream();
        return {
          ...result,
          stream: result.stream.pipeThrough(
            new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
              transform: (part, out) => out.enqueue(part.type === "error" ? { ...part, error: planError(part.error) ?? part.error } : part),
            }),
          ),
        };
      },
    },
  });
}

/** Puts the token on each request, and gets a new one once when OpenAI refuses it. */
export function planFetch(access: AccessToken, doFetch: typeof fetch = (input, init) => fetch(input, init)): typeof fetch {
  return async (input, init) => {
    const send = (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token}`);
      return doFetch(input, { ...init, headers });
    };
    const token = await access();
    let res = await send(token);
    if (res.status === 401) {
      await res.body?.cancel();
      res = await send(await access(token));
    }
    // A passing problem stays as it is, so the AI SDK tries again.
    if (res.ok || res.status >= 500) return res;
    const text = await res.text();
    const known = planError(text);
    if (known) throw known;
    return new Response(text, { status: res.status, headers: res.headers });
  };
}

/** The owner's words for what can go wrong with a plan. Null: something else. */
export function planError(error: unknown): Error | null {
  const text = typeof error === "string" ? error : `${error instanceof Error ? error.message : ""} ${JSON.stringify(error) ?? ""}`;
  if (text.includes("subscription_sharing_usage_limit_exceeded")) {
    return new Error("Your ChatGPT plan's usage limit is reached, for now or for NuxPilot. See chatgpt.com/settings/usage.");
  }
  if (text.includes("subscription_sharing_user_not_eligible")) return new Error("This ChatGPT plan can't be used in other apps. You need ChatGPT Plus or Pro.");
  if (text.includes("subscription_sharing_unsupported_capability")) {
    const param = /"param"\s*:\s*"([^"]{1,80})"/.exec(text)?.[1];
    return new Error(`ChatGPT plans don't support part of this request${param ? ` (${param})` : ""}.`);
  }
  return null;
}

export function planParams(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const grouped = new Set<string>();
  const tools = params.tools?.map((t) => {
    if (t.type !== "function") return t;
    grouped.add(t.name);
    return { ...t, providerOptions: { ...t.providerOptions, openai: { ...t.providerOptions?.openai, namespace: TOOLS } } };
  });
  return {
    ...params,
    maxOutputTokens: undefined,
    temperature: undefined,
    topP: undefined,
    tools,
    // Calls another model made earlier in the chat belong to the same group.
    prompt: params.prompt.map((m) =>
      m.role !== "assistant"
        ? m
        : {
            ...m,
            content: m.content.map((p) =>
              p.type === "tool-call" && grouped.has(p.toolName)
                ? { ...p, providerOptions: { ...p.providerOptions, openai: { ...p.providerOptions?.openai, namespace: TOOLS.name } } }
                : p,
            ),
          },
    ),
    providerOptions: { ...params.providerOptions, openai: { ...params.providerOptions?.openai, store: false, systemMessageMode: "developer" } },
  };
}

/** A whole answer from a stream, for callers that don't stream. */
export async function collect(stream: ReadableStream<LanguageModelV4StreamPart>): Promise<LanguageModelV4GenerateResult> {
  const content: LanguageModelV4Content[] = [];
  const open = new Map<string, { type: "text" | "reasoning"; text: string }>();
  let end: Extract<LanguageModelV4StreamPart, { type: "finish" }> | undefined;
  let warnings: LanguageModelV4GenerateResult["warnings"] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value: part } = await reader.read();
    if (done) break;
    switch (part.type) {
      case "error":
        throw planError(part.error) ?? (part.error instanceof Error ? part.error : new Error(JSON.stringify(part.error)));
      case "stream-start":
        warnings = part.warnings;
        break;
      case "text-start":
      case "reasoning-start": {
        const block = { type: part.type === "text-start" ? ("text" as const) : ("reasoning" as const), text: "", ...(part.providerMetadata ? { providerMetadata: part.providerMetadata } : {}) };
        open.set(part.id, block);
        content.push(block);
        break;
      }
      case "text-delta":
      case "reasoning-delta":
        open.get(part.id)!.text += part.delta;
        break;
      case "text-end":
      case "reasoning-end":
        if (part.providerMetadata) Object.assign(open.get(part.id)!, { providerMetadata: part.providerMetadata });
        break;
      case "tool-call":
      case "source":
      case "file":
        content.push(part);
        break;
      case "finish":
        end = part;
    }
  }
  if (!end) throw new Error("OpenAI's answer ended early.");
  return { content, finishReason: end.finishReason, usage: end.usage, providerMetadata: end.providerMetadata, warnings };
}
