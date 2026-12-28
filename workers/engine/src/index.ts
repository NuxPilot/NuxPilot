import { getAgentByName, routeAgentEmail, routeAgentRequest } from "agents";
import { createCatchAllEmailResolver } from "agents/email";
import { ownerUserId } from "./owner";
import { webhookChannel } from "./channels/policy";
import { handleApi, KEY_HEADER, keyFromHeader } from "./api/handler";

export { Caller } from "./agents/caller";
export { Chat } from "./agents/chat";
export { Helper } from "./agents/helper";
export { Mission } from "./agents/mission";
export { Reflector } from "./agents/reflector";
export { Researcher } from "./agents/researcher";
export { ResearchWorkflow } from "./research/workflow";
export { ReflectionWorkflow } from "./learning/workflow";
export { Hub } from "./agents/hub";
export { PairingGate } from "./agents/pairing-gate";
export { CommandDesk } from "./agents/command-desk";
export { DiscordLink } from "./agents/discord-link";
export { ThinkMessengerStateAgent } from "@cloudflare/think/messengers";
export { EngineApi } from "./rpc/engine-api";
export { SkillHttpGateway } from "./skills/gateway";

/**
 * Engine entry. Not publicly routable (workers_dev: false, no routes): requests arrive from
 * nuxpilot-web over the service binding, which has already authenticated browser traffic and
 * pinned the agent instance to the signed-in user.
 */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Messenger webhooks are handled inside the root agent's onRequest, matched on the path
    // (/messengers/<id>/webhook). Single-owner: deliver to the owner's instance.
    // This is the one route with no sign-in, so only an exact, known webhook path gets through, and
    // never a WebSocket: the hub would accept it as a signed-in browser connection.
    if (url.pathname.startsWith("/messengers/")) {
      const id = webhookChannel(url.pathname);
      if (!id) return new Response("Not found", { status: 404 });
      if (request.headers.has("upgrade") || !["GET", "POST"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
      const owner = await ownerUserId(env);
      if (!owner) return new Response("Not set up", { status: 503 });
      const hub = await getAgentByName(env.Hub, owner);
      // Meta's and X's webhook handshakes are GETs, which Think's messenger runtime refuses.
      if (request.method === "GET") return hub.messengerHandshake(request.url);
      // /stop and approval buttons must not wait behind a running reply (see Hub.telegramEarly).
      if (id === "telegram") {
        const copy = request.clone();
        await hub.telegramEarly(await copy.text(), request.headers.get("x-telegram-bot-api-secret-token")).catch((err) => console.warn("[telegram] early", String(err)));
      }
      // The same for /stop in the other apps. Discord's adapter answers it by itself.
      if (id === "whatsapp" || id === "messenger" || id === "slack") {
        const body = await request.clone().text();
        if (/\/stop/i.test(body)) await hub.stopEarly(id, body, Object.fromEntries(request.headers)).catch((err) => console.warn("[channels] early stop", String(err)));
      }
      const res = await hub.fetch(request);
      // For the Channels page: did the platform reach us, and did its signature check out?
      ctx.waitUntil(hub.noteWebhook(id, res.status).catch(() => {}));
      return res;
    }

    // Other apps (MCP server, OpenAI-compatible API); the web Worker checked their key.
    if (url.pathname === "/mcp" || url.pathname.startsWith("/v1/")) {
      const key = keyFromHeader(request.headers.get(KEY_HEADER));
      if (!key) return new Response("Unauthorized", { status: 401 });
      return handleApi(request, env, ctx, key);
    }

    return (await routeAgentRequest(request, env)) ?? new Response("Not found", { status: 404 });
  },

  /**
   * Mail from Cloudflare Email Routing (a "Send to a Worker" rule for this Worker). Single-owner:
   * every message goes to the owner's hub, which checks the sender before anything else.
   */
  async email(message, env) {
    const owner = await ownerUserId(env);
    if (!owner) {
      message.setReject("This assistant is not set up yet.");
      return;
    }
    await routeAgentEmail(message, env, { resolver: createCatchAllEmailResolver("Hub", owner) });
  },
} satisfies ExportedHandler<Env>;
