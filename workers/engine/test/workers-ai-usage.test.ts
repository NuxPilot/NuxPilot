import { billedForNeurons, FREE_NEURONS_PER_DAY, neuronsForUsd, sumDays } from "@nuxpilot/db";
import { describe, expect, it } from "vitest";
import { fetchCloudflareUsage, isAccountId, summarise } from "../src/cloudflare-usage";
import { costOf, parsePrice } from "../src/models/workers-ai-prices";

// Catalog entries as env.AI.models() returns them (copied from the live catalog, Dec 2026).
const DEEPSEEK = [
  { property_id: "context_window", value: "1048576" },
  {
    property_id: "price",
    value: [
      { unit: "per M input tokens", price: 0.3, currency: "USD" },
      { unit: "per M output tokens", price: 1.2, currency: "USD" },
      { unit: "per M cached input tokens", price: 0.006, currency: "USD" },
    ],
  },
];

describe("Workers AI prices", () => {
  it("reads every unit the catalog uses", () => {
    expect(parsePrice(DEEPSEEK)).toEqual({ inputPerM: 0.3, outputPerM: 1.2, cachedInputPerM: 0.006 });
    expect(parsePrice([{ property_id: "price", value: [{ unit: "per audio minute", price: 0.000513 }] }])).toEqual({ perAudioMinute: 0.000513 });
    expect(parsePrice([{ property_id: "price", value: [{ unit: "per 1k characters", price: 0.03 }] }])).toEqual({ per1kChars: 0.03 });
    expect(parsePrice([{ property_id: "price", value: [{ unit: "per 512 by 512 tile", price: 0.0000528 }] }])).toEqual({ perTile: 0.0000528 });
    expect(parsePrice([{ property_id: "context_window", value: "1" }])).toBeNull();
    expect(parsePrice(undefined)).toBeNull();
    expect(parsePrice([{ property_id: "price", value: "oops" }])).toBeNull();
  });

  it("prices tokens, with cached input at its own rate", () => {
    const p = parsePrice(DEEPSEEK)!;
    expect(costOf(p, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(1.5);
    // 800k of the 1M input came from the cache.
    expect(costOf(p, { inputTokens: 1_000_000, cachedInputTokens: 800_000 })).toBeCloseTo(0.2 * 0.3 + 0.8 * 0.006);
    // A model without a cached price bills cached tokens as ordinary input.
    expect(costOf({ inputPerM: 1 }, { inputTokens: 1_000_000, cachedInputTokens: 500_000 })).toBeCloseTo(1);
  });

  it("prices audio, characters, tiles and steps", () => {
    expect(costOf({ perAudioMinute: 0.0006 }, { audioSeconds: 30 })).toBeCloseTo(0.0003);
    expect(costOf({ per1kChars: 0.03 }, { characters: 500 })).toBeCloseTo(0.015);
    expect(costOf({ perTile: 0.0000528, perStep: 0.0001056 }, { tiles: 4, steps: 6 })).toBeCloseTo(4 * 0.0000528 + 6 * 0.0001056);
  });
});

describe("free allowance", () => {
  it("converts list prices to neurons at $0.011 per 1,000", () => {
    expect(neuronsForUsd(0.011)).toBeCloseTo(1000);
    expect(neuronsForUsd(0.3)).toBeCloseTo(27_272.7, 0); // matches the pricing page's 27273 neurons per M input tokens
  });

  it("bills only beyond 10,000 neurons, each UTC day on its own", () => {
    expect(FREE_NEURONS_PER_DAY).toBe(10_000);
    expect(billedForNeurons(9_999)).toBe(0);
    expect(billedForNeurons(12_000)).toBeCloseTo(0.022);
    // Two days of 6,000 neurons are both free, though together they pass 10,000.
    const twoDays = sumDays([
      { otherUsd: 0.5, neurons: 6_000, workersAiListUsd: 0.066 },
      { otherUsd: 0, neurons: 6_000, workersAiListUsd: 0.066 },
    ]);
    expect(twoDays.workersAiBilledUsd).toBe(0);
    expect(twoDays.usd).toBeCloseTo(0.5);
    expect(twoDays.neurons).toBe(12_000);
    const busyDay = sumDays([{ otherUsd: 0, neurons: 30_000, workersAiListUsd: 0.33 }]);
    expect(busyDay.usd).toBeCloseTo(0.22);
  });
});

describe("Cloudflare analytics", () => {
  const ACCOUNT = "0123456789abcdef0123456789abcdef";
  const NOW = new Date("2026-12-25T15:00:00Z");
  const rows = [
    { dimensions: { date: "2026-12-24", modelId: "@cf/baai/bge-m3" }, sum: { totalNeurons: 15_000 } },
    { dimensions: { date: "2026-12-25", modelId: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" }, sum: { totalNeurons: 7_000 } },
    { dimensions: { date: "2026-12-25", modelId: "@cf/baai/bge-m3" }, sum: { totalNeurons: 500 } },
  ];

  it("checks account ids", () => {
    expect(isAccountId(ACCOUNT)).toBe(true);
    expect(isAccountId("not-an-id")).toBe(false);
  });

  it("adds up today and the month, applying the allowance per day", () => {
    const s = summarise(ACCOUNT, rows, NOW);
    expect(s.today.neurons).toBe(7_500);
    expect(s.today.billedUsd).toBe(0);
    expect(s.today.byModel[0]).toEqual({ model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214", neurons: 7_000 });
    expect(s.month.neurons).toBe(22_500);
    expect(s.month.billedUsd).toBeCloseTo(0.055); // only the 24th went 5,000 over
    expect(s.month.days.map((d) => d.date)).toEqual(["2026-12-24", "2026-12-25"]);
  });

  it("queries this month and sends the token", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return Response.json({ data: { viewer: { accounts: [{ aiInferenceAdaptiveGroups: rows }] } }, errors: null });
    }) as unknown as typeof fetch;
    const usage = await fetchCloudflareUsage(ACCOUNT, "tok", { now: NOW, fetcher });
    expect(usage.today.neurons).toBe(7_500);
    expect(sent!.url).toBe("https://api.cloudflare.com/client/v4/graphql");
    expect((sent!.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const body = JSON.parse(String(sent!.init.body));
    expect(body.variables).toEqual({ accountTag: ACCOUNT, start: "2026-12-01", end: "2026-12-25" });
    expect(body.query).toContain("aiInferenceAdaptiveGroups");
    expect(body.query).toContain("totalNeurons");
  });

  it("explains a refused token and an unknown account", async () => {
    const refused = (async () => Response.json({ data: null, errors: [{ message: "not authorized for that account" }] })) as unknown as typeof fetch;
    await expect(fetchCloudflareUsage(ACCOUNT, "tok", { fetcher: refused })).rejects.toThrow(/Account Analytics: Read/);
    const empty = (async () => Response.json({ data: { viewer: { accounts: [] } }, errors: null })) as unknown as typeof fetch;
    await expect(fetchCloudflareUsage(ACCOUNT, "tok", { fetcher: empty })).rejects.toThrow(/no account with that ID/);
    const down = (async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch;
    await expect(fetchCloudflareUsage(ACCOUNT, "tok", { fetcher: down })).rejects.toThrow(/error 502/);
  });
});
