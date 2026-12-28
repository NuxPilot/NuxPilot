import { describe, expect, it } from "vitest";
import { messengerPage, publicCallback, registerMessengerWebhook, registerWhatsAppWebhook, registerXWebhook, type SetupFetch } from "../src/channels/webhook-setup";

const reply = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));

describe("publicCallback", () => {
  it("builds the channel's webhook URL only for public https origins", () => {
    expect(publicCallback("https://pilot.example.com", "messenger")).toBe("https://pilot.example.com/messengers/messenger/webhook");
    expect(publicCallback("https://pilot.example.com/settings/channels", "x")).toBe("https://pilot.example.com/messengers/x/webhook");
    expect(publicCallback("http://pilot.example.com", "x")).toBeNull();
    expect(publicCallback("https://localhost:3000", "x")).toBeNull();
    expect(publicCallback("not a url", "x")).toBeNull();
    expect(publicCallback(undefined, "x")).toBeNull();
  });
});

describe("Meta registration", () => {
  it("passes Meta's own error message on", async () => {
    const f: SetupFetch = () => reply({ error: { message: "(#100) Invalid parameter" } }, 400);
    await expect(
      registerWhatsAppWebhook(f, { wabaId: "123", accessToken: "t", appSecret: "s", callbackUrl: "https://a.example/messengers/whatsapp/webhook", verifyToken: "v" }),
    ).rejects.toThrow("Setting the webhook: (#100) Invalid parameter");
  });

  it("treats an answer without success: true as a refusal", async () => {
    const f: SetupFetch = () => reply({});
    await expect(
      registerMessengerWebhook(f, { appId: "1", appSecret: "s", pageId: "2", pageAccessToken: "p", callbackUrl: "https://a.example/x", verifyToken: "v" }),
    ).rejects.toThrow(/did not confirm/);
  });

  it("checks ids before calling Meta", async () => {
    const f: SetupFetch = () => Promise.reject(new Error("should not be called"));
    await expect(registerWhatsAppWebhook(f, { wabaId: "+44", accessToken: "t", appSecret: "s", callbackUrl: "https://a", verifyToken: "v" })).rejects.toThrow(/Business Account ID/);
    await expect(
      registerMessengerWebhook(f, { appId: "my app", appSecret: "s", pageId: "2", pageAccessToken: "p", callbackUrl: "https://a", verifyToken: "v" }),
    ).rejects.toThrow(/app ID/);
  });
});

describe("finding the Page a Messenger token is for", () => {
  it("accepts a token without pages_manage_metadata", async () => {
    expect(await run({ ...good, scopes: ["pages_messaging"] })).toMatchObject({ id: "555" });
  });

  const refusal = { error: { message: "(#100) This endpoint requires the 'pages_read_engagement' permission" } };
  const run = (token: unknown, appId?: string) => {
    const f: SetupFetch = (u, init) => {
      if (u.includes("/me?")) return reply(refusal, 400);
      if (u.includes("/app?")) return reply({ id: "999" });
      expect(u).toMatch(/\/debug_token\?input_token=page-tok$/);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${appId ?? "999"}|s`);
      return reply({ data: token });
    };
    return messengerPage(f, { pageAccessToken: "page-tok", appSecret: "s", appId });
  };
  const good = { is_valid: true, profile_id: "555", scopes: ["pages_messaging", "pages_manage_metadata", "pages_show_list"] };

  it("uses the name when Meta gives it", async () => {
    expect(await messengerPage(() => reply({ id: "5", name: "Pilot Page" }), { pageAccessToken: "p", appSecret: "s" })).toEqual({ id: "5", name: "Pilot Page" });
  });

  it("works without pages_read_engagement, with or without the App ID", async () => {
    expect(await run(good)).toEqual({ id: "555", name: "Facebook Page (ID 555)" });
    expect(await run(good, "321")).toEqual({ id: "555", name: "Facebook Page (ID 555)" });
  });

  it("explains a token that can't work", async () => {
    await expect(run({ is_valid: false, error: { message: "expired" } })).rejects.toThrow(/isn't valid: expired/);
    await expect(run({ is_valid: true })).rejects.toThrow(/isn't for a Page/);
    await expect(run({ ...good, scopes: ["pages_manage_metadata"] })).rejects.toThrow(/permission to send messages/);
  });
});

describe("switching on WhatsApp messages for the app", () => {
  const ours = "https://a.example/messengers/whatsapp/webhook";
  const run = async (existing: unknown[]) => {
    const posts: URLSearchParams[] = [];
    const f: SetupFetch = (u, init) => {
      if (u.includes("/app?")) return reply({ id: "999" });
      if (u.endsWith("/999/subscriptions")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer 999|s");
        if (init?.method !== "POST") return reply({ data: existing });
        posts.push(new URLSearchParams(String(init.body)));
      }
      return reply({ success: true });
    };
    await registerWhatsAppWebhook(f, { wabaId: "123", accessToken: "t", appSecret: "s", callbackUrl: ours, verifyToken: "v" });
    return posts;
  };

  it("subscribes an app that has nothing set up", async () => {
    const [post, ...rest] = await run([]);
    expect(rest).toEqual([]);
    expect(Object.fromEntries(post!)).toMatchObject({ object: "whatsapp_business_account", callback_url: ours, verify_token: "v", fields: "messages" });
  });

  it("keeps the fields already on", async () => {
    const [post] = await run([{ object: "whatsapp_business_account", callback_url: ours, active: true, fields: [{ name: "account_update" }] }]);
    expect(post!.get("fields")).toBe("account_update,messages");
  });

  it("leaves an app alone that already gets messages at another address", async () => {
    expect(await run([{ object: "whatsapp_business_account", callback_url: "https://other.example/hook", active: true, fields: [{ name: "messages" }] }])).toEqual([]);
  });
});

describe("X registration", () => {
  it("reuses a webhook already registered for the URL, re-checking it when X marked it invalid", async () => {
    const calls: string[] = [];
    const url = "https://a.example/messengers/x/webhook";
    const f: SetupFetch = (u, init) => {
      calls.push(`${init?.method ?? "GET"} ${u}`);
      if (u.endsWith("/webhooks") && !init?.method) return reply({ data: [{ id: "77", url, valid: false }] });
      if (init?.method === "PUT") return reply({ data: { valid: true } });
      return reply({ data: { subscribed: true } });
    };
    expect(await registerXWebhook(f, { bearerToken: "b", userAccessToken: "u", callbackUrl: url })).toEqual({ webhookId: "77", subscribed: true });
    expect(calls).toEqual([
      "GET https://api.x.com/2/webhooks",
      "PUT https://api.x.com/2/webhooks/77",
      "POST https://api.x.com/2/account_activity/webhooks/77/subscriptions/all",
    ]);
  });

  it("reports X's error, e.g. when the plan's webhook limit is reached", async () => {
    const f: SetupFetch = (u, init) =>
      init?.method === "POST" ? reply({ errors: [{ message: "WebhookLimitExceeded" }] }, 403) : reply({ data: [] });
    await expect(registerXWebhook(f, { bearerToken: "b", callbackUrl: "https://a.example/x" })).rejects.toThrow("Creating the X webhook: WebhookLimitExceeded");
  });
});
