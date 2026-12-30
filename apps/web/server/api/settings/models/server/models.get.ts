import { defineHandler, getQuery, HTTPError } from "nitro/h3";
import { MODEL_ROLES } from "@nuxpilot/db/schema";
import { z } from "zod";
import { engine } from "../../../../utils/engine";
import { requireOwner } from "../../../../utils/session";

/** The server's models, each with why it can't do this job, if it can't. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const role = z.enum(MODEL_ROLES).safeParse(getQuery(event).role);
  if (!role.success) throw new HTTPError({ status: 400, statusText: "Unknown model role" });
  try {
    return { models: await engine.ownServerModels(userId, role.data) };
  } catch (err) {
    throw new HTTPError({ status: 400, statusText: String((err as Error)?.message ?? err).slice(0, 400) });
  }
});
