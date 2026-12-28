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
  const output = /<untrusted_tool_output[^>]*>\n([\s\S]*)\n<\/untrusted_tool_output>/.exec(text)?.[1] ?? "";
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

/** What the owner wrote and the files they sent with it, without the notes meant for the assistant. */
export function splitAttached(message: string): { text: string; files: string[] } {
  const files: string[] = [];
  // Email (workers/engine/src/agents/hub/inbound-email.ts).
  const fromEmail = (_: string, list: string) => {
    files.push(...list.trim().split("\n").map((l) => l.replace(/^- /, "")));
    return "";
  };
  let found = false;
  const text = message
    // Think's list of what came with a messaging app's message: "- name (type, size, where)". The
    // files are named in notes of their own, and pictures are shown.
    .replace(/(?:^|\n+)Attachments:(?:\n- [^\n]+ \([\w.+-]+\/[\w.+-]+(?:, \d+ bytes)?(?:, [^\n]+)?\))+\s*$/, () => {
      found = true;
      return "";
    })
    .replace(/\n+Attached \(saved to the workspace\):((?:\n- \/workspace\/[^\n]+)+)\s*$/, fromEmail)
    // From a messaging app (workers/engine/src/channels/inbound-media.ts).
    .replace(/\n*\[File saved to (\/workspace\/.+?)\. Open it with open_file\.\]/g, (_, path: string) => {
      files.push(path);
      return "";
    })
    .replace(/\n*\[Attached files, saved in the workspace: (\/workspace\/.+)\]\s*$/, (_, list: string) => {
      files.push(...list.split(/, (?=\/workspace\/)/));
      return "";
    });
  return files.length || found ? { text: text.trim(), files } : { text: message, files };
}

/** A path's last part. */
export const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
