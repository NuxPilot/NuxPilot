import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { type LanguageModel, wrapLanguageModel } from "ai";

/**
 * The main model with a backup: when a call to the main model fails before it has produced
 * anything (refused, rate limited, out of credit, down), the same call goes to the backup.
 *
 * Only failures before the first output switch models. Once text or a tool call has streamed,
 * a failure is passed on as it is, so a reply is never stitched together from two models.
 * After one switch the wrapper stays on the backup for the rest of its life (one turn), so a
 * multi-step turn doesn't wait on a failing main model at every step.
 */
export interface FallbackEvents {
  /** The backup took over. `error` is the main model's failure, for the owner's notice. */
  onFallback?: (error: unknown) => void;
}

/** Parts that are output: the first of these means the main model is answering. */
const OUTPUT = new Set<LanguageModelV4StreamPart["type"]>([
  "text-start",
  "text-delta",
  "reasoning-start",
  "reasoning-delta",
  "tool-input-start",
  "tool-input-delta",
  "tool-call",
  "file",
  "source",
  "finish",
]);

const asV4 = (m: Exclude<LanguageModel, string>): LanguageModelV4 => wrapLanguageModel({ model: m as never, middleware: [] });

export function withFallback(primary: LanguageModel, backup: LanguageModel | null, events: FallbackEvents = {}): LanguageModel {
  // A bare model id string is resolved by the AI SDK itself; nothing to wrap.
  if (!backup || typeof primary === "string" || typeof backup === "string") return primary;
  const main = asV4(primary);
  const spare = asV4(backup);
  let switched = false;
  const switchOver = (err: unknown, opts: LanguageModelV4CallOptions) => {
    // The owner stopped the turn: that is not the model failing.
    if (opts.abortSignal?.aborted) throw err;
    if (!switched) {
      switched = true;
      events.onFallback?.(err);
    }
  };

  return {
    specificationVersion: "v4",
    provider: main.provider,
    modelId: main.modelId,
    get supportedUrls() {
      return (switched ? spare : main).supportedUrls;
    },

    async doGenerate(opts) {
      if (switched) return spare.doGenerate(opts);
      try {
        return await main.doGenerate(opts);
      } catch (err) {
        switchOver(err, opts);
        return spare.doGenerate(opts);
      }
    },

    async doStream(opts) {
      if (switched) return spare.doStream(opts);
      let result: Awaited<ReturnType<LanguageModelV4["doStream"]>>;
      try {
        result = await main.doStream(opts);
      } catch (err) {
        switchOver(err, opts);
        return spare.doStream(opts);
      }
      // Hold back the opening parts until the main model either answers or reports an error.
      const reader = result.stream.getReader();
      const held: LanguageModelV4StreamPart[] = [];
      for (;;) {
        let next: ReadableStreamReadResult<LanguageModelV4StreamPart>;
        try {
          next = await reader.read();
        } catch (err) {
          switchOver(err, opts);
          return spare.doStream(opts);
        }
        if (next.done) break;
        const part = next.value;
        if (part.type === "error") {
          void reader.cancel().catch(() => {});
          switchOver(part.error, opts);
          return spare.doStream(opts);
        }
        held.push(part);
        if (OUTPUT.has(part.type)) break;
      }
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          for (const p of held) controller.enqueue(p);
        },
        async pull(controller) {
          try {
            const next = await reader.read();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          } catch (err) {
            controller.error(err);
          }
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });
      return { ...result, stream };
    },
  };
}

/** A short, plain reason for the owner: "rate limited (429)", "the key was refused (401)". */
export function failureReason(err: unknown): string {
  const e = err as { statusCode?: number; status?: number; message?: string; name?: string } | null;
  const status = e?.statusCode ?? e?.status;
  const plain: Record<number, string> = {
    400: "the request was refused",
    401: "the key was refused",
    402: "out of credit",
    403: "access was refused",
    404: "the model was not found",
    408: "it timed out",
    413: "the conversation was too long for it",
    429: "rate limited or over quota",
    500: "the provider had an error",
    502: "the provider was unreachable",
    503: "the provider was overloaded or down",
    504: "it timed out",
    529: "the provider was overloaded",
  };
  const message = (e?.message ?? String(err)).replace(/\s+/g, " ").slice(0, 160);
  if (status) return `${plain[status] ?? "it failed"} (${status})`;
  return message || "it failed";
}
