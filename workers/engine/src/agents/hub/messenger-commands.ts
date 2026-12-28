import type { StreamCallback } from "@cloudflare/think";
import { ERROR_MESSENGER_RESPONSE, type MessengerEvent, toMessengerUserMessage } from "@cloudflare/think/messengers";
import { money } from "@nuxpilot/shared";
import { asList, burstSteps, type CommandName, helpText, howToStop, parseCommand, stopSenders } from "../../channels/commands";
import { findIdentity } from "../../channels/identity";
import { channelLabel } from "../../channels/policy";
import { answerCallbackQuery } from "../../channels/telegram";
import { metaSignatureValid, slackSignatureValid } from "../../channels/webhooks";
import { loadActiveProfile } from "../../models/profiles";
import { defaultProfile } from "../../models/registry";
import { CHAT_IMAGE_SCHEME, chatImageKey } from "../../stored-files";
import { describeTasks } from "../../tasks/store";
import { budgetStatus } from "../../usage";
import { Chat } from "../chat";
import { burstMessages, STOPPED_NOTE } from "../message-text";
import { MAIN_CHAT_ID } from "./types";
import { HubService } from "./service";

/** How long an early /stop is remembered for its queued copy, which comes once the stopped reply is cleared away. */
const EARLY_STOP_MS = 5 * 60_000;

/** As long as Think keeps a message queued behind a running reply. */
const REQUEST_MS = 30 * 60_000;
/** Discord wants /stop answered within 3 seconds. */
const DISCORD_CHECK_MS = 1_500;

/** Chat commands from messaging apps (see channels/commands.ts). */
export class MessengerCommands extends HubService {
  /** Early /stops whose queued copy is still to come, by platform: when, whether something was running, and whether the owner has been told. */
  readonly #earlyStops = new Map<string, { at: number; stopped: boolean; told: boolean }>();

  /** Requests on their way to Main, by platform and message id: a /stop must catch these too. */
  readonly #arriving = new Map<string, { at: number; stopped: boolean; started: boolean }>();
  /** Telegram's last early /stop: its chat and number there. */
  #telegramStop: { chat: string; number: number; at: number } | null = null;

