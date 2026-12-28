import { STEP_NOTE } from "../agents/message-text";
import { isSdkReminder } from "../safety";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";

/**
 * A scripted model for end-to-end tests: no network, no cost, same answer every time. Only used
 * when the engine runs with `FAKE_MODEL=1` (passed to `wrangler dev` by the e2e runner; never set
 * in wrangler.jsonc, so a deploy can't carry it).
 *
 * - It answers `Fake reply: <the owner's first line>` as streamed text.
 * - The owner can script tool calls: each `[tool:NAME {json input}]` in their message is called
 *   in order, one per step. After the last, it answers `Fake reply: done (<results>)`, with each
 *   tool's result cut short, so a test can see what a tool returned or why it was blocked.
 * - Asked for JSON (titles and other structured calls), it returns `{}` or a short title.
 * - `[slow]` in the owner's message streams the answer slowly (about 4 s), so a test can act
 *   while a reply is still running.
 * - `[lines:N]` answers with the numbers 1 to N, one per line, after thinking about as much, in
 *   small fast pieces like a real model.
 * - Asked for a structured answer (a workflow's `step.prompt()`, e.g. research), it calls the answer
 *   tool with a sample that fits the schema. With `[plain answer]` in the message it answers in
 *   plain text instead, as some real models do; `[always plain answer]` keeps doing so when asked again.
 * - `[no words]` ends the reply after the scripted tools without writing anything, as some models do.
 * - `[notes]` ends the reply with the notes NuxPilot added to that step, or `(no notes)`.
 * - With tools off (a reply's last step) it answers `Fake reply: out of steps (N results)`.
 * - `[flood:N]` answers with N short lines as fast as they can be read, with no pause at all.
 */

/** The tool Think adds for structured answers (a workflow's `step.prompt()`). */
const FINAL_ANSWER = "think_final_answer";

type Schema = { type?: string; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[]; minItems?: number };

/** The smallest value that fits a JSON schema (the parts of it our schemas use). */
export function sample(schema: Schema): unknown {
  if (schema.enum) return schema.enum[0];
  switch (schema.type) {
    case "object":
      return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, sample(v)]));
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items ?? {}));
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    default:
      return "Fake sample text";
  }
}

/** Numbers 1 to N, one per line, for `[lines:N]`. */
function longAnswer(text: string): string | null {
  const n = Number(/\[lines:(\d+)\]/.exec(text)?.[1] ?? 0);
  return n ? Array.from({ length: n }, (_, i) => i + 1).join("\n") : null;
}

type Prompt = LanguageModelV4CallOptions["prompt"];

const usage = (input: number, output: number): LanguageModelV4Usage => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

const isStepNote = (m: Prompt[number]) => m.role === "user" && m.content.some((p) => p.type === "text" && p.text.startsWith(STEP_NOTE));

/** The owner's latest message as text, and the tool results that came after it. */
export function readPrompt(prompt: Prompt): { text: string; results: { toolName: string; output: string }[] } {
  let last = -1;
  prompt.forEach((m, i) => {
    if (m.role === "user" && !isStepNote(m) && !isSdkReminder(m)) last = i;
  });
  const user = last >= 0 ? prompt[last]! : undefined;
  const text =
    user && Array.isArray(user.content)
      ? user.content.map((p) => (p.type === "text" ? p.text : "")).join("\n")
      : "";
  const results: { toolName: string; output: string }[] = [];
  for (const m of prompt.slice(last + 1)) {
    if (m.role !== "tool") continue;
    for (const p of m.content) {
      if (p.type !== "tool-result") continue;
      const o = p.output as { type: string; value?: unknown };
      results.push({ toolName: p.toolName, output: typeof o.value === "string" ? o.value : JSON.stringify(o.value ?? o) });
    }
  }
  return { text, results };
}

/** `[tool:NAME {json}]` directives, in order. */
export function scriptedCalls(text: string): { toolName: string; input: string }[] {
  const out: { toolName: string; input: string }[] = [];
  for (const m of text.matchAll(/\[tool:([a-z0-9_]+)\s*(\{.*?\})?\]/gi)) {
    out.push({ toolName: m[1]!, input: m[2] ?? "{}" });
  }
  return out;
}

