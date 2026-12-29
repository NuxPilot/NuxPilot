import { and, desc, eq, lt } from "drizzle-orm";
import type { Database } from "./index";
import * as schema from "./schema";

/**
 * Access keys for other apps (the OpenAI-compatible API and the MCP server), and the small OAuth
 * flow ("Sign in with NuxPilot") that issues the same keys to apps such as Claude and ChatGPT.
 *
 * What a key can do:
 * - chat: talk to the assistant (/v1/chat/completions, MCP ask). It works like a scheduled task:
 *   nobody is there to approve anything, so tools set to "Ask first" are off.
 * - read: search and read past chats, files, memory and tasks (MCP).
 * - write: save notes to memory, write files and schedule reminders (MCP). Tasks need chat too: they
 *   run later as the assistant.
 */
export const ACCESS_SCOPES = ["chat", "read", "write"] as const;
export type AccessScope = (typeof ACCESS_SCOPES)[number];

export const KEY_PREFIX = "nxp_";

export interface AccessKeyView {
  id: string;
  name: string;
  scopes: AccessScope[];
  hint: string;
  /** Set for keys an app got by signing in (OAuth). */
  viaApp: boolean;
  createdAt: number;
  lastUsedAt: number | null;
  /** When it stops working; null: never. */
  expiresAt: number | null;
}

export interface VerifiedKey {
  id: string;
  userId: string;
  name: string;
  scopes: AccessScope[];
}

export function cleanScopes(raw: unknown): AccessScope[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : [];
  return ACCESS_SCOPES.filter((s) => list.includes(s));
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** base64url(SHA-256(verifier)), the PKCE S256 challenge. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

function parseScopes(json: string): AccessScope[] {
  try {
    return cleanScopes(JSON.parse(json));
  } catch {
    return [];
  }
}

const view = (r: typeof schema.accessKeys.$inferSelect): AccessKeyView => ({
  id: r.id,
  name: r.name,
  scopes: parseScopes(r.scopesJson),
  hint: r.keyHint,
  viaApp: Boolean(r.clientId),
  createdAt: r.createdAt.getTime(),
  lastUsedAt: r.lastUsedAt?.getTime() ?? null,
  expiresAt: r.expiresAt?.getTime() ?? null,
});

export async function listAccessKeys(db: Database, userId: string): Promise<AccessKeyView[]> {
  const rows = await db.query.accessKeys.findMany({ where: eq(schema.accessKeys.userId, userId), orderBy: desc(schema.accessKeys.createdAt) });
  return rows.map(view);
}

export const MAX_KEYS = 50;

/** How long a key made on the API page can work, in days. */
export const KEY_DAYS = [30, 90, 365] as const;

/** Throws, in words for the owner, when there are too many keys to make another. */
export async function assertRoomForKey(db: Database, userId: string): Promise<void> {
  const count = (await db.query.accessKeys.findMany({ where: eq(schema.accessKeys.userId, userId), columns: { id: true } })).length;
  if (count >= MAX_KEYS) throw new Error(`You have ${MAX_KEYS} keys already. Remove some you no longer use first (Settings → API & MCP).`);
}

/** Make a key. Returns it once; only its hash is stored. */
export async function createAccessKey(
  db: Database,
  input: { userId: string; name: string; scopes: AccessScope[]; clientId?: string | null; days?: number | null },
): Promise<{ key: string; view: AccessKeyView }> {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new Error("Give the key a name, such as the app that will use it.");
  const scopes = cleanScopes(input.scopes);
  if (!scopes.length) throw new Error("Pick at least one thing the key can do.");
  if (input.days != null && !(KEY_DAYS as readonly number[]).includes(input.days)) throw new Error("Pick how long the key should work.");
  await assertRoomForKey(db, input.userId);
  const key = `${KEY_PREFIX}${randomToken()}`;
  const row = {
    id: crypto.randomUUID(),
    userId: input.userId,
    name,
    scopesJson: JSON.stringify(scopes),
    keyHash: await sha256Hex(key),
    keyHint: key.slice(-4),
    clientId: input.clientId ?? null,
    createdAt: new Date(),
    lastUsedAt: null,
    expiresAt: input.days ? new Date(Date.now() + input.days * 86_400_000) : null,
  };
  await db.insert(schema.accessKeys).values(row);
  return { key, view: view(row) };
}

export async function deleteAccessKey(db: Database, userId: string, id: string): Promise<boolean> {
  const r = await db
    .delete(schema.accessKeys)
    .where(and(eq(schema.accessKeys.userId, userId), eq(schema.accessKeys.id, id)))
    .returning({ id: schema.accessKeys.id });
  return r.length > 0;
}

const TOUCH_EVERY_MS = 5 * 60_000;

/** The key behind a bearer token, or null. Notes when it was last used (at most every 5 minutes). */
export async function verifyAccessKey(db: Database, token: string): Promise<VerifiedKey | null> {
  if (!token.startsWith(KEY_PREFIX) || token.length < 40 || token.length > 100) return null;
  const row = await db.query.accessKeys.findFirst({ where: eq(schema.accessKeys.keyHash, await sha256Hex(token)) });
  const now = Date.now();
  if (!row || (row.expiresAt && row.expiresAt.getTime() <= now)) return null;
  if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
    await db.update(schema.accessKeys).set({ lastUsedAt: new Date(now) }).where(eq(schema.accessKeys.id, row.id));
  }
  return { id: row.id, userId: row.userId, name: row.name, scopes: parseScopes(row.scopesJson) };
}

