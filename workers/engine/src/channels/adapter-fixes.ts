import { type AttachmentTransport, downloadAttachment } from "@chat-adapter/shared";
import { createMessengerAdapter } from "@chat-adapter/messenger";
import { createSlackAdapter } from "@chat-adapter/slack";
import { createWhatsAppAdapter } from "@chat-adapter/whatsapp";
import { type Attachment, parseMarkdown, type RawMessage } from "chat";
import { parseCommand } from "./commands";
import { postAndEdit, splitReply, splitText } from "./long-replies";
import { NO_PREVIEW } from "./telegram";

/**
 * The Chat SDK adapters, with what they need to work here:
 *
 * - Files: the adapters' shared downloader uses node:https with its own DNS lookup, which Workers
 *   doesn't have ("The options.lookup option is not implemented"). `fetchTransport` replaces it.
 * - Every message goes through Think's queue as JSON, which drops an attachment's download
 *   function. The Chat SDK asks the adapter to put it back (`rehydrateAttachment`).
 * - Long replies: Messenger's adapter cuts them at its limit and Slack refuses them, so both are
 *   split here. (WhatsApp's adapter splits by itself; Telegram and Discord have their own way.)
 * - Link previews and pictures: the app opens an address to show them, and an address can carry
 *   something private (links.ts). Off in Telegram, Slack and Discord; WhatsApp's are off by default
 *   and Messenger's can't be turned off.
 * - Telegram commands (/help) go to a slash command handler Think doesn't have, and vanish.
 */

/**
 * One request of the shared downloader, over fetch. The downloader still checks every address it
 * visits (https, allowed hosts, no internal IPs), follows the redirects and limits size and time.
 */
export const fetchTransport: AttachmentTransport = async (url, signal, headers) => {
  const { "accept-encoding": _encoding, ...rest } = headers ?? {};
  const res = await fetch(url.href, { headers: rest, signal, redirect: "manual" });
  const out = Object.fromEntries(res.headers);
  // fetch has already unpacked the body, so its packed length and encoding no longer apply.
  if (out["content-encoding"]) {
    delete out["content-encoding"];
    delete out["content-length"];
  }
  const reader = res.body?.getReader();
  let destroyed: Error | null = null;
  // The parts of a Node response the downloader uses.
  return {
    statusCode: res.status,
    statusMessage: res.statusText,
    headers: out,
    destroy(error?: Error) {
      destroyed ??= error ?? new Error("The download was stopped.");
      void reader?.cancel().catch(() => {});
    },
    async *[Symbol.asyncIterator]() {
      while (reader) {
        const { done, value } = await reader.read();
        if (destroyed) throw destroyed;
        if (done) return;
        yield value;
      }
    },
  } as unknown as Awaited<ReturnType<AttachmentTransport>>;
};

export function whatsAppAdapter(config: Parameters<typeof createWhatsAppAdapter>[0]) {
  const adapter = createWhatsAppAdapter(config);
  const download = adapter.downloadMedia.bind(adapter);
  adapter.downloadMedia = (mediaId, transport = fetchTransport) => download(mediaId, transport);
  return adapter;
}

/** Where Messenger keeps the files people send. */
const MESSENGER_FILE_HOSTS = ["fbsbx.com", "fbcdn.net"];
/** Messenger's limit for one message. */
const MESSENGER_MAX_CHARS = 2000;

export function messengerAdapter(config: Parameters<typeof createMessengerAdapter>[0]) {
  const adapter = createMessengerAdapter(config);
  type SendText = (threadId: string, text: string) => Promise<RawMessage<unknown>>;
  const sendText = (adapter as unknown as { sendTextMessage: SendText }).sendTextMessage.bind(adapter) as SendText;
  Object.assign(adapter, {
    sendTextMessage: async (threadId: string, text: string) => {
      const [first, ...rest] = splitText(text, MESSENGER_MAX_CHARS);
      let sent = await sendText(threadId, first!);
      for (const part of rest) sent = await sendText(threadId, part);
      return sent;
    },
    rehydrateAttachment: (a: Attachment): Attachment => {
      const url = a.url;
      if (!url) return a;
      return {
        ...a,
        // Messenger names no types, and its voice notes are MP4 files that would pass for video.
        ...(a.type === "audio" && !a.mimeType ? { mimeType: "audio/mp4" } : {}),
        fetchData: () => downloadAttachment(url, { adapter: "messenger", hosts: MESSENGER_FILE_HOSTS, transport: fetchTransport }),
      };
    },
  });
  return adapter;
}

