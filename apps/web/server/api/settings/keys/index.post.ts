import { cleanScopes, createAccessKey, createDb, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** Make a key: { name, scopes: ["chat","read","write"], days: 30 | 90 | 365 | null (never ends) }. The key is in the answer, once. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const body = (await readBody(event)) as { name?: unknown; scopes?: unknown; days?: unknown } | null;
  const db = createDb(env.DB);
  try {
    const r = await createAccessKey(db, { userId, name: typeof body?.name === "string" ? body.name : "", scopes: cleanScopes(body?.scopes), days: body?.days == null ? null : Number(body.days) });
    await writeAudit(db, {
      userId,
      action: "key.created",
      target: r.view.id,
      detail: { name: r.view.name, scopes: r.view.scopes, expiresAt: r.view.expiresAt },
    });
    return r;
  } catch (err) {
    throw new HTTPError({ status: 400, statusText: err instanceof Error ? err.message : String(err) });
  }
});
