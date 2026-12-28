import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { type LanguageModel, wrapLanguageModel } from "ai";

/** Fragments that arrive within this time go out as one. Too short to notice on screen. */
const BATCH_MS = 40;
/** At most this many in one: a stream that always has more ready would otherwise never let go. */
const BATCH_PARTS = 200;

type Delta = Extract<LanguageModelV4StreamPart, { type: "text-delta" | "reasoning-delta" }>;

const isDelta = (p: LanguageModelV4StreamPart): p is Delta => (p.type === "text-delta" || p.type === "reasoning-delta") && !p.providerMetadata;

/**
 * A model whose text arrives in short batches. Every fragment of a reply is stored and sent to the
 * open tabs, which takes a few milliseconds. A model that writes faster than that builds up a
 * backlog, and a Stop waits behind it for seconds. Batching keeps up with any model, and the pause
 * after each batch lets the chat receive messages, Stop among them.
 */
export function paced(model: LanguageModel): LanguageModel {
  if (typeof model === "string") return model;
  return wrapLanguageModel({
    model: model as never,
    middleware: {
      specificationVersion: "v4",
      wrapStream: async ({ doStream, params }) => {
        const result = await doStream();
        return { ...result, stream: batched(result.stream, params.abortSignal) };
      },
    },
  });
}

export function batched(source: ReadableStream<LanguageModelV4StreamPart>, signal?: AbortSignal): ReadableStream<LanguageModelV4StreamPart> {
  const reader = source.getReader();
  type Read = Awaited<ReturnType<typeof reader.read>>;
  /** Asked for but not yet used, when a batch ended first. */
  let pending: Promise<Read> | null = null;
  const next = () => {
    if (!pending) {
      pending = reader.read();
      // Awaited by a later pull, which reports a failure then.
      pending.catch(() => {});
    }
    return pending;
  };

  return new ReadableStream<LanguageModelV4StreamPart>(
    {
      async pull(controller) {
        if (signal?.aborted) {
          void reader.cancel(signal.reason).catch(() => {});
          throw signal.reason;
        }
        const first = await next();
        pending = null;
        if (first.done) return controller.close();
        if (!isDelta(first.value)) return controller.enqueue(first.value);

        const { type, id } = first.value;
        let text = first.value.delta;
        const pause = new Promise<null>((resolve) => setTimeout(() => resolve(null), BATCH_MS));
        for (let parts = 1; ; parts++) {
          if (parts >= BATCH_PARTS) {
            await pause;
            break;
          }
          const more = await Promise.race([next().catch(() => null), pause]);
          // Time is up, or something else comes next: that is for the next pull.
          if (!more || more.done || !isDelta(more.value) || more.value.type !== type || more.value.id !== id) break;
          text += more.value.delta;
          pending = null;
        }
        controller.enqueue({ type, id, delta: text });
      },
      cancel: (reason) => reader.cancel(reason),
    },
    // Nothing is read ahead, so a stopped reply leaves nothing waiting.
    { highWaterMark: 0 },
  );
}
