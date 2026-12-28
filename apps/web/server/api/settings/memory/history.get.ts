import { createDb, memoryTimeline } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler } from "nitro/h3";
import { requireOwner } from "../../../utils/session";

/** The memory timeline (Learned page): versions newest first, each with the text before it. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  return { versions: await memoryTimeline(createDb(env.DB), userId, 60) };
});
