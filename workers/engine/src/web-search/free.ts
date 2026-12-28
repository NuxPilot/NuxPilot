import type { WebSearchResponse, WebSearchResult } from "agents/websearch";
import { type FreeSource, placeIn, sourcesFor } from "./query";
import { currentEvents, type FetchLike, globalVoices, hackerNews, PoliteFetch, Weather, wikipedia } from "./sources";

/** A search answered without Cloudflare's paid search. `note` tells the assistant what that means. */
export interface BasicResponse extends WebSearchResponse {
  basic: true;
  note: string;
}

const HOW_TO_GET_MORE = "to search the whole web they can connect a free Firecrawl account or add credits at Cloudflare, both under Settings → Web search in NuxPilot";

export const BASIC_NOTE =
  "Note from NuxPilot: this was basic search. It covers only Wikipedia, news from the last few days (Wikipedia's Current events, Global Voices), Hacker News and weather forecasts (MET Norway), not the whole web. " +
  "You can still read any page whose address you know with web_fetch. " +
  `If you can't answer from this, say so plainly and don't fill the gap from memory: tell the owner that basic search couldn't find it, and that ${HOW_TO_GET_MORE}. ` +
  "Credit what you use with its link; for weather, also write \"Data from MET Norway\".";

export const NO_PLACE_NOTE = "No place was found for the forecast: search again with the name of a town or city. ";

export const noneAboutNote = (place: string) => `No current events story names ${place}, so the top world stories are listed instead. Tell the owner that first. `;

const KEEP_MS = 10 * 60_000;

/** The free search, with its queue and short memory. One per owner (it lives on the hub). */
export class FreeSearch {
  readonly #net: PoliteFetch;
  readonly #weather = new Weather();
  readonly #kept = new Map<string, { at: number; response: BasicResponse }>();
  /** Wikipedia asks for one request at a time. */
  #wikiQueue: Promise<unknown> = Promise.resolve();

  constructor(
    doFetch: FetchLike,
    private readonly now: () => number = Date.now,
  ) {
    this.#net = new PoliteFetch(doFetch, now);
  }

  async search(query: string, limit: number): Promise<BasicResponse> {
    const key = `${limit}|${query.trim().toLowerCase()}`;
    const kept = this.#kept.get(key);
    if (kept && this.now() - kept.at < KEEP_MS) return kept.response;
    const started = this.now();
    const { items, note, failed } = await this.#find(query, limit);
    const response: BasicResponse = { items, metadata: { query, requestId: "", latencyMs: this.now() - started }, basic: true, note };
    // A source that didn't answer may answer next time: don't hold on to an answer without it.
    if (failed) return response;
    if (this.#kept.size >= 50) this.#kept.delete(this.#kept.keys().next().value!);
    this.#kept.set(key, { at: this.now(), response });
    return response;
  }

  async #find(query: string, limit: number): Promise<{ items: WebSearchResult[]; note: string; failed: number }> {
    const plan = sourcesFor(query);
    const first = await this.#ask(plan, query, limit);
    let { items, failed } = first;
    let asked = plan.length;
    let note = (first.noneAbout ? noneAboutNote(first.noneAbout) : "") + BASIC_NOTE;
    if (!items.length) {
      if (plan[0] === "weather" && !failed) note = NO_PLACE_NOTE + BASIC_NOTE;
      // Nothing where it should be: the general sources may still know.
      const rest = (["wikipedia", "hackernews"] as const).filter((s) => !plan.includes(s));
      asked += rest.length;
      const more = await this.#ask(rest, query, limit);
      items = more.items;
      failed += more.failed;
    }
    if (!items.length && failed === asked) throw new Error("None of the free search sources answered.");
    return { items, note, failed };
  }

  /** Ask several sources and mix their results, best source first. */
  async #ask(sources: readonly FreeSource[], query: string, limit: number): Promise<{ items: WebSearchResult[]; failed: number; noneAbout?: string }> {
    let failed = 0;
    let noneAbout: string | undefined;
    const lists = await Promise.all(
      sources.map((s) =>
        this.#run(s, query, limit, (place) => (noneAbout = place)).catch((err) => {
          failed++;
          console.warn("[search] free source failed", JSON.stringify({ source: s, error: String(err) }));
          return [] as WebSearchResult[];
        }),
      ),
    );
    const items: WebSearchResult[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < limit; i++) {
      for (const list of lists) {
        const r = list[i];
        if (!r || seen.has(r.url) || items.length >= limit) continue;
        seen.add(r.url);
        items.push(r);
      }
    }
    return { items, failed, noneAbout };
  }

  #run(source: FreeSource, query: string, limit: number, onNoneAbout: (place: string | undefined) => void): Promise<WebSearchResult[]> {
    const now = this.now();
    switch (source) {
      case "wikipedia":
        return this.#inTurn(() => wikipedia(this.#net, query, limit));
      case "events":
        return this.#inTurn(async () => {
          const { items, noneAbout } = await currentEvents(this.#net, query, limit, now);
          onNoneAbout(noneAbout);
          return items;
        });
      case "weather": {
        const place = placeIn(query);
        return place ? this.#inTurn(() => this.#weather.search(this.#net, place, now)) : Promise.resolve([]);
      }
      case "voices":
        return globalVoices(this.#net, query, limit, now);
      case "hackernews":
        return hackerNews(this.#net, query, limit);
    }
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#wikiQueue.then(work);
    this.#wikiQueue = mine.catch(() => {});
    return mine;
  }
}
