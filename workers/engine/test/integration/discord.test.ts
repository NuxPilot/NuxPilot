import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { createDb, schema, SETTINGS } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hub } from "../../src/agents/hub";
import type { DiscordLink } from "../../src/agents/discord-link";
import { FORWARD_HEADER } from "../../src/channels/discord";
import { approvePairing, requestPairing } from "../../src/channels/identity";

// Discord end to end on a real hub, with Discord's API faked: slash commands signed with a real
// Ed25519 key, DMs forwarded by DiscordLink, and replies going back over REST.
const OWNER = "owner-discord";
const DM = "900000000000000001";
const STRANGER = { id: "800000000000000001", username: "stranger", global_name: "Stranger" };
const BOT_ID = "700000000000000001";
const FORWARD = "forward-secret-forward-secret-12";

let keys: CryptoKeyPair;
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Discord's REST API, faked. `messages` is what GET /channels/<DM>/messages returns. */
function fakeDiscord(messages: () => unknown[] = () => []) {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname.replace("/api/v10", "") + url.search, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (method === "GET" && url.pathname.endsWith(`/channels/${DM}/messages`)) return Response.json(messages());
    return Response.json({ id: "990000000000000001", channel_id: DM, author: { id: BOT_ID, username: "pilot", bot: true }, content: "", timestamp: new Date().toISOString() });
  }));
  return calls;
}

