import { env } from "cloudflare:test";
import { createAccessKey, createDb, createShare, fitSnapshot, getToolRules, issueOAuthCode, listShares, MAX_KEYS, pkceChallenge, redeemOAuthCode, registerOAuthClient, schema, toolRulesKey } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { beforeAll, expect, it } from "vitest";
import { capStream, readCapped } from "../../src/skills/gateway";

const OWNER = "u-audit-fixes";
const db = () => createDb(env.DB);
beforeAll(async () => {
  await db().insert(schema.user).values({ id: OWNER, name: "Owner", email: "audit-fixes@nuxpilot.test" }).onConflictDoNothing();
});

it("a brand-new hub can be exported", async () => {
  const hub = await getAgentByName(env.Hub, "u-fresh-export");
  const res = await hub.fetch(new Request("http://engine/agents/hub/u-fresh-export/export"));
  await res.arrayBuffer();
  expect(res.status).toBe(200);
});

it("share links are listed with their message count", async () => {
  const snapshot = fitSnapshot({ title: "T", assistant: "Pilot", startedAt: 0, messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }] });
  const { share } = await createShare(db(), { userId: OWNER, chatId: "c1", snapshot, expiresAt: null });
  expect(await listShares(db(), OWNER)).toEqual([share]);
  expect(share.messages).toBe(2);
});

it("unreadable tool rules are an error, not 'everything allowed'", async () => {
  await db().insert(schema.settings).values({ key: toolRulesKey(OWNER), valueJson: "{broken" });
  await expect(getToolRules(db(), OWNER)).rejects.toThrow();
  await db().delete(schema.settings);
  expect(await getToolRules(db(), OWNER)).toEqual({});
});

it("an app signing in at the key limit gets an OAuth error that says why", async () => {
  const redirectUri = "https://app.example/cb";
  const client = await registerOAuthClient(db(), { name: "App", redirectUris: [redirectUri] });
  const codeVerifier = "v".repeat(50);
  const code = await issueOAuthCode(db(), { clientId: client.id, userId: OWNER, redirectUri, codeChallenge: await pkceChallenge(codeVerifier), scopes: ["read"] });
  for (let i = 0; i < MAX_KEYS; i++) await createAccessKey(db(), { userId: OWNER, name: `k${i}`, scopes: ["read"] });
  expect(await redeemOAuthCode(db(), { code, clientId: client.id, redirectUri, codeVerifier })).toEqual({ error: "invalid_grant", description: expect.stringContaining(`${MAX_KEYS} keys`) });
});

it("skill traffic is limited by what is sent, not by its content-length", async () => {
  const body = () => new Response(new Uint8Array(100)).body!;
  expect((await readCapped(body(), 100))?.byteLength).toBe(100);
  expect(await readCapped(body(), 99)).toBeNull();
  expect((await readCapped(null, 1))?.byteLength).toBe(0);
  expect((await new Response(body().pipeThrough(capStream(100))).arrayBuffer()).byteLength).toBe(100);
  await expect(new Response(body().pipeThrough(capStream(99))).arrayBuffer()).rejects.toThrow("too large");
});
