import { WebSearchError } from "agents/websearch";
import { describe, expect, it, vi } from "vitest";
import { withKeyHeader, checkKeyHeader } from "../src/mcp-sealed-storage";
import { Firecrawl, FirecrawlError } from "../src/web-search/firecrawl";
import { BASIC_NOTE, FreeSearch } from "../src/web-search/free";
import { type Ladder, lostLevelNotice, NEW_LEVEL, searchLevels } from "../src/web-search/levels";
import { daysIn, keywords, placeAlone, placeIn, sourcesFor, topicWords } from "../src/web-search/query";
import { eventsFrom, USER_AGENT } from "../src/web-search/sources";
import { renderSearch, whyFailed } from "../src/web-search/tool";

const NOW = Date.UTC(2026, 11, 28, 9);
const json = (body: unknown, init?: ResponseInit) => Response.json(body, init);
const wikiPages = (...titles: string[]) =>
  json({ query: { pages: titles.map((title, i) => ({ title, index: i + 1, extract: `About ${title}, the Mona Lisa and one other thing.`, fullurl: `https://en.wikipedia.org/wiki/${title.replace(/ /g, "_")}` })) } });
const EVENTS = `{{Current events|content=
;Armed conflicts and attacks
*[[Sudan conflict|Sudanese civil war]]
**A ceasefire in [[Sudan]] is agreed. [https://www.reuters.com/a (Reuters)]
*Rail strikes begin across the [[United Kingdom]]. [https://apnews.com/b (AP)], [https://x.example/c (X)]
}}`;
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>Sudan&#8217;s ceasefire and the press</title><link>https://globalvoices.org/2026/12/20/sudan/</link><dc:creator><![CDATA[A. Writer]]></dc:creator><pubDate>Sun, 20 Dec 2026 10:00:00 +0000</pubDate><description><![CDATA[<p>What the ceasefire means in Sudan.</p>]]></description></item>
<item><title>Old Sudan ceasefire story</title><link>https://globalvoices.org/2020/1/1/old/</link><pubDate>Wed, 01 Jan 2020 10:00:00 +0000</pubDate><description>Sudan ceasefire</description></item>
</channel></rss>`;
const step = (time: string, t: number) => ({ time, data: { instant: { details: { air_temperature: t, wind_speed: 4.2 } }, next_1_hours: { summary: { symbol_code: "lightrain" }, details: { precipitation_amount: 0.5 } } } });

type Route = (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined;
function net(route: Route) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const doFetch = async (url: string, init?: RequestInit) => {
    calls.push({ url: new URL(url), init });
    return (await route(new URL(url), init)) ?? new Response("no", { status: 404 });
  };
  return { calls, doFetch, hosts: () => calls.map((c) => c.url.host) };
}
const usual: Route = (u) => {
  if (u.host === "en.wikipedia.org") {
    if (u.searchParams.get("prop") === "revisions") return json({ query: { pages: [{ title: "Portal:Current events/2026 December 28", revisions: [{ slots: { main: { content: EVENTS } } }] }] } });
    if (u.searchParams.get("titles")?.includes("Leeds")) return json({ query: { pages: [{ title: "Leeds", description: "City in West Yorkshire", coordinates: [{ lat: 53.7997, lon: -1.5492, globe: "earth" }] }] } });
    return wikiPages("Alpha", "Beta");
  }
  if (u.host === "globalvoices.org") return new Response(RSS);
  if (u.host === "hn.algolia.com") return json({ hits: [{ objectID: "1", title: "Rust 2.0 released", url: "https://rust.example/", points: 9, num_comments: 3, created_at: "2026-12-01T00:00:00Z" }] });
  if (u.host === "api.met.no") return json({ properties: { timeseries: [step("2026-12-28T09:00:00Z", 3), step("2026-12-28T12:00:00Z", 6), step("2026-12-29T12:00:00Z", -2)] } }, { headers: { expires: new Date(NOW + 3_600_000).toUTCString() } });
  return undefined;
};

describe("reading the question", () => {
  it("picks sources that suit it", () => {
    expect(sourcesFor("weather in Leeds tomorrow")).toEqual(["weather"]);
    expect(sourcesFor("will it rain in York today")).toEqual(["weather"]);
    expect(sourcesFor("average weather in Spain in May")).toEqual(["wikipedia"]);
    expect(sourcesFor("latest news about Sudan")).toEqual(["events", "voices"]);
    expect(sourcesFor("latest news Sudan ceasefire")).toEqual(["events", "voices", "wikipedia"]);
    expect(sourcesFor("best TypeScript framework")).toEqual(["hackernews", "wikipedia"]);
    expect(sourcesFor("who painted the Mona Lisa")).toEqual(["wikipedia"]);
  });

  it("finds the place and the words that matter", () => {
    expect(placeIn("What's the weather like in Leeds, UK tomorrow?")).toBe("Leeds, UK");
    expect(placeIn("weather forecast New York 2026-12-29")).toBe("New York");
    expect(placeIn("will it rain tomorrow")).toBe("");
    expect(keywords("What is the capital of the US?")).toEqual(["capital", "us"]);
  });
});

describe("asking for news", () => {
  it("doesn't take world, dates or filler for the subject", () => {
    for (const q of [
      "news today", "world news today", "latest world news", "world news 27 28 December 2026", "Current events December 2026", "international headlines this week",
      "what are the biggest world news stories from the last two days?", "global news Monday 28th December", "news 2026-12-28", "news in May", "top stories from around the world",
    ]) expect(topicWords(q), q).toEqual([]);
    expect(topicWords("UK news 28 December 2026")).toEqual(["uk"]);
    expect(topicWords("United States election news")).toEqual(["us", "election"]);
    // Names keep their words.
    expect(topicWords("World Cup news")).toEqual(["world", "cup"]);
    expect(topicWords("women's march news")).toEqual(["women's", "march"]);
    expect(topicWords("Theresa May news")).toEqual(["theresa", "may"]);
    expect(topicWords("latest iPhone 17 news")).toEqual(["iphone", "17"]);
  });

  it("reads the days asked for", () => {
    const days = (q: string) => daysIn(q, NOW).map((d) => new Date(d).toISOString().slice(0, 10));
    expect(days("world news 27 28 December 2026")).toEqual(["2026-12-28", "2026-12-27"]);
    expect(days("news from 24 to 26 Dec")).toEqual(["2026-12-26", "2026-12-25", "2026-12-24"]);
    expect(days("news December 25th, 2026")).toEqual(["2026-12-25"]);
    expect(days("news 2026-12-01")).toEqual(["2026-12-01"]);
    expect(days("yesterday's news")).toEqual(["2026-12-27"]);
    expect(days("news 30 December")).toEqual(["2025-12-30"]);
    for (const q of ["world news today", "news December 2026", "news 31 February", "news 5 January 2027", "iPhone 17 news"]) expect(days(q), q).toEqual([]);
  });

  it("knows a place on its own", () => {
    expect(placeAlone("UK news today")).toBe("UK");
    expect(placeAlone("latest news from South Africa")).toBe("South Africa");
    expect(placeAlone("news in the United Kingdom")).toBe("UK");
    for (const q of ["UK rail strikes news", "bitcoin news", "news today"]) expect(placeAlone(q), q).toBeNull();
  });

  /** One story a day, and rail strikes in the UK on the 28th. */
  const pages = (withUk: boolean): Route => (u) => {
    if (u.searchParams.get("prop") !== "revisions") return usual(u);
    const titles = u.searchParams.get("titles")!.split("|");
    const page = (t: string) => `*Something happens in Peru on ${t.slice(-2).trim()}. [https://news.example/${t.slice(-2).trim()} (R)]\n*A second thing in Chile on ${t.slice(-2).trim()}. [https://news.example/b${t.slice(-2).trim()} (R)]${withUk && t.endsWith(" 28") ? "\n*Rail strikes begin in England. [https://news.example/uk (AP)]" : ""}`;
    return json({ query: { pages: titles.map((title) => ({ title, revisions: [{ slots: { main: { content: page(title) } } }] })) } });
  };

  it("finds the stories however it is worded", async () => {
    for (const q of ["news today", "world news today", "latest world news", "Current events December 2026"]) {
      const r = await new FreeSearch(net(pages(true)).doFetch, () => NOW).search(q, 5);
      expect(r.items[0]!.url, q).toBe("https://news.example/28");
      expect(r.note, q).toBe(BASIC_NOTE);
    }
    const dated = await new FreeSearch(net(pages(false)).doFetch, () => NOW).search("world news 26 27 December 2026", 10);
    const events = dated.items.map((i) => i.url).filter((u) => u.includes("news.example"));
    expect(events).toEqual(["https://news.example/27", "https://news.example/26", "https://news.example/b27", "https://news.example/b26"]);
  });

  it("gives the place's stories, or the top ones and says none was about it", async () => {
    const uk = await new FreeSearch(net(pages(true)).doFetch, () => NOW).search("UK news today", 5);
    expect(uk.items.map((i) => i.url)).toEqual(["https://news.example/uk"]);
    expect(uk.note).toBe(BASIC_NOTE);
    const none = await new FreeSearch(net(pages(false)).doFetch, () => NOW).search("UK news today", 5);
    expect(none.items[0]!.url).toBe("https://news.example/28");
    expect(none.note).toMatch(/^No current events story names UK, .*Tell the owner that first\./);
    // A subject isn't a place: other stories would be no answer.
    const topic = await new FreeSearch(net(pages(false)).doFetch, () => NOW).search("bitcoin news", 5);
    expect(topic.items.some((i) => i.url.includes("news.example"))).toBe(false);
  });
});

