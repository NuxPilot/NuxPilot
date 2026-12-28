import { createDb } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError } from "nitro/h3";
import { createAuth, getOwnerId, isLocalHost } from "../../utils/auth";
import { workerRequest } from "../../utils/engine";

/**
 * better-auth endpoints. Sign-up is gated here: it is only possible while no owner exists, and
 * outside localhost it needs the one-time SETUP_TOKEN so nobody can claim a fresh deployment.
 */
export default defineHandler(async (event) => {
  const req = workerRequest(event.req);
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/auth/sign-up")) {
    if (await getOwnerId(createDb(env.DB))) {
      throw new HTTPError({ status: 403, statusText: "Sign-ups are closed" });
    }
    if (!isLocalHost(url) || env.SETUP_TOKEN) {
      if (!env.SETUP_TOKEN) throw new HTTPError({ status: 503, statusText: "SETUP_TOKEN is not configured" });
      if (!(await tokensMatch(req.headers.get("x-setup-token") ?? "", env.SETUP_TOKEN))) {
        throw new HTTPError({ status: 401, statusText: "Invalid setup token" });
      }
    }
  }
  return createAuth(req).handler(req);
});

/** Constant-time comparison (hash first so lengths match). */
async function tokensMatch(a: string, b: string) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
