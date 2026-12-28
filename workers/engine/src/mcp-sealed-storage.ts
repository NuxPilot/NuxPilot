import { type KeyEnv, needsRotation, open, type Sealed, seal } from "@nuxpilot/crypto";
import { DurableObjectOAuthClientProvider } from "agents/mcp/do-oauth-client-provider";

/**
 * Storage for the Agents SDK's MCP OAuth provider (`DurableObjectOAuthClientProvider`) that
 * seals what lasts: each server's tokens (access and refresh) and client information (which can
 * carry a client secret from dynamic registration). Short-lived entries (PKCE verifiers, OAuth
 * state, discovery) pass through unchanged.
 *
 * The provider reads and writes these keys only with single-key `get` and `put`; `list` is used
 * for verifiers and state, and for keys alone when a server is removed, so it passes through.
 *
 * Values written before sealing are returned as they are, and sealed on that read.
 */

type Envelope = { __sealed: Sealed };
const isEnvelope = (v: unknown): v is Envelope => Boolean(v && typeof v === "object" && "__sealed" in v);

/** Keys of the provider's that hold secrets (`…/<clientId>/token`, `…/<clientId>/client_info/`). */
export const isSealedOAuthKey = (key: string) => key.endsWith("/token") || key.endsWith("/client_info/");

export const oauthAad = (userId: string, key: string) => `${userId}:mcp:${key}`;

export class SealedOAuthStorage {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: KeyEnv,
    private readonly userId: string,
  ) {}

  async get(key: string): Promise<unknown> {
    const value = await this.storage.get(key);
    if (!isSealedOAuthKey(key) || value === undefined) return value;
    if (!isEnvelope(value)) {
      await this.put(key, value); // plaintext from before sealing
      return value;
    }
    try {
      const plain = JSON.parse(await open(this.env, value.__sealed, oauthAad(this.userId, key)));
      if (needsRotation(this.env, value.__sealed)) await this.put(key, plain);
      return plain;
    } catch (err) {
      // A lost or wrong key: the connector reads as signed out, and signing in again saves it anew.
      console.error("[mcp] cannot open stored credentials", JSON.stringify({ key, error: err instanceof Error ? err.message : String(err) }));
      return undefined;
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    if (!isSealedOAuthKey(key)) return this.storage.put(key, value);
    const envelope: Envelope = { __sealed: await seal(this.env, JSON.stringify(value), oauthAad(this.userId, key)) };
    return this.storage.put(key, envelope);
  }

  delete(keys: string | string[]): Promise<boolean | number> {
    return typeof keys === "string" ? this.storage.delete(keys) : this.storage.delete(keys);
  }

  list(options?: DurableObjectListOptions): Promise<Map<string, unknown>> {
    return this.storage.list(options);
  }
}

/**
 * The OAuth provider every connector gets, which also carries a connector's own bearer token
 * (the "Bearer token" field on the Connectors page). The SDK would keep that token as a plain
 * header in its server table; here it is a sealed entry beside the OAuth tokens instead, and the
 * transport sends it as `Authorization: Bearer` through `tokens()`, as it would an OAuth token.
 * A key with a header of its own (`x-api-key`) is sent by `sendKeyHeaders` instead.
 * Removing the server clears it with the rest of the server's storage (same key prefix).
 */
export class ConnectorAuthProvider extends DurableObjectOAuthClientProvider {
  constructor(
    private readonly sealed: SealedOAuthStorage,
    clientName: string,
    callbackUrl: string,
  ) {
    super(sealed as unknown as DurableObjectStorage, clientName, callbackUrl);
  }

  /** The service's sign-in page shows this name. The SDK uses `clientName`, which is the hub's id and names its storage keys. */
  override get clientMetadata() {
    return { ...super.clientMetadata, client_name: "NuxPilot" };
  }

  /** Ends in /token, so it is sealed like the OAuth tokens. */
  bearerKey(serverId = this.serverId): string {
    return `/${this.clientName}/${serverId}/bearer/token`;
  }

  async saveBearer(serverId: string, token: string | null, header: string | null = null): Promise<void> {
    if (token) await this.sealed.put(this.bearerKey(serverId), { access_token: token, token_type: "Bearer", ...(header ? { header } : {}) });
    else await this.sealed.delete(this.bearerKey(serverId));
  }

