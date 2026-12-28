import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { linkDirect } from "../../src/channels/identity";
import { describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";

// Connecting WhatsApp, Messenger and X registers the webhook through each platform's API. These
// fakes behave like Meta and X: they call the callback URL back (hub.challenge / CRC) before
// saying yes, so the test also proves the settings are saved before registering.
const ORIGIN = "https://pilot.example.com";
const inHub = async <R>(uid: string, fn: (hub: Hub) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, uid), (hub: Hub) => {
    hub.restartOnChannelChange = false;
    return fn(hub);
  });

interface Seen { method: string; url: string; auth: string | null; body: string }

function fakePlatforms(hub: Hub, opts: { refuse?: string } = {}) {
  const seen: Seen[] = [];
  hub.channelFetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? String(init.body) : "";
    const auth = new Headers(init?.headers).get("authorization");
    seen.push({ method, url, auth, body });
    const u = new URL(url);
    const json = (b: unknown, status = 200) => Response.json(b, { status });
    if (opts.refuse && u.pathname.includes(opts.refuse)) return json({ error: { message: "(#200) Permissions error" } }, 403);

    // Meta Graph
    if (u.hostname === "graph.facebook.com") {
      const p = u.pathname.replace(/^\/v[\d.]+/, "");
      if (p === "/me") return json({ id: "555", name: "Pilot Page" });
      if (p === "/app") return json({ id: "999" });
      if (/^\/\d+$/.test(p)) return json({ display_phone_number: "+44 7700 900123", verified_name: "Pilot" });
      const f = new URLSearchParams(body);
      const callback = f.get("callback_url") ?? f.get("override_callback_uri");
      if (callback) {
        // Meta checks the URL before accepting it.
        const check = new URL(callback);
        check.search = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": f.get("verify_token") ?? "", "hub.challenge": "c-123" }).toString();
        const r = await hub.messengerHandshake(check.toString());
        if ((await r.text()) !== "c-123") return json({ error: { message: "Callback verification failed" } }, 400);
      }
      return json({ success: true });
    }

    // X API v2
    if (u.hostname === "api.x.com") {
      if (u.pathname === "/2/users/me") return json({ data: { id: "42", username: "pilot" } });
      if (u.pathname === "/2/webhooks" && method === "GET") return json({ data: [] });
      if (u.pathname === "/2/webhooks" && method === "POST") {
        const { url: hookUrl } = JSON.parse(body) as { url: string };
        const crc = new URL(hookUrl);
        crc.searchParams.set("crc_token", "A".repeat(48));
        const r = await hub.messengerHandshake(crc.toString());
        const ok = r.ok && ((await r.json()) as { response_token?: string }).response_token?.startsWith("sha256=");
        if (!ok) return json({ errors: [{ message: "CrcValidationFailed" }] }, 400);
        return json({ data: { id: "1001", url: hookUrl, valid: true } });
      }
      if (u.pathname === "/2/account_activity/webhooks/1001/subscriptions/all") return json({ data: { subscribed: true } });
    }
    return json({ error: { message: `unexpected ${method} ${url}` } }, 404);
  };
  return seen;
}

