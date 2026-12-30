import { credentialAad, open, seal, secretHint } from "@nuxpilot/crypto";
import { createDb, schema, writeAudit } from "@nuxpilot/db";
import { and, eq } from "drizzle-orm";
import type { OwnServer, ServerKind } from "./own-server";

/** Where the owner's model server is: `{ url, kind, credentialId }` in the settings table. */
const settingKey = (userId: string) => `own_server:${userId}`;
interface Setting { url: string; kind: ServerKind; credentialId: string | null }

async function setting(env: Env, userId: string): Promise<Setting | null> {
  const row = await createDb(env.DB).query.settings.findFirst({ where: eq(schema.settings.key, settingKey(userId)) });
  return row ? (JSON.parse(row.valueJson) as Setting) : null;
}

export async function loadOwnServer(env: Env, userId: string): Promise<(OwnServer & { hint: string | null }) | null> {
  const s = await setting(env, userId);
  if (!s) return null;
  const cred = s.credentialId
    ? await createDb(env.DB).query.credentials.findFirst({ where: and(eq(schema.credentials.id, s.credentialId), eq(schema.credentials.userId, userId)) })
    : undefined;
  return { url: s.url, kind: s.kind, apiKey: cred ? await open(env, cred, credentialAad(userId, cred.id)) : null, hint: cred?.hint ?? null };
}

export async function saveOwnServer(env: Env, userId: string, server: OwnServer): Promise<void> {
  const db = createDb(env.DB);
  const before = await setting(env, userId);
  let credentialId: string | null = null;
  if (server.apiKey) {
    const id = before?.credentialId ?? crypto.randomUUID();
    const row = { name: "own-server", kind: "llm" as const, ...(await seal(env, server.apiKey, credentialAad(userId, id))), hint: secretHint(server.apiKey), updatedAt: new Date() };
    await db.insert(schema.credentials).values({ id, userId, ...row }).onConflictDoUpdate({ target: schema.credentials.id, set: row });
    credentialId = id;
  }
  const valueJson = JSON.stringify({ url: server.url, kind: server.kind, credentialId } satisfies Setting);
  await db.insert(schema.settings).values({ key: settingKey(userId), valueJson }).onConflictDoUpdate({ target: schema.settings.key, set: { valueJson, updatedAt: new Date() } });
  if (before?.credentialId && !credentialId) await db.delete(schema.credentials).where(eq(schema.credentials.id, before.credentialId));
  await writeAudit(db, { userId, action: "own_server.save", target: server.url, detail: { kind: server.kind, key: Boolean(server.apiKey) } });
}

export async function deleteOwnServer(env: Env, userId: string): Promise<void> {
  const db = createDb(env.DB);
  const before = await setting(env, userId);
  if (!before) return;
  await db.delete(schema.settings).where(eq(schema.settings.key, settingKey(userId)));
  if (before.credentialId) await db.delete(schema.credentials).where(eq(schema.credentials.id, before.credentialId));
  await writeAudit(db, { userId, action: "own_server.delete", target: before.url });
}
