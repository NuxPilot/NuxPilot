import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { z } from "zod";
import { engine } from "../../../../utils/engine";
import { requireOwner } from "../../../../utils/session";

const body = z.object({
  url: z.string().trim().min(1).max(500),
  /** Omit to keep the saved one, which only counts for the same address. */
  apiKey: z.string().trim().max(500).nullish(),
});

/** Look for a model server at this address, and save it once it answers. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const parsed = body.safeParse(await readBody(event));
  if (!parsed.success) throw new HTTPError({ status: 400, statusText: "Type the server's address first." });
  try {
    return { server: await engine.connectOwnServer(userId, parsed.data) };
  } catch (err) {
    throw new HTTPError({ status: 400, statusText: String((err as Error)?.message ?? err).slice(0, 400) });
  }
});
