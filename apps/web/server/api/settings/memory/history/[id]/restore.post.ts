import { createDb, schema, writeAudit, writeMemoryBlock } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { defineHandler, getRouterParam, HTTPError } from "nitro/h3";
import { requireOwner } from "../../../../../utils/session";

/** Put a memory block back to one of its earlier versions. The restore is itself a new version. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const id = getRouterParam(event, "id") ?? "";
  const db = createDb(env.DB);
  const version = await db.query.memoryHistory.findFirst({
    where: and(eq(schema.memoryHistory.id, id), eq(schema.memoryHistory.userId, userId)),
  });
  if (!version) throw new HTTPError({ status: 404, statusText: "That version no longer exists" });
  const changed = await writeMemoryBlock(db, { userId, label: version.label, content: version.content, actor: "restore" });
  if (changed) {
    await writeAudit(db, {
      userId,
      action: "memory.restore",
      target: version.label,
      detail: { version: id },
    });
  }
  return { ok: true, changed, label: version.label };
});
