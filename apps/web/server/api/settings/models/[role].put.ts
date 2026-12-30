import { createDb, schema, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { profileInput, modelRole } from "../../../utils/models";
import { requireOwner } from "../../../utils/session";

/**
 * Save the profile for a role (Phase 1: one profile per role, id `<userId>:<role>`).
 * A direct-BYOK key is handed to the engine, which encrypts and stores it.
 */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const role = modelRole(event);
  const parsed = profileInput.safeParse(await readBody(event));
  if (!parsed.success) {
    throw new HTTPError({ status: 400, statusText: "Invalid profile", data: parsed.error.issues });
  }
  const input = parsed.data;
  const db = createDb(env.DB);
  const id = `${userId}:${role}`;
  const existing = await db.query.modelProfiles.findFirst({
    where: and(eq(schema.modelProfiles.id, id), eq(schema.modelProfiles.userId, userId)),
  });

  let credentialId: string | null = existing?.credentialId ?? null;
  if (input.provider === "direct_byok") {
    if (input.apiKey) {
      const saved = await engine.saveCredential({
        userId,
        id: credentialId ?? undefined,
        name: `llm:${role}`,
        kind: "llm",
        secret: input.apiKey,
      });
      credentialId = saved.id;
    } else {
      // Never send one maker's key to another: only a key saved for this maker counts.
      credentialId = await engine.reuseVendorKey(userId, { role, vendor: input.vendor!, replaceId: credentialId });
      if (!credentialId) throw new HTTPError({ status: 400, statusText: "Paste an API key for this provider first." });
    }
  }

  // The page greys these out; this is for an id typed by hand.
  if (input.provider === "own_server") {
    const unfit = (await engine.ownServerModels(userId, role).catch(() => [])).find((m) => m.id === input.model)?.unfit;
    if (unfit) throw new HTTPError({ status: 400, statusText: `${input.model} can't do this job. ${unfit}` });
  }

  const row = {
    label: `${role} model`,
    provider: input.provider,
    model: input.model,
    // With another provider, the stored key stays and so does whose it is.
    vendor: input.provider === "direct_byok" ? (input.vendor ?? null) : (existing?.vendor ?? null),
    byokAlias: input.provider === "gateway_byok" ? (input.byokAlias ?? null) : null,
    credentialId: input.provider === "direct_byok" ? credentialId : existing?.credentialId ?? null,
    maxOutputTokens: input.maxOutputTokens ?? null,
    inputUsdPerMtok: input.inputUsdPerMtok ?? null,
    outputUsdPerMtok: input.outputUsdPerMtok ?? null,
    contextTokens: input.contextTokens ?? null,
    active: true,
    updatedAt: new Date(),
  };
  await db
    .insert(schema.modelProfiles)
    .values({ id, userId, role, ...row })
    .onConflictDoUpdate({ target: schema.modelProfiles.id, set: row });
  await writeAudit(db, {
    userId,
    action: "model_profile.save",
    target: id,
    detail: { provider: row.provider, model: row.model, vendor: row.vendor, keyChanged: Boolean(input.apiKey) },
  });
  await engine.invalidate(userId);
  return { ok: true, id };
});
