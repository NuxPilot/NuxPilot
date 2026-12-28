import { createDb, FREE_NEURONS_PER_DAY, schema, spendSummary, startOfUtcDay, startOfUtcMonth, USD_PER_NEURON } from "@nuxpilot/db";
import { env } from "cloudflare:workers";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { defineHandler, getQuery } from "nitro/h3";
import { engine } from "../utils/engine";
import { requireOwner } from "../utils/session";

/**
 * Spend today / this month (UTC), the Workers AI free allowance, per-model breakdown, recent calls,
 * the caps, and (when connected) exact account-wide Workers AI usage from Cloudflare.
 * `usd` is what is billed: other providers' estimates plus Workers AI beyond 10,000 neurons a day.
 */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const fresh = getQuery(event).fresh === "1";
  const db = createDb(env.DB);
  const now = new Date();
  const day = startOfUtcDay(now);
  const month = startOfUtcMonth(now);
  const u = schema.usageLedger;

  const counts = (since: Date) =>
    db
      .select({
        input: sql<number>`coalesce(sum(${u.inputTokens}), 0)`,
        output: sql<number>`coalesce(sum(${u.outputTokens}), 0)`,
        steps: sql<number>`count(*)`,
      })
      .from(u)
      .where(and(eq(u.userId, userId), gte(u.ts, since)))
      .then((r) => r[0]);

  const [spend, today, thisMonth, byModel, recent, budget, cloudflare] = await Promise.all([
    spendSummary(db, userId, now),
    counts(day),
    counts(month),
    db
      .select({
        provider: u.provider,
        model: u.model,
        usd: sql<number>`coalesce(sum(${u.costUsdEst}), 0)`,
        neurons: sql<number>`coalesce(sum(${u.neurons}), 0)`,
        input: sql<number>`coalesce(sum(${u.inputTokens}), 0)`,
        cached: sql<number>`coalesce(sum(${u.cachedInputTokens}), 0)`,
        output: sql<number>`coalesce(sum(${u.outputTokens}), 0)`,
        calls: sql<number>`count(*)`,
      })
      .from(u)
      .where(and(eq(u.userId, userId), gte(u.ts, month)))
      .groupBy(u.provider, u.model)
      .orderBy(desc(sql`3`)),
    db
      .select({ ts: u.ts, agent: u.agent, chatId: u.chatId, model: u.model, input: u.inputTokens, output: u.outputTokens, usd: u.costUsdEst, neurons: u.neurons })
      .from(u)
      .where(eq(u.userId, userId))
      .orderBy(desc(u.ts))
      .limit(25),
    db.query.budgets.findFirst({ where: eq(schema.budgets.userId, userId) }),
    engine.cloudflareUsage(userId, { fresh }).catch((e: unknown) => ({ connected: false, usage: null, error: String((e as Error)?.message ?? e) })),
  ]);

  return {
    today: { ...spend.today, ...today },
    thisMonth: { ...spend.month, ...thisMonth },
    workersAi: {
      freePerDay: FREE_NEURONS_PER_DAY,
      usdPerThousand: USD_PER_NEURON * 1000,
      resetsAt: new Date(day.getTime() + 86_400_000).toISOString(),
    },
    byModel,
    recent,
    budget: { dailyUsd: budget?.dailyUsd ?? null, monthlyUsd: budget?.monthlyUsd ?? null, hardStop: budget?.hardStop ?? true },
    cloudflare,
  };
});
