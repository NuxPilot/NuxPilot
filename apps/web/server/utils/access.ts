import { createDb, verifyAccessKey } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import type { H3Event } from "nitro/h3";
import { getOwnerId, publicOrigin } from "./auth";
import { workerRequest } from "./engine";

/**
 * Other apps reach the assistant with a key: Authorization: Bearer nxp_... These routes use no
 * cookies, so any site may call them from a browser (CORS *); the key is the only way in.
 */
export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "www-authenticate, mcp-protocol-version",
  "access-control-max-age": "86400",
};

export function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS_HEADERS)) out.headers.set(k, v);
  return out;
}

export const preflight = () => new Response(null, { status: 204, headers: CORS_HEADERS });

export function originOf(req: Request): string {
  return publicOrigin(new URL(req.url), env.BETTER_AUTH_URL || undefined).origin;
}

function unauthorized(req: Request, message: string, mcp: boolean): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  // Tells MCP apps where to sign in (RFC 9728): they then use "Sign in with NuxPilot".
  if (mcp) headers["www-authenticate"] = `Bearer resource_metadata="${originOf(req)}/.well-known/oauth-protected-resource"`;
  else headers["www-authenticate"] = "Bearer";
  const body = mcp
    ? { jsonrpc: "2.0", id: null, error: { code: -32001, message } }
    : { error: { message, type: "invalid_api_key", code: "invalid_api_key" } };
  return withCors(new Response(JSON.stringify(body), { status: 401, headers }));
}

/** Check the key, then hand the request to the engine with who it is. */
export async function forwardWithKey(event: H3Event, mcp: boolean): Promise<Response> {
  const req = workerRequest(event.req);
  if (req.method === "OPTIONS") return preflight();
  const auth = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? "";
  if (!token) return unauthorized(req, "Add your NuxPilot key as Authorization: Bearer <key>. Make one in NuxPilot under Settings → API & MCP.", mcp);
  const db = createDb(env.DB);
  const key = await verifyAccessKey(db, token);
  if (!key || key.userId !== (await getOwnerId(db))) return unauthorized(req, "That key isn't valid (it may have been removed). Make a new one in NuxPilot under Settings → API & MCP.", mcp);

  const headers = new Headers(req.headers);
  for (const name of [...headers.keys()]) if (name.startsWith("x-nuxpilot-")) headers.delete(name);
  headers.delete("authorization");
  headers.delete("cookie");
  headers.set("x-nuxpilot-key", JSON.stringify({ id: key.id, userId: key.userId, name: key.name, scopes: key.scopes }));
  const forwarded = new Request(req.url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body });
  return withCors(await env.ENGINE_HTTP.fetch(forwarded));
}
