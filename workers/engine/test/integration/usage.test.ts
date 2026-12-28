import { env } from "cloudflare:test";
import { createDb, schema, spendSummary } from "@nuxpilot/db";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetPriceCache } from "../../src/models/workers-ai-prices";
import { budgetStatus, recordUsage, recordWorkersAi } from "../../src/usage";

// The usage ledger against real D1: Workers AI is priced from the catalog and counted in neurons,
// and budgets only count what is billed beyond the free daily allowance.
const db = () => createDb(env.DB);
const USER = "usage-owner";

/** env with a fake Workers AI catalog (the test runtime has no remote AI binding). */
const withCatalog = {
  ...env,
  AI: {
    models: async () => [
      {
        id: "x1",
        name: "@cf/deepseek-ai/deepseek-v4.1-flash-1214",
        properties: [{ property_id: "price", value: [{ unit: "per M input tokens", price: 0.3 }, { unit: "per M output tokens", price: 1.2 }] }],
      },
      { id: "x2", name: "@cf/openai/whisper-large-v3-turbo", properties: [{ property_id: "price", value: [{ unit: "per audio minute", price: 0.0006 }] }] },
      { id: "x3", name: "@cf/black-forest-labs/flux-1-schnell", properties: [{ property_id: "price", value: [{ unit: "per 512 by 512 tile", price: 0.0000528 }] }] },
    ],
  },
} as unknown as Env;

describe("usage ledger", () => {
  beforeAll(async () => {
    await db().insert(schema.user).values({ id: USER, name: "o", email: "usage@nuxpilot.test" }).onConflictDoNothing();
  });
  beforeEach(async () => {
    resetPriceCache();
    await db().delete(schema.usageLedger).where(eq(schema.usageLedger.userId, USER));
    await db().delete(schema.budgets).where(eq(schema.budgets.userId, USER));
  });

  it("prices a Workers AI chat step from the catalog, without owner prices", async () => {
    await recordUsage(withCatalog, {
      userId: USER,
      chatId: "c1",
      profile: { provider: "workers_ai", model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" },
      usage: { inputTokens: 100_000, outputTokens: 10_000 },
    });
    const [row] = await db().select().from(schema.usageLedger).where(eq(schema.usageLedger.userId, USER));
    expect(row!.costUsdEst).toBeCloseTo(0.03 + 0.012);
    expect(row!.neurons).toBeCloseTo(0.042 / 0.000011);
  });

  it("uses the owner's prices for other providers, with no neurons", async () => {
    await recordUsage(withCatalog, {
      userId: USER,
      chatId: "c1",
      profile: { provider: "direct_byok", model: "claude-x", inputUsdPerMtok: 3, outputUsdPerMtok: 15 },
      usage: { inputTokens: 1_000_000, outputTokens: 100_000 },
    });
    const [row] = await db().select().from(schema.usageLedger).where(eq(schema.usageLedger.userId, USER));
    expect(row!.costUsdEst).toBeCloseTo(4.5);
    expect(row!.neurons).toBe(0);
  });

  it("records direct Workers AI calls: voice and pictures", async () => {
    await recordWorkersAi(withCatalog, { userId: USER, agent: "voice-note", model: "@cf/openai/whisper-large-v3-turbo", units: { audioSeconds: 60 } });
    await recordWorkersAi(withCatalog, { userId: USER, agent: "image", model: "@cf/black-forest-labs/flux-1-schnell", units: { tiles: 4, steps: 6 } });
    const rows = await db().select().from(schema.usageLedger).where(eq(schema.usageLedger.userId, USER));
    const byAgent = Object.fromEntries(rows.map((r) => [r.agent, r]));
    expect(byAgent["voice-note"]!.costUsdEst).toBeCloseTo(0.0006);
    expect(byAgent["voice-note"]!.provider).toBe("workers_ai");
    // Tiles from the catalog plus steps from the pricing page (the catalog lists tiles only).
    expect(byAgent.image!.costUsdEst).toBeCloseTo(4 * 0.0000528 + 6 * 0.0001056);
    expect(byAgent.image!.neurons).toBeGreaterThan(0);
  });

  it("never throws, even without a catalog or a user", async () => {
    await expect(recordWorkersAi({ ...env, AI: undefined } as unknown as Env, { userId: USER, agent: "image", model: "@cf/unknown", units: { tiles: 1 } })).resolves.toBeUndefined();
    await expect(recordWorkersAi(withCatalog, { userId: "", agent: "image", model: "x", units: {} })).resolves.toBeUndefined();
  });

  it("budgets count Workers AI only beyond the free allowance", async () => {
    await db().insert(schema.budgets).values({ userId: USER, dailyUsd: 0.01, monthlyUsd: null, hardStop: true });
    // 5,000 neurons of Workers AI: inside the allowance, so free.
    await db().insert(schema.usageLedger).values({ id: "w1", userId: USER, agent: "chat", provider: "workers_ai", model: "m", costUsdEst: 0.055, neurons: 5_000 });
    let status = await budgetStatus(env, USER);
    expect(status.dayUsd).toBe(0);
    expect(status.exceeded).toBeNull();
    // Another 7,000: 2,000 over, about $0.022 billed, past the $0.01 cap.
    await db().insert(schema.usageLedger).values({ id: "w2", userId: USER, agent: "chat", provider: "workers_ai", model: "m", costUsdEst: 0.077, neurons: 7_000 });
    status = await budgetStatus(env, USER);
    expect(status.dayUsd).toBeCloseTo(0.022);
    expect(status.exceeded).toBe("daily");
    const spend = await spendSummary(db(), USER);
    expect(spend.today.workersAiListUsd).toBeCloseTo(0.132);
    expect(spend.today.neurons).toBe(12_000);
  });
});
