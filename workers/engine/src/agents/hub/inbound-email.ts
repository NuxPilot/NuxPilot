import type { MessengerEvent } from "@cloudflare/think/messengers";
import type { AgentEmail } from "agents/email";
import PostalMime from "postal-mime";
import { collectText } from "../../channels/collect";
import { buildReply, htmlToText, isAutomated, type MailHeader, safeAttachmentName, soleSender, stripQuoted, verifySender } from "../../channels/email";
import { accountEmail, findIdentity, linkDirect, normalizeEmail, touchIdentity } from "../../channels/identity";
import { Chat } from "../chat";
import { MAIN_CHAT_ID } from "./types";
import { HubService } from "./service";

/** Mail from the owner: checked, answered in the main chat, attachments saved. */
export class InboundEmail extends HubService {
  /**
   * Mail from Cloudflare Email Routing (engine `email()` → `routeAgentEmail` → here). Only a
   * verified sender who is this user (their account address or a linked one) gets a turn, in the
   * main chat; the answer goes back with `reply()`, threaded under their message. Anything else
   * is refused at SMTP time, so nothing bounces to a forged address.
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
    let identity = await findIdentity(this.env, "email", from);
    if (!identity && from === (await accountEmail(this.env, this.hub.name))) {
      // The account address is the owner's by definition: record it like a linked one, so its
      // last mail time counts when choosing where messages Pilot starts go.
      const linked = await linkDirect(this.env, this.hub.name, { platform: "email", platformUserId: from, display: from });
      if (linked.ok) identity = linked.identity;
    }
    const allowed = identity?.userId === this.hub.name;
    if (!allowed) {
      console.warn("[email] sender not linked", JSON.stringify({ from }));
      await email.setReject("This address does not accept mail from you.");
      return;
    }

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
    if (identity) await touchIdentity(this.env, identity.id, context.thread.id);
    await this.hub.channelStore.saveChannelConfig("email", { address: normalizeEmail(email.to), lastInboundAt: String(Date.now()) });

    const text = collected.text().trim() || collected.error() || "Sorry, I couldn't produce a reply. Please try again.";
    await email.reply({
      from: email.to,
      to: email.from,
      raw: buildReply({
        from: email.to,
        fromName: await this.hub.assistantName(),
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
