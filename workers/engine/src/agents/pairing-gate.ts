import { Agent } from "agents";
import type { StreamCallback } from "@cloudflare/think";
import type { MessengerEvent } from "@cloudflare/think/messengers";
import { formatCode, requestPairing } from "../channels/identity";
import { parentHub } from "./parent-hub";

/**
 * Messenger conversation target for senders who are not linked to a user.
 *
 * Think has no owner allow-list, so the hub's conversation resolver sends unknown senders here
 * instead of to a chat. This target never calls a model. In a direct message it hands out a
 * one-time pairing code; the owner links the account by entering that code in Settings →
 * Channels. Group chats get a fixed reply.
 */
export class PairingGate extends Agent<Env> {
  async chat(_userMessage: unknown, callback: StreamCallback): Promise<void> {
    await reply(callback, PRIVATE);
  }

  async chatWithMessengerContext(_userMessage: unknown, callback: StreamCallback, context: MessengerEvent): Promise<void> {
    await reply(callback, await this.#text(context));
  }

  async #text(context: MessengerEvent): Promise<string> {
    if (!context.thread.isDirectMessage) return "I only answer direct messages.";
    // Think hands targets a serialized copy of the event, which keeps the sender only under
    // `message.author` (the top-level `author` is dropped). Read either.
    const author = context.author ?? context.message?.author;
    if (!author?.userId) return PRIVATE;
    try {
      const result = await requestPairing(this.env, {
        platform: context.messengerId,
        platformUserId: author.userId,
        display: await this.#name(context.messengerId, author),
        threadId: context.thread.id,
      });
      if ("limited" in result) return `${PRIVATE} Too many link requests are waiting right now; try again later.`;
      return (
        `${PRIVATE} To link this account, the owner enters this code in NuxPilot → Settings → Channels:\n\n` +
        `${formatCode(result.code)}\n\nIt expires in an hour.`
      );
    } catch (err) {
      console.error("[pairing] request failed", err);
      return PRIVATE;
    }
  }

  /** Messenger gives only the account's number: the hub can ask Meta for the name. */
  async #name(platform: string, author: { userId: string; fullName?: string; userName?: string }): Promise<string | undefined> {
    const given = author.fullName || author.userName;
    if (platform !== "messenger" || (given && given !== author.userId)) return given || undefined;
    return (await (await parentHub(this)).accountName(platform, author.userId).catch(() => null)) ?? given;
  }

  cancelChat(): boolean {
    return false;
  }
}

const PRIVATE = "Hi! This assistant is private.";

async function reply(callback: StreamCallback, text: string) {
  const requestId = crypto.randomUUID();
  const id = `pairing-${requestId}`;
  await callback.onStart({ requestId });
  await callback.onEvent(JSON.stringify({ type: "text-start", id }));
  await callback.onEvent(JSON.stringify({ type: "text-delta", id, delta: text }));
  await callback.onEvent(JSON.stringify({ type: "text-end", id }));
  await callback.onDone();
}