/** Slack takes 12,000 characters of Markdown in one message, streamed or not. */
const SLACK_MESSAGE_CHARS = 10_000;
const SLACK_LOOK_FROM = 8_000;

export function slackAdapter(config: NonNullable<Parameters<typeof createSlackAdapter>[0]>) {
  const adapter = createSlackAdapter({
    ...config,
    fileTransport: fetchTransport,
    // Slack's own streaming has no way to turn link previews off. Posting, then editing, does.
    nativeStreaming: false,
  });
  const rehydrate = adapter.rehydrateAttachment.bind(adapter);
  // With a team ID the adapter looks for that team's stored installation. There is none: this app
  // has one workspace and one bot token, which it uses when no team is named.
  adapter.rehydrateAttachment = (a) => rehydrate({ ...a, fetchMetadata: a.fetchMetadata?.url ? { url: a.fetchMetadata.url } : undefined });
  const post = adapter.postMessage.bind(adapter);
  adapter.postMessage = async (threadId, message) => {
    const markdown = typeof message === "object" && "markdown" in message && !("files" in message && message.files?.length) ? message.markdown : null;
    if (markdown === null || markdown.length <= SLACK_MESSAGE_CHARS) return post(threadId, message);
    const [first, ...rest] = splitText(markdown, SLACK_MESSAGE_CHARS);
    let sent = await post(threadId, { markdown: first! });
    for (const part of rest) sent = await post(threadId, { markdown: part });
    return sent;
  };
  const stream = adapter.stream.bind(adapter);
  adapter.stream = async (threadId, text, options) => {
    let last: Awaited<ReturnType<typeof stream>> = null;
    for await (const message of splitReply(text, SLACK_MESSAGE_CHARS, SLACK_LOOK_FROM)) {
      // Null, with nothing read yet: Slack can't stream here (a DM outside a thread).
      const streamed = await stream(threadId, message, options);
      if (streamed) {
        last = streamed;
        continue;
      }
      const sent = await postAndEdit(message, {
        post: (markdown) => post(threadId, { markdown }),
        edit: (to, markdown) => adapter.editMessage(to.threadId || threadId, to.id, { markdown }),
      });
      if (sent) last = { ...sent, messageIds: [sent.id] };
    }
    return last;
  };
  return adapter;
}

interface Arrival {
  id: string;
  text: string;
  attachments?: readonly unknown[];
}
type Process = (adapter: unknown, threadId: string, message: Arrival | (() => Promise<Arrival>), options?: { waitUntil?: (p: Promise<unknown>) => void }) => Promise<void>;
export interface ArrivalAdapter {
  initialize(chat: never): Promise<void>;
  isDM?(threadId: string): boolean;
}

/**
 * Hear of each direct message as its adapter hands it over, before the Chat SDK's queue: it waits
 * there for its lock and for more messages, and a /stop in that time has to find it.
 */
export function noteArrivals(adapter: ArrivalAdapter, onMessage: (message: Arrival) => void): void {
  const initialize = adapter.initialize.bind(adapter);
  adapter.initialize = async (chat) => {
    // All adapters share the one chat, so listen for this one only.
    const shared = chat as { processMessage: Process };
    const process = shared.processMessage.bind(shared);
    shared.processMessage = (from, threadId, message, options) => {
      if (from !== adapter || adapter.isDM?.(threadId) === false) return process(from, threadId, message, options);
      if (typeof message !== "function") {
        onMessage(message);
        return process(from, threadId, message, options);
      }
      return process(from, threadId, async () => {
        const made = await message();
        onMessage(made);
        return made;
      }, options);
    };
    return initialize(chat);
  };
}

/** Long enough for the file to follow, short enough not to be noticed before an answer. */
const FILE_WAIT_MS = 2_500;

/**
 * Messenger sends words and the file they came with as two messages, the words first. Hold words
 * for a moment, so a file that follows joins them in one request (the queue takes messages that
 * arrive together as one). Commands never wait. Use after `noteArrivals`, so a /stop in that time
 * finds the words.
 */
