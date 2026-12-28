import { env } from "cloudflare:workers";
import { defineHandler, HTTPError } from "nitro/h3";
import { workerRequest } from "../utils/engine";

/**
 * Per-IP rate limits in front of everything public:
 * - sign-in, sign-up, passkeys and owner setup (all under /api/auth): 10 a minute (password guessing)
 * - messenger webhooks: 300 a minute (providers burst; their signatures are checked later)
 * - apps signing in with NuxPilot (/oauth/register, /oauth/token): 10 a minute, like sign-in
 * - the app's own API and agent HTTP, the MCP server and the /v1 API: 600 a minute (a ceiling, not a quota)
 * WebSocket upgrades are not counted (one per chat open). Limits are per Cloudflare location.
 */
type Limiter = { limit(o: { key: string }): Promise<{ success: boolean }> };

export function limiterFor(method: string, path: string): { name: "AUTH_LIMITER" | "WEBHOOK_LIMITER" | "API_LIMITER"; scope: string } | null {
  if (path.startsWith("/api/auth/") && method !== "GET") return { name: "AUTH_LIMITER", scope: "auth" };
  if ((path === "/oauth/register" || path === "/oauth/token") && method === "POST") return { name: "AUTH_LIMITER", scope: "auth" };
  if (path.startsWith("/messengers/")) return { name: "WEBHOOK_LIMITER", scope: "hook" };
  if (path.startsWith("/api/") || path.startsWith("/agents/") || path === "/mcp" || path.startsWith("/v1/")) return { name: "API_LIMITER", scope: "api" };
  return null;
}

export default defineHandler(async (event) => {
  const req = workerRequest(event.req);
  if (req.headers.get("upgrade")?.toLowerCase() === "websocket") return;
  const rule = limiterFor(req.method, new URL(req.url).pathname);
  if (!rule) return;
  const limiter = (env as unknown as Record<string, Limiter | undefined>)[rule.name];
  if (!limiter) return; // not bound (some local setups): no limit rather than an outage
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  const { success } = await limiter.limit({ key: `${rule.scope}:${ip}` });
  if (!success) {
    throw new HTTPError({ status: 429, statusText: "Too many requests. Wait a minute and try again.", headers: { "retry-after": "60" } });
  }
});
