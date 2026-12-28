import type { WebSearchResponse } from "agents/websearch";
import type { BasicResponse } from "./free";
import type { FailWhy } from "./firecrawl";

/** The three levels of web search: `full` and `firecrawl` may not be there, `basic` always is. */
export type SearchLevel = "full" | "firecrawl" | "basic";
export type PaidLevel = Exclude<SearchLevel, "basic">;

export interface LevelState {
  /** Whether its last search worked; null before the first. */
  ok: boolean | null;
  at: number;
  why?: FailWhy;
  /** Failures in a row. */
  fails: number;
  /** It has worked before, so losing it is news. */
  worked: boolean;
  /** The owner was told about this failure. */
  told?: FailWhy;
}
export type LevelStates = Record<PaidLevel, LevelState>;
export const NEW_LEVEL: LevelState = { ok: null, at: 0, fails: 0, worked: false };

/**
 * How long to leave a level alone after it failed. Asking again is free (an unpaid search is
 * refused), so new credits are noticed soon.
 */
const REST_MS: Record<FailWhy, number> = { paid: 10 * 60_000, signin: 10 * 60_000, down: 2 * 60_000 };
/** One failure can be a hiccup; this many in a row is worth a message. */
const DOWN_FAILS = 3;

export const resting = (s: LevelState, now: number) => s.ok === false && now - s.at < REST_MS[s.why ?? "down"];

export const worked = (now: number): LevelState => ({ ok: true, at: now, fails: 0, worked: true });

/** The state after a failure, and whether to tell the owner now: once, until it works again. */
export function failed(s: LevelState, why: FailWhy, now: number): { state: LevelState; tell: boolean } {
  const state: LevelState = { ...s, ok: false, at: now, why, fails: s.fails + 1 };
  const news = why === "down" ? state.fails >= DOWN_FAILS && !s.told : !s.told || s.told === "down";
  const tell = s.worked && news;
  return { state: tell ? { ...state, told: why } : state, tell };
}

const WHERE = "Settings → Web search";
const NEXT: Record<SearchLevel, string> = { full: "your Cloudflare credits", firecrawl: "your Firecrawl account", basic: "basic search, which only covers a few free sources" };

/** What the owner is told when a level stops working, in plain words. */
export function lostLevelNotice(level: PaidLevel, why: FailWhy, next: SearchLevel): string {
  const now = `Until then I'm using ${NEXT[next]}.`;
  if (level === "full") {
    if (why === "paid") return `Your Cloudflare credits for web search have run out. To get full search back, add credits: the steps are in ${WHERE}. ${now}`;
    return `Cloudflare's web search isn't working at the moment. There's nothing you need to do: I'll go back to it when it works. ${now}`;
  }
  if (why === "paid") return `Your Firecrawl account has no searches left for now. I'll go back to it when Firecrawl gives you new ones, usually once a month. ${now}`;
  if (why === "signin") return `Firecrawl has ended its connection to NuxPilot, so I can't search with your account. To use it again, press Connect in ${WHERE}. ${now}`;
  return `Firecrawl isn't working at the moment. There's nothing you need to do: I'll go back to it when it works. ${now}`;
}

/** One level that can be tried: null when the owner doesn't have it. */
export interface Ladder {
  states(): LevelStates;
  save(level: PaidLevel, state: LevelState): void;
  /** Each throws `LevelFailure`-like errors, sorted out by `whyFailed`. */
  full: ((query: string, limit: number) => Promise<WebSearchResponse>) | null;
  firecrawl: ((query: string, limit: number) => Promise<WebSearchResponse>) | null;
  basic(query: string, limit: number): Promise<BasicResponse>;
  whyFailed(err: unknown): FailWhy;
  tell(text: string): void;
  now(): number;
}

/** Cloudflare's credits if there are any, then Firecrawl if it is connected, then the free sources. */
export async function searchLevels(l: Ladder, query: string, limit: number): Promise<WebSearchResponse> {
  const lost: { level: PaidLevel; why: FailWhy }[] = [];
  const tellAbout = (used: SearchLevel) => {
    for (const { level, why } of lost) l.tell(lostLevelNotice(level, why, used));
  };
  for (const level of ["full", "firecrawl"] as const) {
    const ask = l[level];
    if (!ask || resting(l.states()[level], l.now())) continue;
    try {
      const response = await ask(query, limit);
      l.save(level, worked(l.now()));
      tellAbout(level);
      return response;
    } catch (err) {
      const why = l.whyFailed(err);
      console.warn("[search] level failed", JSON.stringify({ level, why, error: String(err).slice(0, 300) }));
      const { state, tell } = failed(l.states()[level], why, l.now());
      l.save(level, state);
      if (tell) lost.push({ level, why });
    }
  }
  tellAbout("basic");
  return l.basic(query, limit);
}
