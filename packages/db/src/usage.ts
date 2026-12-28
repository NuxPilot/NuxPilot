import { and, eq, gte, sql } from "drizzle-orm";
import type { Database } from "./index";
import { usageLedger } from "./schema/app";

/**
 * Workers AI billing (developers.cloudflare.com/workers-ai/platform/pricing, Dec 2026): every
 * account gets 10,000 Neurons a day free, reset at 00:00 UTC. On Workers Paid, usage above that is
 * billed at $0.011 per 1,000 Neurons. The allowance is per Cloudflare account, so other Workers on
 * the same account share it.
 */
export const FREE_NEURONS_PER_DAY = 10_000;
export const USD_PER_NEURON = 0.011 / 1_000;

/** Neurons for a Workers AI list price in USD. */
export const neuronsForUsd = (usd: number) => usd / USD_PER_NEURON;

/** What a day's Workers AI neurons cost once the free allowance is used. */
export const billedForNeurons = (neurons: number) => Math.max(0, neurons - FREE_NEURONS_PER_DAY) * USD_PER_NEURON;

export interface SpendPeriod {
  /** What this period really costs: other providers' estimates plus Workers AI beyond the free allowance. */
  usd: number;
  /** Estimated spend with providers other than Workers AI (owner-entered prices). */
  otherUsd: number;
  /** Workers AI neurons NuxPilot recorded. */
  neurons: number;
  /** Workers AI at list price, before the free allowance. */
  workersAiListUsd: number;
  /** Workers AI beyond the free allowance (each UTC day counted on its own). */
  workersAiBilledUsd: number;
}

export const startOfUtcDay = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
export const startOfUtcMonth = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

const DAY_MS = 86_400_000;

/** Adds up one period from per-UTC-day rows, applying the free allowance to each day. */
export function sumDays(days: { otherUsd: number; neurons: number; workersAiListUsd: number }[]): SpendPeriod {
  const out: SpendPeriod = { usd: 0, otherUsd: 0, neurons: 0, workersAiListUsd: 0, workersAiBilledUsd: 0 };
  for (const d of days) {
    out.otherUsd += d.otherUsd;
    out.neurons += d.neurons;
    out.workersAiListUsd += d.workersAiListUsd;
    out.workersAiBilledUsd += billedForNeurons(d.neurons);
  }
  out.usd = out.otherUsd + out.workersAiBilledUsd;
  return out;
}

/**
 * Spend today and this month (UTC) for one owner, from the usage ledger. Budgets and the Usage
 * page both use this, so the cap counts what is actually billed: Workers AI inside the daily free
 * allowance is free.
 */
export async function spendSummary(db: Database, userId: string, now = new Date()): Promise<{ today: SpendPeriod; month: SpendPeriod }> {
  const u = usageLedger;
  const dayStart = startOfUtcDay(now).getTime();
  const rows = await db
    .select({
      day: sql<number>`cast(${u.ts} / ${DAY_MS} as integer)`,
      otherUsd: sql<number>`coalesce(sum(case when ${u.neurons} > 0 then 0 else ${u.costUsdEst} end), 0)`,
      neurons: sql<number>`coalesce(sum(${u.neurons}), 0)`,
      workersAiListUsd: sql<number>`coalesce(sum(case when ${u.neurons} > 0 then ${u.costUsdEst} else 0 end), 0)`,
    })
    .from(u)
    .where(and(eq(u.userId, userId), gte(u.ts, startOfUtcMonth(now))))
    .groupBy(sql`1`);
  const days = rows.map((r) => ({ day: Number(r.day), otherUsd: Number(r.otherUsd), neurons: Number(r.neurons), workersAiListUsd: Number(r.workersAiListUsd) }));
  return { today: sumDays(days.filter((d) => d.day * DAY_MS >= dayStart)), month: sumDays(days) };
}

/** Settings key: the optional Cloudflare analytics connection, `{ accountId, credentialId }`. */
export const cloudflareUsageKey = (userId: string) => `cf_usage:${userId}`;
export interface CloudflareUsageSetting {
  accountId: string;
  credentialId: string;
}