async function signed(body: unknown, key = keys.privateKey) {
  const text = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(timestamp + text));
  return SELF.fetch("http://engine/messengers/discord/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature-ed25519": hex(sig), "x-signature-timestamp": timestamp },
    body: text,
  });
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = hex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const db = createDb(env.DB);
  await db.insert(schema.user).values({ id: OWNER, name: OWNER, email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
  await db.insert(schema.settings).values({ key: SETTINGS.ownerUserId, valueJson: JSON.stringify(OWNER), updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.settings.key, set: { valueJson: JSON.stringify(OWNER) } });
  // Connected before the hub starts (it seals the row at start).
  const config = { botToken: "x", applicationId: "600000000000000001", publicKey, botUserId: BOT_ID, forwardSecret: FORWARD, account: "@pilot", mode: "poll" };
  await runInDurableObject(env.Hub.get(env.Hub.idFromName(OWNER)), (_i, state: DurableObjectState) => {
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)");
    state.storage.sql.exec("INSERT OR REPLACE INTO channel_config (id, config_json, updated_at) VALUES ('discord', ?, 0)", JSON.stringify(config));
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("Discord", () => {
  it("answers Discord's PING and refuses a bad signature", async () => {
    fakeDiscord();
    expect(await (await signed({ type: 1, id: "1", token: "t", application_id: "a" })).json()).toEqual({ type: 1 });
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    expect((await signed({ type: 1 }, other.privateKey)).status).toBe(401);
  });

  it("answers /ask from a stranger with a pairing code in the interaction", async () => {
    const calls = fakeDiscord();
    const res = await signed({
      type: 2, id: "11", token: "itoken", application_id: "600000000000000001", channel_id: DM, context: 1,
      user: STRANGER, data: { name: "ask", options: [{ name: "message", value: "hello" }] },
    });
    expect(await res.json()).toEqual({ type: 5 });
    await vi.waitFor(() => expect(calls.some((c) => c.method === "PATCH" && c.path === "/webhooks/600000000000000001/itoken/messages/@original")).toBe(true), { timeout: 10_000 });
    const reply = calls.find((c) => c.path.endsWith("/@original"))!;
    expect(String(reply.body.content)).toMatch(/\d{3} ?\d{3}/);
  });

  it("answers nobody in a group or a DM between people", async () => {
    const calls = fakeDiscord();
    for (const context of [2, undefined]) {
      const res = await signed({
        type: 2, id: "12", token: "gtoken", application_id: "600000000000000001", channel_id: "950000000000000001", context,
        user: STRANGER, data: { name: "ask", options: [{ name: "message", value: "hello" }] },
      });
      expect(await res.json()).toMatchObject({ type: 4, data: { flags: 64, content: expect.stringMatching(/our own direct messages/) } });
    }
    expect(calls).toEqual([]);
  });

  it("takes DMs forwarded with the secret, and refuses them without it", async () => {
    const calls = fakeDiscord();
    const message = { id: "910000000000000002", channel_id: DM, author: STRANGER, content: "hi there", timestamp: new Date().toISOString() };
    const bad = await SELF.fetch("http://engine/messengers/discord/webhook", { method: "POST", headers: { [FORWARD_HEADER]: "nope" }, body: JSON.stringify({ message }) });
    expect(bad.status).toBe(401);
    const ok = await SELF.fetch("http://engine/messengers/discord/webhook", { method: "POST", headers: { [FORWARD_HEADER]: FORWARD }, body: JSON.stringify({ message }) });
    expect(ok.status).toBe(200);
    await vi.waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === `/channels/${DM}/messages`)).toBe(true), { timeout: 10_000 });
  });

  it("checks the DM on a timer: starts at the newest message, then forwards only new ones", async () => {
    let inbox: unknown[] = [{ id: "920000000000000001", channel_id: DM, author: STRANGER, content: "old", timestamp: new Date().toISOString() }];
    const calls = fakeDiscord(() => inbox);
    const link = env.DISCORD_LINK.get(env.DISCORD_LINK.idFromName(OWNER));
    const status = await link.configure({ owner: OWNER, botToken: "x", botUserId: BOT_ID, forwardSecret: FORWARD, mode: "poll", channels: [DM] });
    expect(status).toMatchObject({ mode: "poll", channels: 1 });
    expect(status.nextCheckAt).toBeGreaterThan(Date.now() - 1000);

    inbox = [
      { id: "920000000000000003", channel_id: DM, author: { id: BOT_ID, username: "pilot", bot: true }, content: "my own reply", timestamp: new Date().toISOString() },
      { id: "920000000000000002", channel_id: DM, author: STRANGER, content: "new message", timestamp: new Date().toISOString() },
      ...inbox,
    ];
    expect(await runDurableObjectAlarm(link)).toBe(true);
    expect(calls.some((c) => c.path === `/channels/${DM}/messages?after=920000000000000001&limit=50`)).toBe(true);
    // The stranger's new message reached the hub, which answered it (a pairing code) in the DM.
    await vi.waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === `/channels/${DM}/messages`)).toBe(true), { timeout: 10_000 });
    await runInDurableObject(link, async (l: DiscordLink) => {
      expect(await l.status()).toMatchObject({ lastError: null });
    });
    await link.disable();
    expect((await link.status()).mode).toBe("off");
  });

  it("/stop drops requests not collected yet, for the owner only", async () => {
    const ME = { id: "800000000000000002", username: "me", global_name: "Me" };
    const dm = (id: string, content: string) => ({ id, channel_id: DM, author: ME, content, timestamp: new Date().toISOString() });
    let inbox: unknown[] = [dm("930000000000000001", "old")];
    fakeDiscord(() => inbox);
    const link = env.DISCORD_LINK.get(env.DISCORD_LINK.idFromName(OWNER));
    await link.configure({ owner: OWNER, botToken: "x", botUserId: BOT_ID, forwardSecret: FORWARD, mode: "poll", channels: [DM] });
    const stop = async (id: string) =>
      ((await (await signed({ type: 2, id, token: "s", application_id: "a", channel_id: DM, context: 1, user: ME, data: { name: "stop" } })).json()) as { data: { content: string } }).data.content;

    inbox = [dm("930000000000000002", "write an essay about ferries")];
    expect(await stop("930000000000000005")).toBe("Nothing is running right now."); // not linked yet
    const r = await requestPairing(env, { platform: "discord", platformUserId: ME.id, display: "Me", threadId: `discord:@me:${DM}` });
    await approvePairing(env, OWNER, "code" in r ? r.code : "");
    expect(await stop("930000000000000005")).toBe("Stopped.");
    expect(await stop("930000000000000006")).toBe("Nothing is running right now.");

    // The next check forwards what came after the stop, and not the essay.
    const forwarded: string[] = [];
    await runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => {
      vi.spyOn((hub as unknown as { commands: { requestArrived(p: string, id: string): void } }).commands, "requestArrived").mockImplementation((_p, id) => void forwarded.push(id));
    });
    inbox = [dm("930000000000000009", "hello"), ...inbox];
    // (Unless its own timer got there first.)
    await runDurableObjectAlarm(link);
    await vi.waitFor(() => expect(forwarded).toContain("930000000000000009"), { timeout: 10_000 });
    vi.restoreAllMocks();
    expect(forwarded).not.toContain("930000000000000002");
    await link.disable();
  });

  it("shows Discord on the Channels page", async () => {
    fakeDiscord();
    const overview = await runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => hub.channelsOverview());
    expect(overview.channels.find((c) => c.id === "discord")).toMatchObject({ configured: true, account: "@pilot", webhookPath: "/messengers/discord/webhook" });
    expect(overview.discord).toMatchObject({ mode: "poll", inviteUrl: "https://discord.com/oauth2/authorize?client_id=600000000000000001&scope=bot+applications.commands&permissions=3072&integration_type=0" });
    expect(overview.channels.find((c) => c.id === "slack")).toMatchObject({ configured: false });
  });
});
