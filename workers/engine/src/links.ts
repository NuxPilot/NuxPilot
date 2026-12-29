/**
 * Which addresses the web tools may open once a turn has read outside content (safety.ts). A
 * malicious page can ask for `https://evil.example/?d=<something private>`, and just opening that
 * hands it over. So from then on only addresses the assistant was given count: ones the owner
 * wrote, or that a search, a page, a file or a connector showed. The assistant's own words never
 * make an address known.
 *
 * This makes leaking hard, not impossible: a page can still offer a choice of links, and code
 * for the browser can put an address together from pieces.
 */

/** Sites whose visitors a stranger can't see, so an address there tells an attacker nothing. */
const PUBLIC_SITES = ["wikipedia.org", "wikidata.org", "github.com", "raw.githubusercontent.com", "stackoverflow.com", "npmjs.com", "developer.mozilla.org", "developers.cloudflare.com", "arxiv.org"];

/** Tools whose results show addresses from outside. The rest can only repeat what the assistant wrote. */
const SHOWS_LINKS = /^(?:web_search|web_fetch|browser|search_files|open_file|read|grep|search_chats|read_chat|activate_skill|read_skill_resource|list_tasks|mcp_.*)$/;
const showsLinks = (tool: string) => SHOWS_LINKS.test(tool);

const MAX_LINKS = 20_000;

/** An address as it is compared: no fragment, no trailing slash. Null when it isn't http(s). */
export function linkKey(raw: string, base?: string): string | null {
  try {
    const u = new URL(raw, base);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    u.protocol = "https:"; // fetching upgrades http anyway
    u.hash = "";
    return u.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

/** http(s) addresses written out in a text. */
const ADDRESS = /https?:\/\/[^\s"'`<>\\{}|^]+/gi;
/** The target of a Markdown link, which may be relative to its page. */
const TARGET = /\]\(\s*<?([^\s)>]+)/g;
/** "example.com/page" as people type it. */
const TYPED = /(?<![\w@/.:-])(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:\/[^\s"'`<>\\{}|^]*)?/gi;

/** An address and what is left of it without the punctuation that may follow it in a sentence. */
function* spellings(raw: string): Generator<string> {
  yield raw;
  let s = raw;
  while (/[.,;:!?)\]*_]$/.test(s)) yield (s = s.slice(0, -1));
}

export class KnownLinks {
  #known = new Set<string>();

  clear() {
    this.#known.clear();
  }

  /** `base`: the page the text came from, for its relative links. `typed`: also take bare "example.com". */
  add(text: string, opts: { base?: string; typed?: boolean } = {}) {
    const note = (raw: string, base?: string) => {
      for (const s of spellings(raw)) {
        const key = this.#known.size < MAX_LINKS ? linkKey(s, base) : null;
        if (key) this.#known.add(key);
      }
    };
    for (const m of text.matchAll(ADDRESS)) note(m[0]);
    if (opts.base && linkKey(opts.base)) for (const m of text.matchAll(TARGET)) note(m[1]!, opts.base);
    if (opts.typed) for (const m of text.matchAll(TYPED)) note(`https://${m[0]}`);
  }

  /** A tool's result, whatever its shape. */
  addResult(tool: string, input: unknown, output: unknown) {
    if (!showsLinks(tool)) return;
    const base = tool === "web_fetch" ? (input as { url?: unknown } | undefined)?.url : undefined;
    for (const text of strings(output)) this.add(text, typeof base === "string" ? { base } : {});
  }

  mayOpen(url: string): boolean {
    const key = linkKey(url);
    if (!key) return true; // not an address the tool can open: let it say so
    const u = new URL(key);
    if (!u.port && !u.username && PUBLIC_SITES.some((s) => u.hostname === s || u.hostname === `www.${s}` || (s.startsWith("wiki") && u.hostname.endsWith(`.${s}`)))) return true;
    return this.#known.has(key);
  }

  /** The first address in the browser's code that it may not open, or null. */
  refusedIn(code: string, ownSite: (host: string) => boolean): string | null {
    for (const m of code.matchAll(ADDRESS)) {
      const tries = [...spellings(m[0])];
      if (tries.some((s) => this.mayOpen(s))) continue;
      const key = linkKey(tries.at(-1)!);
      if (key && !ownSite(new URL(key).hostname)) return tries.at(-1)!;
    }
    return null;
  }
}

/** Every text in a value, up to a sensible depth. */
function* strings(value: unknown, depth = 0): Generator<string> {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object" && depth < 8) for (const v of Object.values(value)) yield* strings(v, depth + 1);
}

type MessageLike = { role: string; content: unknown };

/** What a conversation has shown so far: the owner's messages, and results of tools that show addresses. */
export function linksIn(messages: readonly MessageLike[], into = new KnownLinks()): KnownLinks {
  const inputs = new Map<string, unknown>();
  for (const m of messages) {
    if (m.role === "user") {
      for (const text of typeof m.content === "string" ? [m.content] : ((m.content ?? []) as { type?: string; text?: string }[]).map((p) => (p.type === "text" ? (p.text ?? "") : ""))) into.add(text, { typed: true });
      continue;
    }
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content as { type?: string; toolName?: string; toolCallId?: string; input?: unknown; output?: unknown }[]) {
      if (p.type === "tool-call" && p.toolCallId) inputs.set(p.toolCallId, p.input);
      if (p.type === "tool-result" && p.toolName) into.addResult(p.toolName, inputs.get(p.toolCallId ?? ""), p.output);
    }
  }
  return into;
}

export const linkBlockReason = (url: string, unattended: boolean) =>
  `Blocked for safety: earlier in this ${unattended ? "run" : "turn"} you read outside content, and since then only addresses you were shown can be opened: ones in search results, on pages you read, or from the owner. ` +
  `${url.slice(0, 200)} is not one of them. Don't retry it. Use web_search to find the page, or follow a link you have seen${unattended ? "" : ", or ask the owner to send you the address"}.`;
