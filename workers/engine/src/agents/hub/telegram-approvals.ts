import { approvalPrompt } from "@nuxpilot/shared";
import type { MessengerEvent } from "@cloudflare/think/messengers";
import { collectText } from "../../channels/collect";
import { editMessageText, sendMessage, telegramChatId } from "../../channels/telegram";
import { Chat } from "../chat";
import { STOPPED_NOTE } from "../message-text";
import { MAIN_CHAT_ID } from "./types";
import { HubService } from "./service";

/** Telegram takes 4096 characters a message. Everything the owner approves is shown, over a few if need be. */
const PART_CHARS = 3500;
const MAX_PARTS = 5;

interface ApprovalRow {
  id: string;
  chat_id: string;
  thread_id: string;
  server_id: string;
  server_name: string;
  tool: string;
  args_json: string;
  status: string;
  message_id: number | null;
  created_at: number;
}

/** Connector calls that wait for the owner's Approve/Deny in Telegram. */
export class TelegramApprovals extends HubService {
  static readonly APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

  #approvalsTable() {
    this.hub.sql`CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id TEXT NOT NULL,
             server_id TEXT NOT NULL, server_name TEXT NOT NULL, tool TEXT NOT NULL, args_json TEXT NOT NULL,
             status TEXT NOT NULL, message_id INTEGER, created_at INTEGER NOT NULL, decided_at INTEGER)`;
  }

  /**
   * A connector tool that needs approval, called on a Telegram turn: store the call exactly as the
   * model made it, and ask the owner with Approve/Deny buttons. Nothing runs until they press
   * one; the arguments can't change after this. Returns what the model is told.
   */
  async parkApproval(call: { chatId: string; threadId: string; serverId: string; serverName: string; tool: string; args: Record<string, unknown> }): Promise<string> {
    const telegram = this.hub.channelStore.telegramSettings();
    const chatId = telegramChatId(call.threadId);
    if (!telegram || !chatId) return "Approval can't be asked for here. Suggest the owner does this in the NuxPilot web app.";
    const shown = JSON.stringify(call.args ?? {}, null, 2);
    if (shown.length > PART_CHARS * MAX_PARTS) {
      return "Not run: this call is too long to show in full in Telegram, and the owner must see all of what they approve. Make it shorter, or suggest they ask for it in the NuxPilot web app.";
    }
    this.#approvalsTable();
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    const argsJson = JSON.stringify(call.args ?? {});
    this.hub.sql`INSERT INTO approvals (id, chat_id, thread_id, server_id, server_name, tool, args_json, status, created_at)
             VALUES (${id}, ${call.chatId}, ${call.threadId}, ${call.serverId}, ${call.serverName}, ${call.tool}, ${argsJson}, 'pending', ${Date.now()})`;
    const parts: string[] = [];
    for (let i = 0; i < shown.length; i += PART_CHARS) parts.push(shown.slice(i, i + PART_CHARS));
    const last = parts.pop()!;
    const heading = `${await this.hub.assistantName()} wants to use ${call.serverName} → ${call.tool}`;
    const text = [parts.length ? `${heading} (part ${parts.length + 1} of ${parts.length + 1}, the end):` : `${heading}:`, last, "", "Approve it?"].join("\n");
    try {
      // The buttons come last, under the end of what they are for.
      for (const [i, part] of parts.entries()) await sendMessage(telegram.token, chatId, `${heading} (part ${i + 1} of ${parts.length + 1}):\n${part}`);
      const messageId = await sendMessage(telegram.token, chatId, text, [
        { text: "✅ Approve", callback_data: `apv:${id}:y` },
        { text: "✖️ Deny", callback_data: `apv:${id}:n` },
      ]);
      this.hub.sql`UPDATE approvals SET message_id = ${messageId} WHERE id = ${id}`;
    } catch (err) {
      this.hub.sql`UPDATE approvals SET status = 'failed' WHERE id = ${id}`;
      return `Couldn't send the approval buttons (${err instanceof Error ? err.message : String(err)}). Suggest the owner does this in the NuxPilot web app.`;
    }
    return (
      "Not run yet: the owner has been sent Approve/Deny buttons in Telegram for exactly this call. Don't call it again. " +
      "In one short sentence, tell them what you asked to do and why. When they decide, you'll get the outcome and can carry on."
    );
  }

  /** The owner pressed Approve or Deny. Runs once; a second press, or one after 24 hours, does nothing. */
  async decideApproval(id: string, approved: boolean): Promise<{ toast: string }> {
    this.#approvalsTable();
    const row = this.hub.sql<ApprovalRow>`SELECT * FROM approvals WHERE id = ${id}`[0];
    if (!row) return { toast: "That request is gone." };
    if (row.status !== "pending") return { toast: `Already ${row.status}.` };
    const expired = Date.now() - row.created_at > TelegramApprovals.APPROVAL_TTL_MS;
    const status = expired ? "expired" : approved ? "approved" : "denied";
    this.hub.sql`UPDATE approvals SET status = ${status}, decided_at = ${Date.now()} WHERE id = ${id} AND status = 'pending'`;
    const telegram = this.hub.channelStore.telegramSettings();
    const chatId = telegramChatId(row.thread_id);
    if (telegram && chatId && row.message_id) {
      const label = { approved: "✅ Approved", denied: "✖️ Denied", expired: "⌛ Expired (older than 24 hours): ask again if you still want it" }[status];
      await editMessageText(telegram.token, chatId, row.message_id, `${row.server_name} → ${row.tool}\n${label}`).catch(() => {});
    }
    if (expired) return { toast: "Expired." };
    // The tool and the follow-up turn run after the webhook has been answered.
    await this.hub.schedule(1, "continueApproval", { id }, { idempotent: true });
    return { toast: approved ? "Approved" : "Denied" };
  }

  /** After a decision: run the approved call, then let the chat carry on and reply in Telegram. */
  async continueApproval({ id }: { id: string }): Promise<void> {
    this.#approvalsTable();
    const row = this.hub.sql<ApprovalRow>`SELECT * FROM approvals WHERE id = ${id}`[0];
    if (!row || (row.status !== "approved" && row.status !== "denied")) return;
    // Claim it first, so a retry never runs the tool twice.
    const next = row.status === "approved" ? "done" : "denied-told";
    if (!this.hub.sql<{ id: string }>`UPDATE approvals SET status = ${next} WHERE id = ${id} AND status = ${row.status} RETURNING id`.length) return;

    const call = `${row.server_name} → ${row.tool}`;
    let prompt: string;
    if (row.status === "approved") {
      const result = await this.hub.callMcpTool(row.server_id, row.tool, JSON.parse(row.args_json) as Record<string, unknown>);
      const text = result.text.length > 40_000 ? `${result.text.slice(0, 40_000)}\n…[truncated]` : result.text;
      prompt = approvalPrompt({ approved: true, call, output: text, failed: result.isError });
    } else {
      prompt = approvalPrompt({ approved: false, call });
    }
    const context = {
      kind: "message",
      messengerId: "telegram",
      provider: "telegram",
      capabilities: { canStream: false },
      thread: { id: row.thread_id, providerThreadId: row.thread_id, isDirectMessage: true },
    } as unknown as MessengerEvent;
    const chat = await this.hub.subAgent(Chat, this.hub.reflection.chatIds().has(row.chat_id) ? row.chat_id : MAIN_CHAT_ID);
    const collected = collectText();
    await chat.chatWithMessengerContext(prompt, collected.callback, context);
    const reply = collected.text().trim() || collected.error();
    // As Markdown, like every other reply, so Telegram shows bold text and links.
    if (reply && reply !== STOPPED_NOTE) await this.hub.deliverNotice({ markdown: reply }, { channel: "telegram", thread: row.thread_id }).catch((err) => this.hub.channelStore.noteSendError("telegram", String(err)));
  }
}
