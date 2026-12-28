import { billedForNeurons, FREE_NEURONS_PER_DAY } from "@nuxpilot/db";

/**
 * Exact Workers AI usage for the whole Cloudflare account, from the GraphQL Analytics API
 * (dataset `aiInferenceAdaptiveGroups`, `sum.totalNeurons`, by `date` and `modelId`). Optional:
 * needs an API token with Account Analytics: Read, saved in Settings → Usage. Unlike NuxPilot's
 * own ledger it includes every other Worker on the account, which shares the free allowance.
 */

export interface CloudflareUsage {
  accountId: string;
  fetchedAt: number;
  today: { neurons: number; billedUsd: number; byModel: { model: string; neurons: number }[] };
  month: { neurons: number; billedUsd: number; days: { date: string; neurons: number }[] };
  freePerDay: number;
}

const QUERY = `query WorkersAiNeurons($accountTag: string!, $start: Date!, $end: Date!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      aiInferenceAdaptiveGroups(limit: 10000, filter: { date_geq: $start, date_leq: $end }) {
        dimensions { date modelId }
        sum { totalNeurons }
      }
    }
  }
}`;

interface Row {
  dimensions?: { date?: string; modelId?: string };
  sum?: { totalNeurons?: number };
}

/** An account id: 32 hex characters. */
export const isAccountId = (s: string) => /^[0-9a-f]{32}$/i.test(s);

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Turns GraphQL rows into today's and this month's totals. Exported for tests. */
export function summarise(accountId: string, rows: Row[], now = new Date()): CloudflareUsage {
  const today = ymd(now);
  const perDay = new Map<string, number>();
  const todayByModel = new Map<string, number>();
  for (const r of rows) {
    const date = r.dimensions?.date ?? "";
    const n = Number(r.sum?.totalNeurons ?? 0);
    if (!date || !Number.isFinite(n)) continue;
    perDay.set(date, (perDay.get(date) ?? 0) + n);
    if (date === today) {
      const model = r.dimensions?.modelId || "unknown";
      todayByModel.set(model, (todayByModel.get(model) ?? 0) + n);
    }
  }
  const days = [...perDay].map(([date, neurons]) => ({ date, neurons })).sort((a, b) => a.date.localeCompare(b.date));
  const todayNeurons = perDay.get(today) ?? 0;
  return {
    accountId,
    fetchedAt: now.getTime(),
    today: {
      neurons: todayNeurons,
      billedUsd: billedForNeurons(todayNeurons),
      byModel: [...todayByModel].map(([model, neurons]) => ({ model, neurons })).sort((a, b) => b.neurons - a.neurons),
    },
    month: { neurons: days.reduce((n, d) => n + d.neurons, 0), billedUsd: days.reduce((n, d) => n + billedForNeurons(d.neurons), 0), days },
    freePerDay: FREE_NEURONS_PER_DAY,
  };
}

/** Plain-language reason for a failed call. */
function explain(status: number, errors: { message?: string }[] | undefined): string {
  const msg = errors?.map((e) => e.message).filter(Boolean).join("; ") ?? "";
  if (status === 401 || status === 403 || /auth|permission|not authorized/i.test(msg))
    return `Cloudflare refused the token${msg ? ` (${msg})` : ""}. It needs the permission Account Analytics: Read, for this account.`;
  return msg ? `Cloudflare said: ${msg}` : `Cloudflare answered with error ${status}.`;
}

/** Runs the query for this month so far (UTC). Throws with a readable reason. */
export async function fetchCloudflareUsage(
  accountId: string,
  token: string,
  opts: { now?: Date; fetcher?: typeof fetch } = {},
): Promise<CloudflareUsage> {
  const now = opts.now ?? new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const res = await (opts.fetcher ?? fetch)("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: QUERY, variables: { accountTag: accountId, start: ymd(start), end: ymd(now) } }),
  });
  let body: { data?: { viewer?: { accounts?: { aiInferenceAdaptiveGroups?: Row[] }[] } }; errors?: { message?: string }[] | null } = {};
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok || body.errors?.length) throw new Error(explain(res.status, body.errors ?? undefined));
  const accounts = body.data?.viewer?.accounts;
  if (!accounts?.length) throw new Error("Cloudflare found no account with that ID for this token. Check the Account ID, and that the token covers that account.");
  return summarise(accountId, accounts[0]?.aiInferenceAdaptiveGroups ?? [], now);
}
