/** Reading a search query: what kind of question it is, and the words that matter. */

const STOP = new Set(
  ("a an and any are as at be been by can could did do does find for from get give had has have how i in info information into is it its look " +
    "me my of on or please search should show some tell than that the their them there these they this to up us was we were what what's when " +
    "where which who whose why will with would you your about online web").split(" "),
);
/** Words that say "news" or "now" rather than what about. */
const NEWSY = new Set(
  ("news headline headlines breaking latest today today's yesterday current currently events happening happened recent recently update updates day days week weekend month now new top story stories " +
    "big biggest main major important key last past few two three roundup monday tuesday wednesday thursday friday saturday sunday").split(" "),
);

function wordsOf(query: string): string[] {
  const words = query
    .toLowerCase()
    .replace(/\b(?:site|intitle|inurl|filetype):\S+/g, " ")
    .replace(/[’]/g, "'")
    .split(/[^\p{L}\p{N}.+#'-]+/u)
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ""))
    // "US" the country is a stop word only in lower case.
    .filter((w) => w && (!STOP.has(w) || (w === "us" && /\bUS\b/.test(query))));
  return [...new Set(words)];
}
export const keywords = (query: string) => wordsOf(query).slice(0, 8);

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?\\b";
const DAYS = `${DAY}(?:(?:\\s*(?:-|–|,|&|\\band\\b|\\bto\\b)\\s*|\\s+)${DAY})*`;
const YEAR = "(?:,?\\s+((?:19|20)\\d\\d)\\b)?";
/** "27 and 28 December 2026", "28th of Dec", "December 28, 2026", "2026-12-28". */
const DAY_MONTH = new RegExp(`\\b(${DAYS})\\s+(?:of\\s+)?${MONTH}${YEAR}`, "gi");
const MONTH_DAY = new RegExp(`\\b${MONTH}\\s+(${DAYS})(?!\\d)${YEAR}`, "gi");
const ISO_DAY = /\b(20\d\d)-(\d\d)-(\d\d)\b/g;
/** A month without a day. "May" and "march" are also words of their own, so those need a year or "in". */
const MONTH_ALONE = /\b(?:(?:january|february|april|june|july|august|september|october|november|december)(?:\s+20\d\d)?|(?:may|march)\s+20\d\d|(?<=\bin )(?:may|march))\b/gi;

