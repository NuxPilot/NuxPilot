import { type Adapter, type AdapterPostableMessage, type Attachment, type Author, type ChatInstance, type FetchResult, type FormattedContent, Message, parseMarkdown, type RawMessage, stringifyMarkdown, type ThreadInfo, type WebhookOptions } from "chat";
import { COMMANDS } from "./commands";
import { postAndEdit, splitReply, splitText } from "./long-replies";

/**
 * Discord, without discord.js (it would add ~200 ms to every engine start). Three ways in, one
 * way to Think:
 * - Slash commands (/ask and the chat commands) arrive as HTTP interactions at
 *   /messengers/discord/webhook, signed by Discord (Ed25519).
 * - Plain DMs to the bot are picked up by the DiscordLink object: by checking the owner's DM on a
 *   timer, or over the Gateway connection when "Instant DMs" is on. It forwards each message to
 *   the same webhook path with a shared secret.
 * Replies go out over Discord's REST API: into the interaction (editing its "thinking…" message)
 * when there is one, else as a message in the channel.
 */

export const DISCORD_API = "https://discord.com/api/v10";
/** Discord's limit for one message. */
export const DISCORD_MAX_CHARS = 2000;
/** A streamed reply's messages: room for the code fence a split may add. */
const STREAM_MAX_CHARS = 1900;
const STREAM_LOOK_FROM = 1500;
/** Interaction tokens last 15 minutes; leave a margin. */
const INTERACTION_TTL_MS = 14 * 60 * 1000;
export const FORWARD_HEADER = "x-nuxpilot-forward";

export interface DiscordSettings {
  botToken: string;
  applicationId: string;
  publicKey: string;
  botUserId: string;
  /** Shared with DiscordLink, which signs the messages it forwards with it. */
  forwardSecret: string;
  account: string;
  /** "poll": check the owner's DM on a timer. "gateway": stay connected (Instant DMs). */
  mode: "poll" | "gateway";
}

export interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}

export interface DiscordAttachment {
  id: string;
  filename: string;
  content_type?: string;
  size?: number;
  url: string;
  width?: number | null;
  height?: number | null;
}

export interface DiscordMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author: DiscordUser;
  content: string;
  timestamp: string;
  edited_timestamp?: string | null;
  attachments?: DiscordAttachment[];
  mentions?: DiscordUser[];
}

