import { env } from "cloudflare:workers";
import { defineHandler, HTTPError } from "nitro/h3";
import { workerRequest } from "../../utils/engine";

// Messenger webhooks → engine. No session: each provider's signature/secret is verified by
// the Think messenger adapter inside the engine. So only webhook paths may pass, and only as
// plain GET/POST: anything else under /messengers would reach the hub without a sign-in.
// (The engine checks again, against its list of channels.)
export default defineHandler((event) => {
  const req = workerRequest(event.req);
  if (!/^\/messengers\/[a-z]+\/webhook$/.test(new URL(req.url).pathname)) throw new HTTPError({ status: 404 });
  if (req.headers.has("upgrade") || (req.method !== "GET" && req.method !== "POST")) throw new HTTPError({ status: 405 });
  return env.ENGINE_HTTP.fetch(req);
});
