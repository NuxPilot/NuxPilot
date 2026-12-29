import type { SecretStore } from "../web-search/firecrawl";
import type { VendorModel } from "./vendor-models";

/**
 * The owner's own ChatGPT plan, linked with "Sign in with ChatGPT"
 * (developers.openai.com/siwc/token-sharing-open-source). For open-source apps it needs no secret
 * and no partner key: the first sign-in registers this NuxPilot and returns its client id.
 *
 * OpenAI only sends people back to 127.0.0.1, never to a NuxPilot's own address. Nothing listens
 * there, so the owner copies the address their browser ends up on and pastes it here (`finish`).
 *
 * An access token lasts an hour. Each refresh replaces the refresh token, so everything that uses
 * or replaces tokens goes through one queue, on the hub, which is one object per owner.
 */
const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE = `${ISSUER}/api/accounts/oauth/revoke`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const RESOURCE = "https://api.openai.com/v1";
/** Any port may be used. This one is unlikely to have a program on it that would take the code. */
const REDIRECT = "http://127.0.0.1:47615/auth/callback";
/** Registers a new client; never saved or used to exchange a code. */
const NEW_CLIENT = "dynamic_agent_client";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const PENDING_MS = 30 * 60_000;
/** Pressing the button again must not break the sign-in still open in another tab. */
const MAX_PENDING = 5;
/** Get a new access token this long before the old one ends. */
const EARLY_MS = 2 * 60_000;
/** Refresh errors after which only a new sign-in helps. */
const ENDED = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

