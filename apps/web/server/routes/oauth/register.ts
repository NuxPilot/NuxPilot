import { createDb, registerOAuthClient } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { CORS_HEADERS, preflight } from "../../utils/access";
import { workerRequest } from "../../utils/engine";

const reply = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_HEADERS } });

/**
 * An app registers itself before "Sign in with NuxPilot" (RFC 7591). Registering gives it
 * nothing: the owner still has to sign in and press Allow on the consent page.
 */
export default defineHandler(async (event) => {
  const req = workerRequest(event.req);
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return reply({ error: "invalid_request" }, 405);
  let body: { client_name?: unknown; redirect_uris?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return reply({ error: "invalid_client_metadata", error_description: "The body must be JSON." }, 400);
  }
  try {
    const c = await registerOAuthClient(createDb(env.DB), { name: body.client_name, redirectUris: body.redirect_uris });
    return reply(
      {
        client_id: c.id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: c.name,
        redirect_uris: c.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
      },
      201,
    );
  } catch (err) {
    const code = err instanceof Error ? err.message : "invalid_client_metadata";
    return reply({ error: code === "invalid_redirect_uri" ? code : "invalid_client_metadata", error_description: "Redirect URIs must be https, localhost, or an app's own scheme." }, 400);
  }
});
