import { createDb, listAccessKeys } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** Keys other apps use (made here, or given to an app that signed in with NuxPilot). */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  return { keys: await listAccessKeys(createDb(env.DB), userId) };
});
