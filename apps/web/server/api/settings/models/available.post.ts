import { DIRECT_VENDORS, MODEL_ROLES } from "@nuxpilot/db/schema";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { z } from "zod";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";

const body = z.object({
  role: z.enum(MODEL_ROLES),
  vendor: z.enum(DIRECT_VENDORS),
  /** The key being typed in, not saved here. Omit to use the saved one. */
  apiKey: z.string().trim().max(500).nullish(),
});

/** The models a provider key can use, so the owner picks from a list. POST keeps the key out of URLs. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const parsed = body.safeParse(await readBody(event));
  if (!parsed.success) throw new HTTPError({ status: 400, statusText: "Choose a provider first." });
  try {
    return { models: await engine.vendorModels(userId, parsed.data) };
  } catch (err) {
    throw new HTTPError({ status: 400, statusText: String((err as Error)?.message ?? err).slice(0, 300) });
  }
});
