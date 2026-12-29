import type { MessengerEvent } from "@cloudflare/think/messengers";
import type { AgentEmail } from "agents/email";
import PostalMime, { type Email } from "postal-mime";
import { collectText } from "../../channels/collect";
import { buildReply, htmlToText, isAutomated, MAX_MAIL_AGE_MS, type MailHeader, notMeantForUs, replySubject, safeAttachmentName, sendErrorText, soleSender, stripQuoted, subjectCode, verifySender } from "../../channels/email";
import { accountEmail, confirmEmail, findIdentity, linkDirect, normalizeEmail, touchIdentity } from "../../channels/identity";
import { Chat } from "../chat";
import { MAIN_CHAT_ID } from "./types";
import { HubService } from "./service";

/** Mail from the owner: checked, answered in the main chat, attachments saved. */
export class InboundEmail extends HubService {
  /**
   * Mail from Cloudflare Email Routing (engine `email()` → `routeAgentEmail` → here). Only a
   * verified sender who is this user (their account address or a linked one) gets a turn, in the
   * main chat; the answer goes back threaded under their message, and only ever to that address.
   * Anything else is refused at SMTP time, so nothing bounces to a forged address.
   */
  async onEmail(email: AgentEmail): Promise<void> {
    const parsed = await PostalMime.parse(await email.getRaw());
    const headers = parsed.headers as MailHeader[];
    if (isAutomated(headers)) return; // Never answer auto-replies, lists or bounces.

    const sender = soleSender(headers);
    const from = normalizeEmail(sender ?? "");
    const verdict = sender ? verifySender(headers, from) : { ok: false as const, reason: "no single sender address" };
    if (!verdict.ok) {
      console.warn("[email] unverified sender", JSON.stringify({ from, reason: verdict.reason }));
      await email.setReject("Sender could not be verified."); // over RPC: must be awaited
      return;
    }
    const unwanted = notMeantForUs(headers, email.to);
    if (unwanted) {
      console.warn("[email] refused", JSON.stringify({ from, reason: unwanted }));
      await email.setReject("Write to this address directly: put it in To, and send a new message.");
      return;
    }
    let identity = await findIdentity(this.env, "email", from);
    if (!identity && from === (await accountEmail(this.env, this.hub.name))) {
      // The account address is the owner's by definition: record it like a linked one, so its
      // last mail time counts when choosing where messages Pilot starts go.
      const linked = await linkDirect(this.env, this.hub.name, { platform: "email", platformUserId: from, display: from });
      if (linked.ok) identity = linked.identity;
    }
    const allowed = identity?.userId === this.hub.name;
    if (!allowed) {
      if (await this.#confirmAddress(email, from, parsed.subject, parsed.messageId)) return;
      console.warn("[email] sender not linked", JSON.stringify({ from }));
      await email.setReject("This address does not accept mail from you.");
      return;
    }

    // The envelope sender isn't what was verified: with another one there, `reply()` would answer
    // someone else. Then the answer goes out as a mail of its own, which needs Email Sending.
    const direct = normalizeEmail(email.from) === from;
    if (!direct && !this.env.EMAIL) {
      await email.setReject("The sender and the From address don't match.");
      return;
    }
    const mailId = parsed.messageId ?? `${parsed.date}|${parsed.subject}`;
    if (!this.#firstTime(`${from}|${mailId}`)) {
      console.warn("[email] already handled", JSON.stringify({ from }));
      return;
    }
    try {
      await this.#answer(email, parsed, { from, direct, identityId: identity?.id });
    } catch (err) {
      this.#forget(`${from}|${mailId}`); // the mail server tries again
      throw err;
    }
  }

  /** Notes a mail as handled; false when it was before. Older ones are refused by their date. */
  #firstTime(id: string): boolean {
    this.hub.sql`CREATE TABLE IF NOT EXISTS email_seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`;
    this.hub.sql`DELETE FROM email_seen WHERE at < ${Date.now() - 2 * MAX_MAIL_AGE_MS}`;
    return this.hub.sql<{ id: string }>`INSERT INTO email_seen (id, at) VALUES (${id}, ${Date.now()}) ON CONFLICT(id) DO NOTHING RETURNING id`.length > 0;
  }

