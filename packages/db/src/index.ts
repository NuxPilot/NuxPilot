import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { DEFAULT_ASSISTANT_NAME } from "@nuxpilot/shared";
import * as schema from "./schema";

export { schema };
export type Database = ReturnType<typeof createDb>;

/** Create a Drizzle client per request/invocation (D1 bindings are request-scoped). */
export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export const SETTINGS = {
  ownerUserId: "owner_user_id",
  signupOpen: "signup_open",
  onboardingComplete: "onboarding_complete",
} as const;

export { DEFAULT_ASSISTANT_NAME };

/** Settings key holding one owner's assistant name. */
export const assistantNameKey = (userId: string) => `assistant_name:${userId}`;

/**
 * A usable assistant name, or null. Letters (any script), digits, spaces and . ' - only,
 * 1–32 characters: it goes into prompts, email sender names and channel bot names.
 */
export function cleanAssistantName(raw: unknown): string | null {
  if (typeof raw !== "string" || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(raw.trim())) return null; // no line breaks or hidden characters
  const name = raw.normalize("NFC").replace(/ +/g, " ").trim();
  if (name.length < 1 || name.length > 32) return null;
  return /^[\p{L}\p{N}][\p{L}\p{N} .'-]*$/u.test(name) ? name : null;
}

/** The owner's assistant name, or the default. */
export async function getAssistantName(db: Database, userId: string): Promise<string> {
  const row = await db.query.settings.findFirst({ where: eq(schema.settings.key, assistantNameKey(userId)) });
  if (!row) return DEFAULT_ASSISTANT_NAME;
  try {
    return cleanAssistantName(JSON.parse(row.valueJson)) ?? DEFAULT_ASSISTANT_NAME;
  } catch {
    return DEFAULT_ASSISTANT_NAME;
  }
}

/** The memory blocks the assistant may write, and what the owner sees them as. */
export const MEMORY_LABELS = ["memory", "notes"] as const;
export type MemoryLabel = (typeof MEMORY_LABELS)[number];
const HISTORY_KEEP = 200;

/**
 * Change a memory block and record the new version in `memory_history`, in one place for the
 * assistant (engine) and the owner (web). No-op when the text is unchanged. The first change of
 * a block also records the text before it, even when that was empty, so that change can be shown
 * and undone like any other. Returns false when nothing changed.
 */
export async function writeMemoryBlock(
  db: Database,
  input: { userId: string; label: string; content: string; actor: "model" | "owner" | "restore"; chatId?: string | null },
): Promise<boolean> {
  const where = and(eq(schema.memoryBlocks.userId, input.userId), eq(schema.memoryBlocks.label, input.label));
  const before = await db.query.memoryBlocks.findFirst({ where });
  if ((before?.content ?? "") === input.content) return false;
  const values = { content: input.content, updatedBy: input.actor === "model" ? "model" : "owner", updatedAt: new Date() };
  const historyOf = and(eq(schema.memoryHistory.userId, input.userId), eq(schema.memoryHistory.label, input.label));
  const newest = await db.query.memoryHistory.findFirst({ where: historyOf, columns: { createdAt: true }, orderBy: desc(schema.memoryHistory.createdAt) });
  const hasHistory = Boolean(newest);
  // Strictly after the previous version, so two changes in one millisecond keep their order.
  const now = Math.max(Date.now(), (newest?.createdAt.getTime() ?? 0) + 1);
  const version = { userId: input.userId, label: input.label };
  // One transaction: a block never changes without its version being kept.
  await db.batch([
    db
      .insert(schema.memoryBlocks)
      .values({ ...version, ...values })
      .onConflictDoUpdate({ target: [schema.memoryBlocks.userId, schema.memoryBlocks.label], set: values }),
    ...(!hasHistory
      ? [
          db.insert(schema.memoryHistory).values({
            ...version,
            id: crypto.randomUUID(),
            content: before?.content ?? "",
            actor: before?.updatedBy === "owner" ? "owner" : "model",
            createdAt: before?.updatedAt ?? new Date(now - 1),
          }),
        ]
      : []),
    db.insert(schema.memoryHistory).values({
      ...version,
      id: crypto.randomUUID(),
      content: input.content,
      actor: input.actor,
      chatId: input.chatId ?? null,
      createdAt: new Date(now),
    }),
  ]);
  // Keep the newest versions only.
  const old = await db
    .select({ id: schema.memoryHistory.id })
    .from(schema.memoryHistory)
    .where(historyOf)
    .orderBy(desc(schema.memoryHistory.createdAt))
    .limit(100)
    .offset(HISTORY_KEEP);
  if (old.length) await db.delete(schema.memoryHistory).where(inArray(schema.memoryHistory.id, old.map((r) => r.id)));
  return true;
}

/** Versions of the owner's memory blocks, newest first, each with the text before it (for a diff). */
export async function memoryTimeline(db: Database, userId: string, limit = 50) {
  const h = schema.memoryHistory;
  const rows = await db
    .select({
      id: h.id,
      label: h.label,
      actor: h.actor,
      chatId: h.chatId,
      at: h.createdAt,
      content: h.content,
      previous: sql<string | null>`lag(${h.content}) over (partition by ${h.label} order by ${h.createdAt})`,
    })
    .from(h)
    .where(and(eq(h.userId, userId), inArray(h.label, [...MEMORY_LABELS])))
    .orderBy(desc(h.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ...r, at: r.at.getTime() }));
}

export * from "./audit";
export * from "./tool-rules";
export * from "./access-keys";
export * from "./shares";
export * from "./usage";