describe("free search", () => {
  it("answers from Wikipedia, names itself, and remembers the answer for a while", async () => {
    let now = NOW;
    const n = net(usual);
    const free = new FreeSearch(n.doFetch, () => now);
    const r = await free.search("who painted the Mona Lisa", 5);
    expect(r.items.map((i) => i.title)).toEqual(["Alpha (Wikipedia)", "Beta (Wikipedia)"]);
    expect(r).toMatchObject({ basic: true, note: BASIC_NOTE });
    expect(n.calls[0]!.init?.headers).toMatchObject({ "user-agent": USER_AGENT });
    await free.search("Who painted the Mona Lisa ", 5);
    expect(n.calls).toHaveLength(1);
    now += 11 * 60_000;
    await free.search("who painted the Mona Lisa", 5);
    expect(n.calls).toHaveLength(2);
  });

  it("mixes news sources, keeps to the topic, and credits them", async () => {
    const r = await new FreeSearch(net(usual).doFetch, () => NOW).search("latest news Sudan ceasefire", 5);
    expect(r.items.slice(0, 2).map((i) => i.url)).toEqual(["https://www.reuters.com/a", "https://globalvoices.org/2026/12/20/sudan/"]);
    expect(r.items[0]!.description).toContain("2026-12-28, reported by Reuters; summary from Wikipedia's Current events");
    expect(r.items[1]!.description).toBe("What the ceasefire means in Sudan. (by A. Writer, Global Voices)");
    expect(JSON.stringify(r.items)).not.toMatch(/apnews|Old Sudan/);
  });

  it("reads a day of current events", () => {
    expect(eventsFrom(EVENTS)).toEqual([
      { text: "A ceasefire in Sudan is agreed.", topic: "Sudanese civil war", url: "https://www.reuters.com/a", source: "Reuters" },
      expect.objectContaining({ text: expect.stringMatching(/^Rail strikes begin across the United Kingdom\./), topic: "", url: "https://apnews.com/b", source: "AP" }),
    ]);
  });

  it("gives a forecast with MET Norway's credit, and asks again only when it has expired", async () => {
    let now = NOW;
    const n = net(usual);
    const free = new FreeSearch(n.doFetch, () => now);
    const [item] = (await free.search("weather in Leeds", 5)).items;
    expect(item!.title).toBe("Weather forecast for Leeds (City in West Yorkshire)");
    expect(item!.description).toMatch(/2026-12-28: 3 to 6°C, light rain, 1\.0 mm.*2026-12-29: -2 to -2°C.*Data from MET Norway\.$/);
    const met = () => n.calls.filter((c) => c.url.host === "api.met.no");
    expect(met()[0]!.url.search).toBe("?lat=53.80&lon=-1.55");
    now += 30 * 60_000;
    await free.search("weather in Leeds", 5);
    expect(met()).toHaveLength(1);
    now += 40 * 60_000;
    await free.search("weather in Leeds", 5);
    expect(met()).toHaveLength(2);
  });

  it("asks Wikipedia one thing at a time", async () => {
    let open = 0;
    let most = 0;
    const free = new FreeSearch(async (url) => {
      const wiki = new URL(url).host === "en.wikipedia.org";
      if (wiki) most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 5));
      if (wiki) open--;
      return usual(new URL(url))!;
    }, () => NOW);
    await Promise.all(["one thing", "another thing", "latest news Sudan"].map((q) => free.search(q, 5)));
    expect(most).toBe(1);
  });

  it("skips a source that fails, says 200 with an error inside, or asks for a pause; fails only when all do", async () => {
    const n = net((u) => (u.host === "en.wikipedia.org" ? json({ error: { code: "ratelimited" } }) : usual(u)));
    const free = new FreeSearch(n.doFetch, () => NOW);
    expect((await free.search("rust programming", 5)).items.map((i) => i.title)).toEqual(["Rust 2.0 released"]);
    // An answer with a source missing isn't kept.
    await free.search("rust programming", 5);
    expect(n.hosts().filter((h) => h === "hn.algolia.com")).toHaveLength(2);

    const busy = net(() => new Response("", { status: 429, headers: { "retry-after": "120" } }));
    const none = new FreeSearch(busy.doFetch, () => NOW);
    await expect(none.search("rust programming", 5)).rejects.toThrow(/None of the free search sources/);
    await expect(none.search("rust programming", 5)).rejects.toThrow();
    expect(busy.hosts().sort()).toEqual(["en.wikipedia.org", "hn.algolia.com"]);
  });

  it("answers with nothing, not an error, when the sources know nothing", async () => {
    const r = await new FreeSearch(net((u) => (u.host === "hn.algolia.com" ? json({ hits: [] }) : json({ batchcomplete: true }))).doFetch, () => NOW).search("price of the Zorblax 9 kettle", 5);
    expect(r.items).toEqual([]);
    expect(renderSearch(r)).toContain("say so plainly");
  });
});

