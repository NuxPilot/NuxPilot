import { createDb, createShare, fitSnapshot, listShares, revokeShare, shareExpiry, type ShareView, writeAudit } from "@nuxpilot/db";
import { messageText } from "../../export/documents";
import { Chat } from "../chat";
import { MAIN_CHAT_ID } from "./types";
import { HubService } from "./service";

/** Share links: a frozen, read-only copy of a chat's text at /s/<token>. */
export class ChatShares extends HubService {
  /**
   * Make a share link for a chat: a copy of the user and assistant text as it is now (no tool
   * calls, files or images). Later messages are not added. `days`: 1, 7, 30 or null (no expiry).
   * The token is returned once; the web app turns it into `<origin>/s/<token>`.
   */
  async shareChat(chatId: string, days: number | null): Promise<{ token: string; share: ShareView }> {
    if (!this.hub.hasSubAgent(Chat, chatId)) throw new Error("That chat no longer exists.");
    const expiresAt = shareExpiry(days);
    const meta = this.hub.sql<{ title: string; created_at: number }>`SELECT title, created_at FROM chat_meta WHERE id = ${chatId}`[0];
    const messages = (await (await this.hub.subAgent(Chat, chatId)).getMessages()).flatMap((m) => {
      const role = (m as { role?: string }).role;
      const text = messageText(m);
      return text && (role === "user" || role === "assistant") ? [{ role: role as "user" | "assistant", text }] : [];
    });
    if (!messages.length) throw new Error("There's nothing in this chat to share yet.");
    const snapshot = fitSnapshot({
      title: meta?.title ?? (chatId === MAIN_CHAT_ID ? "Main" : "Chat"),
      assistant: await this.hub.assistantName(),
      startedAt: meta?.created_at ?? Date.now(),
      messages,
    });
    const db = createDb(this.env.DB);
    const out = await createShare(db, { userId: this.hub.name, chatId, snapshot, expiresAt });
    await this.#auditShare(db, "share.create", out.share.id, { chatId, messages: snapshot.messages.length, expiresAt: out.share.expiresAt });
    return out;
  }

  /** The owner's share links, newest first; only one chat's when `chatId` is given. */
  async listShares(chatId?: string): Promise<ShareView[]> {
    return listShares(createDb(this.env.DB), this.hub.name, chatId || undefined);
  }

  async revokeShare(id: string): Promise<boolean> {
    const db = createDb(this.env.DB);
    const done = await revokeShare(db, this.hub.name, String(id));
    if (done) await this.#auditShare(db, "share.revoke", String(id), {});
    return done;
  }

  #auditShare(db: ReturnType<typeof createDb>, action: string, target: string, detail: object) {
    return writeAudit(db, { userId: this.hub.name, action, target, detail: detail })
      .catch((err) => console.warn("[shares] audit", String(err)));
  }
}
