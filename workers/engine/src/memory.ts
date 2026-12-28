import { createDb, schema, writeMemoryBlock } from "@nuxpilot/db";
import type { ContextProvider, WritableContextProvider } from "agents/context";
import { and, eq } from "drizzle-orm";

/**
 * A context block stored in D1 `memory_blocks`, so every chat and channel of the user shares it
 * and the owner can edit it in Settings. Writes by the model (`set_context`) land here directly,
 * each one also kept as a version in `memory_history`.
 * Edits made in the UI reach a running chat at its next prompt rebuild (after compaction or a
 * history clear): Think keeps the cached prompt prefix stable in between.
 */
export class D1BlockProvider implements WritableContextProvider {
  constructor(
    private readonly env: Env,
    private readonly userId: string,
    private readonly label: string,
    /** The chat writing, for the memory timeline. */
    private readonly chatId: string | null = null,
  ) {}

  async get(): Promise<string | null> {
    const row = await createDb(this.env.DB).query.memoryBlocks.findFirst({
      where: and(eq(schema.memoryBlocks.userId, this.userId), eq(schema.memoryBlocks.label, this.label)),
    });
    return row?.content || null;
  }

  /** Every write is kept as a version (Learned page → Memory changes), so it can be undone. */
  async set(content: string): Promise<void> {
    await writeMemoryBlock(createDb(this.env.DB), { userId: this.userId, label: this.label, content, actor: "model", chatId: this.chatId });
  }
}

/** Read-only view of a D1 block (owner-written, e.g. custom instructions). */
export function d1ReadOnly(env: Env, userId: string, label: string): ContextProvider {
  const inner = new D1BlockProvider(env, userId, label);
  return { get: () => inner.get() };
}

/** Is this fact already a line of the block? Whole lines only: "likes tea" is not "dislikes tea". */
export function hasFact(block: string, fact: string): boolean {
  const plain = (line: string) => line.replace(/^\s*[-*•]\s+/, "").replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();
  return block.split("\n").some((line) => plain(line) === plain(fact));
}
