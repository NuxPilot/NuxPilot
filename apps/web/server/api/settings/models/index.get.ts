import { createDb, schema } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** Saved model profiles and LLM key metadata (never the keys themselves). */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const db = createDb(env.DB);
  const [profiles, creds, fallback] = await Promise.all([
    db.query.modelProfiles.findMany({ where: eq(schema.modelProfiles.userId, userId) }),
    db
      .select({ id: schema.credentials.id, name: schema.credentials.name, hint: schema.credentials.hint })
      .from(schema.credentials)
      .where(eq(schema.credentials.userId, userId)),
    // The latest time a backup model took over (written by the engine), shown for a week.
    db.query.auditLog.findFirst({
      where: and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.action, "model.fallback")),
      orderBy: desc(schema.auditLog.ts),
    }),
  ]);
  const recent = fallback && Date.now() - fallback.ts.getTime() < 7 * 24 * 3600_000 ? fallback : null;
  const detail = recent?.detailJson ? (JSON.parse(recent.detailJson) as { from?: string; to?: string; reason?: string }) : null;
  const hints = new Map(creds.map((c) => [c.id, c.hint]));
  return {
    profiles: profiles.map((p) => ({
      id: p.id,
      role: p.role,
      label: p.label,
      provider: p.provider,
      model: p.model,
      vendor: p.vendor,
      byokAlias: p.byokAlias,
      maxOutputTokens: p.maxOutputTokens,
      contextTokens: p.contextTokens,
      inputUsdPerMtok: p.inputUsdPerMtok,
      outputUsdPerMtok: p.outputUsdPerMtok,
      active: p.active,
      keyHint: p.credentialId ? (hints.get(p.credentialId) ?? null) : null,
      updatedAt: p.updatedAt,
    })),
    lastFallback: recent && detail ? { at: recent.ts.toISOString(), from: detail.from ?? "?", to: detail.to ?? "?", reason: detail.reason ?? "" } : null,
  };
});
