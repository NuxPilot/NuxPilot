import type { ModelMessage, UIMessage } from "ai";

/** The owner pressed Deny on a tool's card. The SDK only tells the model "denied", and some models ask again at once. */
export const DENIED_REASON =
  "The owner pressed Deny, so this did not run. Take that as their answer: don't call it again for the same thing, with other options or through another tool. " +
  "Say it was not done, and offer another way or ask what they would like instead.";

/** The same history, with each refusal explained. Null when there is none. */
export function explainDenials(messages: readonly ModelMessage[]): ModelMessage[] | null {
  let changed = false;
  const out = messages.map((m) => {
    if (m.role !== "tool") return m;
    const content = m.content.map((part) => {
      if (part.type === "tool-approval-response" && !part.approved && !part.reason) {
        changed = true;
        return { ...part, reason: DENIED_REASON };
      }
      if (part.type === "tool-result" && part.output.type === "execution-denied" && !part.output.reason) {
        changed = true;
        return { ...part, output: { ...part.output, reason: DENIED_REASON } };
      }
      // What the SDK's history conversion writes for a refusal from an earlier step.
      if (part.type === "tool-result" && part.output.type === "error-text" && part.output.value === "Tool call execution denied.") {
        changed = true;
        return { ...part, output: { ...part.output, value: DENIED_REASON } };
      }
      return part;
    });
    return { ...m, content };
  });
  return changed ? out : null;
}

/** The same request, give or take an option: every field both calls have is equal. */
function sameRequest(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return JSON.stringify(a) === JSON.stringify(b);
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const shared = Object.keys(x).filter((k) => k in y);
  if (!shared.length) return !Object.keys(x).length && !Object.keys(y).length;
  return shared.every((k) => JSON.stringify(x[k]) === JSON.stringify(y[k]));
}

/** Whether the owner has denied this call since their last message, so a second card would only nag. */
export function alreadyDenied(messages: readonly UIMessage[], toolName: string, input: unknown): boolean {
  const from = messages.findLastIndex((m) => m.role === "user");
  return messages.slice(from + 1).some((m) =>
    m.parts.some((p) => {
      const part = p as { type: string; toolName?: string; state?: string; input?: unknown };
      return part.state === "output-denied" && (part.toolName ?? part.type.slice(5)) === toolName && sameRequest(part.input, input);
    }),
  );
}
