import { Agent } from "agents";
import type { StreamCallback } from "@cloudflare/think";
import type { MessengerEvent } from "@cloudflare/think/messengers";
import { parentHub } from "./parent-hub";

/**
 * Messenger conversation target for the owner's chat commands (/new, /status, ...), and
 * for everything that waited together with one. It calls no model itself: the hub answers
 * (MessengerCommands.answerBurst), handing any questions among them to Main.
 */
export class CommandDesk extends Agent<Env> {
  async chat(_userMessage: unknown, callback: StreamCallback): Promise<void> {
    await reply(callback, "Send /help to see the commands.");
  }

  async chatWithMessengerContext(_userMessage: unknown, callback: StreamCallback, context: MessengerEvent): Promise<void> {
    await (await parentHub(this)).answerMessengerBurst(context, callback);
  }

  cancelChat(): boolean {
    return false;
  }
}

async function reply(callback: StreamCallback, text: string) {
  const requestId = crypto.randomUUID();
  const id = `command-${requestId}`;
  await callback.onStart({ requestId });
  await callback.onEvent(JSON.stringify({ type: "text-start", id }));
  await callback.onEvent(JSON.stringify({ type: "text-delta", id, delta: text }));
  await callback.onEvent(JSON.stringify({ type: "text-end", id }));
  await callback.onDone();
}
