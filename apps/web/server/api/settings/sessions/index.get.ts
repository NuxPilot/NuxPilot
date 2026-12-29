import { createDb } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";
import { listSessions } from "../../../utils/sessions";

/** Devices the owner is signed in on. */
export default defineHandler(async (event) => {
  const { userId, sessionId } = await requireOwner(event);
  return { sessions: await listSessions(createDb(env.DB), userId, sessionId) };
});
