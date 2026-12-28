import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { z } from "zod";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";

const body = z.object({ accountId: z.string().trim().min(1).max(64), token: z.string().trim().min(1).max(400) });

/** Connect exact Workers AI usage: the engine tests the token with Cloudflare, then seals and saves it. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const parsed = body.safeParse(await readBody(event));
  if (!parsed.success) throw new HTTPError({ status: 400, statusText: "Enter the Account ID and the API token." });
  try {
    const usage = await engine.connectCloudflareUsage(userId, parsed.data.accountId, parsed.data.token);
    return { ok: true, usage };
  } catch (err) {
    throw new HTTPError({ status: 400, statusText: String((err as Error)?.message ?? err).slice(0, 400) });
  }
});
