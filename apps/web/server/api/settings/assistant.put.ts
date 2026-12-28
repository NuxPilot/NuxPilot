import { assistantNameKey, cleanAssistantName, createDb, DEFAULT_ASSISTANT_NAME, schema, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { requireOwner } from "../../utils/session";

/**
 * Rename the assistant. Chats use the new name from their next message; emails, notices
 * and channel replies from the next one sent. An empty name goes back to the default.
 */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const body = (await readBody(event)) as { name?: unknown } | null;
  const raw = typeof body?.name === "string" ? body.name.trim() : body?.name;
  const name = raw === "" ? DEFAULT_ASSISTANT_NAME : cleanAssistantName(raw);
  if (!name) {
    throw new HTTPError({ status: 400, statusText: "Use 1–32 letters, numbers, spaces, dots, hyphens or apostrophes, starting with a letter or number." });
  }
  const db = createDb(env.DB);
  const key = assistantNameKey(userId);
  const values = { valueJson: JSON.stringify(name), updatedAt: new Date() };
  await db.insert(schema.settings).values({ key, ...values }).onConflictDoUpdate({ target: schema.settings.key, set: values });
  await writeAudit(db, {
    userId,
    action: "assistant.rename",
    detail: { name },
  });
  return { name };
});
