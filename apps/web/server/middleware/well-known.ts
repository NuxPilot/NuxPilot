import { ACCESS_SCOPES } from "@nuxpilot/db";
import { defineHandler } from "nitro/h3";
import { CORS_HEADERS, originOf, preflight } from "../utils/access";
import { workerRequest } from "../utils/engine";

/**
 * Discovery for "Sign in with NuxPilot", which MCP apps such as Claude and ChatGPT use to get a
 * key without copying one: where the MCP server's sign-in is (RFC 9728) and how it works (RFC 8414).
 * A middleware because Nitro doesn't route folders starting with a dot.
 */
export default defineHandler((event) => {
  const req = workerRequest(event.req);
  const path = new URL(req.url).pathname;
  const resource = path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp";
  const server = path === "/.well-known/oauth-authorization-server" || path === "/.well-known/oauth-authorization-server/mcp" || path === "/.well-known/openid-configuration";
  if (!resource && !server) return;
  if (req.method === "OPTIONS") return preflight();
  const origin = originOf(req);
  const body = resource
    ? { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: [...ACCESS_SCOPES], bearer_methods_supported: ["header"], resource_name: "NuxPilot" }
    : {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: [...ACCESS_SCOPES],
      };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "public, max-age=3600", ...CORS_HEADERS } });
});
