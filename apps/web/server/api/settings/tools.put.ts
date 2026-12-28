import { cleanToolRules, createDb, setToolRules, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { requireOwner } from "../../utils/session";

/**
 * Save every tool rule at once: { rules: { web_search: "ask", delete: "deny" } }. Tools left out
 * (or set to "allow") are allowed. Chats use the rules from their next message.
 */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const body = (await readBody(event)) as { rules?: unknown } | null;
  if (!body || typeof body.rules !== "object" || body.rules === null || Array.isArray(body.rules)) {
    throw new HTTPError({ status: 400, statusText: "Send { rules: { toolName: 'allow' | 'ask' | 'deny' } }." });
  }
  const db = createDb(env.DB);
  const rules = await setToolRules(db, userId, cleanToolRules(body.rules));
  await writeAudit(db, {
    userId,
    action: "tools.rules",
    detail: rules,
  });
  return { rules };
});
