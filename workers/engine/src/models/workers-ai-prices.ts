/**
 * Workers AI list prices, read from Cloudflare's own model catalog (`env.AI.models()`), so they stay
 * current without a table to maintain. Each model's `price` property lists USD per unit, e.g.
 * `{ unit: "per M input tokens", price: 0.3 }`. Neurons are derived from the price (see
 * @nuxpilot/db usage.ts).
 */

export interface WorkersAiPrice {
  inputPerM?: number;
  outputPerM?: number;
  cachedInputPerM?: number;
  perAudioMinute?: number;
  per1kChars?: number;
  perTile?: number;
  perStep?: number;
}

/** What one call used, in whatever units its model is priced in. */
export interface WorkersAiUnits {
  inputTokens?: number;
  outputTokens?: number;
  /** Part of inputTokens served from the prompt cache. */
  cachedInputTokens?: number;
  audioSeconds?: number;
  characters?: number;
  tiles?: number;
  steps?: number;
}

/**
 * Prices the catalog doesn't carry. FLUX.1 schnell is billed per tile and per step
 * (pricing page: $0.0000528 per 512×512 tile, $0.0001056 per step); the catalog lists only tiles.
 */
const EXTRA: Record<string, WorkersAiPrice> = {
  "@cf/black-forest-labs/flux-1-schnell": { perStep: 0.0001056 },
};

/** Reads a catalog entry's `price` property. */
export function parsePrice(properties: { property_id: string; value: unknown }[] | undefined): WorkersAiPrice | null {
  const p = properties?.find((x) => x.property_id === "price");
  if (!p || !Array.isArray(p.value)) return null;
  const out: WorkersAiPrice = {};
  for (const row of p.value as { unit?: unknown; price?: unknown }[]) {
    const unit = String(row?.unit ?? "").toLowerCase();
    const price = Number(row?.price);
    if (!Number.isFinite(price) || price < 0) continue;
    if (unit.includes("cached input token")) out.cachedInputPerM = price;
    else if (unit.includes("input token")) out.inputPerM = price;
    else if (unit.includes("output token")) out.outputPerM = price;
    else if (unit.includes("audio minute")) out.perAudioMinute = price;
    else if (unit.includes("characters")) out.per1kChars = price;
    else if (unit.includes("tile")) out.perTile = price;
    else if (unit.includes("step")) out.perStep = price;
  }
  return Object.keys(out).length ? out : null;
}

/** List price in USD of one call. */
export function costOf(price: WorkersAiPrice, u: WorkersAiUnits): number {
  const cached = Math.min(u.cachedInputTokens ?? 0, u.inputTokens ?? 0);
  const fresh = (u.inputTokens ?? 0) - (price.cachedInputPerM != null ? cached : 0);
  return (
    (fresh * (price.inputPerM ?? 0) +
      (price.cachedInputPerM != null ? cached * price.cachedInputPerM : 0) +
      (u.outputTokens ?? 0) * (price.outputPerM ?? 0)) /
      1_000_000 +
    ((u.audioSeconds ?? 0) / 60) * (price.perAudioMinute ?? 0) +
    ((u.characters ?? 0) / 1000) * (price.per1kChars ?? 0) +
    (u.tiles ?? 0) * (price.perTile ?? 0) +
    (u.steps ?? 0) * (price.perStep ?? 0)
  );
}

const TTL_MS = 6 * 3600_000;
let cache: { at: number; prices: Map<string, WorkersAiPrice> } | null = null;
let loading: Promise<Map<string, WorkersAiPrice>> | null = null;

/** Every model's price, cached per isolate for 6 hours. Empty when the catalog can't be read. */
export async function workersAiPrices(env: Env): Promise<Map<string, WorkersAiPrice>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.prices;
  if (!env.AI) return new Map();
  loading ??= (async () => {
    try {
      const models = (await env.AI.models({ per_page: 500 } as never)) as { id: string; name: string; properties?: { property_id: string; value: unknown }[] }[];
      const prices = new Map<string, WorkersAiPrice>();
      for (const m of models) {
        const id = m.name?.startsWith("@") ? m.name : m.id;
        const price = parsePrice(m.properties);
        if (price || EXTRA[id]) prices.set(id, { ...price, ...EXTRA[id] });
      }
      cache = { at: Date.now(), prices };
      return prices;
    } catch (err) {
      console.warn("[usage] couldn't read Workers AI prices", String(err).slice(0, 200));
      return cache?.prices ?? new Map<string, WorkersAiPrice>();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** One model's price, or null if Cloudflare doesn't list one. */
export async function workersAiPrice(env: Env, model: string): Promise<WorkersAiPrice | null> {
  return (await workersAiPrices(env)).get(model) ?? EXTRA[model] ?? null;
}

/** For tests. */
export function resetPriceCache() {
  cache = null;
  loading = null;
}
