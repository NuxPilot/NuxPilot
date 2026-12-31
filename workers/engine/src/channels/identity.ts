import { createDb, schema } from "@nuxpilot/db";
import { and, desc, eq, gt, inArray, lte, ne } from "drizzle-orm";

/**
 * Who may talk to the assistant over a messenger. Only accounts linked to a user get a turn.
 * A stranger gets a one-time code instead; the owner links the account by entering that code in
 * Settings → Channels, which proves the owner can see that account's chat.
 */

export const PAIRING_TTL_MS = 60 * 60 * 1000;
/**
 * Pending requests kept for each app. When there are more, the oldest go: a flood of strangers can
 * neither fill the table nor keep the owner from getting a code.
 */
export const MAX_PENDING = 100;
/** How many of them Settings lists, newest first. */
const LISTED = 10;

export interface Sender {
  platform: string;
  platformUserId: string;
  display?: string;
  threadId?: string;
}

export interface LinkedIdentity {
  id: string;
  userId: string;
  platform: string;
  platformUserId: string;
  display: string | null;
  threadId: string | null;
  lastInboundAt: number | null;
  verifiedAt: number;
}

const toLinked = (r: typeof schema.channelIdentities.$inferSelect): LinkedIdentity => ({
  ...r,
  lastInboundAt: r.lastInboundAt ? r.lastInboundAt.getTime() : null,
  verifiedAt: r.verifiedAt.getTime(),
});

/** Codes are typed by a person: ignore spaces and dashes. */
export const normalizeCode = (code: string) => code.replace(/[\s-]/g, "");

/** "482913" → "482 913", easier to read and type. */
export const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function randomCode(): string {
  // Numbers past the last whole million are drawn again, so every code is equally likely.
  let n: number;
  do n = crypto.getRandomValues(new Uint32Array(1))[0]!;
  while (n >= 4_294_000_000);
  return String(n % 1_000_000).padStart(6, "0");
}

export async function findIdentity(env: Env, platform: string, platformUserId: string): Promise<LinkedIdentity | null> {
  const row = await createDb(env.DB).query.channelIdentities.findFirst({
    where: and(eq(schema.channelIdentities.platform, platform), eq(schema.channelIdentities.platformUserId, platformUserId)),
  });
  return row ? toLinked(row) : null;
}

export async function nameIdentity(env: Env, id: string, display: string) {
  await createDb(env.DB).update(schema.channelIdentities).set({ display: display.slice(0, 120) }).where(eq(schema.channelIdentities.id, id));
}

/** Remember where and when the account last wrote, for messages the assistant sends first. */
export async function touchIdentity(env: Env, id: string, threadId: string | undefined, now = Date.now()) {
  await createDb(env.DB)
    .update(schema.channelIdentities)
    .set({ lastInboundAt: new Date(now), ...(threadId ? { threadId } : {}) })
    .where(eq(schema.channelIdentities.id, id));
}

export type PairingResult = { code: string; expiresAt: number };

/** The sender's code: the one already issued while it is valid, else a new one. */
export async function requestPairing(env: Env, sender: Sender, now = Date.now()): Promise<PairingResult> {
  const db = createDb(env.DB);
  const t = schema.pairingRequests;
  await db.delete(t).where(lte(t.expiresAt, new Date(now)));

  const existing = await db.query.pairingRequests.findFirst({
    where: and(eq(t.platform, sender.platform), eq(t.platformUserId, sender.platformUserId)),
  });
  if (existing) {
    if (sender.threadId && sender.threadId !== existing.threadId) {
      await db.update(t).set({ threadId: sender.threadId }).where(eq(t.id, existing.id));
    }
    return { code: existing.code, expiresAt: existing.expiresAt.getTime() };
  }

  const old = await db.select({ id: t.id }).from(t).where(eq(t.platform, sender.platform)).orderBy(desc(t.createdAt)).limit(MAX_PENDING).offset(MAX_PENDING - 1);
  if (old.length) await db.delete(t).where(inArray(t.id, old.map((r) => r.id)));

  // Unique among pending requests, so entering a code links exactly one account.
  let code = randomCode();
  for (let i = 0; i < 5 && (await db.query.pairingRequests.findFirst({ where: eq(t.code, code) })); i++) code = randomCode();

  const expiresAt = now + PAIRING_TTL_MS;
  await db.insert(t).values({
    id: crypto.randomUUID(),
    platform: sender.platform,
    platformUserId: sender.platformUserId,
    display: sender.display?.slice(0, 120) ?? null,
    threadId: sender.threadId ?? null,
    code,
    createdAt: new Date(now),
    expiresAt: new Date(expiresAt),
  });
  return { code, expiresAt };
}

export type ApproveResult =
  | { ok: true; identity: LinkedIdentity }
  | { ok: false; reason: "invalid" | "linked_elsewhere" };

