import { and, desc, eq, getTableColumns, isNotNull, lt, sql } from "drizzle-orm";
import type { Database } from "./index";
import { randomToken, sha256Hex } from "./access-keys";
import { shares } from "./schema/app";

/** What a share link shows: text only, no tool calls, files or images. */
export interface SharedChat {
  title: string;
  assistant: string;
  startedAt: number;
  messages: { role: "user" | "assistant"; text: string }[];
  /** Older messages were left out to keep the copy under MAX_SHARE_BYTES. */
  truncated: boolean;
}

export interface ShareView {
  id: string;
  chatId: string;
  title: string;
  createdAt: number;
  expiresAt: number | null;
  views: number;
  lastViewedAt: number | null;
  messages: number;
}

export const MAX_SHARES = 100;
/** Bytes, not characters: D1 refuses rows over 2 MB, and most scripts take 2-4 bytes a character. */
export const MAX_SHARE_BYTES = 900_000;
export const SHARE_DAYS = [1, 7, 30] as const;
const DAY = 86_400_000;

const encoder = new TextEncoder();
const jsonBytes = (v: unknown) => encoder.encode(JSON.stringify(v)).byteLength;

/** Keep the newest turns that fit in MAX_SHARE_BYTES. */
export function fitSnapshot(chat: Omit<SharedChat, "truncated">): SharedChat {
  const messages = chat.messages.filter((m) => m.text.trim() && (m.role === "user" || m.role === "assistant"));
  let size = jsonBytes({ ...chat, messages: [] }) + 64;
  let start = messages.length;
  while (start > 0) {
    const next = jsonBytes(messages[start - 1]) + 1;
    if (size + next > MAX_SHARE_BYTES) break;
    size += next;
    start--;
  }
  return { ...chat, messages: messages.slice(start), truncated: start > 0 };
}

/** `days`: one of SHARE_DAYS, or null for a link that doesn't expire. */
export function shareExpiry(days: unknown, now = Date.now()): Date | null {
  if (days === null || days === undefined || days === 0) return null;
  if (!SHARE_DAYS.includes(days as (typeof SHARE_DAYS)[number])) throw new Error("Choose 1, 7 or 30 days, or no expiry.");
  return new Date(now + (days as number) * DAY);
}

const view = (r: Omit<typeof shares.$inferSelect, "snapshotJson" | "tokenHash" | "userId">, messages: number): ShareView => ({
  id: r.id,
  chatId: r.chatId,
  title: r.title,
  createdAt: r.createdAt.getTime(),
  expiresAt: r.expiresAt?.getTime() ?? null,
  views: r.views,
  lastViewedAt: r.lastViewedAt?.getTime() ?? null,
  messages,
});

/** Create a link. Returns the token once; only its hash is kept. Expired links are cleared first. */
export async function createShare(
  db: Database,
  input: { userId: string; chatId: string; snapshot: SharedChat; expiresAt: Date | null },
): Promise<{ token: string; share: ShareView }> {
  await db.delete(shares).where(and(eq(shares.userId, input.userId), isNotNull(shares.expiresAt), lt(shares.expiresAt, new Date())));
  const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(shares).where(eq(shares.userId, input.userId)) as [{ n: number }];
  if (n >= MAX_SHARES) throw new Error(`You have ${MAX_SHARES} share links. Revoke some in Settings → Shared links first.`);
  const token = randomToken(24);
  const row = {
    id: crypto.randomUUID(),
    userId: input.userId,
    tokenHash: await sha256Hex(token),
    chatId: input.chatId,
    title: input.snapshot.title.slice(0, 200) || "Chat",
    snapshotJson: JSON.stringify(input.snapshot),
    createdAt: new Date(),
    expiresAt: input.expiresAt,
    views: 0,
    lastViewedAt: null,
  };
  await db.insert(shares).values(row);
  return { token, share: view(row, input.snapshot.messages.length) };
}

export async function listShares(db: Database, userId: string, chatId?: string): Promise<ShareView[]> {
  // The copies themselves can be large, so only their message counts leave the database.
  const { snapshotJson, tokenHash: _token, userId: _user, ...columns } = getTableColumns(shares);
  const rows = await db
    .select({ ...columns, count: sql<number>`json_array_length(${snapshotJson}, '$.messages')` })
    .from(shares)
    .where(chatId ? and(eq(shares.userId, userId), eq(shares.chatId, chatId)) : eq(shares.userId, userId))
    .orderBy(desc(shares.createdAt));
  return rows.map((r) => view(r, r.count));
}

export async function revokeShare(db: Database, userId: string, id: string): Promise<boolean> {
  const r = await db.delete(shares).where(and(eq(shares.userId, userId), eq(shares.id, id))).returning({ id: shares.id });
  return r.length > 0;
}

/** Remove every link to a chat (the chat was deleted). */
export async function revokeChatShares(db: Database, userId: string, chatId: string): Promise<number> {
  const r = await db.delete(shares).where(and(eq(shares.userId, userId), eq(shares.chatId, chatId))).returning({ id: shares.id });
  return r.length;
}

/** The shared copy for a token, counting the view; null when unknown, revoked or expired. */
export async function openShare(db: Database, token: string): Promise<SharedChat | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = (await db.select().from(shares).where(eq(shares.tokenHash, await sha256Hex(token))).limit(1))[0];
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  await db
    .update(shares)
    .set({ views: sql`${shares.views} + 1`, lastViewedAt: new Date() })
    .where(eq(shares.id, row.id));
  return JSON.parse(row.snapshotJson) as SharedChat;
}


