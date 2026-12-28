import { createDb, deleteAccessKey, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, getRouterParam, HTTPError } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** Remove a key: the app using it is cut off at once. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const id = getRouterParam(event, "id") ?? "";
  const db = createDb(env.DB);
  if (!(await deleteAccessKey(db, userId, id))) throw new HTTPError({ status: 404, statusText: "No such key." });
  await writeAudit(db, { userId, action: "key.removed", target: id });
  return { ok: true };
});