const basicAnswer = { items: [], metadata: { query: "q", requestId: "", latencyMs: 1 }, basic: true as const, note: BASIC_NOTE };
const found = (title: string) => ({ items: [{ url: `https://${title}.example/`, title }], metadata: { query: "q", requestId: "", latencyMs: 1 } });
const unpaid = () => new WebSearchError("Payment required", { code: "web_search_payment_required", status: 402 } as never);

describe("the three levels", () => {
  function setup(has: { full?: boolean; firecrawl?: boolean } = {}) {
    let now = NOW;
    const states = { full: NEW_LEVEL, firecrawl: NEW_LEVEL };
    const told: string[] = [];
    const full = vi.fn(async () => found("full") as never);
    const firecrawl = vi.fn(async () => found("firecrawl") as never);
    const ladder: Ladder = {
      states: () => ({ ...states }),
      save: (level, state) => void (states[level] = state),
      full: has.full === false ? null : full,
      firecrawl: has.firecrawl === false ? null : firecrawl,
      basic: async () => basicAnswer,
      whyFailed,
      tell: (t) => void told.push(t),
      now: () => now,
    };
    const search = async () => {
      const r = await searchLevels(ladder, "q", 5);
      return "basic" in r ? "basic" : r.items[0]!.title;
    };
    return { full, firecrawl, told, states, search, wait: (minutes: number) => void (now += minutes * 60_000) };
  }

  it("uses credits first, then Firecrawl, then the free sources", async () => {
    const s = setup();
    expect(await s.search()).toBe("full");
    expect(s.firecrawl).not.toHaveBeenCalled();
    s.full.mockRejectedValue(unpaid());
    expect(await s.search()).toBe("firecrawl");
    s.firecrawl.mockRejectedValue(new FirecrawlError("paid", "out"));
    expect(await s.search()).toBe("basic");
    expect(await setup({ full: false, firecrawl: false }).search()).toBe("basic");
  });

  it("never had credits: no message, no failing search each time, and new credits are noticed", async () => {
    const s = setup({ firecrawl: false });
    s.full.mockRejectedValue(unpaid());
    for (let i = 0; i < 3; i++) expect(await s.search()).toBe("basic");
    expect(s.full).toHaveBeenCalledTimes(1);
    s.wait(11);
    s.full.mockResolvedValue(found("full") as never);
    expect(await s.search()).toBe("full");
    expect(s.told).toEqual([]);
  });

  it("tells the owner once when something runs out, and again only after it has worked in between", async () => {
    const s = setup();
    await s.search();
    s.full.mockRejectedValue(unpaid());
    for (let i = 0; i < 4; i++) {
      await s.search();
      s.wait(11);
    }
    expect(s.told).toHaveLength(1);
    expect(s.told[0]).toMatch(/^Your Cloudflare credits for web search have run out\..*using your Firecrawl account\.$/);
    s.firecrawl.mockRejectedValue(new FirecrawlError("paid", "out"));
    for (let i = 0; i < 3; i++) {
      await s.search();
      s.wait(11);
    }
    expect(s.told).toHaveLength(2);
    expect(s.told[1]).toMatch(/Firecrawl account has no searches left.*basic search/);
    s.full.mockResolvedValue(found("full") as never);
    await s.search();
    s.full.mockRejectedValue(unpaid());
    await s.search();
    expect(s.told).toHaveLength(3);
  });

  it("moves on quietly from a hiccup, and says so once when it keeps failing", async () => {
    const s = setup();
    await s.search();
    s.full.mockRejectedValue(new Error("timed out"));
    expect(await s.search()).toBe("firecrawl");
    expect(s.told).toEqual([]);
    for (let i = 0; i < 6; i++) {
      s.wait(3);
      await s.search();
    }
    expect(s.told).toEqual([expect.stringMatching(/isn't working at the moment/)]);
    for (const t of [...s.told, lostLevelNotice("firecrawl", "signin", "basic")]) expect(t).not.toMatch(/402|error|token|OAuth/i);
  });

  it("shows the model the note only after a basic search", () => {
    expect(renderSearch(basicAnswer)).toContain("Settings → Web search");
    expect(renderSearch(found("full"))).not.toContain("NuxPilot");
    const long = { ...basicAnswer, items: [{ url: "https://x.example/", title: "Forecast", description: `${"x".repeat(2500)}END` }] };
    expect(renderSearch(long)).toContain("END");
  });
});

describe("the owner's Firecrawl account", () => {
  /** Firecrawl as its docs describe it: single-use refresh tokens, and reuse ends the connection. */
  function fakeFirecrawl() {
    let now = NOW;
    let n = 0;
    let live: { access: string; refresh: string } | null = null;
    const spent = new Set<string>();
    const log: string[] = [];
    let searchAnswer: (() => Response) | null = null;
    const challenges: { challenge: string; clientId: string } = { challenge: "", clientId: "" };
    const issue = () => {
      live = { access: `fco_${++n}`, refresh: `fcr_${n}` };
      return json({ access_token: live.access, refresh_token: live.refresh, expires_in: 3600 });
    };
    const doFetch = async (url: string, init?: RequestInit) => {
      await new Promise((r) => setTimeout(r, 2));
      const path = new URL(url).pathname;
      if (path.endsWith("/register")) {
        log.push("register");
        expect(JSON.parse(String(init?.body))).toMatchObject({ client_name: "NuxPilot", token_endpoint_auth_method: "none" });
        return json({ client_id: `client-${++n}` }, { status: 201 });
      }
      const form = new URLSearchParams(String(init?.body));
      if (path.endsWith("/token") && form.get("grant_type") === "authorization_code") {
        log.push("code");
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier")!)));
        const ok = Buffer.from(hash).toString("base64url") === challenges.challenge && form.get("client_id") === challenges.clientId && form.get("code") === "good";
        return ok ? issue() : json({ error: "invalid_grant" }, { status: 400 });
      }
      if (path.endsWith("/token")) {
        log.push("refresh");
        const token = form.get("refresh_token")!;
        if (spent.has(token)) live = null;
        if (live?.refresh !== token) return json({ error: "invalid_grant" }, { status: 400 });
        spent.add(token);
        return issue();
      }
      if (path.endsWith("/revoke")) {
        log.push(`revoke ${form.get("token")}`);
        live = null;
        return new Response("");
      }
      log.push("search");
      if (new Headers(init?.headers).get("authorization") !== `Bearer ${live?.access}`) return json({ success: false, error: "Unauthorized: Invalid or expired OAuth token" }, { status: 401 });
      return searchAnswer?.() ?? json({ success: true, data: { web: [{ url: "https://a.example/", title: "A", description: "a" }, { url: "javascript:1", title: "bad" }] } });
    };
    const kept = new Map<string, unknown>();
    const store = { get: async <T>(k: string) => structuredClone(kept.get(k)) as T | undefined, put: async (k: string, v: unknown) => void kept.set(k, structuredClone(v)), delete: async (k: string) => void kept.delete(k) };
    const fc = new Firecrawl(store, doFetch, () => now);
    const start = async () => {
      const url = new URL(await fc.start("https://me.example/settings/search"));
      challenges.challenge = url.searchParams.get("code_challenge")!;
      challenges.clientId = url.searchParams.get("client_id")!;
      return url;
    };
    return {
      fc, log, kept, start,
      connect: async () => fc.finish({ code: "good", state: (await start()).searchParams.get("state")! }),
      later: (minutes: number) => void (now += minutes * 60_000),
      answer: (a: (() => Response) | null) => void (searchAnswer = a),
      endAccess: () => void (live = live && { ...live, access: "gone" }),
      revoke: () => void (live = null),
    };
  }

  it("registers itself, signs in with PKCE, and searches", async () => {
    const f = fakeFirecrawl();
    const url = await f.start();
    expect(url.origin + url.pathname).toBe("https://www.firecrawl.dev/api/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ code_challenge_method: "S256", redirect_uri: "https://me.example/settings/search", resource: "https://api.firecrawl.dev/" });
    await expect(f.fc.finish({ code: "good", state: "someone else's" })).rejects.toThrow(/no longer valid/);
    const state = url.searchParams.get("state")!;
    await f.fc.finish({ code: "good", state });
    await expect(f.fc.finish({ code: "good", state })).rejects.toThrow(/no longer valid/);
    expect(await f.fc.search("q", 5)).toEqual([{ url: "https://a.example/", title: "A", description: "a" }]);
  });

  it("connects nothing when the owner cancels, waits too long or the code is wrong", async () => {
    const f = fakeFirecrawl();
    await expect(f.fc.finish({ state: (await f.start()).searchParams.get("state")! })).rejects.toThrow(/cancelled/);
    const late = (await f.start()).searchParams.get("state")!;
    f.later(31);
    await expect(f.fc.finish({ code: "good", state: late })).rejects.toThrow(/no longer valid/);
    await expect(f.fc.finish({ code: "bad", state: (await f.start()).searchParams.get("state")! })).rejects.toThrow(/Press Connect/);
    expect(await f.fc.connected()).toBe(false);
    // Registered once, and anew only after a try that never came back.
    expect(f.log.filter((l) => l === "register")).toHaveLength(2);
  });

  it("renews its access once, however many searches need it at the same moment", async () => {
    const f = fakeFirecrawl();
    await f.connect();
    f.later(60);
    const all = await Promise.all(Array.from({ length: 8 }, () => f.fc.search("q", 5)));
    expect(all.every((r) => r.length === 1)).toBe(true);
    expect(f.log.filter((l) => l === "refresh")).toHaveLength(1);
    // Ended early by Firecrawl: the same, after their refusals.
    f.endAccess();
    await Promise.all(Array.from({ length: 5 }, () => f.fc.search("q", 5)));
    expect(f.log.filter((l) => l === "refresh")).toHaveLength(2);
    expect(await f.fc.connected()).toBe(true);
  });

  it("asks for a new sign-in when the owner ended it at Firecrawl, without trying the token again", async () => {
    const f = fakeFirecrawl();
    await f.connect();
    f.revoke();
    const all = await Promise.allSettled(Array.from({ length: 3 }, () => f.fc.search("q", 5)));
    for (const r of all) expect(r).toMatchObject({ status: "rejected", reason: { why: "signin" } });
    expect(f.log.filter((l) => l === "refresh")).toHaveLength(1);
    expect(await f.fc.connected()).toBe(false);
  });

  it("knows out of credits from out of order, also inside a 200", async () => {
    const f = fakeFirecrawl();
    await f.connect();
    for (const [answer, why] of [
      [() => json({ success: false, error: "Insufficient credits" }, { status: 402 }), "paid"],
      [() => json({ success: false, error: "Something" }), "down"],
      [() => new Response("<html>"), "down"],
      [() => json({ error: "busy" }, { status: 503 }), "down"],
    ] as const) {
      f.answer(answer);
      await expect(f.fc.search("q", 5)).rejects.toMatchObject({ why });
    }
    expect(await f.fc.connected()).toBe(true);
  });

  it("disconnects at both ends, waiting for a renewal under way", async () => {
    const f = fakeFirecrawl();
    await f.connect();
    f.later(60);
    const search = f.fc.search("q", 5).catch(() => "gone");
    expect(await f.fc.disconnect()).toBe(true);
    await search;
    const renewed = f.log.indexOf("refresh");
    expect(renewed).toBeGreaterThan(-1);
    expect(f.log.find((l) => l.startsWith("revoke"))).toBe("revoke fcr_3");
    expect(f.kept.size).toBe(0);
  });
});

describe("a connector's key header", () => {
  it("is checked", () => {
    expect(checkKeyHeader(" x-api-key: ", "k")).toBe("x-api-key");
    expect(checkKeyHeader("", "k")).toBeNull();
    expect(() => checkKeyHeader("x-api-key", null)).toThrow(/Enter the key/);
    for (const bad of ["x api key", "host", "Content-Type", "mcp-session-id", "a\nb"]) expect(() => checkKeyHeader(bad, "k"), bad).toThrow(/can't be used/);
  });

  it("goes to the connector's own address and nowhere else", async () => {
    const seen: (string | null)[] = [];
    const send = withKeyHeader("https://svc.example/mcp", { keyHeader: async () => ({ name: "x-api-key", value: "k1" }) }, async (_u, init) => {
      const h = new Headers(init?.headers);
      seen.push(h.get("x-api-key"), h.get("accept"));
      return new Response();
    });
    await send("https://svc.example/mcp", { headers: { accept: "text/event-stream" } });
    await send("https://login.example/token");
    expect(seen).toEqual(["k1", "text/event-stream", null, null]);
  });
});
