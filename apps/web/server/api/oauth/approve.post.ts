import { assertRoomForKey, cleanScopes, createDb, issueOAuthCode, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { originOf } from "../../utils/access";
import { workerRequest } from "../../utils/engine";
import { checkAuthorize } from "../../utils/oauth";
import { requireOwner } from "../../utils/session";

/**
 * The owner pressed Allow or Don't allow on the consent page. Returns where to send the browser:
 * back to the app with a one-time code (or with access_denied).
 */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const body = (await readBody(event)) as { query?: Record<string, unknown>; allow?: unknown; scopes?: unknown } | null;
  const db = createDb(env.DB);
  const r = await checkAuthorize(db, body?.query ?? {});
  if ("error" in r) throw new HTTPError({ status: 400, statusText: r.error });
  const back = new URL(r.params.redirectUri);
  if (r.params.state) back.searchParams.set("state", r.params.state);
  if (body?.allow !== true) {
    back.searchParams.set("error", "access_denied");
    return { redirect: back.toString() };
  }
  const scopes = cleanScopes(body.scopes);
  if (!scopes.length) throw new HTTPError({ status: 400, statusText: "Pick at least one thing the app can do." });
  // Say so here, where the owner can act on it, not after the app has been told yes.
  await assertRoomForKey(db, userId).catch((err: Error) => {
    throw new HTTPError({ status: 400, statusText: err.message });
  });
  const code = await issueOAuthCode(db, { clientId: r.client.id, userId, redirectUri: r.params.redirectUri, codeChallenge: r.params.codeChallenge, scopes });
  await writeAudit(db, {
    userId,
    action: "oauth.allowed",
    target: r.client.id,
    detail: { app: r.client.name, scopes },
  });
  back.searchParams.set("code", code);
  // RFC 9207: say who issued the code.
  back.searchParams.set("iss", originOf(workerRequest(event.req)));
  return { redirect: back.toString() };
});
