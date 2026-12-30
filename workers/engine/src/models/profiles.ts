import { credentialAad, open } from "@nuxpilot/crypto";
import { createDb, schema, writeAudit } from "@nuxpilot/db";
import { and, eq } from "drizzle-orm";
import { loadOwnServer } from "./own-server-store";
import { defaultProfile, type ModelProfile, type ModelRole } from "./registry";

/** Active profile for (user, role) from D1, with any direct-BYOK key decrypted. Null = use default. */
export async function loadActiveProfile(env: Env, userId: string, role: ModelRole): Promise<ModelProfile | null> {
  const db = createDb(env.DB);
  const row = await db.query.modelProfiles.findFirst({
    where: and(
      eq(schema.modelProfiles.userId, userId),
      eq(schema.modelProfiles.role, role),
      eq(schema.modelProfiles.active, true),
    ),
  });
  return row ? profileFromRow(env, userId, row) : null;
}

/** A saved profile with what it needs to run: the maker's key, or where the owner's server is. */
export async function profileFromRow(env: Env, userId: string, row: typeof schema.modelProfiles.$inferSelect): Promise<ModelProfile> {
  let apiKey: string | null = null;
  if (row.provider === "direct_byok") {
    if (!row.credentialId) throw new Error(`Model profile "${row.label}" has no API key`);
    const cred = await createDb(env.DB).query.credentials.findFirst({
      where: and(eq(schema.credentials.id, row.credentialId), eq(schema.credentials.userId, userId)),
    });
    if (!cred) throw new Error(`Model profile "${row.label}": API key not found`);
    apiKey = await open(env, cred, credentialAad(userId, cred.id));
  }

  return {
    provider: row.provider,
    model: row.model,
    vendor: row.vendor,
    byokAlias: row.byokAlias,
    apiKey,
    ...(row.provider === "own_server" ? { server: await loadOwnServer(env, userId) } : {}),
    contextTokens: row.contextTokens,
    maxOutputTokens: row.maxOutputTokens,
    inputUsdPerMtok: row.inputUsdPerMtok,
    outputUsdPerMtok: row.outputUsdPerMtok,
  };
}

/** The first role in `roles` that has a saved profile ("background, else chat"). Null = none. */
export async function loadFirstProfile(env: Env, userId: string, roles: readonly ModelRole[]): Promise<ModelProfile | null> {
  for (const role of roles) {
    const p = await loadActiveProfile(env, userId, role);
    if (p) return p;
  }
  return null;
}

/**
 * The model and backup for small jobs (chat titles, skill drafts): the background model, else the
 * free Workers AI default. Self-hosted there is no Workers AI, so there it's the chat model.
 */
export async function loadSmallJobProfiles(env: Env, userId: string): Promise<{ main: ModelProfile; backup: ModelProfile | null }> {
  const [main, backup] = await Promise.all([
    loadFirstProfile(env, userId, env.AI ? ["background"] : ["background", "chat"]),
    loadFirstProfile(env, userId, env.AI ? ["background_fallback"] : ["background_fallback", "chat_fallback"]),
  ]);
  return { main: main ?? defaultProfile(env), backup };
}

/**
 * A main model failed and its backup answered: kept in the audit log, where Settings → Model
 * shows the latest one ("Last switch to the backup: …").
 */
export async function recordFallback(env: Env, userId: string, e: { chatId: string; agent: string; from: string; to: string; reason: string }) {
  await writeAudit(createDb(env.DB), {
    userId,
    actor: `agent:${e.agent}`,
    action: "model.fallback",
    target: e.chatId,
    detail: { from: e.from, to: e.to, reason: e.reason },
  });
}
