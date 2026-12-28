import { createDb, redeemOAuthCode } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { CORS_HEADERS, preflight } from "../../utils/access";
import { workerRequest } from "../../utils/engine";

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", pragma: "no-cache", ...CORS_HEADERS } });

/**
 * Swap the one-time code from the consent page for a key (authorization code + PKCE). The key
 * doesn't expire; the owner removes it on the API page. No refresh tokens, so none are offered.
 */
export default defineHandler(async (event) => {
  const req = workerRequest(event.req);
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ error: "invalid_request" }, 405);
  const raw = await req.text();
  let p: URLSearchParams;
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      p = new URLSearchParams(Object.entries(JSON.parse(raw) as Record<string, string>).map(([k, v]) => [k, String(v)]));
    } catch {
      return reply({ error: "invalid_request" }, 400);
    }
  } else p = new URLSearchParams(raw);

  if (p.get("grant_type") !== "authorization_code") return reply({ error: "unsupported_grant_type" }, 400);
  const code = p.get("code") ?? "";
  const clientId = p.get("client_id") ?? "";
  const redirectUri = p.get("redirect_uri") ?? "";
  const codeVerifier = p.get("code_verifier") ?? "";
  if (!code || !clientId || !redirectUri || !codeVerifier) return reply({ error: "invalid_request", error_description: "code, client_id, redirect_uri and code_verifier are required." }, 400);
  const db = createDb(env.DB);
  const r = await redeemOAuthCode(db, { code, clientId, redirectUri, codeVerifier });
  if ("error" in r) return reply({ error: r.error, ...(r.description ? { error_description: r.description } : {}) }, 400);
  return reply({ access_token: r.key, token_type: "Bearer", scope: r.scopes.join(" ") });
});
