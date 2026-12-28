import { type RawMessage, StreamingMarkdownRenderer } from "chat";

/**
 * A Telegram reply is streamed into one message until it is this long, then goes on in a new one.
 * Below Telegram's 4096, which counts the escapes of its own formatting too.
 */
const MESSAGE_CHARS = 3500;
/** From here on the text is held back, to look for a good place to end the message. */
const LOOK_FROM = 2800;

/** Where to end a message: after a paragraph, else a line, a sentence or a word, within `max` characters. */
export function breakAt(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const window = text.slice(0, max);
  const paragraph = window.lastIndexOf("\n\n");
  if (paragraph > 0) return paragraph;
  const line = window.lastIndexOf("\n");
  if (line > 0) return line;
  const sentence = [...window.matchAll(/[.!?…]["')\]*_]*\s/g)].at(-1);
  if (sentence) return sentence.index + sentence[0].length;
  const word = window.search(/\s\S*$/);
  return word > 0 ? word : max;
}

/** Finished text as messages of at most `max` characters, at paragraph or line breaks where possible. */
export function splitText(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = window.lastIndexOf("\n\n");
    if (cut < max * 0.5) cut = window.lastIndexOf("\n");
    if (cut < max * 0.5) cut = window.lastIndexOf(" ");
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out.length ? out : [""];
}

/** The opening line of a code block `text` ends inside, or null. */
function openFence(text: string): string | null {
  let open: string | null = null;
  for (const line of text.split("\n")) if (/^\s*```/.test(line)) open = open ? null : line.trim();
  return open;
}

type Chunk = string | { type?: string; text?: string };

/** A streamed reply as one stream per message. Read each to its end before asking for the next. */
export async function* splitReply(source: AsyncIterable<unknown>, max = MESSAGE_CHARS, lookFrom = LOOK_FROM): AsyncGenerator<AsyncIterable<string>> {
  const chunks = source[Symbol.asyncIterator]();
  let held = "";
  let ended = false;
  const more = async () => {
    const { done, value } = await chunks.next();
    if (done) ended = true;
    else if (typeof value === "string") held += value;
    else if ((value as Chunk & object)?.type === "markdown_text") held += (value as { text?: string }).text ?? "";
  };

  async function* message() {
    let sent = "";
    const take = (n: number) => {
      const text = held.slice(0, n);
      held = held.slice(n);
      sent += text;
      return text;
    };
    while (sent.length < lookFrom) {
      if (held) yield take(lookFrom - sent.length);
      else if (ended) return;
      else await more();
    }
    while (!ended && sent.length + held.length <= max) await more();
    const room = max - sent.length;
    if (held) yield take(breakAt(held, room));
    if (!held.trim()) return;
    const fence = openFence(sent);
    held = fence ? `${fence}\n${held.replace(/^\n/, "")}` : held.trimStart();
    if (fence) yield "\n```";
  }

  for (;;) {
    while (!held.trim() && !ended) await more();
    if (!held.trim()) return;
    yield message();
  }
}

type Stream = (threadId: string, text: AsyncIterable<never>, options?: never) => Promise<RawMessage<unknown> | null>;

/** Stream long replies as several messages that end where a reader would pause. */
export function splitsLongReplies<D extends { adapter: object }>(definition: D): D {
  const adapter = definition.adapter as { stream: Stream };
  const stream = adapter.stream.bind(adapter);
  adapter.stream = async (threadId, text, options) => {
    let last: RawMessage<unknown> | null = null;
    for await (const message of splitReply(text)) last = await stream(threadId, message as AsyncIterable<never>, options);
    // Nothing to say: the adapter's own error for that.
    return last ?? stream(threadId, (async function* () {})() as AsyncIterable<never>, options);
  };
  // Finished messages (notices, the answer after an approval) are split too, not cut off.
  Object.assign(adapter, { longMessages: "split" });
  return definition;
}

/** Slower than the Chat SDK's half second: Discord and Slack limit how often a message is edited. */
const EDIT_EVERY_MS = 1200;

/** Stream one message by posting its first words and editing it as it grows, for platforms without streaming. */
export async function postAndEdit<R>(
  text: AsyncIterable<string>,
  to: { post(markdown: string): Promise<R>; edit(sent: R, markdown: string): Promise<unknown> },
  everyMs = EDIT_EVERY_MS,
): Promise<R | null> {
  const renderer = new StreamingMarkdownRenderer();
  let sent: R | null = null;
  let all = "";
  let shown = "";
  let at = 0;
  for await (const t of text) {
    all += t;
    renderer.push(t);
    if (sent && Date.now() - at < everyMs) continue;
    const now = renderer.render();
    if (!now.trim() || now === shown) continue;
    if (sent) {
      // The last edit has everything, so one that fails on the way there doesn't matter.
      await to.edit(sent, now).catch((err) => console.warn("[channels] edit failed", String(err)));
    } else sent = await to.post(now);
    shown = now;
    at = Date.now();
  }
  if (!all.trim() || all === shown) return sent;
  if (!sent) return to.post(all);
  try {
    await to.edit(sent, all);
    return sent;
  } catch (err) {
    // Half a reply is worse than one shown twice.
    console.warn("[channels] last edit failed, posting instead", String(err));
    return to.post(all);
  }
}
