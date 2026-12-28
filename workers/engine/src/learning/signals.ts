/**
 * Learning signals: what reflection looks at. Tool failures and skill runs (from every chat),
 * the owner's thumbs up/down with an excerpt of the conversation, and corrections the owner
 * typed ("no, I meant…"), spotted by a cheap pattern match rather than a model call.
 */

export type SignalKind = "tool_error" | "tool_ok" | "skill_error" | "skill_ok" | "feedback_down" | "feedback_up" | "correction";

export interface SignalInput {
  kind: SignalKind;
  chatId: string;
  tool?: string | null;
  skill?: string | null;
  detail?: Record<string, unknown>;
}

const CORRECTION = [
  /^\s*(no|nope|nah)\b[\s,.!]/i,
  /^\s*(that'?s|this is|you'?re|you are) (not|wrong|incorrect)/i,
  /^\s*(wrong|incorrect)\b/i,
  /\bnot what i (meant|asked|wanted|said)\b/i,
  /\bi (meant|said|asked for)\b/i,
  /^\s*actually[, ]/i,
  /\byou (got|have) (it|that|this) wrong\b/i,
  /\b(don'?t|do not|never|stop) (do|doing|use|using|say|saying|call|calling|add|adding)\b/i,
  /\bi (told|asked) you\b/i,
  /\bplease (don'?t|stop|always|never)\b/i,
  /\bfrom now on\b/i,
];

/**
 * Whether an owner message reads like a correction of the previous answer (or a standing
 * preference: "from now on…", "never…"). False positives only cost a line in the next review.
 */
export function looksLikeCorrection(text: string): boolean {
  const t = text.trim();
  if (t.length < 3 || t.length > 2000) return false;
  return CORRECTION.some((re) => re.test(t));
}

/** A short, single-line excerpt for signal details. */
export function clip(value: unknown, max = 400): string {
  const s = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** The error text of a failed tool call, whatever shape it came in. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

/** Tools whose outcome is the skill's, not the tool's: recorded against the skill. */
export const SKILL_TOOLS = new Set(["run_skill_script"]);
