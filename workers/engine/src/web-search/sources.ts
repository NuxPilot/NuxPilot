import type { WebSearchResult } from "agents/websearch";
import { htmlToText } from "../page-headings";
import { daysIn, isNews, keywords, mentions, placeAlone, relevant, topicWords } from "./query";

/**
 * The free sources behind basic web search. No keys, no accounts. Each one's terms were read on
 * 28 December 2026:
 * - Wikipedia: text is CC BY-SA 4.0. Wants a User-Agent with a contact, one request at a time, and
 *   Retry-After obeyed; 200 requests a minute. foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_API_Usage_Guidelines
 *   Its Current events pages are the main news source: a sentence per story, with a link to the report.
 * - Global Voices: CC BY, commercial use included; name the author and link the story.
 *   globalvoices.org/about/global-voices-attribution-policy
 * - Hacker News search: a public API run by Algolia (hn.algolia.com/api) with no stated limits. Y Combinator's
 *   terms bar commercial reuse of the site itself, so only titles and links are shown.
 * - MET Norway weather: CC BY 4.0, commercial use included. Wants a User-Agent with a contact,
 *   at most 4 decimals in coordinates, and no repeat before `Expires`. api.met.no/doc/TermsOfService
 *
 * Looked at and left out: BBC News feeds (no use by AI or business without permission), The
 * Guardian's feeds (personal use only), Open-Meteo (non-commercial only), GDELT (12 to 15 seconds
 * an answer, one request every 5 seconds), Wikinews (closed in May 2026), keyless Tavily, Exa,
 * You.com and OpenAlex (refused), and keyless Firecrawl (they said no to it inside an app).
 */

