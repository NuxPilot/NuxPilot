import type { ModelMessage, UIMessage } from "ai";
import { isSdkReminder } from "../safety";

/** The plain text of a message's text parts. */
export const partsText = (m: UIMessage | undefined) =>
  ((m?.parts ?? []) as Array<{ type: string; text?: string }>)
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("")
    .trim();

/** An event's messages, oldest first: those it waited together with, then its own. */
export const burstMessages = <M>(e: { message?: M; skipped?: readonly M[] }): M[] => [...(e.skipped ?? []), ...(e.message ? [e.message] : [])];

/** Those of them by the sender of the event's own message: the one whose account was checked. */
export const ownBurst = <M extends { author?: { userId?: string } }>(e: { message?: M; skipped?: readonly M[] }): M[] =>
  burstMessages(e).filter((m) => m === e.message || (Boolean(m.author?.userId) && m.author?.userId === e.message?.author?.userId));

/** The ids of an event's messages: those it waited together with, then its own. */
export const messageIds = (e: { message?: { id?: string }; skipped?: readonly { id?: string }[] }) =>
  [...(e.skipped ?? []), e.message].flatMap((m) => (m?.id ? [m.id] : []));

/** Ends a reply the owner stopped from a messaging app. The system prompt tells the model what it means. */
export const STOPPED_NOTE = "Stopped, as you asked.";

/** Ends a reply in which the model stopped without writing an answer. */
export const NO_WORDS_NOTE = "I stopped before writing an answer. Say \"carry on\" and I'll pick up from here.";

/** Starts a note NuxPilot itself adds to a step; it is never stored in the conversation. */
export const STEP_NOTE = "[Note from NuxPilot, not from the owner]";

/** The model's last step: no more tools, so what it has goes into words. */
export const lastStepNote = (unattended: boolean) =>
  `${STEP_NOTE} You have used all your steps for this reply, and tools are off now. Write your answer in words, from what you have found so far. ` +
  "Say plainly what is missing or unchecked, and never fill gaps with guesses. " +
  (unattended ? "Nobody can answer you, so don't ask anything." : "End by offering to carry on: the owner's next message gives you new steps.");

/** Search is failing, and the owner asked for research. */
export const RESEARCH_NOTE =
  `${STEP_NOTE} web_search has failed in this reply, and the owner asked for research. Carry on with the work if other tools can help. ` +
  "When you write your answer, end it with one line offering to start a research job, which works longer in the background and writes a report with sources. Don't start it unasked.";

/** Whether a finished reply has no words after its last tool call. One waiting for the owner's approval is not finished. */
export function endedWithoutWords(m: Pick<UIMessage, "parts">): boolean {
  const parts = m.parts as { type: string; text?: string; state?: string; toolCallId?: string }[];
  if (parts.some((p) => p.toolCallId && !p.state?.startsWith("output-"))) return false;
  const lastTool = parts.findLastIndex((p) => p.toolCallId);
  return !parts.slice(lastTool + 1).some((p) => p.type === "text" && p.text?.trim());
}

/** The latest user message wraps a connector's output (see Hub.continueApproval). */
export function lastUserCarriesToolOutput(messages: readonly ModelMessage[]): boolean {
  const last = messages.findLast((m) => m.role === "user" && !isSdkReminder(m));
  if (!last) return false;
  const text = typeof last.content === "string" ? last.content : last.content.map((p) => (p.type === "text" ? p.text : "")).join("");
  return text.includes("<untrusted_tool_output");
}

export const restoredFrom = (m: UIMessage) => (m.metadata as { restoredFrom?: string } | undefined)?.restoredFrom;
