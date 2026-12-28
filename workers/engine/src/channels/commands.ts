/**
 * Chat commands from messaging apps (/new, /stop, ...). They are answered by the hub without a
 * model turn (agents/command-desk.ts), so they work even when the model is slow, broken or over
 * budget. The same list fills Telegram's "/" menu.
 */

export const COMMANDS = [
  { name: "new", description: "Start a fresh conversation (the current one is kept in the web app)" },
  { name: "stop", description: "Stop what I'm doing right now" },
  { name: "status", description: "Model, spending and what's running" },
  { name: "usage", description: "Spending today and this month" },
  { name: "tasks", description: "Your scheduled reminders and tasks" },
  { name: "model", description: "Which model I'm using" },
  { name: "help", description: "What I can do here" },
] as const;

export type CommandName = (typeof COMMANDS)[number]["name"];
const NAMES = new Set<string>(COMMANDS.map((c) => c.name));

/**
 * The command a message is, if it is only a known command: "/status", "/status@my_bot",
 * " /STOP ". Anything else (unknown commands, text after the command) goes to the model.
 */
export function parseCommand(text: string | undefined): CommandName | null {
  const m = /^\s*\/([a-z]+)(?:@[\w]+)?\s*$/i.exec(text ?? "");
  const name = m?.[1]?.toLowerCase();
  return name && NAMES.has(name) ? (name as CommandName) : null;
}

/** One thing to answer: a command, or messages for the model that arrived one after the other. */
export type BurstStep<M> = { command: CommandName; messages: [M] } | { command: null; messages: M[] };

/**
 * Messages that waited together behind a running reply, oldest first, as the steps that answer
 * every one of them in order. A /stop cancels what waited before it (`dropped`).
 */
export function burstSteps<M extends { text?: string }>(messages: readonly M[]): { steps: BurstStep<M>[]; dropped: M[] } {
  const from = Math.max(0, messages.findLastIndex((m) => parseCommand(m.text) === "stop"));
  const steps: BurstStep<M>[] = [];
  for (const m of messages.slice(from)) {
    const command = parseCommand(m.text);
    const last = steps.at(-1);
    if (command) steps.push({ command, messages: [m] });
    else if (last && !last.command) last.messages.push(m);
    else steps.push({ command: null, messages: [m] });
  }
  return { steps, dropped: messages.slice(0, from) };
}

/**
 * Who sent a bare /stop in a WhatsApp, Messenger or Slack webhook body: the IDs the platform gives
 * for that person (WhatsApp may give several), or [] when there is no /stop in it. Direct messages only.
 */
export function stopSenders(platform: string, body: string): string[] {
  type Body = {
    entry?: {
      changes?: { value?: { messages?: { from?: string; from_user_id?: string; from_parent_user_id?: string; text?: { body?: string } }[] } }[];
      messaging?: { sender?: { id?: string }; message?: { text?: string; is_echo?: boolean } }[];
    }[];
    event?: { type?: string; channel_type?: string; user?: string; bot_id?: string; text?: string };
  };
  let b: Body;
  try {
    b = JSON.parse(body) as Body;
  } catch {
    return [];
  }
  const isStop = (text: string | undefined) => parseCommand(text) === "stop";
  let ids: (string | undefined)[] = [];
  if (platform === "whatsapp") {
    ids = (b.entry ?? [])
      .flatMap((e) => e.changes ?? [])
      .flatMap((c) => c.value?.messages ?? [])
      .filter((m) => isStop(m.text?.body))
      .flatMap((m) => [m.from, m.from_user_id, m.from_parent_user_id]);
  } else if (platform === "messenger") {
    ids = (b.entry ?? [])
      .flatMap((e) => e.messaging ?? [])
      .filter((m) => !m.message?.is_echo && isStop(m.message?.text))
      .map((m) => m.sender?.id);
  } else if (platform === "slack") {
    const e = b.event;
    if (e?.type === "message" && e.channel_type === "im" && !e.bot_id && isStop(e.text)) ids = [e.user];
  }
  return ids.filter((id): id is string => !!id);
}

/** Facts one per line. As a list: Telegram runs single line breaks together. */
export const asList = (lines: string[]) => lines.filter(Boolean).map((l) => `- ${l}`).join("\n");

/**
 * Slack keeps a message that starts with "/" for its own commands and never sends it on. With a
 * space in front it is an ordinary message (parseCommand ignores the space).
 */
const SLACK_HELP = "In Slack, type a space before the slash, or Slack takes it for one of its own commands and I never see it.";

/** How to send /stop from this app, for use in a sentence. */
export const howToStop = (platform: string) => (platform === "slack" ? "/stop with a space in front" : "/stop");

/** The /help text. */
export function helpText(assistant: string, platform?: string): string {
  return [
    `${assistant} commands:`,
    ...(platform === "slack" ? [SLACK_HELP] : []),
    asList(COMMANDS.map((c) => `/${c.name} — ${c.description}`)),
    "Anything else: just write, or send a photo, a voice note or a file.",
  ].join("\n\n");
}