describe("registering webhooks when connecting", () => {
  it("Messenger: finds the app, sets the app webhook with the app token, then subscribes the Page", async () => {
    await inHub("hooks-owner", async (hub) => {
      const seen = fakePlatforms(hub);
      const r = await hub.connectChannel("messenger", { pageAccessToken: "page-tok", appSecret: "app-sec" }, ORIGIN);
      expect(r).toMatchObject({ account: "Pilot Page", webhook: "set" });
      const sub = seen.find((s) => s.url.endsWith("/999/subscriptions"))!;
      const f = new URLSearchParams(sub.body);
      expect(f.get("object")).toBe("page");
      expect(f.get("callback_url")).toBe(`${ORIGIN}/messengers/messenger/webhook`);
      expect(f.get("verify_token")).toBe(r.verifyToken);
      expect(f.get("access_token")).toBe("999|app-sec");
      const page = seen.find((s) => s.url.endsWith("/555/subscribed_apps"))!;
      expect(page.auth).toBe("Bearer page-tok");
      expect(new URLSearchParams(page.body).get("subscribed_fields")).toBe("messages,messaging_postbacks");
      // The handshake was answered and noted for the Channels page.
      const card = (await hub.channelsOverview()).channels.find((c) => c.id === "messenger")!;
      expect(card.configured).toBe(true);
      expect(card.health?.verifiedAt).toBeTruthy();
    });
  });

  it("Messenger: names linked accounts and Pages connected without a name, asking Meta once", async () => {
    await env.DB.prepare("INSERT OR IGNORE INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('hooks-names', 'o', 'hooks-names@nuxpilot.test', 1, 0, 0)").run();
    await linkDirect(env, "hooks-names", { platform: "messenger", platformUserId: "30418606657823894", display: "30418606657823894" });
    await linkDirect(env, "hooks-names", { platform: "messenger", platformUserId: "40418606657823894", display: "40418606657823894" });
    await inHub("hooks-names", async (hub) => {
      fakePlatforms(hub);
      await hub.connectChannel("messenger", { pageAccessToken: "page-tok", appSecret: "app-sec" }, ORIGIN);
      const store = (hub as unknown as { channelStore: { channelConfig(): Record<string, Record<string, string>>; saveChannelConfig(id: string, c: Record<string, string>): Promise<void> } }).channelStore;
      await store.saveChannelConfig("messenger", { ...store.channelConfig().messenger!, account: "Facebook Page" });
      let asked = 0;
      hub.channelFetch = async (url, init) => {
        asked++;
        expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer /);
        if (url.includes("/30418606657823894?")) return Response.json({ first_name: "Ada", last_name: "Byron" });
        if (url.includes("/me?")) return Response.json({ id: "555", name: "Pilot Page" });
        return Response.json({ error: { message: "no" } }, { status: 400 });
      };
      for (let i = 0; i < 2; i++) {
        const o = await hub.channelsOverview();
        expect(o.identities.map((x) => x.display).sort()).toEqual(["40418606657823894", "Ada Byron"]);
        expect(o.channels.find((c) => c.id === "messenger")!.account).toBe("Pilot Page");
      }
      expect(asked).toBe(3);
    });
  });

  it("WhatsApp: sets the business account's callback when its ID is given, and skips otherwise", async () => {
    await inHub("hooks-owner", async (hub) => {
      const seen = fakePlatforms(hub);
      const base = { accessToken: "wa-tok", phoneNumberId: "1234567", appSecret: "s" };
      const skipped = await hub.connectChannel("whatsapp", base, ORIGIN);
      expect(skipped).toMatchObject({ webhook: "skipped", note: expect.stringMatching(/Business Account ID/) });
      expect(seen.some((s) => s.url.includes("subscribed_apps"))).toBe(false);

      const r = await hub.connectChannel("whatsapp", { ...base, wabaId: "8888" }, ORIGIN);
      expect(r.webhook).toBe("set");
      expect(r.verifyToken).toBe(skipped.verifyToken); // reconnecting keeps the token
      const call = seen.find((s) => s.url.endsWith("/8888/subscribed_apps"))!;
      expect(call.auth).toBe("Bearer wa-tok");
      expect(new URLSearchParams(call.body).get("override_callback_uri")).toBe(`${ORIGIN}/messengers/whatsapp/webhook`);
      // And the app itself is subscribed to messages: without it Meta delivers nothing.
      const app = seen.find((s) => s.method === "POST" && s.url.endsWith("/999/subscriptions"))!;
      expect(app.auth).toBe("Bearer 999|s");
      expect(Object.fromEntries(new URLSearchParams(app.body))).toMatchObject({ object: "whatsapp_business_account", callback_url: `${ORIGIN}/messengers/whatsapp/webhook`, verify_token: r.verifyToken, fields: "messages" });
    });
  });

  it("WhatsApp: says so when messages can't be switched on for the app", async () => {
    await inHub("hooks-owner", async (hub) => {
      fakePlatforms(hub, { refuse: "999/subscriptions" });
      const r = await hub.connectChannel("whatsapp", { accessToken: "t", phoneNumberId: "1234567", appSecret: "s", wabaId: "8888" }, ORIGIN);
      expect(r.webhook).toBe("failed");
      expect(r.note).toMatch(/Switching on messages for the app: \(#200\)/);
    });
  });

  it("X: registers the webhook (passing the CRC) and subscribes the account; without a bearer token it skips", async () => {
    await inHub("hooks-owner", async (hub) => {
      const seen = fakePlatforms(hub);
      const base = { consumerSecret: "cs", userAccessToken: "user-tok" };
      expect(await hub.connectChannel("x", base, ORIGIN)).toMatchObject({ webhook: "skipped", note: expect.stringMatching(/bearer token/) });

      const r = await hub.connectChannel("x", { ...base, bearerToken: "app-bearer" }, ORIGIN);
      expect(r).toMatchObject({ account: "@pilot", webhook: "set", verifyToken: null });
      expect(r.note).toBeUndefined();
      expect(seen.find((s) => s.method === "POST" && s.url.endsWith("/2/webhooks"))!.auth).toBe("Bearer app-bearer");
      expect(seen.find((s) => s.url.includes("/subscriptions/all"))!.auth).toBe("Bearer user-tok");
      expect(JSON.stringify(await hub.channelsOverview())).not.toContain("app-bearer"); // used once, never kept
    });
  });

  it("stays connected when the platform refuses, and says why", async () => {
    await inHub("hooks-owner", async (hub) => {
      fakePlatforms(hub, { refuse: "subscribed_apps" });
      const r = await hub.connectChannel("messenger", { pageAccessToken: "p", appSecret: "s", appId: "321" }, ORIGIN);
      expect(r.webhook).toBe("failed");
      expect(r.note).toMatch(/one step is left.*Add Subscriptions.*Subscribing the Page: \(#200\) Permissions error/);
      expect((await hub.channelsOverview()).channels.find((c) => c.id === "messenger")!.configured).toBe(true);
    });
  });

  it("does not try from a local address", async () => {
    await inHub("hooks-owner", async (hub) => {
      const seen = fakePlatforms(hub);
      const r = await hub.connectChannel("messenger", { pageAccessToken: "p", appSecret: "s" }, "http://localhost:3000");
      expect(r).toMatchObject({ webhook: "skipped", note: expect.stringMatching(/public https/) });
      expect(seen.map((s) => new URL(s.url).pathname)).toEqual(["/v25.0/me"]);
    });
  });
});
