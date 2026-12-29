import { createDb } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";
import { signOutOthers } from "../../../utils/sessions";

/** Sign out every device but this one. */
export default defineHandler(async (event) => {
  const { userId, sessionId } = await requireOwner(event);
  return { signedOut: await signOutOthers(createDb(env.DB), userId, sessionId) };
});
