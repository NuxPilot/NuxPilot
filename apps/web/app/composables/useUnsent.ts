import { onScopeDispose } from "vue";

/**
 * Messages the server doesn't have yet, so none is lost without a word: the browser asks before
 * the page closes, and messages queued in a chat are kept while the owner looks at other pages.
 */
export interface QueuedMessage {
  text: string;
  files?: File[];
}

const queues = new Map<string, QueuedMessage[]>();
const checks = new Set<() => boolean>();

if (import.meta.client) {
  window.addEventListener("beforeunload", (event) => {
    if (queues.size || [...checks].some((unsent) => unsent())) event.preventDefault();
  });
}

/** While this component lives, closing the page asks first when `unsent()` says so. */
export function useUnsentCheck(unsent: () => boolean) {
  checks.add(unsent);
  onScopeDispose(() => checks.delete(unsent));
}

/** Keep a chat's queue until it is opened again. */
export function keepQueue(chatId: string, queue: QueuedMessage[]) {
  if (queue.length) queues.set(chatId, queue);
}

export function takeQueue(chatId: string): QueuedMessage[] {
  const queue = queues.get(chatId) ?? [];
  queues.delete(chatId);
  return queue;
}
