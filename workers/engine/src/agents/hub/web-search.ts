import { needsRotation, open, type Sealed, seal } from "@nuxpilot/crypto";
import { createAIWebSearch, type WebSearchResponse } from "agents/websearch";
import { Firecrawl, type SecretStore } from "../../web-search/firecrawl";
import { FreeSearch } from "../../web-search/free";
import { failed, type Ladder, type LevelState, type LevelStates, NEW_LEVEL, type PaidLevel, resting, searchLevels, type SearchLevel, worked } from "../../web-search/levels";
import { whyFailed } from "../../web-search/tool";
import { HubService } from "./service";

/** Which levels work, in the hub's settings. Never exported, and holds no secrets. */
export const WEB_SEARCH_SETTING = "web_search";
/** Opening the settings looks at Cloudflare again this soon after the last look, so new credits show at once. */
const CHECK_MS = 60_000;
const FULL_TIMEOUT_MS = 15_000;

export interface WebSearchStatus {
  /** The level the next search uses. */
  inUse: SearchLevel;
  /** Null: nothing is known yet. */
  full: { ok: boolean | null; why?: LevelState["why"]; worked: boolean };
  firecrawl: { connected: boolean; ok: boolean | null; why?: LevelState["why"] };
}

/** The owner's web search, for chats, tasks, research and helpers alike. */
export class WebSearches extends HubService {
  #free?: FreeSearch;
  #firecrawl?: Firecrawl;

  get firecrawl(): Firecrawl {
    return (this.#firecrawl ??= new Firecrawl(this.#secrets(), (url, init) => this.hub.searchFetch(url, init)));
  }

  /** The Firecrawl connection, sealed in the hub's own storage. Exports don't read it. */
  #secrets(): SecretStore {
    const id = (key: string) => `firecrawl/${key}`;
    const aad = (key: string) => `${this.hub.name}:${id(key)}`;
    const put = async (key: string, value: unknown) => this.ctx.storage.put(id(key), await seal(this.env, JSON.stringify(value), aad(key)));
    return {
      put,
      get: async <T>(key: string) => {
        const sealed = await this.ctx.storage.get<Sealed>(id(key));
        if (!sealed) return undefined;
        try {
          const value = JSON.parse(await open(this.env, sealed, aad(key))) as T;
          if (needsRotation(this.env, sealed)) await put(key, value);
          return value;
        } catch (err) {
          // A lost or changed key: the owner connects again.
          console.error("[search] cannot open the Firecrawl connection", String(err));
          return undefined;
        }
      },
      delete: async (key) => void (await this.ctx.storage.delete(id(key))),
    };
  }

  #states(): LevelStates {
    let saved: Partial<LevelStates> = {};
    try {
      saved = (JSON.parse(this.hub.settings()[WEB_SEARCH_SETTING] ?? "{}") as Partial<LevelStates> | null) ?? {};
    } catch {
      // Unreadable: found out again by the next search.
    }
    return { full: { ...NEW_LEVEL, ...saved.full }, firecrawl: { ...NEW_LEVEL, ...saved.firecrawl } };
  }

  #save(level: PaidLevel, state: LevelState) {
    this.hub.saveSetting(WEB_SEARCH_SETTING, JSON.stringify({ ...this.#states(), [level]: state }));
  }

  #full(query: string, limit: number): Promise<WebSearchResponse> {
    if (this.hub.fullSearch) return this.hub.fullSearch(query, limit);
    return createAIWebSearch({ binding: this.env.AI }).search({ query, limit }, { signal: AbortSignal.timeout(FULL_TIMEOUT_MS) });
  }

  async webSearch(query: string, limit: number): Promise<WebSearchResponse> {
    const q = String(query).slice(0, 500);
    const n = Math.min(Math.max(1, Math.floor(limit) || 5), 10);
    const connected = await this.firecrawl.connected();
    const ladder: Ladder = {
      states: () => this.#states(),
      save: (level, state) => this.#save(level, state),
      full: this.env.AI || this.hub.fullSearch ? (a, b) => this.#full(a, b) : null,
      firecrawl: connected
        ? async (a, b) => {
            const started = Date.now();
            return { items: await this.firecrawl.search(a, b), metadata: { query: a, requestId: "", latencyMs: Date.now() - started } };
          }
        : null,
      basic: (a, b) => (this.#free ??= new FreeSearch((url, init) => this.hub.searchFetch(url, init))).search(a, b),
      whyFailed,
      // Not waited for: the notice goes to Main, which may be the chat that is searching.
      tell: (text) => this.ctx.waitUntil(this.hub.notifyOwner(text).then(() => {}, (err) => console.warn("[search] notice failed", String(err)))),
      now: () => Date.now(),
    };
    return searchLevels(ladder, q, n);
  }

  /**
   * For the settings pages. With `check`, look at Cloudflare now unless it is known to work:
   * without credits that costs nothing, and once there are some it is one search.
   */
  async webSearchStatus(check: boolean): Promise<WebSearchStatus> {
    const before = this.#states().full;
    if (check && before.ok !== true && Date.now() - before.at >= CHECK_MS && (this.env.AI || this.hub.fullSearch)) {
      try {
        await this.#full("Cloudflare", 1);
        this.#save("full", worked(Date.now()));
      } catch (err) {
        // They are looking at the page that says so: no notice as well.
        this.#save("full", { ...failed(before, whyFailed(err), Date.now()).state, told: before.told });
      }
    }
    const { full, firecrawl } = this.#states();
    const connected = await this.firecrawl.connected();
    const now = Date.now();
    return {
      inUse: full.ok ? "full" : connected && !resting(firecrawl, now) ? "firecrawl" : "basic",
      full: { ok: full.ok, why: full.ok === false ? full.why : undefined, worked: full.worked },
      firecrawl: { connected, ok: firecrawl.ok, why: firecrawl.ok === false ? firecrawl.why : undefined },
    };
  }

  /** The Firecrawl page to sign in on. `origin`: this NuxPilot's own address, as the browser has it. */
  async connectFirecrawl(origin: string): Promise<string> {
    const url = new URL(origin);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Open NuxPilot at its https address to connect Firecrawl.");
    return this.firecrawl.start(`${url.origin}/settings/search`);
  }

  async finishFirecrawl(back: { state: string; code?: string }): Promise<void> {
    await this.firecrawl.finish({ state: String(back.state), code: back.code ? String(back.code) : undefined });
    this.#save("firecrawl", { ...NEW_LEVEL, worked: true });
  }

  /** False when Firecrawl didn't confirm: the owner can end it on their side. */
  async disconnectFirecrawl(): Promise<boolean> {
    const confirmed = await this.firecrawl.disconnect();
    this.#save("firecrawl", NEW_LEVEL);
    return confirmed;
  }
}
