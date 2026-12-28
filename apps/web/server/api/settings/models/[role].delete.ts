import { createDb, schema, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { defineHandler } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { modelRole } from "../../../utils/models";
import { requireOwner } from "../../../utils/session";

/** Reset a role to the built-in Workers AI default; deletes its stored key. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const role = modelRole(event);
  const db = createDb(env.DB);
  const id = `${userId}:${role}`;
  const existing = await db.query.modelProfiles.findFirst({
    where: and(eq(schema.modelProfiles.id, id), eq(schema.modelProfiles.userId, userId)),
  });
  if (!existing) return { ok: true };
  await db.delete(schema.modelProfiles).where(eq(schema.modelProfiles.id, id));
  if (existing.credentialId) await engine.deleteCredential(userId, existing.credentialId);
  await writeAudit(db, {
    userId,
    action: "model_profile.reset",
    target: id,
  });
  await engine.invalidate(userId);
  return { ok: true };
});
