import { createDb, getAssistantName } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { getOwnerId, isLocalHost } from "../utils/auth";
import { workerRequest } from "../utils/engine";
import { getSession } from "../utils/session";

/** Bootstrap state for the UI: is setup done, who is signed in, does setup need a token, the assistant's name. */
export default defineHandler(async (event) => {
  const db = createDb(env.DB);
  const ownerId = await getOwnerId(db);
  const session = await getSession(event);
  const isOwner = Boolean(session && session.user.id === ownerId);
  return {
    setupComplete: Boolean(ownerId),
    setupNeedsToken: !isLocalHost(new URL(workerRequest(event.req).url)) || Boolean(env.SETUP_TOKEN),
    user: isOwner && session
      ? { id: session.user.id, name: session.user.name, email: session.user.email }
      : null,
    // Only the signed-in owner sees their assistant's name; everyone else sees the default.
    assistantName: isOwner && session ? await getAssistantName(db, session.user.id) : null,
  };
});
