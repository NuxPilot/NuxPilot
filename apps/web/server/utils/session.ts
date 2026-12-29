import { createDb } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { HTTPError, type H3Event } from "nitro/h3";
import { createAuth, getOwnerId } from "./auth";
import { workerRequest } from "./engine";

export interface OwnerSession {
  userId: string;
  sessionId: string;
  user: { id: string; email: string; name: string };
}

/** Current session (cookie), or null. */
export async function getSession(event: H3Event) {
  const req = workerRequest(event.req);
  return createAuth(req).api.getSession({ headers: req.headers });
}

/**
 * Require a signed-in owner. A second account can only exist through a sign-up race; it is
 * refused here because it is not the recorded owner.
 */
export async function requireOwner(event: H3Event): Promise<OwnerSession> {
  const session = await getSession(event);
  if (!session) throw new HTTPError({ status: 401, statusText: "Sign in required" });
  const ownerId = await getOwnerId(createDb(env.DB));
  if (session.user.id !== ownerId) throw new HTTPError({ status: 403, statusText: "Not the owner" });
  return { userId: session.user.id, sessionId: session.session.id, user: session.user };
}