  /**
   * Answer messages that waited together, with a command among them: each in turn, in one reply.
   * Commands are answered here, and the messages between them go to Main as an ordinary request.
   */
  async answerBurst(event: MessengerEvent, callback: StreamCallback): Promise<void> {
    const platform = event.messengerId;
    const { steps, dropped } = burstSteps(burstMessages(event));
    let answered = false;
    const send = (chunk: object) => callback.onEvent(JSON.stringify(chunk));
    const say = async (text: string) => {
      const id = `command-${crypto.randomUUID()}`;
      await send({ type: "text-start", id });
      await send({ type: "text-delta", id, delta: answered ? `\n\n${text}` : text });
      await send({ type: "text-end", id });
      answered = true;
    };
    await callback.onStart({ requestId: crypto.randomUUID() });
    for (const [i, step] of steps.entries()) {
      if (step.command) {
        let text: string;
        try {
          const later = steps.slice(i + 1).flatMap((s) => s.messages.map((m) => m.id));
          text = await this.runMessengerCommand(step.command, platform, later);
          // Sent so soon after a request that both waited together: that request never ran.
          if (step.command === "stop" && text && dropped.length) text = "Stopped.";
        } catch (err) {
          console.error("[commands] failed", JSON.stringify({ name: step.command, error: String(err) }));
          text = `/${step.command} didn't work: ${err instanceof Error ? err.message : String(err)}`;
        }
        if (text) await say(text);
        continue;
      }
      const request = { ...event, message: step.messages.at(-1)!, skipped: step.messages.slice(0, -1) };
      let apart = answered;
      const end = await this.#askMain(request, async (chunk) => {
        const words = chunk.type === "text-delta" && Boolean(chunk.delta?.trim());
        // Set apart from the answer before it.
        await send(words && apart ? { ...chunk, delta: `\n\n${chunk.delta}` } : chunk);
        if (words) [answered, apart] = [true, false];
      });
      if (end === "interrupted") return callback.onInterrupted?.();
      // The owner's /stop is for everything sent before it.
      if (end === "stopped") break;
      if (end === "failed") await say(ERROR_MESSENGER_RESPONSE);
    }
    // Nothing to say (a /stop answered on arrival, or a request stopped before its first word):
    // ending on an error with no text posts nothing, where an empty reply posts an apology.
    if (answered) await callback.onDone();
    else await callback.onError(STOPPED_NOTE);
  }

  /** One request to Main, its chunks passed on, and how it ended. */
  async #askMain(request: MessengerEvent, onChunk: (chunk: { type?: string; delta?: string }) => Promise<void>): Promise<"done" | "stopped" | "failed" | "interrupted"> {
    // A stopped reply that had begun ends without a word about it.
    let end: "done" | "stopped" | "failed" | "interrupted" = "stopped";
    const callback = {
      onStart: async () => {},
      onEvent: async (json: string) => onChunk(JSON.parse(json) as { type?: string; delta?: string }),
      onDone: async () => void (end = "done"),
      onError: async (error: string) => void (end = error === STOPPED_NOTE ? "stopped" : "failed"),
      onInterrupted: async () => void (end = "interrupted"),
    } as unknown as StreamCallback;
    try {
      await this.hub.ensureMain();
      await (await this.hub.subAgent(Chat, MAIN_CHAT_ID)).chatWithMessengerContext(toMessengerUserMessage(request) as never, callback, request);
    } catch (err) {
      console.error("[commands] request failed", String(err));
      return "failed";
    }
    return end;
  }

  /**
   * The answer to one of the owner's commands, or "" when it has been given already. `later`: ids
   * of messages sent after it, which a /stop must leave alone.
   */
  async runMessengerCommand(name: CommandName, platform: string, later: string[] = []): Promise<string> {
    const assistant = await this.hub.assistantName();
    switch (name) {
      case "help":
        return helpText(assistant, platform);
      case "stop":
        return this.#stopAnswer(platform, later);
      case "new":
        return this.startFreshMain(channelLabel(platform), howToStop(platform));
      case "model": {
        const [m, backup] = await Promise.all([this.#mainModel(), loadActiveProfile(this.env, this.hub.name, "chat_fallback")]);
        return [
          `I'm using ${m.model}${m.choice ? " (chosen for this conversation in the web app)" : m.isDefault ? " (the built-in default)" : ""}.`,
          backup ? `If it fails, ${backup.model} takes over.` : "",
          "Change it in NuxPilot → Settings → Model.",
        ].filter(Boolean).join(" ");
      }
      case "usage": {
        const b = await budgetStatus(this.env, this.hub.name);
        const cap = (used: number, limit: number | null) => (limit == null ? money(used) : `${money(used)} of ${money(limit)}`);
        return asList([
          `Today: ${cap(b.dayUsd, b.dailyUsd)}`,
          `This month: ${cap(b.monthUsd, b.monthlyUsd)}`,
          b.exceeded ? `The ${b.exceeded} cap is reached${b.hardStop ? ", so I can't answer until it resets or you raise it" : ""}.` : "",
          "Estimates from the prices set in Settings → Model.",
        ]);
      }
      case "tasks":
        return describeTasks(await this.hub.listTasks());
      case "status": {
        const [m, b, busy] = await Promise.all([
          this.#mainModel(),
          budgetStatus(this.env, this.hub.name),
          this.hub.hasSubAgent(Chat, MAIN_CHAT_ID) ? (await this.hub.subAgent(Chat, MAIN_CHAT_ID)).isBusy() : false,
        ]);
        const research = this.hub.researchStore.all().filter((r) => r.status === "running").length;
        const next = (await this.hub.listTasks()).filter((t) => t.enabled && !t.done && t.nextRunAt).sort((a, c) => a.nextRunAt! - c.nextRunAt!)[0];
        return asList([
          busy ? `Working on something now (send ${howToStop(platform)} to stop it).` : "Idle.",
          `Model: ${m.model}${m.isDefault ? " (default)" : ""}`,
          `Spent today: ${money(b.dayUsd)}${b.dailyUsd != null ? ` of ${money(b.dailyUsd)}` : ""}`,
          research ? `Research running: ${research}` : "",
          next ? `Next task: ${next.title}, ${next.nextRunText}` : "No tasks scheduled.",
        ]);
      }
    }
  }

  /** The model Main runs on: its own choice if it has one, else Settings' chat model or the default. */
  async #mainModel(): Promise<{ model: string; choice: string; isDefault: boolean }> {
    await this.hub.ensureMain();
    const m = await (await this.hub.subAgent(Chat, MAIN_CHAT_ID)).modelChoice();
    return { ...m, isDefault: !m.choice && m.model === defaultProfile(this.env).model && !(await loadActiveProfile(this.env, this.hub.name, "chat")) };
  }

  /** The queued copy of a /stop: if it already took effect on arrival, don't stop newer work or say so twice. */
  async #stopAnswer(platform: string, later: string[]): Promise<string> {
    const early = this.#earlyStops.get(platform);
    this.#earlyStops.delete(platform);
    const known = early && Date.now() - early.at < EARLY_STOP_MS ? early : null;
    if (known?.told) return "";
    return (known ? known.stopped : await this.stopMain(later.map((id) => `${platform}:${id}`))) ? "Stopped." : "Nothing is running right now.";
  }

  /**
   * Stop, and say so at once: a /stop queued just as the stopped reply ends can wait there until
   * the owner's next message. When nothing ran, its queued copy answers (it may have caught a
   * request that hadn't started).
   */
  async #stopNow(platform: string, thread: string | null): Promise<void> {
    const stopped = await this.stopMain();
    // A webhook delivered twice must not turn "Stopped." into "Nothing is running".
    const last = this.#earlyStops.get(platform);
    const before = last && Date.now() - last.at < EARLY_STOP_MS ? last : null;
    const told = stopped && thread
      ? await this.hub.deliverNotice("Stopped.", { channel: platform, thread }).then(() => true, (err) => {
          console.warn("[commands] stop not confirmed", String(err));
          return false;
        })
      : !stopped && Boolean(before?.told);
    this.#earlyStops.set(platform, { at: Date.now(), stopped: stopped || Boolean(before?.stopped), told });
  }

  /** Stop whatever Main is doing or about to start, except the requests in `spare`. True when there was something. */
  async stopMain(spare: string[] = []): Promise<boolean> {
    let caught = false;
    for (const [key, r] of this.#arriving) {
      if (Date.now() - r.at > REQUEST_MS) this.#arriving.delete(key);
      else if (!r.started && !r.stopped && !spare.includes(key)) caught = r.stopped = true;
    }
    if (!this.hub.hasSubAgent(Chat, MAIN_CHAT_ID)) return caught;
    return (await (await this.hub.subAgent(Chat, MAIN_CHAT_ID)).stopTurns()) || caught;
  }

  /** A request for Main came in, and has yet to start there. */
  requestArrived(platform: string, id: string): void {
    const key = `${platform}:${id}`;
    if (this.#arriving.has(key)) return;
    const stopped = platform === "telegram" && this.#beforeTelegramStop(id);
    // The /stop's queued copy hasn't answered yet: it did stop something after all.
    const early = stopped ? this.#earlyStops.get(platform) : undefined;
    if (early) early.stopped = true;
    this.#arriving.set(key, { at: Date.now(), stopped, started: false });
  }

  /** Telegram may deliver a /stop ahead of the request sent just before it. Ids are `<chat>:<number>`, counting up. */
  #beforeTelegramStop(id: string): boolean {
    const stop = this.#telegramStop;
    const [chat, number] = id.split(":");
    return Boolean(stop && Date.now() - stop.at < EARLY_STOP_MS && chat === stop.chat && Number(number) < stop.number);
  }

  /** The messages reached their chat (the last one is the request). False when /stop came first. */
  requestStarting(platform: string, ids: string[]): boolean {
    const request = this.#arriving.get(`${platform}:${ids.at(-1)}`);
    // Kept a while, so a webhook sent twice isn't taken for a new request.
    for (const id of ids) {
      const r = this.#arriving.get(`${platform}:${id}`);
      if (r) r.started = true;
    }
    return !request?.stopped;
  }

  /** Discord's /stop command, from the owner's linked account only. */
  async stopDiscord(userId: string, stopId: string): Promise<boolean> {
    if ((await findIdentity(this.env, "discord", userId))?.userId !== this.hub.name) return false;
    // First the messages not collected yet, so none slips in after Main has stopped.
    const skipped = await Promise.race([
      this.hub.channelStore.discordLink().skipBefore(stopId).catch((err) => {
        console.warn("[discord] could not check for messages before /stop", String(err));
        return 0;
      }),
      new Promise<number>((r) => setTimeout(() => r(0), DISCORD_CHECK_MS)),
    ]);
    return (await this.stopMain()) || skipped > 0;
  }

  /**
   * /new: Main (shared by the web app and every messaging app) starts empty, and what was in it
   * moves to a new chat so nothing is lost. Its photos are copied to the new chat's keys first:
   * the file sweep keeps an image only while the chat its key names still uses it.
   */
  async startFreshMain(from: string, stop = "/stop"): Promise<string> {
    const main = await this.hub.subAgent(Chat, MAIN_CHAT_ID);
    if (await main.isBusy()) return `I'm still working on something. First send ${stop}, or wait for me to finish.`;
    const messages = await main.getMessages();
    if (!messages.length) return "This conversation is already empty.";
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const moved = await this.#rekeyChatImages(messages, id);
    const title = this.#savedTitle(await this.hub.ownerTimezone());
    await this.hub.spawn(id, title, true);
    await (await this.hub.subAgent(Chat, id)).addMessages(moved as never);
    await main.clearMessages();
    await this.hub.chatCleared(MAIN_CHAT_ID);
    return `Fresh start. The earlier conversation is saved as the chat "${title}" in the web app. Memory and files are unchanged. (Started from ${from}.)`;
  }

  /** "Main until 27 Dec, 15:39", with a number when that name is taken. */
  #savedTitle(timeZone: string): string {
    const when = new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
    const taken = new Set(this.hub.state.chats.map((c) => c.title));
    const title = `Main until ${when}`;
    let n = 1;
    while (taken.has(n === 1 ? title : `${title} (${n})`)) n++;
    return n === 1 ? title : `${title} (${n})`;
  }

  /** Copies of `messages` whose Main photos point at copies under chat `to`. */
  async #rekeyChatImages<M extends { parts?: readonly unknown[] }>(messages: M[], to: string): Promise<M[]> {
    const bucket = this.env.FILES;
    const prefix = `c/${MAIN_CHAT_ID}/`;
    return Promise.all(
      messages.map(async (m) => {
        if (!bucket || !m.parts?.some((p) => chatImageKey((p as { url?: unknown }).url)?.startsWith(prefix))) return m;
        const parts = await Promise.all(
          m.parts.map(async (p) => {
            const key = chatImageKey((p as { url?: unknown }).url);
            if (!key?.startsWith(prefix)) return p;
            const next = `c/${to}/${key.slice(prefix.length)}`;
            const obj = await bucket.get(this.hub.files.objectKey(key));
            if (obj) await bucket.put(this.hub.files.objectKey(next), await obj.arrayBuffer(), { httpMetadata: obj.httpMetadata });
            return { ...(p as object), url: `${CHAT_IMAGE_SCHEME}${next}` };
          }),
        );
        return { ...m, parts };
      }),
    );
  }

  /**
   * /stop from WhatsApp, Messenger or Slack, seen as the webhook arrives: messages to a busy chat
   * wait until the reply ends. Think still gets the message, and the command desk answers it.
   * Only with the platform's signature and from the owner's linked account.
   */
  async stopEarly(platform: string, body: string, headers: Record<string, string>): Promise<void> {
    const senders = stopSenders(platform, body);
    if (!senders.length) return;
    const saved = this.hub.channelStore.channelConfig()[platform];
    const signed =
      platform === "slack"
        ? await slackSignatureValid(saved?.signingSecret ?? "", body, headers["x-slack-request-timestamp"] ?? null, headers["x-slack-signature"] ?? null)
        : await metaSignatureValid(saved?.appSecret ?? "", new TextEncoder().encode(body).buffer as ArrayBuffer, headers["x-hub-signature-256"] ?? null);
    if (!signed) return;
    for (const id of senders) {
      const account = await findIdentity(this.env, platform, id);
      if (account?.userId === this.hub.name) return this.#stopNow(platform, account.threadId);
    }
  }

  /**
   * Telegram updates that can't wait in the messenger queue, seen as the webhook arrives (the
   * engine entry hands us a copy; Think still gets the original):
   * - /stop: messages to a busy chat wait until the reply ends, which is too late for "stop";
   * - Approve/Deny button presses on a parked connector call (see parkApproval).
   * Only with the bot's secret header and from the owner's linked account.
   */
  async telegramEarly(body: string, secretHeader: string | null): Promise<void> {
    const telegram = this.hub.channelStore.telegramSettings();
    if (!telegram || !secretHeader || secretHeader !== telegram.secret) return;
    let update: {
      message?: { message_id?: number; text?: string; from?: { id?: number }; chat?: { id?: number; type?: string } };
      callback_query?: { id: string; data?: string; from?: { id?: number }; message?: { message_id?: number; chat?: { id?: number } } };
    };
    try {
      update = JSON.parse(body);
    } catch {
      return;
    }
    const ownerAccount = async (id: number | undefined) => {
      const account = id == null ? null : await findIdentity(this.env, "telegram", String(id));
      return account?.userId === this.hub.name ? account : null;
    };
    const msg = update.message;
    if (parseCommand(msg?.text) === "stop" && msg?.chat?.type === "private") {
      const account = await ownerAccount(msg.from?.id);
      if (!account) return;
      if (msg.message_id && msg.chat.id) this.#telegramStop = { chat: String(msg.chat.id), number: msg.message_id, at: Date.now() };
      return this.#stopNow("telegram", account.threadId);
    }
    const cb = update.callback_query;
    const m = /^apv:([a-z0-9]{1,40}):(y|n)$/.exec(cb?.data ?? "");
    if (!cb || !m) return;
    if (!(await ownerAccount(cb.from?.id))) {
      await answerCallbackQuery(telegram.token, cb.id, "Only the owner can decide this.").catch(() => {});
      return;
    }
    const outcome = await this.hub.decideApproval(m[1]!, m[2] === "y");
    await answerCallbackQuery(telegram.token, cb.id, outcome.toast).catch(() => {});
  }
}
