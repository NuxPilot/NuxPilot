import type { WebSearchResult } from "agents/websearch";

/**
 * Searching with the owner's own Firecrawl account, linked by OAuth (docs.firecrawl.dev/oauth).
 *
 * Every NuxPilot has its own address, so each install registers itself with Firecrawl and is a
 * public client: PKCE, no secret. An access token lasts an hour; a refresh token works once, and
 * using one twice makes Firecrawl drop the whole connection. So everything that uses or replaces
 * the tokens goes through one queue (`#inTurn`), on the hub, which is one object per owner.
 *
 * Firecrawl's keyless search is not used: they said no to it inside an app (28 December 2026).
 */
const OAUTH = "https://www.firecrawl.dev/api/oauth";
const RESOURCE = "https://api.firecrawl.dev/";
const SEARCH = "https://api.firecrawl.dev/v2/search";
/** Firecrawl charges 2 credits for up to 10 results. */
const MAX_RESULTS = 10;
const PENDING_MS = 30 * 60_000;
/** Get a new access token this long before the old one ends. */
const EARLY_MS = 60_000;

interface Client {
  clientId: string;
  redirectUri: string;
}
interface Pending extends Client {
  state: string;
  verifier: string;
  at: number;
}
interface Connection {
  clientId: string;
  access: string;
  refresh: string;
  expiresAt: number;
}
interface Tokens {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
}

/** Where the connection is kept. What is put here holds secrets, so it must be encrypted. */
export interface SecretStore {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** `paid`: out of credits. `signin`: the owner has to connect again. `down`: it may work later. */
export type FailWhy = "paid" | "signin" | "down";
export class FirecrawlError extends Error {
  constructor(
    readonly why: FailWhy,
    message: string,
  ) {
    super(message);
  }
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export class Firecrawl {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SecretStore,
    private readonly doFetch: FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  /** One at a time, in order: two refreshes at once would end the connection. */
  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#queue.then(work);
    this.#queue = mine.catch(() => {});
    return mine;
  }

  async connected(): Promise<boolean> {
    return Boolean(await this.store.get<Connection>("connection"));
  }

