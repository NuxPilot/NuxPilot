import { env } from "cloudflare:test";
import {
  allowedRedirect,
  createAccessKey,
  createDb,
  deleteAccessKey,
  issueOAuthCode,
  listAccessKeys,
  pkceChallenge,
  redeemOAuthCode,
  registerOAuthClient,
  schema,
  verifyAccessKey,
} from "@nuxpilot/db";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

// Keys for other apps, and "Sign in with NuxPilot" (OAuth code + PKCE) that hands out the same keys.
const OWNER = "owner-keys";
const db = () => createDb(env.DB);

beforeAll(async () => {
  await db().insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
});

describe("access keys", () => {
  it("are shown once, stored as a hash, checked, listed and removed", async () => {
    await expect(createAccessKey(db(), { userId: OWNER, name: " ", scopes: ["chat"] })).rejects.toThrow(/name/);
    await expect(createAccessKey(db(), { userId: OWNER, name: "x", scopes: [] })).rejects.toThrow(/at least one/);
    const { key, view } = await createAccessKey(db(), { userId: OWNER, name: "Cursor", scopes: ["read", "chat", "bogus" as never] });
    expect(key).toMatch(/^nxp_[A-Za-z0-9_-]{43}$/);
    expect(view.scopes).toEqual(["chat", "read"]);
    expect(view.hint).toBe(key.slice(-4));
    const row = await db().query.accessKeys.findFirst();
    expect(JSON.stringify(row)).not.toContain(key);

    expect(await verifyAccessKey(db(), key)).toEqual({ id: view.id, userId: OWNER, name: "Cursor", scopes: ["chat", "read"] });
    expect(await verifyAccessKey(db(), `${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`)).toBeNull();
    expect(await verifyAccessKey(db(), "sk-whatever")).toBeNull();
    expect((await listAccessKeys(db(), OWNER))[0]!.lastUsedAt).not.toBeNull();

    expect(await deleteAccessKey(db(), "someone-else", view.id)).toBe(false);
    expect(await deleteAccessKey(db(), OWNER, view.id)).toBe(true);
    expect(await verifyAccessKey(db(), key)).toBeNull();
  });
});

describe("keys with an end date", () => {
  it("stop working on it, and only offer the lengths on the page", async () => {
    await expect(createAccessKey(db(), { userId: OWNER, name: "x", scopes: ["read"], days: 9999 })).rejects.toThrow(/how long/);
    const { key, view } = await createAccessKey(db(), { userId: OWNER, name: "Short", scopes: ["read"], days: 30 });
    expect(view.expiresAt).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect(await verifyAccessKey(db(), key)).toMatchObject({ id: view.id });
    await db().update(schema.accessKeys).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(schema.accessKeys.id, view.id));
    expect(await verifyAccessKey(db(), key)).toBeNull();
    await deleteAccessKey(db(), OWNER, view.id);
  });
});

describe("sign in with NuxPilot", () => {
  it("accepts https, localhost and app redirects, nothing else", () => {
    expect(allowedRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(allowedRedirect("http://localhost:6274/callback")).toBe(true);
    expect(allowedRedirect("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(allowedRedirect("http://evil.example/cb")).toBe(false);
    expect(allowedRedirect("javascript:alert(1)")).toBe(false);
    expect(allowedRedirect("https://x.example/cb#frag")).toBe(false);
    expect(allowedRedirect("not a url")).toBe(false);
  });

  it("swaps a code for a key once, only with the right app, redirect and verifier", async () => {
    await expect(registerOAuthClient(db(), { name: "Bad", redirectUris: ["http://evil.example/cb"] })).rejects.toThrow("invalid_redirect_uri");
    const client = await registerOAuthClient(db(), { name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] });
    const verifier = "a".repeat(50);
    const base = { clientId: client.id, userId: OWNER, redirectUri: client.redirectUris[0]!, codeChallenge: await pkceChallenge(verifier), scopes: ["chat" as const, "read" as const] };

    const code = await issueOAuthCode(db(), base);
    const redeem = (over: Partial<{ code: string; clientId: string; redirectUri: string; codeVerifier: string }> = {}) =>
      redeemOAuthCode(db(), { code, clientId: client.id, redirectUri: base.redirectUri, codeVerifier: verifier, ...over });

    expect(await redeem({ codeVerifier: "b".repeat(50) })).toEqual({ error: "invalid_grant" });
    // A failed try uses the code up: start again.
    expect(await redeem()).toEqual({ error: "invalid_grant" });

    const code2 = await issueOAuthCode(db(), base);
    expect(await redeemOAuthCode(db(), { code: code2, clientId: client.id, redirectUri: "https://claude.ai/other", codeVerifier: verifier })).toEqual({ error: "invalid_grant" });

    const code3 = await issueOAuthCode(db(), base);
    const ok = await redeemOAuthCode(db(), { code: code3, clientId: client.id, redirectUri: base.redirectUri, codeVerifier: verifier });
    if ("error" in ok) throw new Error(ok.error);
    expect(ok.scopes).toEqual(["chat", "read"]);
    const key = await verifyAccessKey(db(), ok.key);
    expect(key?.name).toBe("Claude");
    expect((await listAccessKeys(db(), OWNER)).find((k) => k.id === key?.id)?.viaApp).toBe(true);
    // Used once: a replay gets nothing.
    expect(await redeemOAuthCode(db(), { code: code3, clientId: client.id, redirectUri: base.redirectUri, codeVerifier: verifier })).toEqual({ error: "invalid_grant" });
  });
});
