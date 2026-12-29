import { createDb } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, getRouterParam } from "nitro/h3";
import { requireOwner } from "../../../utils/session";
import { signOutOthers } from "../../../utils/sessions";

/** Sign out one other device. */
export default defineHandler(async (event) => {
  const { userId, sessionId } = await requireOwner(event);
  return { signedOut: await signOutOthers(createDb(env.DB), userId, sessionId, getRouterParam(event, "id") ?? "none") };
});
