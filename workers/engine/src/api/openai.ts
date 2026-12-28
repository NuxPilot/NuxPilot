/**
 * The OpenAI-compatible API: any app that talks to OpenAI's Chat Completions can talk to the
 * assistant instead (base URL https://<your NuxPilot>/v1, the key from the API page, model
 * "pilot"). Each request is answered by the assistant with its memory and tools, from the
 * conversation the app sends; nothing is kept between requests.
 */

export const PILOT_MODEL = "pilot";
const MAX_TURNS = 100;
const MAX_CHARS = 200_000;

export type Turn = { role: "user" | "assistant"; text: string };

/** The text of an OpenAI message's content (a string, or parts of which only text is used). */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * The conversation to answer, from a Chat Completions body. System and developer messages
 * become a note on the first user message (the assistant keeps its own instructions); tool
 * messages and images are left out. The last turn must be the user's.
 */
export function chatTurns(body: unknown): { turns: Turn[]; stream: boolean; includeUsage: boolean } | { error: string } {
  if (!body || typeof body !== "object") return { error: "The body must be a JSON object." };
  const b = body as { messages?: unknown; stream?: unknown; stream_options?: { include_usage?: unknown } | null; model?: unknown };
  if (!Array.isArray(b.messages) || !b.messages.length) return { error: "\"messages\" must be a non-empty list." };
  const notes: string[] = [];
  const turns: Turn[] = [];
  for (const m of b.messages as { role?: unknown; content?: unknown }[]) {
    const t = contentText(m?.content).trim();
    if (!t) continue;
    if (m.role === "system" || m.role === "developer") notes.push(t);
    else if (m.role === "user" || m.role === "assistant") {
      const prev = turns.at(-1);
      // Two in a row from the same side read as one message.
      if (prev && prev.role === m.role) prev.text += `\n\n${t}`;
      else turns.push({ role: m.role, text: t });
    }
  }
  if (turns.at(-1)?.role !== "user") return { error: "The last message must be from the user." };
  const kept = turns.slice(-MAX_TURNS);
  while (kept[0]?.role === "assistant") kept.shift();
  if (notes.length) kept[0]!.text = `(The app's instructions: ${notes.join("\n")})\n\n${kept[0]!.text}`;
  if (kept.reduce((n, t) => n + t.text.length, 0) > MAX_CHARS) return { error: `The conversation is too long (over ${MAX_CHARS} characters). Send less history.` };
  return { turns: kept, stream: b.stream === true, includeUsage: b.stream_options?.include_usage === true };
}

export function modelList(assistant: string) {
  return {
    object: "list",
    data: [{ id: PILOT_MODEL, object: "model", created: 1798156800, owned_by: "nuxpilot", description: `${assistant}, your NuxPilot assistant` }],
  };
}

/** Every model call the answer took, tools included. */
const usageOf = (t: { input: number; output: number }) => ({ prompt_tokens: t.input, completion_tokens: t.output, total_tokens: t.input + t.output });

export function completionResponse(text: string, tokens?: { input: number; output: number }) {
  return {
    id: `chatcmpl-${crypto.randomUUID().replace(/-/g, "")}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: PILOT_MODEL,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    ...(tokens ? { usage: usageOf(tokens) } : {}),
  };
}

export function completionChunk(id: string, delta: Record<string, unknown>, finish: string | null) {
  return { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: PILOT_MODEL, choices: [{ index: 0, delta, finish_reason: finish }] };
}

/** The last chunk of a streamed answer, for apps that asked for `stream_options.include_usage`. */
export function usageChunk(id: string, tokens: { input: number; output: number }) {
  return { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: PILOT_MODEL, choices: [], usage: usageOf(tokens) };
}

export function openAiError(status: number, message: string, type: string): Response {
  return new Response(JSON.stringify({ error: { message, type, code: type } }), { status, headers: { "content-type": "application/json" } });
}