  #forget(id: string) {
    this.hub.sql`DELETE FROM email_seen WHERE id = ${id}`;
  }

  /** Mail from an address the owner is adding, with its code in the subject: the address is theirs. */
  async #confirmAddress(email: AgentEmail, from: string, subject: string | undefined, messageId: string | undefined): Promise<boolean> {
    const code = subjectCode(subject);
    if (!code || normalizeEmail(email.from) !== from || !(await confirmEmail(this.env, this.hub.name, from, code))) return false;
    await this.hub.audit("channel.linked", "email", { account: from });
    const fromName = await this.hub.assistantName();
    await email.reply({
      from: email.to,
      to: email.from,
      raw: buildReply({ from: email.to, fromName, to: from, subject, messageId, references: undefined, text: `Done: you can now email ${fromName} from ${from}.` }),
    });
    return true;
  }

  async #answer(email: AgentEmail, parsed: Email, { from, direct, identityId }: { from: string; direct: boolean; identityId?: string }): Promise<void> {
    const headers = parsed.headers as MailHeader[];
    const saved = await this.#saveAttachments(parsed.attachments ?? []);
    const body = stripQuoted(parsed.text ?? htmlToText(parsed.html ?? "")).slice(0, 20_000);
    const prompt = [
      `Subject: ${parsed.subject ?? "(none)"}`,
      "",
      body || "(no text)",
      ...(saved.length ? ["", "Attached (saved to the workspace):", ...saved.map((p) => `- ${p}`)] : []),
    ].join("\n");

    const context = {
      kind: "message",
      messengerId: "email",
      provider: "email",
      capabilities: { canStream: false, supportsAttachments: true },
      author: { userId: from, fullName: parsed.from?.name || undefined, isBot: false },
      thread: { id: `email:${from}`, providerThreadId: parsed.messageId ?? from, isDirectMessage: true, title: parsed.subject },
    } as unknown as MessengerEvent;

    await this.hub.ensureMain();
    const chat = await this.hub.subAgent(Chat, MAIN_CHAT_ID);
    const collected = collectText();
    await chat.chatWithMessengerContext(prompt, collected.callback, context);
    if (identityId) await touchIdentity(this.env, identityId, context.thread.id);
    await this.hub.channelStore.saveChannelConfig("email", { address: normalizeEmail(email.to), lastInboundAt: String(Date.now()) });

    const text = collected.text().trim() || collected.error() || "Sorry, I couldn't produce a reply. Please try again.";
    const fromName = await this.hub.assistantName();
    if (!direct) {
      const headersOut = parsed.messageId ? { headers: { "In-Reply-To": parsed.messageId, References: parsed.messageId } } : {};
      await this.env.EMAIL.send({ from: { email: email.to, name: fromName }, to: from, subject: replySubject(parsed.subject), text, ...headersOut })
        .catch((err: unknown) => this.hub.channelStore.noteSendError("email", sendErrorText(err, email.to)));
      return;
    }
    await email.reply({
      from: email.to,
      to: email.from,
      raw: buildReply({
        from: email.to,
        fromName,
        to: from,
        subject: parsed.subject,
        messageId: parsed.messageId,
        references: headers.find((h) => h.key === "references")?.value,
        text,
      }),
    });
  }

  /** Email attachments go to /workspace/uploads/email/<date>/, like files uploaded in the web chat. */
  async #saveAttachments(attachments: { filename?: string | null; content: ArrayBuffer | Uint8Array | string }[]): Promise<string[]> {
    const dir = `/workspace/uploads/email/${new Date().toISOString().slice(0, 10)}`;
    const saved: string[] = [];
    for (const [i, a] of attachments.slice(0, 10).entries()) {
      const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
      if (bytes.byteLength > 25 * 1024 * 1024) continue;
      const path = `${dir}/${safeAttachmentName(a.filename, i)}`;
      await this.hub.files.write(path, bytes);
      saved.push(path);
    }
    return saved;
  }
}
