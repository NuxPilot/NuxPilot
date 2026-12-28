import type { StreamCallback } from "@cloudflare/think";

/** Passes a reply on, noting whether it had any text and whether it ended by itself. */
export function watchReply(to: StreamCallback) {
  let text = false;
  let finished = false;
  const callback: StreamCallback = {
    onStart: (event) => to.onStart(event),
    onEvent: (json) => {
      const chunk = JSON.parse(json) as { type?: string; delta?: string };
      if (chunk.type === "text-delta" && chunk.delta?.trim()) text = true;
      return to.onEvent(json);
    },
    onDone: () => {
      finished = true;
      return to.onDone();
    },
    onError: (error) => {
      finished = true;
      return to.onError(error);
    },
    onInterrupted: (info) => to.onInterrupted?.(info),
  };
  return { callback, hasText: () => text, finished: () => finished };
}

/** Passes a reply on; one that ends with no words after its last tool call gets `note` as its end. */
export function endWithWords(to: StreamCallback, note: string): StreamCallback {
  let words = false;
  return {
    onStart: (event) => to.onStart(event),
    onEvent: (json) => {
      const chunk = JSON.parse(json) as { type?: string; delta?: string };
      if (chunk.type === "text-delta" && chunk.delta?.trim()) words = true;
      else if (chunk.type?.startsWith("tool-input")) words = false;
      return to.onEvent(json);
    },
    onDone: async () => {
      if (!words) {
        const id = "no-words";
        for (const chunk of [{ type: "text-start", id }, { type: "text-delta", id, delta: note }, { type: "text-end", id }]) await to.onEvent(JSON.stringify(chunk));
      }
      return to.onDone();
    },
    onError: (error) => to.onError(error),
    onInterrupted: (info) => to.onInterrupted?.(info),
  };
}

/**
 * A StreamCallback that keeps a turn's visible text, for channels that send one finished
 * message (email). Text parts are joined with a blank line; reasoning and tool chunks are skipped.
 */
export function collectText() {
  const parts: string[] = [];
  let current: string | null = null;
  let error: string | null = null;
  const callback = {
    onStart: async () => {},
    onEvent: async (json: string) => {
      const chunk = JSON.parse(json) as { type: string; delta?: string };
      if (chunk.type === "text-start") current = "";
      else if (chunk.type === "text-delta") current = (current ?? "") + (chunk.delta ?? "");
      else if (chunk.type === "text-end" && current !== null) {
        if (current.trim()) parts.push(current.trim());
        current = null;
      }
    },
    onDone: async () => {},
    onError: async (e: unknown) => {
      error = typeof e === "string" ? e : e instanceof Error ? e.message : "The reply failed.";
    },
  } as unknown as StreamCallback;
  return {
    callback,
    text: () => [...parts, ...(current?.trim() ? [current.trim()] : [])].join("\n\n"),
    error: () => error,
  };
}
