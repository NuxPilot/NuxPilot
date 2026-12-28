import { createDb, openShare } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, getRouterParam, HTTPError } from "nitro/h3";

/**
 * A share link's frozen copy. Public: the unguessable token is the permission. Never cached, so
 * revoking or expiry takes effect straight away; never indexed.
 */
export default defineHandler(async (event) => {
  event.res.headers.set("cache-control", "no-store");
  event.res.headers.set("x-robots-tag", "noindex, nofollow");
  const chat = await openShare(createDb(env.DB), getRouterParam(event, "token") ?? "");
  if (!chat) throw new HTTPError({ status: 404, statusText: "This link doesn't exist, was turned off, or has expired." });
  return chat;
});
