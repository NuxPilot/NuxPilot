import type { ContextConfig } from "agents/context";
import type { ToolSet } from "ai";
import { d1ReadOnly } from "../memory";
import { Chat } from "./chat";
import { partsText } from "./message-text";

const HELPER_PROMPT = `## Helper
You are doing one piece of work handed to you by the main assistant, which will use your answer when it replies to the owner. Nobody is watching: never ask questions or wait for approval. Do the task with your tools, then reply with only the result: what you found (with links to sources), numbers, or what you wrote and where. Keep it short and concrete. If something blocked you, say what.`;

/**
 * A helper (`helper-<id>`): one task from a chat's `delegate` tool, run by the hub, deleted when
 * done. It works unattended with the chat's tools minus the browser, connectors, scheduling and
 * delegation, and reads memory without writing it.
 */
export class Helper extends Chat {
  protected override readonly unattended = true;
  override maxSteps = 15;

  override getSystemPrompt() {
    return `${super.getSystemPrompt()}\n\n${HELPER_PROMPT}`;
  }

  override configureContext(): ContextConfig[] {
    // Memory and notes as read-only copies: what a helper read must not land in memory.
    return super.configureContext().map((c) =>
      c.label === "memory" || c.label === "notes" ? { label: c.label, description: c.description, provider: d1ReadOnly(this.env, this.userId, c.label) } : c,
    );
  }

  override getTools(): ToolSet {
    const { browser: _browser, ...tools } = super.getTools();
    return tools;
  }

  override async mcpTools() {
    return {};
  }

  /** Not a chat: nothing goes to the chat list. */
  override async onChatResponse(): Promise<void> {}

  /** Run the task as one turn and return the answer. */
  async runTask(task: string): Promise<{ status: string; text: string; error?: string }> {
    const r = await this.saveMessages([{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: task }] }]);
    const answer = partsText(this.messages.findLast((m) => m.role === "assistant"));
    return { status: r.status, text: answer, ...(r.error ? { error: r.error } : {}) };
  }
}