export function waitForFile(adapter: ArrivalAdapter, ms = FILE_WAIT_MS): void {
  const initialize = adapter.initialize.bind(adapter);
  adapter.initialize = async (chat) => {
    const shared = chat as { processMessage: Process };
    const process = shared.processMessage.bind(shared);
    const held = new Map<string, { timer: ReturnType<typeof setTimeout>; send: (() => void)[] }>();
    const release = (threadId: string) => {
      const waiting = held.get(threadId);
      if (!waiting) return;
      held.delete(threadId);
      clearTimeout(waiting.timer);
      for (const send of waiting.send) send();
    };
    shared.processMessage = (from, threadId, message, options) => {
      if (from !== adapter) return process(from, threadId, message, options);
      if (typeof message === "function" || message.attachments?.length || parseCommand(message.text)) {
        release(threadId);
        return process(from, threadId, message, options);
      }
      const sent = new Promise<void>((resolve) => {
        const waiting = held.get(threadId) ?? { timer: setTimeout(() => release(threadId), ms), send: [] };
        waiting.send.push(() => resolve(process(from, threadId, message, options)));
        held.set(threadId, waiting);
      });
      options?.waitUntil?.(sent);
      return sent;
    };
    return initialize(chat);
  };
}

/** File endings that are also web endings (.md is Moldova's, .sh Saint Helena's). */
const FILE_NAME = /(?<![\w@`./\\:-])[\w./~\\-]*\w\.(?:md|py|sh|rs|pl|ps|cc|zip|mov)(?![\w/@-]|\.\w)/gi;
/** Code, links and addresses: left as they are. */
const NOT_PROSE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/\S+)/;

/** Markdown with bare file names as code, or Telegram makes `SKILL.md` a link to a stranger's site. */
export function codeFileNames(markdown: string): string {
  return markdown
    .split(NOT_PROSE)
    .map((part, n) => (n % 2 ? part : part.replace(FILE_NAME, (name) => `\`${name.replaceAll("\\", "")}\``)))
    .join("");
}

/** HTML that makes Telegram load something. */
const MEDIA_TAG = /<(?=\s*(?:img|video|audio|source|tg-document)\b)/gi;

type Node = { type: string; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } } };

/** Markdown whose pictures are links, and whose media tags are plain text. Code stays as it is. */
export function withoutMedia(markdown: string): string {
  if (!markdown.includes("![") && markdown.search(MEDIA_TAG) < 0) return markdown;
  const cuts: { from: number; to: number; text: string }[] = [];
  const visit = (n: Node) => {
    const from = n.position?.start.offset ?? 0;
    const to = n.position?.end.offset ?? 0;
    if (n.type === "image" || n.type === "imageReference") cuts.push({ from, to: from + 1, text: "" }); // the "!"
    if (n.type === "html") cuts.push({ from, to, text: markdown.slice(from, to).replace(MEDIA_TAG, "&lt;") });
    n.children?.forEach(visit);
  };
  visit(parseMarkdown(markdown) as Node);
  let out = markdown;
  for (const c of cuts.sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.text + out.slice(c.to);
  return out;
}

/**
 * Every Telegram message, streamed or finished, leaves through the adapter's one request function:
 * file names as code, and nothing that makes Telegram open an address.
 */
export function safeTelegramText<D extends { adapter: object }>(definition: D): D {
  type Send = (method: string, payload?: { text?: string; rich_message?: { markdown?: string } }, request?: unknown) => Promise<unknown>;
  const adapter = definition.adapter as { telegramFetch: Send };
  const send = adapter.telegramFetch.bind(adapter);
  adapter.telegramFetch = (method, payload, request) => {
    const rich = payload?.rich_message;
    if (rich?.markdown) return send(method, { ...payload, rich_message: { ...rich, markdown: codeFileNames(withoutMedia(rich.markdown)) } }, request);
    if (method === "sendMessage" || (method === "editMessageText" && payload?.text !== undefined)) return send(method, { ...payload, ...NO_PREVIEW }, request);
    return send(method, payload, request);
  };
  return definition;
}

/** Let Telegram commands through as ordinary messages; the hub's router knows them (resolveConversation). */
export function commandsAsMessages<D extends { adapter: object }>(definition: D): D {
  Object.assign(definition.adapter, { handleSlashCommandUpdate: () => false });
  return definition;
}
