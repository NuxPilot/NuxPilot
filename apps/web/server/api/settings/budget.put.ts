import { createDb, schema, writeAudit } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { defineHandler, HTTPError, readBody } from "nitro/h3";
import { z } from "zod";
import { requireOwner } from "../../utils/session";

const input = z.object({
  dailyUsd: z.number().min(0).max(100_000).nullable(),
  monthlyUsd: z.number().min(0).max(1_000_000).nullable(),
  hardStop: z.boolean(),
});

/** Spending caps, checked before every turn. Null = no cap. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const parsed = input.safeParse(await readBody(event));
  if (!parsed.success) throw new HTTPError({ status: 400, statusText: "Invalid budget" });
  const values = { ...parsed.data, updatedAt: new Date() };
  const db = createDb(env.DB);
  await db
    .insert(schema.budgets)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: schema.budgets.userId, set: values });
  await writeAudit(db, {
    userId,
    action: "budget.save",
    detail: parsed.data,
  });
  return { ok: true };
});
