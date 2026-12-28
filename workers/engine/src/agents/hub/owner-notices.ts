import { NOTICE_PREFERENCES } from "@nuxpilot/shared";
import { noticeBody, noticeSubject, sendErrorText } from "../../channels/email";
import { listIdentities } from "../../channels/identity";
import { channelLabel, noticeTargets } from "../../channels/policy";
import { notificationText } from "../../push";
import { MAIN_CHAT_ID, type NoticeResult } from "./types";
import { HubService } from "./service";

export interface NoticeOptions {
  prefer?: string;
  /** For Main only, where a link into the app works. */
  webText?: string;
  /** The assistant wrote it: show its formatting. A reminder is sent exactly as the owner typed it. */
  markdown?: boolean;
}

/** Messages the assistant starts: to the web app, a push, and the owner's preferred channel. */
export class OwnerNotices extends HubService {
  /**
   * Tell the owner something outside a conversation (a reminder, a finished task). It always
   * lands in the web app's Main chat, and also in one other app: the one chosen in Settings, or
   * by default the linked account the owner used most recently, among those that can take a
   * message now (WhatsApp and Messenger only within 24 hours of the owner's last message; email
   * once mail has reached Pilot, so there is an address to send from). A failed send falls back
   * to the next account.
   */
  async notifyOwner(text: string, opts: NoticeOptions = {}): Promise<NoticeResult> {
    const main = await this.hub.mainChat();
    await main.deliverNotice(opts.webText ?? text, { channel: "web" });
    // A notice is a turn too: bump Main in the chat list so the owner sees it arrived.
    await this.hub.recordChatTurn(MAIN_CHAT_ID, { preview: text, firstUserText: "" });
    // Phones and computers with notifications on hear about it too, whatever app gets it below.
    const pushed = await this.hub.push.pushAll({ title: await this.hub.assistantName(), body: notificationText(text), url: "/chat/main", tag: "notice" }).catch((err) => {
      console.warn("[push] failed", String(err));
      return 0;
    });
    const result = await this.#notifyChannels(text, opts);
    return { ...result, pushed };
  }

  async #notifyChannels(text: string, opts: NoticeOptions): Promise<NoticeResult> {
    const config = this.hub.channelStore.channelConfig();
    // A task can name its own app; "auto" there means the owner's general choice.
    const preference = opts.prefer && opts.prefer !== "auto" ? opts.prefer : (config.notify?.preference ?? "auto");
    const accounts = await listIdentities(this.env, this.hub.name);
    const sendable = [...Object.keys(this.hub.getMessengers()), ...(this.emailSender() ? ["email"] : [])];
    const problems: string[] = [];
    for (const target of noticeTargets(accounts, preference, sendable)) {
      try {
        if (target.platform === "email") await this.#sendNoticeEmail(target.platformUserId, text);
        else await this.hub.deliverNotice(opts.markdown ? { markdown: text } : text, { channel: target.platform, thread: target.threadId! });
        return { web: true, messenger: target.platform, problems };
      } catch (err) {
        const problem = target.platform === "email" ? sendErrorText(err, this.emailSender()!) : `${channelLabel(target.platform)}: ${String(err)}`;
        console.warn("[notify] delivery failed", JSON.stringify({ platform: target.platform, problem }));
        this.hub.channelStore.noteSendError(target.platform, problem);
        problems.push(problem);
      }
    }
    return { web: true, messenger: null, problems };
  }

  /** Pilot's own address (where the owner's mail arrived), if mail can be sent from it. */
  emailSender(): string | null {
    return this.env.EMAIL ? (this.hub.channelStore.channelConfig().email?.address ?? null) : null;
  }

  /** Mail a notice to one of the owner's own addresses (linked or the account's; never anyone else). */
  async #sendNoticeEmail(to: string, text: string) {
    const from = this.emailSender();
    if (!from) throw new Error("No address to send from yet: email your assistant once first.");
    const name = await this.hub.assistantName();
    await this.env.EMAIL.send({
      from: { email: from, name },
      to,
      subject: noticeSubject(text, name),
      text: noticeBody(text, name),
    });
  }

  async setNoticePreference(preference: string): Promise<void> {
    if (!(NOTICE_PREFERENCES as readonly string[]).includes(preference)) throw new Error("Unknown option");
    await this.hub.channelStore.saveChannelConfig("notify", { preference });
  }

  /** Settings → Channels → "Send a test": shows where messages Pilot starts end up. */
  async sendTestNotice(): Promise<NoticeResult> {
    return this.notifyOwner(`Test message from ${await this.hub.assistantName()}: this is where messages I start will reach you.`);
  }
}