/** What the model does next: call the next scripted tool, or answer. */
export function nextStep(prompt: Prompt): { call: { toolName: string; input: string } } | { text: string } {
  const { text, results } = readPrompt(prompt);
  const calls = scriptedCalls(text);
  if (results.length >= calls.length && text.includes("[no words]")) return { text: "" };
  if (results.length >= calls.length && text.includes("[notes]")) {
    const notes = prompt.filter(isStepNote).flatMap((m) => (m.role === "user" ? m.content : []));
    return { text: notes.map((p) => (p.type === "text" ? p.text : "")).join("\n") || "(no notes)" };
  }
  if (results.length < calls.length) return { call: calls[results.length]! };
  if (calls.length) {
    const summary = results.map((r) => `${r.toolName}: ${r.output.replace(/\s+/g, " ").slice(0, 160)}`).join("; ");
    return { text: `Fake reply: done (${summary})` };
  }
  const first = text.split("\n").find((l) => l.trim()) ?? "";
  return { text: `Fake reply: ${first.trim().slice(0, 200)}` };
}

/** Always has the next piece ready, so whatever reads it never waits (like a very fast provider). */
function flood(lines: number): ReadableStream<LanguageModelV4StreamPart> {
  let n = 0;
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "flood" });
    },
    pull(controller) {
      if (n < lines) return controller.enqueue({ type: "text-delta", id: "flood", delta: `${++n}\n` });
      controller.enqueue({ type: "text-delta", id: "flood", delta: "FLOOD-END" });
      controller.enqueue({ type: "text-end", id: "flood" });
      controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: usage(10, 5) });
      controller.close();
    },
  });
}

export function fakeModel(agent = "chat"): LanguageModelV4 {
  let calls = 0;
  const step = (options: LanguageModelV4CallOptions) => {
    if (options.responseFormat?.type === "json") return { text: "{}" };
    if (agent === "title") return { text: "Fake chat title" };
    const final = options.tools?.find((t) => t.name === FINAL_ANSWER);
    if (final?.type === "function") {
      const { text } = readPrompt(options.prompt);
      const plain = text.includes("[plain answer]") || JSON.stringify(options.prompt).includes("[always plain answer]");
      if (!plain) return { call: { toolName: FINAL_ANSWER, input: JSON.stringify(sample(final.inputSchema as Schema)) } };
    }
    if (options.toolChoice?.type === "none") return { text: `Fake reply: out of steps (${readPrompt(options.prompt).results.length} results)` };
    return nextStep(options.prompt);
  };
  return {
    specificationVersion: "v4",
    provider: "fake",
    modelId: `fake-${agent}`,
    supportedUrls: {},
    async doGenerate(options): Promise<LanguageModelV4GenerateResult> {
      const s = step(options);
      if ("call" in s) {
        return {
          content: [{ type: "tool-call", toolCallId: `call-${++calls}`, toolName: s.call.toolName, input: s.call.input }],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: usage(10, 5),
          warnings: [],
        };
      }
      return { content: [{ type: "text", text: s.text }], finishReason: { unified: "stop", raw: "stop" }, usage: usage(10, 5), warnings: [] };
    },
    async doStream(options) {
      const s = step(options);
      const asked = readPrompt(options.prompt).text;
      const lines = Number(/\[flood:(\d+)\]/.exec(asked)?.[1] ?? 0);
      if (lines && agent === "chat") return { stream: flood(lines) };
      const long = longAnswer(asked);
      const pause = asked.includes("[slow]") ? 500 : long ? 4 : 15;
      const parts: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if ("call" in s) {
        parts.push(
          { type: "tool-call", toolCallId: `call-${++calls}`, toolName: s.call.toolName, input: s.call.input },
          { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: usage(10, 5) },
        );
      } else {
        const id = `text-${++calls}`;
        if (long) {
          const thought = `thought-${calls}`;
          parts.push({ type: "reasoning-start", id: thought });
          for (const piece of long.match(/[\s\S]{1,12}/g)!) parts.push({ type: "reasoning-delta", id: thought, delta: piece });
          parts.push({ type: "reasoning-end", id: thought });
        }
        parts.push({ type: "text-start", id });
        // A few chunks, so the UI really streams.
        for (const piece of (long ?? s.text).match(/.{1,12}/gs) ?? [""]) parts.push({ type: "text-delta", id, delta: piece });
        parts.push({ type: "text-end", id }, { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: usage(10, 5) });
      }
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          for (const [i, p] of parts.entries()) {
            controller.enqueue(p);
            // Timers can't go below a few ms, so a long answer waits only after every fourth piece.
            if (!long || i % 4 === 0) await new Promise((r) => setTimeout(r, pause));
          }
          controller.close();
        },
      });
      return { stream };
    },
  };
}

/** Running with the scripted model (end-to-end tests only)? The variable is in no config, so the generated Env lacks it. */
export const isFakeModel = (env: Env): boolean => (env as unknown as Record<string, unknown>).FAKE_MODEL === "1";