/** Link the account that was given `code` to `userId`. */
export async function approvePairing(env: Env, userId: string, code: string, now = Date.now()): Promise<ApproveResult> {
  const db = createDb(env.DB);
  const t = schema.pairingRequests;
  const request = await db.query.pairingRequests.findFirst({
    // An email address is confirmed by mail from it (confirmEmail), never by typing its code here.
    where: and(eq(t.code, normalizeCode(code)), gt(t.expiresAt, new Date(now)), ne(t.platform, "email")),
  });
  if (!request) return { ok: false, reason: "invalid" };

  const already = await findIdentity(env, request.platform, request.platformUserId);
  if (already && already.userId !== userId) return { ok: false, reason: "linked_elsewhere" };

  const values = {
    userId,
    display: request.display,
    threadId: request.threadId,
    lastInboundAt: request.createdAt,
    verifiedAt: new Date(now),
  };
  const [row] = await db
    .insert(schema.channelIdentities)
    .values({ id: crypto.randomUUID(), platform: request.platform, platformUserId: request.platformUserId, ...values })
    .onConflictDoUpdate({
      target: [schema.channelIdentities.platform, schema.channelIdentities.platformUserId],
      set: values,
    })
    .returning();
  await db.delete(t).where(eq(t.id, request.id));
  return { ok: true, identity: toLinked(row!) };
}

export async function listIdentities(env: Env, userId: string): Promise<LinkedIdentity[]> {
  const rows = await createDb(env.DB).query.channelIdentities.findMany({
    where: eq(schema.channelIdentities.userId, userId),
    orderBy: (t, { asc }) => [asc(t.platform), asc(t.verifiedAt)],
  });
  return rows.map(toLinked);
}

export async function unlinkIdentity(env: Env, userId: string, id: string): Promise<boolean> {
  const rows = await createDb(env.DB)
    .delete(schema.channelIdentities)
    .where(and(eq(schema.channelIdentities.id, id), eq(schema.channelIdentities.userId, userId)))
    .returning({ id: schema.channelIdentities.id });
  return rows.length > 0;
}

/** Who is waiting to be linked. Codes are left out: the owner must read them from the chat. */
export async function listPending(env: Env, now = Date.now()) {
  const t = schema.pairingRequests;
  const rows = await createDb(env.DB).query.pairingRequests.findMany({
    where: and(gt(t.expiresAt, new Date(now)), ne(t.platform, "email")),
    orderBy: (r, { desc }) => [desc(r.createdAt)],
    limit: LISTED,
  });
  return rows.map((r) => ({
    platform: r.platform,
    display: r.display,
    createdAt: r.createdAt.getTime(),
    expiresAt: r.expiresAt.getTime(),
  }));
}

export interface PendingEmail {
  address: string;
  code: string;
  expiresAt: number;
}

/** Email addresses the owner is adding: each works once a mail from it brings its code. */
export async function listPendingEmails(env: Env, now = Date.now()): Promise<PendingEmail[]> {
  const t = schema.pairingRequests;
  const rows = await createDb(env.DB).query.pairingRequests.findMany({ where: and(gt(t.expiresAt, new Date(now)), eq(t.platform, "email")) });
  return rows.map((r) => ({ address: r.platformUserId, code: r.code, expiresAt: r.expiresAt.getTime() }));
}

/** The code a mail from `address` must bring, so a mistyped address never lets a stranger in. */
export async function requestEmail(env: Env, userId: string, address: string): Promise<PendingEmail | { linked: "here" | "elsewhere" }> {
  const already = await findIdentity(env, "email", address);
  if (already) return { linked: already.userId === userId ? "here" : "elsewhere" };
  const r = await requestPairing(env, { platform: "email", platformUserId: address, display: address });
  return { address, ...r };
}

/** Links `address` when `code` is the one it was given. A wrong code ends the request: no second guess. */
export async function confirmEmail(env: Env, userId: string, address: string, code: string, now = Date.now()): Promise<boolean> {
  const t = schema.pairingRequests;
  const [request] = await createDb(env.DB).delete(t).where(and(eq(t.platform, "email"), eq(t.platformUserId, address))).returning();
  if (!request || request.code !== code || request.expiresAt.getTime() <= now) return false;
  return (await linkDirect(env, userId, { platform: "email", platformUserId: address, display: address })).ok;
}

export async function cancelEmail(env: Env, address: string): Promise<void> {
  const t = schema.pairingRequests;
  await createDb(env.DB).delete(t).where(and(eq(t.platform, "email"), eq(t.platformUserId, address)));
}

/** Link an account directly, without a code (the owner's account address, which they signed up with). */
export async function linkDirect(env: Env, userId: string, sender: Sender): Promise<ApproveResult> {
  const already = await findIdentity(env, sender.platform, sender.platformUserId);
  if (already) {
    return already.userId === userId ? { ok: true, identity: already } : { ok: false, reason: "linked_elsewhere" };
  }
  const [row] = await createDb(env.DB)
    .insert(schema.channelIdentities)
    .values({
      id: crypto.randomUUID(),
      userId,
      platform: sender.platform,
      platformUserId: sender.platformUserId,
      display: sender.display ?? null,
      threadId: sender.threadId ?? null,
    })
    .returning();
  return { ok: true, identity: toLinked(row!) };
}

/** The address the user signed up with: always allowed to email their assistant. */
export async function accountEmail(env: Env, userId: string): Promise<string | null> {
  const row = await createDb(env.DB).query.user.findFirst({ where: eq(schema.user.id, userId) });
  return row?.email.toLowerCase() ?? null;
}

export const normalizeEmail = (address: string) => address.trim().toLowerCase();
export const looksLikeEmail = (address: string) => /^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(address);
