import { createDb, getToolRules, TOOL_CATALOG } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../utils/session";

/** The owner's per-tool rules, with the list of tools they can set them for. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  return { tools: TOOL_CATALOG, rules: await getToolRules(createDb(env.DB), userId) };
});
