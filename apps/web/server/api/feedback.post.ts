import { createDb, schema } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { z } from "zod";
import { engine } from "../utils/engine";
import { requireOwner } from "../utils/session";

const input = z.object({
  chatId: z.string().min(1).max(64),
  messageId: z.string().min(1).max(128),
  rating: z.union([z.literal(1), z.literal(-1)]),
  comment: z.string().max(2000).nullish(),
});

/** Thumbs up/down on an assistant message (one rating per message; last one wins), also sent to reflection. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const parsed = input.safeParse(await readBody(event));
  if (!parsed.success) throw new HTTPError({ status: 400, statusText: "Invalid feedback" });
  const { chatId, messageId, rating, comment } = parsed.data;
  await createDb(env.DB)
    .insert(schema.feedback)
    .values({ id: crypto.randomUUID(), userId, chatId, messageId, rating, comment: comment ?? null })
    .onConflictDoUpdate({
      target: [schema.feedback.userId, schema.feedback.chatId, schema.feedback.messageId],
      set: { rating, comment: comment ?? null },
    });
  // Also a learning signal for the nightly review. A failure here must not lose the rating.
  try {
    await engine.recordFeedback(userId, { chatId, messageId, rating, comment: comment ?? null });
  } catch (err) {
    console.warn("[feedback] signal not recorded", err instanceof Error ? err.message : err);
  }
  return { ok: true };
});