  override async tokens(context?: unknown): Promise<OAuthTokens | undefined> {
    const bearer = (await this.sealed.get(this.bearerKey())) as OAuthTokens | undefined;
    if (bearer?.header) return undefined; // sent in its own header, never as a bearer token
    return bearer ?? (await super.tokens(context as never));
  }

  /** The key and the header it goes in, when it isn't `Authorization: Bearer`. */
  async keyHeader(): Promise<{ name: string; value: string } | null> {
    const key = (await this.sealed.get(this.bearerKey())) as OAuthTokens | undefined;
    return key && typeof key.header === "string" ? { name: key.header, value: key.access_token } : null;
  }
}

type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** `base`, adding the connector's key header to requests to the connector's own address only. */
export function withKeyHeader(serverUrl: string, provider: Pick<ConnectorAuthProvider, "keyHeader">, base: FetchLike = (u, i) => fetch(u, i)): FetchLike {
  const { origin } = new URL(serverUrl);
  return async (url, init) => {
    const key = new URL(String(url)).origin === origin ? await provider.keyHeader() : null;
    if (!key) return base(url, init);
    const headers = new Headers(init?.headers);
    headers.set(key.name, key.value);
    return base(url, { ...init, headers });
  };
}

/**
 * Makes every connector send its key header, if it has one. The SDK has no setting for a header
 * that isn't kept in plain text in its server table, but it takes a `fetch` for each connection
 * and never stores that. Connections are made in one place, both for new connectors and after a
 * restart, so the fetch is added there. A test connects for real, in case an SDK update moves it.
 */
export function sendKeyHeaders(mcp: unknown, providerFor: (serverId: string) => Pick<ConnectorAuthProvider, "keyHeader">): void {
  type Options = { transport: { fetch?: FetchLike } };
  const servers = (mcp as { servers?: { createConnection?: (id: string, url: string, options: Options) => unknown } }).servers;
  const create = servers?.createConnection;
  if (!servers || !create) return console.error("[mcp] key headers are not sent: the SDK makes connections another way now");
  servers.createConnection = (id, url, options) => {
    if (!/^https?:/.test(url)) return create.call(servers, id, url, options);
    return create.call(servers, id, url, { ...options, transport: { ...options.transport, fetch: withKeyHeader(url, providerFor(id), options.transport.fetch) } });
  };
}

/** Headers that belong to the connection itself. */
const TAKEN = /^(?:host|cookie|content-.*|transfer-encoding|connection|accept|mcp-.*|last-event-id|cf-.*|x-forwarded-.*)$/i;

/** The header to send a key in, or null for `Authorization: Bearer`. */
export function checkKeyHeader(name: string | undefined, key: string | null): string | null {
  const header = name?.trim().replace(/:$/, "") ?? "";
  if (!header) return null;
  if (!key) throw new Error("Enter the key that goes in that header.");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(header) || TAKEN.test(header)) throw new Error(`"${header.slice(0, 64)}" can't be used as a header name. Copy it from the service's instructions, for example x-api-key.`);
  return header;
}

type OAuthTokens = { access_token: string; token_type: string; [k: string]: unknown };

/**
 * A server's stored options without a bearer header, and the token it held (connectors added
 * before bearer tokens were sealed kept it there in plain text).
 */
export function withoutBearer(optionsJson: string | null): { json: string; token: string } | null {
  if (!optionsJson) return null;
  let o: { transport?: { headers?: unknown } };
  try {
    o = JSON.parse(optionsJson);
  } catch {
    return null;
  }
  const headers = o.transport?.headers;
  if (!headers || typeof headers !== "object") return null;
  const entries: [string, string][] = Array.isArray(headers) ? (headers as [string, string][]) : Object.entries(headers as Record<string, string>);
  const auth = entries.find(([k]) => k.toLowerCase() === "authorization");
  const token = auth && /^Bearer\s+(.+)$/i.exec(String(auth[1]))?.[1]?.trim();
  if (!token) return null;
  const rest = entries.filter(([k]) => k.toLowerCase() !== "authorization");
  if (rest.length) o.transport!.headers = Object.fromEntries(rest);
  else delete o.transport!.headers;
  return { json: JSON.stringify(o), token };
}