/** What OpenAI knows this NuxPilot as, for one ChatGPT account. Kept after signing out. */
interface Client {
  clientId: string;
  /** Empty until a sign-in has finished: OpenAI can register this NuxPilot and then refuse the code. */
  sub: string;
  email: string;
}
interface Pending {
  state: string;
  nonce: string;
  verifier: string;
  at: number;
  /** Null: a first sign-in, whose client id comes back with the code. */
  client: Client | null;
  /** Already tried, and why that failed. Its code works once, so it is not tried again. */
  failed?: string;
}
interface Connection extends Client {
  access: string;
  refresh: string;
  idToken: string;
  expiresAt: number;
}
interface Tokens {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  error?: unknown;
}
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ChatGptStatus {
  connected: boolean;
  /** The connected account, or the last one after signing out. */
  email: string | null;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
/** OpenAI names an error as text or inside an object. */
const errorCode = (error: unknown) => (typeof error === "string" ? error : String((error as { code?: unknown } | null)?.code ?? ""));

export class ChatGptSignIn {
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

  async status(): Promise<ChatGptStatus> {
    const c = await this.store.get<Connection>("connection");
    return { connected: Boolean(c), email: (c ?? (await this.store.get<Client>("client")))?.email || null };
  }

  /** The OpenAI page to sign in on. `other`: with another account than last time. */
  start(other = false): Promise<string> {
    return this.#inTurn(async () => {
      let host = await this.store.get<string>("host");
      if (!host) {
        host = `urn:uuid:${crypto.randomUUID()}`;
        await this.store.put("host", host);
      }
      const client = other ? null : ((await this.store.get<Client>("client")) ?? null);
      const pending: Pending = { state: random(), nonce: random(), verifier: random(), at: this.now(), client };
      await this.store.put("started", [pending, ...(await this.#pending())].slice(0, MAX_PENDING));
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier))));
      return `${AUTHORIZE}?${new URLSearchParams({
        client_id: client?.clientId ?? NEW_CLIENT,
        ...(client ? (client.email ? { login_hint: client.email } : {}) : { agent_name_hint: "NuxPilot" }),
        ext_agent_host_id: host,
        response_type: "code",
        redirect_uri: REDIRECT,
        scope: SCOPES,
        resource: RESOURCE,
        state: pending.state,
        nonce: pending.nonce,
        code_challenge_method: "S256",
        code_challenge: challenge,
      })}`;
    });
  }

  /** Sign-ins started lately, newest first. */
  async #pending(): Promise<Pending[]> {
    return ((await this.store.get<Pending[]>("started")) ?? []).filter((p) => this.now() - p.at <= PENDING_MS);
  }

  /** `address`: where the owner's browser ended up, pasted from its address bar. */
  finish(address: string): Promise<ChatGptStatus> {
    return this.#inTurn(async () => {
      let back: URLSearchParams;
      try {
        back = new URL(address.trim()).searchParams;
      } catch {
        throw new Error("Paste the whole address from the browser's address bar. It starts with http://127.0.0.1.");
      }
      if (!back.get("state")) throw new Error("That isn't the address from the end of the sign-in. It starts with http://127.0.0.1 and contains “code=”.");
      const all = await this.#pending();
      const pending = all.find((p) => p.state === back.get("state"));
      if (!pending) {
        console.warn("[chatgpt] unknown sign-in", { recent: all.length });
        throw new Error("This sign-in is too old or wasn't started here. Press Cancel, then Continue with ChatGPT to start again.");
      }
      if (pending.failed) throw new Error(`This address was already used. The first time: ${pending.failed}`);
      // Kept as used from here on, whatever happens next.
      const used = (why: string) => this.store.put("started", all.map((p) => (p === pending ? { ...p, failed: why } : p)));
      await used("it didn't finish. Press Cancel, then Continue with ChatGPT to try again.");
      try {
        const status = await this.#complete(back, pending);
        await this.store.delete("started");
        return status;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        console.warn("[chatgpt] sign-in failed", why);
        await used(why);
        throw err;
      }
    });
  }

  async #complete(back: URLSearchParams, pending: Pending): Promise<ChatGptStatus> {
    const code = back.get("code");
    if (!code) throw new Error(back.get("error") === "access_denied" ? "The sign-in was cancelled. Nothing was connected." : "OpenAI didn't complete the sign-in. Press Cancel, then Continue with ChatGPT to try again.");
    const returned = back.get("client_id");
    if (pending.client && returned && returned !== pending.client.clientId) throw new Error("OpenAI answered for another connection. Press Cancel, then Continue with ChatGPT to try again.");
    const clientId = pending.client?.clientId ?? returned;
    if (!clientId || clientId === NEW_CLIENT) throw new Error("OpenAI didn't register this NuxPilot. Press Cancel, then Continue with ChatGPT to try again.");

    // Kept before the code is used, as OpenAI's own sample does: after a refusal, the next sign-in
    // must use this registration. Another one would only be refused again.
    if (!pending.client) await this.store.put("client", { clientId, sub: "", email: "" } satisfies Client);
    const { res, body } = await this.#token({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: pending.verifier, redirect_uri: REDIRECT, resource: RESOURCE });
    if (!res.ok || !body.access_token || !body.refresh_token || !body.id_token) {
      // Which parts came back, never their values.
      console.warn("[chatgpt] sign-in refused", res.status, JSON.stringify(body.error ?? null).slice(0, 300), { got: Object.keys(body) });
      if (!pending.client && errorCode(body.error) === "invalid_grant") {
        throw new Error("OpenAI has registered NuxPilot and now wants you to sign in once more. Press Cancel, then Continue with ChatGPT.");
      }
      throw new Error(`OpenAI didn't complete the sign-in (${[res.status, errorCode(body.error)].filter(Boolean).join(" ")}). Press Cancel, then Continue with ChatGPT to try again.`);
    }
    const who = await this.#verify(body.id_token, clientId, pending.nonce);
    if (pending.client?.sub && pending.client.sub !== who.sub) throw new Error("That is another ChatGPT account than before. To switch, choose “Use another account”.");
    const client: Client = { clientId, ...who };
    await this.store.put("client", client);
    if (!(body.scope ?? "").split(/\s+/).includes(PLAN_SCOPE)) throw new Error("You signed in, but without letting NuxPilot use your ChatGPT plan. Press Cancel, then Continue with ChatGPT, and allow it.");
    await this.#keep(client, body);
    return { connected: true, email: client.email };
  }

  /** The signature, and that the token was made for this sign-in. */
  async #verify(token: string, audience: string, nonce: string): Promise<{ sub: string; email: string }> {
    const refuse = () => new Error("OpenAI's answer could not be verified. Press Cancel, then Continue with ChatGPT to try again.");
    const [head = "", payload = "", signature = ""] = token.split(".");
    let claims: { iss?: string; aud?: string | string[]; exp?: number; nonce?: string; sub?: string; email?: string };
    try {
      const { kid, alg } = JSON.parse(new TextDecoder().decode(fromBase64url(head))) as { kid?: string; alg?: string };
      const { keys } = (await (await this.doFetch(JWKS, { signal: AbortSignal.timeout(15_000) })).json()) as { keys: (JsonWebKey & { kid?: string })[] };
      const jwk = keys.find((k) => k.kid === kid);
      if (!jwk || alg !== "RS256") throw refuse();
      const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
      const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, rsa, false, ["verify"]);
      if (!(await crypto.subtle.verify(rsa, key, fromBase64url(signature), new TextEncoder().encode(`${head}.${payload}`)))) throw refuse();
      claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    } catch (err) {
      console.warn("[chatgpt] ID token not verified", String(err));
      throw refuse();
    }
    const mine = Array.isArray(claims.aud) ? claims.aud.includes(audience) : claims.aud === audience;
    // A minute of slack for a clock that is a little fast.
    if (claims.iss !== ISSUER || !mine || claims.nonce !== nonce || !claims.sub || (claims.exp ?? 0) * 1000 < this.now() - 60_000) {
      console.warn("[chatgpt] ID token isn't for this sign-in", { issuer: claims.iss === ISSUER, audience: mine, nonce: claims.nonce === nonce, sub: Boolean(claims.sub), exp: claims.exp });
      throw refuse();
    }
    return { sub: claims.sub, email: claims.email ?? "" };
  }

  async #token(form: Record<string, string>): Promise<{ res: Response; body: Tokens }> {
    const res = await this.doFetch(TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      // Long: giving up on a refresh that then succeeds would lose the new tokens.
      signal: AbortSignal.timeout(30_000),
    });
    return { res, body: ((await res.json().catch(() => null)) ?? {}) as Tokens };
  }

  async #keep(client: Client, t: Tokens, idToken = ""): Promise<string> {
    const connection: Connection = {
      clientId: client.clientId,
      sub: client.sub,
      email: client.email,
      access: t.access_token!,
      refresh: t.refresh_token!,
      idToken: t.id_token ?? idToken,
      expiresAt: this.now() + (t.expires_in ?? 3600) * 1000,
    };
    await this.store.put("connection", connection);
    return connection.access;
  }

  /** A working access token. `refused`: one OpenAI just turned down, so not that one. */
  access(refused?: string): Promise<string> {
    return this.#inTurn(async () => {
      const c = await this.store.get<Connection>("connection");
      if (!c) throw new Error("ChatGPT isn't connected. Connect it in Settings → Model.");
      // Another request may have renewed it while this one waited.
      if (c.access !== refused && c.expiresAt - EARLY_MS > this.now()) return c.access;
      const { res, body } = await this.#token({ grant_type: "refresh_token", client_id: c.clientId, refresh_token: c.refresh, resource: RESOURCE });
      if (res.ok && body.access_token && body.refresh_token) return this.#keep(c, body, c.idToken);
      const code = errorCode(body.error);
      if (ENDED.has(code)) {
        // Never try that token again: the owner has to connect once more.
        await this.store.delete("connection");
        throw new Error("The ChatGPT connection has ended. Connect it again in Settings → Model.");
      }
      throw new Error(`OpenAI didn't renew the ChatGPT connection (${res.status}${code ? ` ${code}` : ""}). Try again in a moment.`);
    });
  }

  /** The models this account's plan offers, in OpenAI's own order. */
  async models(): Promise<VendorModel[]> {
    const ask = (token: string) => this.doFetch(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    let token = await this.access();
    let res = await ask(token);
    if (res.status === 401) {
      await res.body?.cancel();
      token = await this.access(token);
      res = await ask(token);
    }
    if (!res.ok) throw new Error(`OpenAI couldn't list your plan's models (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json().catch(() => null)) as { models?: Record<string, unknown>[] } | null;
    const models = (body?.models ?? []).flatMap((m): VendorModel[] => {
      if (typeof m.slug !== "string" || m.visibility !== "list") return [];
      return [{
        id: m.slug,
        name: typeof m.display_name === "string" && m.display_name ? m.display_name : m.slug,
        context: typeof m.context_window === "number" ? m.context_window : undefined,
        images: Array.isArray(m.input_modalities) ? m.input_modalities.includes("image") : undefined,
      }];
    });
    if (!models.length) throw new Error("OpenAI didn't list any models for this ChatGPT plan.");
    return models;
  }

  /** Forgets the tokens here and ends the connection at OpenAI. False when they didn't confirm. */
  disconnect(): Promise<boolean> {
    return this.#inTurn(async () => {
      const c = await this.store.get<Connection>("connection");
      for (const key of ["connection", "started"]) await this.store.delete(key);
      if (!c) return true;
      const res = await this.doFetch(REVOKE, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: c.refresh, token_type_hint: "refresh_token", client_id: c.clientId }).toString(),
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      return Boolean(res?.ok);
    });
  }
}