  /** Starts a sign-in: the Firecrawl page to send the owner to. They come back to `redirectUri`. */
  start(redirectUri: string): Promise<string> {
    return this.#inTurn(async () => {
      let client = await this.store.get<Client>("client");
      // Also anew when the last try never came back: Firecrawl may not know this client any more.
      if (client?.redirectUri !== redirectUri || (await this.store.get("pending"))) client = undefined;
      client ??= await this.#register(redirectUri);
      const state = random();
      const verifier = random();
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      await this.store.put("pending", { ...client, state, verifier, at: this.now() } satisfies Pending);
      return `${OAUTH}/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: "firecrawl:global offline_access",
        resource: RESOURCE,
        state,
      })}`;
    });
  }

  async #register(redirectUri: string): Promise<Client> {
    const res = await this.doFetch(`${OAUTH}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "NuxPilot", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => null)) as { client_id?: unknown } | null;
    if (!res.ok || typeof body?.client_id !== "string") throw new Error(`Firecrawl didn't accept this NuxPilot (${res.status}). Try again later.`);
    const client = { clientId: body.client_id, redirectUri };
    await this.store.put("client", client);
    return client;
  }

  /** The owner is back from Firecrawl, with a code or without. */
  finish(back: { state: string; code?: string }): Promise<void> {
    return this.#inTurn(async () => {
      const pending = await this.store.get<Pending>("pending");
      if (!pending || !back.state || pending.state !== back.state || this.now() - pending.at > PENDING_MS) throw new Error("This sign-in is no longer valid. Press Connect to start again.");
      await this.store.delete("pending"); // each sign-in counts once
      if (!back.code) throw new Error("The sign-in was cancelled. Nothing was connected.");
      const { res, body } = await this.#token({ grant_type: "authorization_code", code: back.code, code_verifier: pending.verifier, client_id: pending.clientId, redirect_uri: pending.redirectUri, resource: RESOURCE });
      if (!res.ok || !(await this.#keep(pending.clientId, body))) throw new Error("Firecrawl didn't complete the sign-in. Press Connect to try again.");
    });
  }

  async #token(form: Record<string, string>): Promise<{ res: Response; body: Tokens }> {
    const res = await this.doFetch(`${OAUTH}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      // Long: giving up on a refresh that then succeeds would lose the new tokens.
      signal: AbortSignal.timeout(30_000),
    });
    return { res, body: ((await res.json().catch(() => null)) ?? {}) as Tokens };
  }

  async #keep(clientId: string, t: Tokens): Promise<Connection | null> {
    if (!t.access_token || !t.refresh_token) return null;
    const connection: Connection = { clientId, access: t.access_token, refresh: t.refresh_token, expiresAt: this.now() + (t.expires_in ?? 3600) * 1000 };
    await this.store.put("connection", connection);
    return connection;
  }

  /** A working access token. `refused`: one Firecrawl just turned down, so not that one. */
  #access(refused?: string): Promise<string> {
    return this.#inTurn(async () => {
      const c = await this.store.get<Connection>("connection");
      if (!c) throw new FirecrawlError("signin", "not connected");
      // Another search may have renewed it while this one waited.
      if (c.access !== refused && c.expiresAt - EARLY_MS > this.now()) return c.access;
      let answer: { res: Response; body: Tokens };
      try {
        answer = await this.#token({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.clientId });
      } catch (err) {
        throw new FirecrawlError("down", `no answer to the refresh: ${String(err)}`);
      }
      const { res, body } = answer;
      const renewed = res.ok ? await this.#keep(c.clientId, body) : null;
      if (renewed) return renewed.access;
      if (body.error === "invalid_grant") {
        // Never try that token again: the owner has to connect once more.
        await this.store.delete("connection");
        throw new FirecrawlError("signin", "the connection has ended");
      }
      throw new FirecrawlError("down", `refresh answered ${res.status} ${body.error ?? ""}`);
    });
  }

  async search(query: string, limit: number): Promise<WebSearchResult[]> {
    let token = await this.#access();
    let res = await this.#ask(token, query, limit);
    if (res.status === 401) {
      await res.body?.cancel();
      token = await this.#access(token);
      res = await this.#ask(token, query, limit);
    }
    const body = (await res.json().catch(() => null)) as { success?: boolean; error?: unknown; data?: { web?: { url?: unknown; title?: unknown; description?: unknown }[] } } | null;
    if (res.status === 402) throw new FirecrawlError("paid", "out of credits");
    // It can say 200 with an error inside.
    if (!res.ok || body?.success !== true || body.error) throw new FirecrawlError("down", `answered ${res.status}: ${JSON.stringify(body?.error ?? null).slice(0, 200)}`);
    return (body.data?.web ?? []).flatMap((r) =>
      typeof r.url === "string" && /^https?:\/\//.test(r.url) ? [{ url: r.url, title: String(r.title || r.url), ...(r.description ? { description: String(r.description) } : {}) }] : [],
    );
  }

  async #ask(token: string, query: string, limit: number): Promise<Response> {
    try {
      return await this.doFetch(SEARCH, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ query, limit: Math.min(limit, MAX_RESULTS) }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new FirecrawlError("down", `no answer: ${String(err)}`);
    }
  }

  /** Forgets the account here and ends the connection at Firecrawl. False when they didn't confirm. */
  disconnect(): Promise<boolean> {
    return this.#inTurn(async () => {
      const c = await this.store.get<Connection>("connection");
      for (const key of ["connection", "pending", "client"]) await this.store.delete(key);
      if (!c) return true;
      // The refresh token: that ends the whole connection, not only this hour's access.
      const res = await this.doFetch(`${OAUTH}/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: c.refresh }).toString(), signal: AbortSignal.timeout(15_000) }).catch(() => null);
      return Boolean(res?.ok);
    });
  }
}