// ---- OAuth: apps sign in with NuxPilot (RFC 7591 registration, PKCE code flow) ----------------

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
}

/** Redirects may go to https sites, to this computer (http://localhost / 127.0.0.1), or to an app's own scheme. */
export function allowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  // Desktop apps (e.g. cursor://, vscode://); never script or data URLs.
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !["javascript:", "data:", "file:", "blob:", "vbscript:"].includes(u.protocol);
}

export const MAX_CLIENTS = 200;

export async function registerOAuthClient(db: Database, input: { name?: unknown; redirectUris?: unknown }): Promise<OAuthClient> {
  const uris = Array.isArray(input.redirectUris) ? input.redirectUris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10 || !uris.every((u) => u.length <= 500 && allowedRedirect(u))) {
    throw new Error("invalid_redirect_uri");
  }
  const count = (await db.query.oauthClients.findMany({ columns: { id: true } })).length;
  if (count >= MAX_CLIENTS) {
    // Registration is open to anyone, so keep it bounded: forget the oldest registration.
    const oldest = await db.query.oauthClients.findFirst({ orderBy: schema.oauthClients.createdAt, columns: { id: true } });
    if (oldest) await db.delete(schema.oauthClients).where(eq(schema.oauthClients.id, oldest.id));
  }
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : "An app";
  const client = { id: `nxpc_${randomToken(16)}`, name, redirectUris: uris };
  await db.insert(schema.oauthClients).values({ id: client.id, name, redirectUrisJson: JSON.stringify(uris) });
  return client;
}

export async function getOAuthClient(db: Database, id: string): Promise<OAuthClient | null> {
  const row = await db.query.oauthClients.findFirst({ where: eq(schema.oauthClients.id, id) });
  if (!row) return null;
  let redirectUris: string[] = [];
  try {
    redirectUris = JSON.parse(row.redirectUrisJson) as string[];
  } catch {}
  return { id: row.id, name: row.name, redirectUris };
}

const CODE_TTL_MS = 10 * 60_000;

/** After the owner says yes on the consent page: a one-time code for the app. */
export async function issueOAuthCode(
  db: Database,
  input: { clientId: string; userId: string; redirectUri: string; codeChallenge: string; scopes: AccessScope[] },
): Promise<string> {
  await db.delete(schema.oauthCodes).where(lt(schema.oauthCodes.expiresAt, new Date()));
  const code = randomToken();
  await db.insert(schema.oauthCodes).values({
    codeHash: await sha256Hex(code),
    clientId: input.clientId,
    userId: input.userId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    scopesJson: JSON.stringify(cleanScopes(input.scopes)),
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

/**
 * Swap a code for a key (once). Checks the client, the redirect and the PKCE verifier. The key is
 * named after the app, and is listed on the API page where it can be removed.
 */
export async function redeemOAuthCode(
  db: Database,
  input: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
): Promise<{ key: string; scopes: AccessScope[] } | { error: string; description?: string }> {
  const hash = await sha256Hex(input.code);
  const rows = await db.delete(schema.oauthCodes).where(eq(schema.oauthCodes.codeHash, hash)).returning();
  const row = rows[0];
  if (!row || row.expiresAt.getTime() < Date.now()) return { error: "invalid_grant" };
  if (row.clientId !== input.clientId || row.redirectUri !== input.redirectUri) return { error: "invalid_grant" };
  if (!input.codeVerifier || (await pkceChallenge(input.codeVerifier)) !== row.codeChallenge) return { error: "invalid_grant" };
  const client = await getOAuthClient(db, row.clientId);
  const scopes = parseScopes(row.scopesJson);
  try {
    const { key } = await createAccessKey(db, { userId: row.userId, name: client?.name ?? "An app", scopes, clientId: row.clientId });
    return { key, scopes };
  } catch (err) {
    return { error: "invalid_grant", description: err instanceof Error ? err.message : String(err) };
  }
}
