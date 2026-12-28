import { createDb, schema } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, asc, eq } from "drizzle-orm";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** Tool secrets for skills. Values never leave the engine; only the last 4 characters show. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const rows = await createDb(env.DB)
    .select({
      id: schema.credentials.id,
      name: schema.credentials.name,
      hint: schema.credentials.hint,
      headerName: schema.credentials.headerName,
      headerPrefix: schema.credentials.headerPrefix,
      allowedHostsJson: schema.credentials.allowedHostsJson,
      updatedAt: schema.credentials.updatedAt,
    })
    .from(schema.credentials)
    .where(and(eq(schema.credentials.userId, userId), eq(schema.credentials.kind, "tool")))
    .orderBy(asc(schema.credentials.name));
  return rows.map(({ allowedHostsJson, ...r }) => ({ ...r, allowedHosts: JSON.parse(allowedHostsJson) as string[] }));
});
