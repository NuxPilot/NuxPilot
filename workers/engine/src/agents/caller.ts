import type { ContextConfig } from "agents/context";
import type { StepContext } from "@cloudflare/think";
import type { ToolSet, UIMessage } from "ai";
import { d1ReadOnly } from "../memory";
import { Chat } from "./chat";
import { partsText } from "./message-text";

const CALLER_PROMPT = `## Another app
The owner is talking to you from another app they connected to NuxPilot (through NuxPilot's API or its MCP server), named in the first message. Nobody can approve anything here, so tools that need approval are off. Answer as you would in a chat: lead with what matters and keep it short. Your memory is read-only in these conversations: if the owner wants something remembered, say they can tell you in NuxPilot.`;

export interface TokenCount {
  input: number;
  output: number;
}

/**
 * One request from another app (`api-<id>`): the OpenAI-compatible API or the MCP `ask` tool.
 * Gets the conversation the app sent, answers it in one turn, and is deleted afterwards. Works
 * unattended (like a scheduled task) without the browser, and reads memory without writing it.
 */
export class Caller extends Chat {
  protected override readonly unattended = true;
  override maxSteps = 15;
  readonly #tokens: TokenCount = { input: 0, output: 0 };

  override async onStepFinish(ctx: StepContext): Promise<void> {
    this.#tokens.input += ctx.usage.inputTokens ?? 0;
    this.#tokens.output += ctx.usage.outputTokens ?? 0;
    await super.onStepFinish(ctx);
  }

  override getSystemPrompt() {
    return `${super.getSystemPrompt()}\n\n${CALLER_PROMPT}`;
  }

  override configureContext(): ContextConfig[] {
    return super.configureContext().map((c) =>
      c.label === "memory" || c.label === "notes" ? { label: c.label, description: c.description, provider: d1ReadOnly(this.env, this.userId, c.label) } : c,
    );
  }

  override getTools(): ToolSet {
    const { browser: _browser, ...tools } = super.getTools();
    return tools;
  }

  /** Not a chat: nothing goes to the chat list. */
  override async onChatResponse(): Promise<void> {}

  /** The app's conversation so far (oldest first, last one the owner's), answered in one turn. */
  async answer(app: string, turns: { role: "user" | "assistant"; text: string }[]): Promise<{ status: string; text: string; error?: string; usage: TokenCount }> {
    const first = turns.findIndex((t) => t.role === "user");
    const messages: UIMessage[] = turns.map((t, i) => ({
      id: crypto.randomUUID(),
      role: t.role,
      parts: [{ type: "text", text: i === first ? `[From ${app}]\n${t.text}` : t.text }],
    }));
    const r = await this.saveMessages(messages);
    const answer = partsText(this.messages.findLast((m) => m.role === "assistant"));
    return { status: r.status, text: answer, usage: { ...this.#tokens }, ...(r.error ? { error: r.error } : {}) };
  }
}