export const USER_AGENT = "NuxPilot/1.0 (https://nuxpilot.dev; self-hosted personal assistant)";
const TIMEOUT_MS = 6_000;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Fetches for the free sources: named, time limited, and leaving a host alone for as long as it asks. */
export class PoliteFetch {
  readonly #paused = new Map<string, number>();
  constructor(
    private readonly doFetch: FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  async get(url: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}): Promise<Response> {
    const { host } = new URL(url);
    if ((this.#paused.get(host) ?? 0) > this.now()) throw new Error(`${host} asked us to wait`);
    const res = await this.doFetch(url, { ...init, headers: { "user-agent": USER_AGENT, ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 429 || res.status === 503) {
      const seconds = Number(res.headers.get("retry-after"));
      this.pause(host, Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86_400) * 1000 : 60_000);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`${host} answered ${res.status}`);
    }
    return res;
  }

  pause(host: string, ms: number) {
    this.#paused.set(host, this.now() + ms);
  }

  /** The body as JSON. Some services say 200 with an error inside: that is a failure too. */
  async json<T>(url: string): Promise<T> {
    const res = await this.get(url);
    const body = (await res.json()) as { error?: unknown } | null;
    if (!body || typeof body !== "object" || body.error) throw new Error(`${new URL(url).host} answered with an error: ${JSON.stringify(body?.error ?? body).slice(0, 200)}`);
    return body as T;
  }
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const webUrl = (s: unknown): string | null => {
  try {
    const u = new URL(String(s));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};

// ---- Wikipedia ----------------------------------------------------------------------------------

const WIKI = "https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&";

interface WikiPage {
  title: string;
  index?: number;
  extract?: string;
  fullurl?: string;
  description?: string;
  coordinates?: { lat: number; lon: number; globe?: string }[];
  revisions?: { slots?: { main?: { content?: string } } }[];
}
type WikiAnswer = { query?: { pages?: WikiPage[]; redirects?: { from: string; to: string }[]; normalized?: { from: string; to: string }[] } };

export async function wikipedia(net: PoliteFetch, query: string, limit: number): Promise<WebSearchResult[]> {
  // For news, what it is about: "UK news today" would find articles on newspapers.
  const words = isNews(query) ? topicWords(query) : keywords(query);
  if (!words.length) return [];
  const search = async (q: string) => {
    const params = new URLSearchParams({ generator: "search", gsrsearch: q, gsrlimit: String(limit), prop: "extracts|info", exintro: "1", explaintext: "1", exlimit: String(limit), exchars: "700", inprop: "url" });
    return (await net.json<WikiAnswer>(WIKI + params)).query?.pages ?? [];
  };
  let pages = await search(words.join(" "));
  // Every word must match first; a question worded another way still finds something.
  if (!pages.length && words.length > 1) pages = await search(words.join(" OR "));
  // The words can be anywhere in a long article: keep those that are about them.
  const about = words.filter((w) => !/^(?:best|top|good|cheap|cheapest|reviews?|\d{4})$/.test(w));
  if (about.length > 1) pages = pages.filter((p) => mentions(`${p.title} ${p.extract ?? ""}`, about) >= (about.length > 3 ? 2 : 1));
  return pages
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((p) => (p.fullurl ? [{ url: p.fullurl, title: `${p.title} (Wikipedia)`, description: p.extract?.replace(/\s+/g, " ").trim() }] : []));
}

/** "[[Leeds|the city]]" gives "the city"; links out are returned apart. */
function wikiLine(raw: string): { text: string; links: { url: string; label: string }[] } {
  const links: { url: string; label: string }[] = [];
  const text = raw
    .replace(/<!--[\s\S]*?-->|<ref[^>]*>[\s\S]*?<\/ref>|<[^>]+>/g, " ")
    .replace(/\{\{[^{}]*\}\}/g, " ")
    .replace(/\[(https?:\/\/[^\s\]]+)\s*([^\]]*)\]/g, (_, href: string, label: string) => {
      const url = webUrl(href);
      if (url) links.push({ url, label: label.replace(/'{2,}|^\(|\)$/g, "").replace(/^\(|\)$/g, "").trim() });
      return " ";
    })
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/'{2,}/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
  return { text, links };
}

export interface NewsStory {
  text: string;
  topic: string;
  url: string;
  source: string;
}

/** The stories on one day's Current events page. */
export function eventsFrom(wikitext: string): NewsStory[] {
  const out: NewsStory[] = [];
  const parents: string[] = [];
  for (const line of wikitext.split("\n")) {
    const m = /^(\*+)\s*(.+)$/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length;
    const { text, links } = wikiLine(m[2]!);
    parents.length = depth - 1;
    if (links.length && text) out.push({ text, topic: parents.filter(Boolean).join(", "), url: links[0]!.url, source: links[0]!.label });
    else parents[depth - 1] = text;
  }
  return out;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export interface EventsAnswer {
  items: WebSearchResult[];
  /** The place that was asked about, when no story names it: `items` are then the top stories. */
  noneAbout?: string;
}

/** News of the days asked for, or of the last few, from Wikipedia's Current events. */
export async function currentEvents(net: PoliteFetch, query: string, limit: number, now: number): Promise<EventsAnswer> {
  const asked = daysIn(query, now);
  const days = (asked.length ? asked : [0, 1, 2, 3].map((n) => now - n * 86_400_000)).map((t) => new Date(t));
  const titles = days.map((d) => `Portal:Current events/${d.getUTCFullYear()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`);
  const params = new URLSearchParams({ prop: "revisions", rvprop: "content", rvslots: "main", titles: titles.join("|") });
  const pages = (await net.json<WikiAnswer>(WIKI + params)).query?.pages ?? [];
  const words = topicWords(query);
  const byDay: { result: WebSearchResult; matches: boolean }[][] = [];
  for (const [i, title] of titles.entries()) {
    const text = pages.find((p) => p.title === title)?.revisions?.[0]?.slots?.main?.content;
    if (!text) continue;
    const date = days[i]!.toISOString().slice(0, 10);
    byDay.push(
      eventsFrom(text).map((s) => ({
        matches: relevant(`${s.topic} ${s.text}`, words),
        result: {
          url: s.url,
          title: clip(s.text, 140),
          description: `${s.topic ? `${s.topic}: ` : ""}${s.text} (${date}${s.source ? `, reported by ${s.source}` : ""}; summary from Wikipedia's Current events)`,
          lastModifiedDate: date,
        },
      })),
    );
  }
  // Several days asked for: some of each, not only the newest.
  const mixed = asked.length > 1 || /\b(?:days|week|weekend)\b/i.test(query);
  const pick = (all: boolean) => {
    const lists = byDay.map((d) => d.filter((s) => all || s.matches).map((s) => s.result));
    const longest = Math.max(0, ...lists.map((l) => l.length));
    return (mixed ? Array.from({ length: longest }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat() : lists.flat()).slice(0, limit);
  };
  const items = pick(false);
  const place = items.length ? null : placeAlone(query);
  return place ? { items: pick(true), noneAbout: place } : { items };
}

// ---- Global Voices ------------------------------------------------------------------------------

const MAX_AGE_MS = 120 * 86_400_000;

export async function globalVoices(net: PoliteFetch, query: string, limit: number, now: number): Promise<WebSearchResult[]> {
  const words = topicWords(query);
  const url = words.length ? `https://globalvoices.org/?${new URLSearchParams({ s: words.join(" "), feed: "rss2" })}` : "https://globalvoices.org/feed/";
  const xml = await (await net.get(url)).text();
  if (!/<rss\b/i.test(xml)) throw new Error("globalvoices.org didn't answer with a feed");
  const out: WebSearchResult[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = (tag: string) => {
      const inner = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(item!)?.[1] ?? "";
      return htmlToText(inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
    };
    const link = webUrl(field("link"));
    const at = Date.parse(field("pubDate"));
    const title = field("title");
    const about = field("description");
    if (!link || !title || !(now - at < MAX_AGE_MS) || !relevant(`${title} ${about}`, words)) continue;
    const author = field("dc:creator");
    out.push({ url: link, title, description: `${about} (${author ? `by ${author}, ` : ""}Global Voices)`, lastModifiedDate: new Date(at).toISOString().slice(0, 10) });
  }
  return out.slice(0, limit);
}

// ---- Hacker News --------------------------------------------------------------------------------

export async function hackerNews(net: PoliteFetch, query: string, limit: number): Promise<WebSearchResult[]> {
  const words = topicWords(query);
  if (!words.length) return [];
  const params = new URLSearchParams({ query: words.join(" "), tags: "story", hitsPerPage: String(limit) });
  const body = await net.json<{ hits?: { objectID?: string; title?: string; url?: string; points?: number; num_comments?: number; created_at?: string }[] }>(`https://hn.algolia.com/api/v1/search?${params}`);
  if (!Array.isArray(body.hits)) throw new Error("hn.algolia.com answered without results");
  return body.hits.flatMap((h) => {
    if (!h.title || !h.objectID) return [];
    const talk = `https://news.ycombinator.com/item?id=${encodeURIComponent(h.objectID)}`;
    const date = h.created_at?.slice(0, 10);
    return [{
      url: webUrl(h.url) ?? talk,
      title: h.title,
      description: `Shared on Hacker News${date ? ` on ${date}` : ""}: ${h.points ?? 0} points, ${h.num_comments ?? 0} comments. Discussion: ${talk}`,
      ...(date ? { lastModifiedDate: date } : {}),
    }];
  });
}

// ---- Weather ------------------------------------------------------------------------------------

export interface Place {
  name: string;
  about: string;
  lat: number;
  lon: number;
}

/** Where a place is, from its Wikipedia article. */
export async function findPlace(net: PoliteFetch, place: string): Promise<Place | null> {
  const found = (p: WikiPage | undefined): Place | null => {
    const c = p?.coordinates?.[0];
    if (!p || !c || (c.globe && c.globe !== "earth")) return null;
    return { name: p.title, about: p.description ?? "", lat: c.lat, lon: c.lon };
  };
  const props = { prop: "coordinates|description" };
  // The name as an article title: all of it, up to its comma, then without its last word ("Leeds UK").
  const names = [...new Set([place, place.split(",")[0]!.trim(), place.replace(/[\s,]+\S+$/, "")])].filter((n) => n && !n.includes("|"));
  const q = (await net.json<WikiAnswer>(WIKI + new URLSearchParams({ ...props, titles: names.map((n) => n[0]!.toUpperCase() + n.slice(1)).join("|"), redirects: "1" }))).query;
  for (const n of names) {
    let title = n[0]!.toUpperCase() + n.slice(1);
    for (const step of [q?.normalized, q?.redirects]) title = step?.find((r) => r.from === title)?.to ?? title;
    const hit = found(q?.pages?.find((p) => p.title === title));
    if (hit) return hit;
  }
  const near = (await net.json<WikiAnswer>(WIKI + new URLSearchParams({ ...props, generator: "search", gsrsearch: place, gsrlimit: "5" }))).query?.pages ?? [];
  return near.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(found).find(Boolean) ?? null;
}

interface Step {
  time: string;
  data: {
    instant?: { details?: { air_temperature?: number; wind_speed?: number } };
    next_1_hours?: { summary?: { symbol_code?: string }; details?: { precipitation_amount?: number } };
    next_6_hours?: { summary?: { symbol_code?: string }; details?: { precipitation_amount?: number } };
  };
}

const sky = (code: string | undefined) => (code ?? "").replace(/_(day|night|polartwilight)$/, "").replace(/(heavy|light|partly|clear|and|showers|thunder)/g, " $1 ").replace(/\s+/g, " ").trim();

/** MET Norway's forecast as text: the next day in steps of three hours, then a line a day. */
export function forecastText(series: Step[]): string {
  const next = series.slice(0, 24).filter((_, i) => i % 3 === 0).map((s) => {
    const d = s.data.instant?.details;
    const ahead = s.data.next_1_hours ?? s.data.next_6_hours;
    return `${s.time.slice(5, 10)} ${s.time.slice(11, 16)}: ${Math.round(d?.air_temperature ?? 0)}°C, ${sky(ahead?.summary?.symbol_code) || "no summary"}, wind ${Math.round(d?.wind_speed ?? 0)} m/s`;
  });
  const days = new Map<string, Step[]>();
  for (const s of series) days.set(s.time.slice(0, 10), [...(days.get(s.time.slice(0, 10)) ?? []), s]);
  const daily = [...days].map(([day, steps]) => {
    const temps = steps.flatMap((s) => s.data.instant?.details?.air_temperature ?? []);
    const winds = steps.flatMap((s) => s.data.instant?.details?.wind_speed ?? []);
    const rain = steps.reduce((sum, s) => sum + ((s.data.next_1_hours ?? s.data.next_6_hours)?.details?.precipitation_amount ?? 0), 0);
    const noon = steps.find((s) => s.time.slice(11, 13) === "12") ?? steps[0]!;
    return `${day}: ${Math.round(Math.min(...temps))} to ${Math.round(Math.max(...temps))}°C, ${sky((noon.data.next_6_hours ?? noon.data.next_1_hours)?.summary?.symbol_code) || "no summary"}, ${rain.toFixed(1)} mm rain or snow, wind up to ${Math.round(Math.max(...winds))} m/s`;
  });
  return `Times are UTC. Next 24 hours: ${next.join("; ")}. By day: ${daily.join("; ")}.`;
}

export class Weather {
  readonly #kept = new Map<string, { until: number; result: WebSearchResult }>();

  async search(net: PoliteFetch, place: string, now: number): Promise<WebSearchResult[]> {
    const at = await findPlace(net, place);
    if (!at) return [];
    const lat = at.lat.toFixed(2);
    const lon = at.lon.toFixed(2);
    const key = `${at.name}|${lat}|${lon}`;
    const kept = this.#kept.get(key);
    if (kept && kept.until > now) return [kept.result];
    const res = await net.get(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`);
    const body = (await res.json()) as { properties?: { timeseries?: Step[] } };
    const series = body?.properties?.timeseries;
    if (!Array.isArray(series) || !series.length) throw new Error("api.met.no answered without a forecast");
    const result: WebSearchResult = {
      url: `https://www.yr.no/en/forecast/daily-table/${lat},${lon}`,
      title: `Weather forecast for ${at.name}${at.about ? ` (${at.about})` : ""}`,
      description: `${forecastText(series)} Data from MET Norway.`,
      lastModifiedDate: new Date(now).toISOString(),
    };
    if (this.#kept.size > 50) this.#kept.clear();
    this.#kept.set(key, { until: Math.max(Date.parse(res.headers.get("expires") ?? "") || 0, now + 30 * 60_000), result });
    return [result];
  }
}
