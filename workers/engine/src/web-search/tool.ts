import { renderWebSearchResults, WebSearchError, type WebSearchResponse } from "agents/websearch";
import { webSearchTool } from "agents/websearch/ai-sdk";
import { FirecrawlError, type FailWhy } from "./firecrawl";
import type { BasicResponse } from "./free";

/** What the search needs from the owner's hub (Durable Object RPC): it picks the level. */
export interface SearchHub {
  webSearch(query: string, limit: number): Promise<WebSearchResponse>;
}

/** Why a level failed: Cloudflare without credits (or never set up) counts as unpaid. */
export function whyFailed(err: unknown): FailWhy {
  if (err instanceof FirecrawlError) return err.why;
  const unpaid = err instanceof WebSearchError && (err.status === 402 || err.code === "web_search_payment_required" || err.code === "web_search_gateway_not_configured");
  return unpaid ? "paid" : "down";
}

/** What the model reads: basic results whole (a forecast is long), with the note under them. */
export function renderSearch(output: WebSearchResponse): string {
  const { basic, note } = output as Partial<BasicResponse>;
  if (!basic) return renderWebSearchResults(output);
  return [renderWebSearchResults(output, { maxDescriptionChars: 3000 }), note].filter(Boolean).join("\n\n");
}

/** The one web search tool, the same in chats, messaging apps, tasks, research and helpers. */
export function ownerSearchTool(hub: () => Promise<SearchHub>): ReturnType<typeof webSearchTool> {
  return {
    // Long enough for a slow first level and then the others.
    ...webSearchTool({ source: { search: async ({ query, limit }) => (await hub()).webSearch(query, limit ?? 5) }, timeoutMs: 90_000 }),
    toModelOutput: ({ output }) => ({ type: "text", value: renderSearch(output as WebSearchResponse) }),
  };
}
