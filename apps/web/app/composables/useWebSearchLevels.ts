import type { WebSearchStatus } from "@nuxpilot/engine/web-types";

export type SearchLevelId = "basic" | "firecrawl" | "full";
export interface SearchLevelView {
  id: SearchLevelId;
  title: string;
  cost: string;
  about: string;
  inUse: boolean;
  /** Set up, but not in use. */
  ready: boolean;
  /** Why a level that is set up isn't working, in plain words. */
  problem?: string;
}

/** The three levels of web search in plain words, best last. Without a status, only what they are. */
export function searchLevels(status: WebSearchStatus | null): SearchLevelView[] {
  const { full, firecrawl, inUse } = status ?? {};
  return [
    {
      id: "basic",
      title: "Basic",
      cost: "Free, nothing to set up",
      about: "Wikipedia, recent news, Hacker News and weather forecasts. Good for facts and forecasts; it can't find most shops, reviews or local pages.",
      inUse: inUse === "basic",
      ready: true,
    },
    {
      id: "firecrawl",
      title: "Free web search",
      cost: "Free: about 500 searches a month, no card needed",
      about: "Searches the whole web with your own free Firecrawl account.",
      inUse: inUse === "firecrawl",
      ready: Boolean(firecrawl?.connected && firecrawl.ok !== false),
      problem: !firecrawl
        ? undefined
        : !firecrawl.connected
          ? firecrawl.why === "signin" ? "Firecrawl ended the connection. Press Connect to use it again." : undefined
          : firecrawl.why === "paid" ? "No searches left for now. It starts again by itself when Firecrawl gives you new ones."
            : firecrawl.why === "down" ? "Firecrawl didn't answer the last search. It is tried again by itself." : undefined,
    },
    {
      id: "full",
      title: "Full",
      cost: "Paid: about $0.25 for 1,000 searches, from credits you buy at Cloudflare",
      about: "Searches the whole web through Cloudflare, with no monthly limit.",
      inUse: inUse === "full",
      ready: Boolean(full?.ok),
      problem: full?.why === "paid" && full.worked ? "Your credits have run out." : full?.why === "down" && full.worked ? "Cloudflare didn't answer the last search. It is tried again by itself." : undefined,
    },
  ];
}
