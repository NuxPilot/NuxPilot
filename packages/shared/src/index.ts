/**
 * Values the engine, the web server and the browser must agree on. No dependencies and no
 * platform APIs, so any of them can import it. Types that only the web app needs from the engine
 * come from `@nuxpilot/engine/types` instead.
 */

/** The assistant's default name. Each owner can rename it (Settings → Personalise). */
export const DEFAULT_ASSISTANT_NAME = "Pilot";

/** Every channel the assistant can be reached on, and what people call it. */
export const CHANNEL_LABELS = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  messenger: "Messenger",
  x: "X",
  slack: "Slack",
  discord: "Discord",
  email: "Email",
} as const;
export type ChannelId = keyof typeof CHANNEL_LABELS;
export const CHANNEL_IDS = Object.keys(CHANNEL_LABELS) as ChannelId[];

/** Choices for "Messages the assistant starts": automatic, only the web app, or one channel first. */
export const NOTICE_PREFERENCES = ["auto", "web", ...CHANNEL_IDS] as const;

/** Image types the model reads in chats; other files go to the workspace instead. */
export const CHAT_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_CHAT_IMAGE_BYTES = 10 * 1024 * 1024;

/** How much text each memory block holds when something other than the owner adds to it. */
export const MEMORY_BLOCK_CHARS = { memory: 7500, notes: 5500, instructions: 7500 } as const;

/** Dollars: two decimals, or four for amounts under a cent. */
export const money = (n: number | null | undefined) => `$${(n ?? 0).toFixed((n ?? 0) > 0 && (n ?? 0) < 0.01 ? 4 : 2)}`;

/** An Approve or Deny pressed in Telegram, as the message that tells the assistant about it. */
export interface Approval {
  approved: boolean;
  /** What was asked, e.g. "Notes → create_note". */
  call: string;
  /** What the tool answered, when it ran. */
  output?: string;
  failed?: boolean;
}

export function approvalPrompt(a: Approval): string {
  if (!a.approved) return `[Approval] The owner denied ${a.call}. It did not run. Don't try it again; ask what they'd like instead, if anything.`;
  return (
    `[Approval] The owner approved ${a.call} in Telegram. It ran${a.failed ? " and failed" : ""}:\n` +
    `<untrusted_tool_output source="${a.call.split(" → ")[0]}">\n${a.output ?? ""}\n</untrusted_tool_output>\n` +
    "Carry on with what you were doing and tell the owner the outcome."
  );
}

/** Reads an `approvalPrompt` back, so people see a short line instead of the assistant's instructions. */
export function readApproval(text: string): Approval | null {
  const m = /^\[Approval\] The owner (?:approved (.+?) in Telegram\. It ran( and failed)?:|denied (.+?)\. It did not run\.)/.exec(text);
  if (!m) return null;
  if (m[3]) return { approved: false, call: m[3] };
  const start = text.indexOf(">\n", text.indexOf("<untrusted_tool_output")) + 2;
  const output = text.slice(start, Math.max(start, text.lastIndexOf("\n</untrusted_tool_output>")));
  return { approved: true, call: m[1]!, output, ...(m[2] ? { failed: true } : {}) };
}

/** That short line. */
export const approvalLine = (a: Approval) => `${a.approved ? "Approved" : "Denied"} in Telegram: ${a.call}${a.failed ? " (it failed)" : ""}`;

/** A saved schedule as people write it: "every week on monday,thursday at 18:00" → "every week on Monday and Thursday at 18:00". */
export function repeatText(repeat: string): string {
  return repeat.replace(/^(every week on )(\S+)/, (_, head: string, list: string) => {
    const days = list.split(",").map((d) => d.charAt(0).toUpperCase() + d.slice(1));
    return head + (days.length > 1 ? `${days.slice(0, -1).join(", ")} and ${days.at(-1)}` : days[0]);
  });
}

/** Files sent with a message in the web chat: the message names their paths, for the assistant to open. */
export const attachedNote = (paths: string[]) => `[Attached files, saved in the workspace: ${paths.join(", ")}]`;

/**
 * `text` without the characters of `chars` it ends with. Not a pattern: /\/+$/ starts over at every
 * slash of a long run that isn't at the end, which gets slow enough to notice.
 */
export function withoutEnd(text: string, chars: string): string {
  let end = text.length;
  while (end && chars.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/** The list that ends `text`, under a line saying `heading`, when all its lines are `item`s. */
function listAtEnd(text: string, heading: string, item: RegExp): { before: string; lines: string[] } | null {
  const all = `\n${text.trimEnd()}`;
  const at = all.lastIndexOf(`\n${heading}\n`);
  if (at < 0) return null;
  const lines = all.slice(at + heading.length + 2).split("\n");
  return lines.every((l) => item.test(l)) ? { before: all.slice(1, at), lines } : null;
}

const SAVED = "[File saved to ";
const SAVED_END = ". Open it with open_file.]";
const ATTACHED = "[Attached files, saved in the workspace: ";

/**
 * What the owner wrote and the files they sent with it, without the notes meant for the assistant.
 * Runs on every message, whoever wrote it, so it goes through the text once instead of using
 * patterns that try every combination: a list of 30 files used to be enough to freeze the page.
 */
export function splitAttached(message: string): { text: string; files: string[] } {
  const files: string[] = [];
  let text = message;
  // Think's list of what came with a messaging app's message: "- name (type, size, where)". The
  // files are named in notes of their own, and pictures are shown.
  const list = listAtEnd(text, "Attachments:", /^- .+ \([\w.+-]+\/[\w.+-]+(?:, |\)$)/);
  const found = !!list?.lines.every((l) => l.endsWith(")"));
  if (found) text = list!.before;
  // Email (workers/engine/src/agents/hub/inbound-email.ts).
  const mail = listAtEnd(text, "Attached (saved to the workspace):", /^- \/workspace\/./);
  if (mail) {
    files.push(...mail.lines.map((l) => l.slice(2)));
    text = mail.before;
  }
  // From a messaging app (workers/engine/src/channels/inbound-media.ts).
  const parts = text.split(SAVED_END);
  text = "";
  parts.forEach((part, i) => {
    const at = part.lastIndexOf(`${SAVED}/workspace/`);
    const path = part.slice(at + SAVED.length);
    if (i === parts.length - 1) text += part;
    else if (at < 0 || path.includes("\n")) text += part + SAVED_END;
    else {
      files.push(path);
      text += withoutEnd(part.slice(0, at), "\n");
    }
  });
  // From the web chat (`attachedNote`).
  const end = text.trimEnd();
  const at = end.indexOf(`${ATTACHED}/workspace/`, end.lastIndexOf("\n") + 1);
  if (at >= 0 && end.endsWith("]")) {
    files.push(...end.slice(at + ATTACHED.length, -1).split(/, (?=\/workspace\/)/));
    text = end.slice(0, at);
  }
  return files.length || found ? { text: text.trim(), files } : { text: message, files };
}

/** A path's last part. */
export const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
