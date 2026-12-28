import { createDb, schema } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { defineHandler, getRouterParam } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";

export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const id = getRouterParam(event, "id") ?? "";
  const row = await createDb(env.DB).query.credentials.findFirst({
    where: and(eq(schema.credentials.id, id), eq(schema.credentials.userId, userId), eq(schema.credentials.kind, "tool")),
  });
  if (row) await engine.deleteCredential(userId, id);
  return { ok: true };
});
