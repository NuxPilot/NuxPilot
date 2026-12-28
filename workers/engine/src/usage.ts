import { money } from "@nuxpilot/shared";
import { createDb, neuronsForUsd, schema, spendSummary } from "@nuxpilot/db";
import { eq } from "drizzle-orm";
import { cachedInputShare } from "./models/cached-prices";
import { type ModelProfile } from "./models/registry";
import { costOf, workersAiPrice, type WorkersAiUnits } from "./models/workers-ai-prices";

export interface StepUsage {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
  cachedInputTokens?: number;
}

/**
 * Estimated USD for one step from the profile's own prices. Unknown prices count as 0. Input the
 * provider had cached is counted at its lower cached price where that is known.
 */
export function estimateCost(
  profile: Pick<ModelProfile, "inputUsdPerMtok" | "outputUsdPerMtok"> & Partial<Pick<ModelProfile, "provider" | "model">>,
  u: StepUsage,
) {
  const total = u.inputTokens ?? 0;
  const cached = Math.min(cachedTokens(u), total);
  const input = total - cached + cached * cachedInputShare(profile);
  const output = u.outputTokens ?? 0;
  return (input * (profile.inputUsdPerMtok ?? 0) + output * (profile.outputUsdPerMtok ?? 0)) / 1_000_000;
}

const cachedTokens = (u: StepUsage) => u.inputTokenDetails?.cacheReadTokens ?? u.cachedInputTokens ?? 0;

/**
 * Cost of one model step. Workers AI is priced from Cloudflare's catalog (the owner's prices are
 * only a fallback for models it doesn't list) and also counted in neurons, so the free daily
 * allowance can be applied. Other providers use the prices the owner entered on the model.
 */
export async function stepCost(env: Env, profile: ModelProfile, usage: StepUsage): Promise<{ usd: number; neurons: number }> {
  if (profile.provider !== "workers_ai") return { usd: estimateCost(profile, usage), neurons: 0 };
  const price = await workersAiPrice(env, profile.model);
  const usd = price
    ? costOf(price, { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: cachedTokens(usage) })
    : estimateCost(profile, usage);
  return { usd, neurons: neuronsForUsd(usd) };
}

export async function recordUsage(
  env: Env,
  row: { userId: string; chatId: string; channel?: string; agent?: string; profile: ModelProfile; usage: StepUsage },
) {
  const { usage, profile } = row;
  const cost = await stepCost(env, profile, usage);
  await createDb(env.DB).insert(schema.usageLedger).values({
    id: crypto.randomUUID(),
    userId: row.userId,
    agent: row.agent ?? "chat",
    chatId: row.chatId,
    channel: row.channel ?? null,
    provider: profile.provider,
    model: profile.model,
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cachedInputTokens: cachedTokens(usage),
    costUsdEst: cost.usd,
    neurons: cost.neurons,
  });
}

/**
 * A Workers AI call made directly through the binding, outside a chat turn: voice notes (Whisper),
 * voice replies (Aura), pictures (FLUX) and search embeddings (bge-m3). Never throws: usage
 * bookkeeping must not break the feature.
 */
export async function recordWorkersAi(
  env: Env,
  row: { userId: string; agent: string; model: string; units: WorkersAiUnits; chatId?: string | null; channel?: string | null },
): Promise<void> {
  try {
    if (!row.userId) return;
    const price = await workersAiPrice(env, row.model);
    const usd = price ? costOf(price, row.units) : 0;
    await createDb(env.DB).insert(schema.usageLedger).values({
      id: crypto.randomUUID(),
      userId: row.userId,
      agent: row.agent,
      chatId: row.chatId ?? null,
      channel: row.channel ?? null,
      provider: "workers_ai",
      model: row.model,
      inputTokens: Math.round(row.units.inputTokens ?? 0),
      outputTokens: Math.round(row.units.outputTokens ?? 0),
      cachedInputTokens: 0,
      costUsdEst: usd,
      neurons: neuronsForUsd(usd),
    });
  } catch (err) {
    console.warn("[usage] couldn't record a Workers AI call", String(err).slice(0, 200));
  }
}

export interface BudgetStatus {
  dayUsd: number;
  monthUsd: number;
  dailyUsd: number | null;
  monthlyUsd: number | null;
  hardStop: boolean;
  exceeded: "daily" | "monthly" | null;
}

/**
 * Spend so far today and this month (UTC) against the owner's caps. Workers AI inside the daily
 * free allowance doesn't count, because it isn't billed.
 */
export async function budgetStatus(env: Env, userId: string): Promise<BudgetStatus> {
  const db = createDb(env.DB);
  const [budget, spend] = await Promise.all([
    db.query.budgets.findFirst({ where: eq(schema.budgets.userId, userId) }),
    spendSummary(db, userId),
  ]);
  const dayUsd = spend.today.usd;
  const monthUsd = spend.month.usd;
  const dailyUsd = budget?.dailyUsd ?? null;
  const monthlyUsd = budget?.monthlyUsd ?? null;
  const exceeded =
    dailyUsd != null && dayUsd >= dailyUsd ? "daily" : monthlyUsd != null && monthUsd >= monthlyUsd ? "monthly" : null;
  return { dayUsd, monthUsd, dailyUsd, monthlyUsd, hardStop: budget?.hardStop ?? true, exceeded };
}

export class BudgetExceededError extends Error {
  constructor(readonly status: BudgetStatus) {
    const daily = status.exceeded === "daily";
    const cap = daily ? status.dailyUsd : status.monthlyUsd;
    const spent = daily ? status.dayUsd : status.monthUsd;
    super(
      `Your ${daily ? "daily" : "monthly"} budget of ${money(cap)} is used up (${money(spent)} spent). ` +
        "Raise it in Settings → Usage, or wait for it to reset.",
    );
    this.name = "BudgetExceededError";
  }
}
