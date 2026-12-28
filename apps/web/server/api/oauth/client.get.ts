import { cleanScopes, createDb } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, getQuery } from "nitro/h3";
import { checkAuthorize } from "../../utils/oauth";
import { requireOwner } from "../../utils/session";

/** For the consent page: which app is asking, where it returns to, and what it asked for. */
export default defineHandler(async (event) => {
  await requireOwner(event);
  const r = await checkAuthorize(createDb(env.DB), getQuery(event));
  if ("error" in r) return { error: r.error };
  const asked = cleanScopes(r.params.scope);
  return { name: r.client.name, returnsTo: new URL(r.params.redirectUri).host || r.params.redirectUri, asked: asked.length ? asked : ["chat", "read"] };
});
