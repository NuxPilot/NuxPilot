import type { ChatResponseResult } from "@cloudflare/think";
import { Chat } from "./chat";
import { parentHub } from "./parent-hub";

const MISSION_PROMPT = `## Scheduled task
You are carrying out a task the owner scheduled earlier. They are not watching: do not ask questions or wait for approval. Your reply is delivered to them automatically (in the web app, and by email or a messaging app as they chose), so never try to send it yourself, even if the task says to email or message it. Do the work, then reply with only the result: lead with what matters, keep it short, and use simple paragraphs and lists (no tables), because it may be read in a messaging app. If something blocks you, say what and stop. Never buy, book, post, send messages or change accounts unless the task says exactly that.
Earlier runs of this task are above in this conversation: build on them (for example, say what changed since last time) instead of repeating them.`;

/**
 * A scheduled task's own conversation (facet `task-<id>` of the hub). Runs one turn per
 * occurrence with nobody watching, and stays out of the chat list.
 */
export class Mission extends Chat {
  protected override readonly unattended = true;

  override getSystemPrompt() {
    return `${super.getSystemPrompt()}\n\n${MISSION_PROMPT}`;
  }

  /** The task this mission belongs to (facet name `task-<id>`). */
  get taskId(): string {
    return this.name.replace(/^task-/, "");
  }

  /**
   * Start one occurrence and return at once: the turn is a durable submission, so a schedule
   * callback never waits on a model (that would hold up every other schedule on the hub). The
   * answer goes back to the hub from `onChatResponse`.
   */
  async startOccurrence(instructions: string, key: string): Promise<boolean> {
    // The note travels with every run: a mission's system prompt is fixed at its first turn (for
    // the prompt cache), so this is where a change of wording reaches older missions too.
    const input =
      `${instructions}\n\n---\nScheduled run, ${new Date().toISOString()}. ` +
      "Reply with the result only: it is delivered to the owner automatically, so do not try to email or message it yourself.";
    const r = await this.runTurn({ mode: "submit", input, idempotencyKey: key });
    return r.accepted;
  }

  /** Missions are not chats (they stay out of the sidebar): the answer is handed to the hub instead. */
  override async onChatResponse(result: ChatResponseResult): Promise<void> {
    if (result.continuation) return;
    const text = ((result.message?.parts ?? []) as Array<{ type: string; text?: string }>)
      .filter((p) => p.type === "text")
      .map((p) => p.text ?? "")
      .join("")
      .trim();
    const ok = result.status === "completed";
    const hub = await parentHub(this);
    await hub.finishTask(
      this.taskId,
      ok ? "ok" : "error",
      ok ? text || "(The task finished without a reply.)" : result.error || `The run ended as "${result.status}".`,
    );
  }
}
