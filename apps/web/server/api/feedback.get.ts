import { createDb, schema } from "@nuxpilot/db";
import { and, eq } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { defineHandler, getQuery, HTTPError } from "nitro/h3";
import { requireOwner } from "../utils/session";

/** The owner's ratings in one chat (`?chatId=`): message id → 1 or -1. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const { chatId } = getQuery(event);
  if (typeof chatId !== "string" || !chatId) throw new HTTPError({ status: 400, statusText: "Say which chat" });
  const f = schema.feedback;
  const rows = await createDb(env.DB)
    .select({ messageId: f.messageId, rating: f.rating })
    .from(f)
    .where(and(eq(f.userId, userId), eq(f.chatId, chatId)));
  return { ratings: Object.fromEntries(rows.map((r) => [r.messageId, r.rating])) };
});