/** "World" only says how wide to look, except in a name such as World Cup. */
const SCOPE = /\b(?:worldwide|international(?!\s+(?:space|criminal|court|monetary|atomic|olympic|energy))|global(?!\s+(?:warming|voices))|(?:around |in )?(?:the )?world(?:'s)?(?!\s+(?:cup|bank|health|trade|war|series|championships?|records?|heritage|economic|food)))\b/gi;

/** What a search for news is about, without the words that only ask for news, its dates or "world". */
export function topicWords(query: string): string[] {
  const about = query
    .replace(/’/g, "'")
    .replace(/\b(?:united kingdom|great britain)\b/gi, "UK")
    .replace(/\bunited states(?: of america)?\b/gi, "US")
    .replace(ISO_DAY, " ")
    .replace(DAY_MONTH, " ")
    .replace(MONTH_DAY, " ")
    .replace(MONTH_ALONE, " ")
    .replace(SCOPE, " ");
  return wordsOf(about).filter((w) => !NEWSY.has(w) && !/^20\d\d$/.test(w)).slice(0, 8);
}

const DAY_MS = 86_400_000;
const MAX_DAYS = 4;

/** The days a search names, newest first, as midnight UTC: at most four, none in the future. */
export function daysIn(query: string, now: number): number[] {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const found = new Set<number>();
  const add = (year: number | null, month: number, day: number) => {
    let at = Date.UTC(year ?? new Date(now).getUTCFullYear(), month, day);
    // "28 December", asked in January, is last year's.
    if (!year && at > today) at = Date.UTC(new Date(now).getUTCFullYear() - 1, month, day);
    if (new Date(at).getUTCMonth() === month && at <= today) found.add(at);
  };
  const addAll = (days: string, month: string, year?: string) => {
    const m = MONTH_NAMES.findIndex((n) => n.startsWith(month.toLowerCase().slice(0, 3)));
    const numbers = [...days.matchAll(/\d+/g)].map((d) => Number(d[0]));
    // "25 to 28 December" is every day between.
    const range = numbers.length === 2 && /-|–|\bto\b/.test(days) && numbers[1]! > numbers[0]!;
    const list = range ? Array.from({ length: numbers[1]! - numbers[0]! + 1 }, (_, i) => numbers[0]! + i) : numbers;
    for (const d of list) add(year ? Number(year) : null, m, d);
  };
  for (const m of query.matchAll(ISO_DAY)) add(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const rest = query.replace(ISO_DAY, " ");
  for (const m of rest.matchAll(DAY_MONTH)) addAll(m[1]!, m[2]!, m[3]);
  for (const m of rest.replace(DAY_MONTH, " ").matchAll(MONTH_DAY)) addAll(m[2]!, m[1]!, m[3]);
  if (/\byesterday\b/i.test(query)) {
    found.add(today - DAY_MS);
    if (/\btoday\b/i.test(query)) found.add(today);
  }
  return [...found].sort((a, b) => b - a).slice(0, MAX_DAYS);
}

/** Every country's English name, and the wider places people ask about. */
const PLACE_NAMES = new Set("uk,us,usa,u.s,eu,britain,british,england,scotland,wales,northern ireland,europe,european,africa,african,asia,asian,america,american,middle east,latin america,south america,north america".split(","));
{
  const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
    const name = names.of(String.fromCharCode(a, b));
    if (name) PLACE_NAMES.add(wordsOf(name).join(" "));
  }
}

/** The place, when a search for news is about nothing else ("UK news today"). */
export function placeAlone(query: string): string | null {
  const words = topicWords(query).join(" ");
  if (!PLACE_NAMES.has(words)) return null;
  return /^(?:uk|usa?|eu|u\.s)$/.test(words) ? words.toUpperCase() : words.replace(/(?<![\p{L}])\p{L}/gu, (c) => c.toUpperCase());
}

const UK = ["uk", "united kingdom", "britain", "british", "england", "scotland", "wales", "northern ireland"];
const PLACES: Record<string, string[]> = {
  uk: UK,
  britain: UK,
  british: UK,
  us: ["us", "u.s.", "united states", "american"],
  usa: ["us", "u.s.", "united states", "american"],
  eu: ["eu", "european union"],
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How many of the words a text mentions. Longer words match other endings ("strike", "strikes"). */
export function mentions(text: string, words: string[]): number {
  return words.filter((w) =>
    (PLACES[w] ?? [w]).some((v) => new RegExp(`(?<![\\p{L}\\p{N}])${v.length > 3 ? escape(v.replace(/s$/, "")) : `${escape(v)}(?![\\p{L}\\p{N}])`}`, "iu").test(text)),
  ).length;
}

/** Enough of the words to be about the same thing: both of two, two of many. */
export const relevant = (text: string, words: string[]) => !words.length || mentions(text, words) >= Math.min(2, words.length);

const WEATHER = /\bweather\b|\b(?:rain|snow|wind|temperature|sunny|hot|cold|forecast)\w*\b.*\b(?:today|tonight|tomorrow|weekend|week|now|forecast)\b|\bwill it (?:rain|snow)\b/i;
const NOT_A_FORECAST = /\b(?:average|history|historical|record|climate|how does|how do|radar|station|app|api|economic|sales|market|election|last (?:year|month|week)|yesterday)\b/i;
const NEWS = /\b(?:news|headlines?|breaking|current events|happen(?:ing|ed)|latest|today|yesterday|this week|recent(?:ly)?|election|war|ceasefire|protests?|strikes?|attack)\b/i;
const TECH =
  /\b(?:software|apps?|apis?|javascript|typescript|python|rust|golang|java|php|react|vue|nuxt|svelte|node(?:\.?js)?|npm|linux|ubuntu|windows|macos|android|ios|iphone|github|open[- ]source|programming|code|coding|developers?|frameworks?|databases?|sql|sqlite|postgres|servers?|cloudflare|aws|ai|llms?|gpt|openai|anthropic|claude|gemini|deepseek|startups?|chips?|gpus?|cpus?|vulnerabilit\w+|cve|browsers?|chrome|firefox|css|html|docker|kubernetes|releases?|versions?|raspberry)\b/i;

export const isNews = (query: string) => NEWS.test(query);

export type FreeSource = "weather" | "events" | "voices" | "hackernews" | "wikipedia";

/** Which free sources suit the question, best first. */
export function sourcesFor(query: string): FreeSource[] {
  if (WEATHER.test(query) && !NOT_A_FORECAST.test(query)) return ["weather"];
  return [
    ...(isNews(query) ? (["events", "voices"] as const) : []),
    ...(TECH.test(query) ? (["hackernews"] as const) : []),
    // For the news of a place, or just the news, articles about the place are no use.
    ...(isNews(query) && (!topicWords(query).length || placeAlone(query)) ? [] : (["wikipedia"] as const)),
  ];
}

const WEATHER_WORDS =
  /\b(?:weather|forecasts?|temperatures?|rain(?:ing|y)?|snow(?:ing|y)?|wind(?:y|s)?|sunny|hot|cold|met office|today|tonight|tomorrow|now|current(?:ly)?|hourly|daily|weekly|weekend|week|next|this|days?|hours?|morning|afternoon|evening|(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december|celsius|fahrenheit|chance|like|outlook|report|\d{1,2}(?:st|nd|rd|th)?|\d{4}(?:-\d\d-\d\d)?)\b/gi;

/** The place a weather question names, as written: "weather in Leeds, UK tomorrow" gives "Leeds, UK". */
export function placeIn(query: string): string {
  return query
    .replace(/\d{4}-\d\d-\d\d/g, " ")
    .replace(WEATHER_WORDS, " ")
    .replace(/[?!."“”]+/g, " ")
    .split(/\s+/)
    .filter((w) => !STOP.has(w.toLowerCase()) || w === "US")
    .join(" ")
    .replace(/\s*,[\s,]*/g, ", ")
    .replace(/^[\s,-]+|[\s,-]+$/g, "");
}
