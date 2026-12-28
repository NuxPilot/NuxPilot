import { env } from "cloudflare:workers";
import { defineHandler, HTTPError } from "nitro/h3";
import { originOf } from "../../utils/access";
import { workerRequest } from "../../utils/engine";
import { requireOwner } from "../../utils/session";

/**
 * Browser chat (HTTP + WebSocket upgrade) → engine, pinned to the session. Only the owner's hub
 * (/agents/hub/<own id>) and its chat facets (/agents/hub/<own id>/sub/chat/<chat id>/...) are
 * forwarded; the hub then refuses chat ids it does not know. Service-binding fetch() (not RPC)
 * lets the 101 upgrade through.
 */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const req = workerRequest(event.req);
  // Browsers don't apply CORS to WebSockets, so another site's page could open one with the
  // owner's cookie. Browsers always say where a page is from; anything else may leave it out.
  const origin = req.headers.get("origin");
  if (origin && origin !== originOf(req)) throw new HTTPError({ status: 403, statusText: "Wrong origin" });
  const [, root, agent, name, sub, child, chatId] = new URL(req.url).pathname.split("/");
  const hub = root === "agents" && agent === "hub" && name === userId;
  const facet =
    sub === undefined ||
    (sub === "sub" && child === "chat" && Boolean(chatId)) ||
    // Connector OAuth returns here from the provider (a top-level GET, so the Lax cookie is sent).
    (sub === "callback" && child === undefined) ||
    // Shared workspace file browser (list, download, upload, delete).
    (sub === "files" && child === undefined) ||
    // Backup: export (download a zip) and import (upload one).
    ((sub === "export" || sub === "import") && child === undefined) ||
    // Document exports: reports, notes and chats as PDF/Word/HTML/Markdown; projects as zips.
    (sub === "download" && child === undefined) ||
    // Images attached in chats (kept in R2): upload, and show them in the conversation.
    (sub === "blob" && child === undefined) ||
    // The chat's mic: a recording in, its text out.
    (sub === "transcribe" && child === undefined);
  if (!hub || !facet) {
    throw new HTTPError({ status: 403, statusText: "Forbidden agent instance" });
  }
  return env.ENGINE_HTTP.fetch(req);
});