export class DiscordApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** One call to Discord's REST API as the bot. Waits once when rate limited for under 5 s. */
export async function discordApi<T>(token: string, method: string, path: string, body?: unknown, fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<T> {
  const init: RequestInit = {
    method,
    headers: {
      authorization: `Bot ${token}`,
      "user-agent": "DiscordBot (https://nuxpilot.dev, 1.0)",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  for (let attempt = 0; ; attempt++) {
    const res = await fetcher(`${DISCORD_API}${path}`, init);
    if (res.status === 204) return undefined as T;
    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { retry_after?: number };
      const wait = Math.ceil((data.retry_after ?? 1) * 1000);
      if (attempt === 0 && wait <= 5000) {
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      throw new DiscordApiError("Discord is limiting requests right now.", 429, wait);
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 200);
      try {
        msg = (JSON.parse(text) as { message?: string }).message ?? msg;
      } catch {}
      throw new DiscordApiError(res.status === 401 ? "Discord refused the bot token (401)." : `Discord answered ${res.status}: ${msg}`, res.status);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

/** Check a bot token and learn everything else from it: the bot, its application and public key. */
export async function checkDiscordBot(token: string, fetcher?: Fetcher): Promise<{ botUserId: string; username: string; applicationId: string; publicKey: string }> {
  const [me, app] = await Promise.all([
    discordApi<DiscordUser>(token, "GET", "/users/@me", undefined, fetcher),
    discordApi<{ id: string; verify_key: string }>(token, "GET", "/applications/@me", undefined, fetcher),
  ]);
  return { botUserId: me.id, username: me.username, applicationId: app.id, publicKey: app.verify_key };
}

/**
 * /ask and the chat commands, usable in the bot's DMs and in servers, for a bot installed to a
 * server or to the owner's account.
 */
export function slashCommands() {
  const everywhere = { integration_types: [0, 1], contexts: [0, 1] };
  return [
    {
      name: "ask",
      description: "Ask your assistant something",
      options: [{ type: 3, name: "message", description: "What you want to say or ask", required: true, max_length: 4000 }],
      ...everywhere,
    },
    ...COMMANDS.map((c) => ({ name: c.name, description: c.description.slice(0, 100), ...everywhere })),
  ];
}

export async function registerSlashCommands(token: string, applicationId: string, fetcher?: Fetcher): Promise<void> {
  await discordApi(token, "PUT", `/applications/${applicationId}/commands`, slashCommands(), fetcher);
}

const hexBytes = (hex: string) => new Uint8Array((hex.match(/../g) ?? []).map((h) => parseInt(h, 16)));

/** Discord signs each interaction with the application's Ed25519 key. */
export async function verifyInteraction(publicKeyHex: string, signatureHex: string | null, timestamp: string | null, body: string): Promise<boolean> {
  if (!signatureHex || !timestamp || !/^[0-9a-f]{128}$/i.test(signatureHex) || !/^[0-9a-f]{64}$/i.test(publicKeyHex)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexBytes(publicKeyHex), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, hexBytes(signatureHex), new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

/** Constant-time string comparison, for the forwarding secret. */
export function sameSecret(a: string | null, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** `discord:<guild id or @me>:<channel id>`. */
export interface DiscordThread {
  guildId: string;
  channelId: string;
}
export const encodeDiscordThread = (t: DiscordThread) => `discord:${t.guildId}:${t.channelId}`;
export function decodeDiscordThread(id: string): DiscordThread {
  const [, guildId = "@me", channelId = ""] = id.split(":");
  return { guildId, channelId };
}

/** Split a finished text into Discord-sized messages. */
export const splitForDiscord = (text: string) => splitText(text, DISCORD_MAX_CHARS);

/** The text of whatever Think asks to post. */
export function postableText(message: AdapterPostableMessage): string {
  if (typeof message === "string") return message;
  const m = message as { raw?: string; markdown?: string; ast?: FormattedContent; fallbackText?: string; title?: string; children?: unknown };
  if (typeof m.raw === "string") return m.raw;
  if (typeof m.markdown === "string") return m.markdown;
  if (m.ast) return stringifyMarkdown(m.ast);
  if (typeof m.fallbackText === "string") return m.fallbackText;
  return typeof m.title === "string" ? m.title : "";
}

/** Only the person who used the command sees the answer. */
const EPHEMERAL = 64;
/** No link previews: Discord opens a link to make one, and an address can carry something private (links.ts). */
const SUPPRESS_EMBEDS = 4;

interface Interaction {
  id: string;
  type: number;
  token: string;
  application_id: string;
  guild_id?: string;
  channel_id?: string;
  channel?: { id: string; type?: number };
  context?: number;
  user?: DiscordUser;
  member?: { user: DiscordUser };
  data?: { name?: string; options?: { name: string; value?: unknown }[] };
}

export interface DiscordAdapterOptions {
  settings: DiscordSettings;
  userName: string;
  /** /stop must not wait behind the reply it stops: who sent it, and its id. True when it ended something. */
  onStop?: (userId: string, interactionId: string) => Promise<boolean>;
  /** The owner and the bot are talking in this DM: check it often for a while. */
  onActivity?: (channelId: string) => void;
  fetch?: Fetcher;
}

/** An interaction waiting for its reply. */
interface Pending {
  token: string;
  at: number;
}

/** The Chat SDK adapter Think's messenger runtime drives. */
export class DiscordAdapter implements Adapter<DiscordThread, DiscordMessage> {
  readonly name = "discord";
  readonly userName: string;
  readonly botUserId: string;
  #chat: ChatInstance | null = null;
  readonly #s: DiscordSettings;
  readonly #opts: DiscordAdapterOptions;
  /** Interactions still waiting for their reply, by thread. */
  readonly #pending = new Map<string, Pending>();

  constructor(opts: DiscordAdapterOptions) {
    this.#opts = opts;
    this.#s = opts.settings;
    this.userName = opts.userName;
    this.botUserId = opts.settings.botUserId;
  }

  #api<T>(method: string, path: string, body?: unknown) {
    return discordApi<T>(this.#s.botToken, method, path, body, this.#opts.fetch);
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.#chat = chat;
  }

  async handleWebhook(request: Request, options?: WebhookOptions): Promise<Response> {
    const body = await request.text();
    // A DM DiscordLink picked up (by checking, or over the Gateway).
    if (request.headers.has(FORWARD_HEADER)) {
      if (!sameSecret(request.headers.get(FORWARD_HEADER), this.#s.forwardSecret)) return new Response("Unauthorized", { status: 401 });
      const { message } = JSON.parse(body) as { message: DiscordMessage };
      await this.#incoming(message, options);
      return Response.json({ ok: true });
    }
    const ok = await verifyInteraction(this.#s.publicKey, request.headers.get("x-signature-ed25519"), request.headers.get("x-signature-timestamp"), body);
    if (!ok) return new Response("Bad signature", { status: 401 });
    const interaction = JSON.parse(body) as Interaction;
    if (interaction.type === 1) return Response.json({ type: 1 }); // PING when the URL is saved
    if (interaction.type !== 2) return Response.json({ type: 6 }); // buttons etc.: acknowledge, nothing to do
    return this.#command(interaction, options);
  }

  async #command(i: Interaction, options?: WebhookOptions): Promise<Response> {
    const name = i.data?.name ?? "";
    if (name === "stop" && this.#opts.onStop) {
      const stopped = await this.#opts.onStop((i.user ?? i.member?.user)?.id ?? "", i.id).catch(() => false);
      return Response.json({ type: 4, data: { content: stopped ? "Stopped." : "Nothing is running right now." } });
    }
    const text = name === "ask" ? String(i.data?.options?.find((o) => o.name === "message")?.value ?? "").trim() : `/${name}`;
    const user = i.user ?? i.member?.user;
    const channelId = i.channel_id ?? i.channel?.id;
    if (!text || !user || !channelId || !this.#chat) return Response.json({ type: 4, data: { content: "Something was missing from that command." } });
    // Outside a server there is also context 2: a group, or a DM between two people, where the bot's
    // commands work too. Others read along and can write there, so it is never the owner's DM.
    const dm = !i.guild_id;
    if (dm && i.context !== 1) {
      return Response.json({ type: 4, data: { flags: EPHEMERAL, content: "I only answer in our own direct messages. Open a DM with me and ask there." } });
    }
    const threadId = encodeDiscordThread({ guildId: i.guild_id ?? "@me", channelId });
    this.#pending.set(threadId, { token: i.token, at: Date.now() });
    if (dm) this.#opts.onActivity?.(channelId);
    const message = new Message<DiscordMessage>({
      id: `interaction-${i.id}`,
      threadId,
      text,
      formatted: parseMarkdown(text),
      raw: { id: i.id, channel_id: channelId, guild_id: i.guild_id, author: user, content: text, timestamp: new Date().toISOString() },
      author: this.#author(user),
      metadata: { dateSent: new Date(), edited: false },
      attachments: [],
      isMention: true,
    });
    const task = this.#chat.processMessage(this, threadId, message, options).catch((err) => console.warn("[discord] command failed", String(err)));
    options?.waitUntil?.(task);
    // "<bot> is thinking…" until the reply edits it.
    return Response.json({ type: 5 });
  }

  async #incoming(raw: DiscordMessage, options?: WebhookOptions) {
    if (!this.#chat || raw.author.bot || raw.author.id === this.botUserId) return;
    const message = this.parseMessage(raw);
    if (!raw.guild_id) this.#opts.onActivity?.(raw.channel_id);
    await this.#chat.processMessage(this, message.threadId, message, options);
  }

  #author(u: DiscordUser): Author {
    return { userId: u.id, userName: u.username, fullName: u.global_name || u.username, isBot: Boolean(u.bot), isMe: u.id === this.botUserId };
  }

  /** Queued messages are stored as JSON, without the download function: put it back. */
  rehydrateAttachment(attachment: Attachment): Attachment {
    const url = attachment.url;
    if (!url) return attachment;
    const fetcher = this.#opts.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
    return {
      ...attachment,
      fetchData: async () => {
        const res = await fetcher(url);
        if (!res.ok) throw new Error(`Discord answered ${res.status} for the attachment.`);
        return res.arrayBuffer();
      },
    };
  }

  parseMessage(raw: DiscordMessage): Message<DiscordMessage> {
    const threadId = encodeDiscordThread({ guildId: raw.guild_id ?? "@me", channelId: raw.channel_id });
    const attachments = (raw.attachments ?? []).map((a) => this.rehydrateAttachment({
      type: a.content_type?.startsWith("image/") ? "image" : a.content_type?.startsWith("audio/") ? "audio" : a.content_type?.startsWith("video/") ? "video" : "file",
      url: a.url,
      name: a.filename,
      ...(a.content_type ? { mimeType: a.content_type } : {}),
      ...(a.size ? { size: a.size } : {}),
    }));
    return new Message<DiscordMessage>({
      id: raw.id,
      threadId,
      text: raw.content,
      formatted: parseMarkdown(raw.content),
      raw,
      author: this.#author(raw.author),
      metadata: { dateSent: new Date(raw.timestamp), edited: Boolean(raw.edited_timestamp) },
      attachments,
      isMention: !raw.guild_id || Boolean(raw.mentions?.some((m) => m.id === this.botUserId)),
    });
  }

  async postMessage(threadId: string, message: AdapterPostableMessage): Promise<RawMessage<DiscordMessage>> {
    const { channelId, guildId } = decodeDiscordThread(threadId);
    const pending = this.#takePending(threadId);
    let first: DiscordMessage | null = null;
    for (const content of splitForDiscord(postableText(message))) {
      const sent = await this.#send(channelId, content, pending, !first);
      first ??= sent;
    }
    if (guildId === "@me") this.#opts.onActivity?.(channelId);
    return { id: first?.id ?? "", threadId, raw: first ?? ({} as DiscordMessage) };
  }

  /** A long reply goes on in further messages; each grows by editing. */
  async stream(threadId: string, text: AsyncIterable<unknown>): Promise<RawMessage<DiscordMessage> | null> {
    const { channelId, guildId } = decodeDiscordThread(threadId);
    const pending = this.#takePending(threadId);
    let last: DiscordMessage | null = null;
    for await (const message of splitReply(text, STREAM_MAX_CHARS, STREAM_LOOK_FROM)) {
      last = await postAndEdit<DiscordMessage>(message, {
        post: (content) => this.#send(channelId, content, pending, !last),
        edit: (sent, content) => this.#api("PATCH", `${this.#replyPath(pending) ?? `/channels/${channelId}`}/messages/${sent.id}`, { content, flags: SUPPRESS_EMBEDS, allowed_mentions: { parse: [] } }),
      });
    }
    if (guildId === "@me") this.#opts.onActivity?.(channelId);
    return last && { id: last.id, threadId, raw: last };
  }

  #takePending(threadId: string): Pending | null {
    const pending = this.#pending.get(threadId) ?? null;
    this.#pending.delete(threadId);
    return pending;
  }

  /** Where an interaction's reply goes, while its token lasts. */
  #replyPath(pending: Pending | null): string | null {
    return pending && Date.now() - pending.at < INTERACTION_TTL_MS ? `/webhooks/${this.#s.applicationId}/${pending.token}` : null;
  }

  /** One message. In an interaction the first replaces "thinking…"; the rest follow it in the same place. */
  #send(channelId: string, content: string, pending: Pending | null, first: boolean): Promise<DiscordMessage> {
    const reply = this.#replyPath(pending);
    const body = { content, flags: SUPPRESS_EMBEDS, allowed_mentions: { parse: [] } };
    if (reply) return first ? this.#api("PATCH", `${reply}/messages/@original`, body) : this.#api("POST", reply, body);
    return this.#api("POST", `/channels/${channelId}/messages`, body);
  }

  /** One message only. Long replies go through `stream` or `postMessage`, which split them. */
  async editMessage(threadId: string, messageId: string, message: AdapterPostableMessage): Promise<RawMessage<DiscordMessage>> {
    const { channelId } = decodeDiscordThread(threadId);
    const raw = await this.#api<DiscordMessage>("PATCH", `/channels/${channelId}/messages/${messageId}`, { content: splitForDiscord(postableText(message))[0], flags: SUPPRESS_EMBEDS });
    return { id: raw.id, threadId, raw };
  }

  async deleteMessage(threadId: string, messageId: string): Promise<void> {
    await this.#api("DELETE", `/channels/${decodeDiscordThread(threadId).channelId}/messages/${messageId}`);
  }

  async addReaction(threadId: string, messageId: string, emoji: unknown): Promise<void> {
    await this.#api("PUT", `/channels/${decodeDiscordThread(threadId).channelId}/messages/${messageId}/reactions/${encodeURIComponent(String(emoji))}/@me`).catch(() => {});
  }

  async removeReaction(threadId: string, messageId: string, emoji: unknown): Promise<void> {
    await this.#api("DELETE", `/channels/${decodeDiscordThread(threadId).channelId}/messages/${messageId}/reactions/${encodeURIComponent(String(emoji))}/@me`).catch(() => {});
  }

  async startTyping(threadId: string): Promise<void> {
    // An interaction already shows "thinking…".
    if (this.#pending.has(threadId)) return;
    await this.#api("POST", `/channels/${decodeDiscordThread(threadId).channelId}/typing`).catch(() => {});
  }

  async fetchMessages(): Promise<FetchResult<DiscordMessage>> {
    return { messages: [] };
  }

  async fetchThread(threadId: string): Promise<ThreadInfo> {
    const { channelId, guildId } = decodeDiscordThread(threadId);
    return { id: threadId, channelId, isDM: guildId === "@me", metadata: {} };
  }

  async openDM(userId: string): Promise<string> {
    const ch = await this.#api<{ id: string }>("POST", "/users/@me/channels", { recipient_id: userId });
    return encodeDiscordThread({ guildId: "@me", channelId: ch.id });
  }

  isDM(threadId: string): boolean {
    return decodeDiscordThread(threadId).guildId === "@me";
  }

  encodeThreadId(t: DiscordThread): string {
    return encodeDiscordThread(t);
  }

  decodeThreadId(id: string): DiscordThread {
    return decodeDiscordThread(id);
  }

  channelIdFromThreadId(id: string): string {
    return decodeDiscordThread(id).channelId;
  }

  renderFormatted(content: FormattedContent): string {
    return stringifyMarkdown(content);
  }
}

// ---- Checking the owner's DM on a timer (DiscordLink, "poll" mode) ----

/** Check-interval steps: [quiet for under this long, check every]. */
export const POLL_STEPS: [number, number][] = [
  [3 * 60_000, 4_000],
  [15 * 60_000, 15_000],
];
export const POLL_IDLE_MS = 45_000;
/** Snowflakes compare as numbers; they outgrow doubles, so compare as BigInt. */
export const newerId = (a: string, b: string | undefined) => !b || BigInt(a) > BigInt(b);

/** How long to wait before the next check, given when the owner or the bot last spoke. */
export function nextPollDelay(lastActivityAt: number, now = Date.now()): number {
  const quiet = now - lastActivityAt;
  for (const [under, every] of POLL_STEPS) if (quiet < under) return every;
  return POLL_IDLE_MS;
}
