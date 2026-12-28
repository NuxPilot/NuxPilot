import { describe, expect, it, vi } from "vitest";
import { b64url, encryptPush, fromB64url, generateVapidKeys, notificationText, previewText, sendPush, validSubscription, vapidAuthorization } from "../src/push";

// The worked example in RFC 8291, section 5.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

describe("Web Push", () => {
  it("encrypts exactly as RFC 8291's example", async () => {
    const pub = fromB64url(RFC.asPublic);
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", d: RFC.asPrivate, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true },
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    const body = await encryptPush(new TextEncoder().encode(RFC.plaintext), { endpoint: "https://push.example/x", keys: { p256dh: RFC.uaPublic, auth: RFC.auth } }, {
      salt: fromB64url(RFC.salt),
      keys: { privateKey, publicRaw: pub },
    });
    expect(b64url(body)).toBe(RFC.body);
  });

  it("signs a VAPID token for the push service's origin that verifies with our public key", async () => {
    const keys = await generateVapidKeys();
    expect(fromB64url(keys.publicKey)).toHaveLength(65);
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, "https://nuxpilot.dev", 1_000_000_000_000);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, s] = jwt!.split(".");
    expect(JSON.parse(new TextDecoder().decode(fromB64url(c!)))).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_000_000_000 + 43_200, sub: "https://nuxpilot.dev" });
    const pub = await crypto.subtle.importKey("raw", fromB64url(keys.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, fromB64url(s!), new TextEncoder().encode(`${h}.${c}`))).toBe(true);
  });

  it("posts an encrypted body and reports subscriptions that are gone", async () => {
    const keys = await generateVapidKeys();
    const sub = { endpoint: "https://push.example/sub/1", keys: { p256dh: RFC.uaPublic, auth: RFC.auth } };
    const seen: RequestInit[] = [];
    const ok = vi.fn(async (_u: string, init?: RequestInit) => (seen.push(init!), new Response(null, { status: 201 })));
    expect(await sendPush(sub, { title: "Pilot", body: "Hi" }, keys, { fetch: ok })).toEqual({ ok: true });
    const headers = seen[0]!.headers as Record<string, string>;
    expect(headers["content-encoding"]).toBe("aes128gcm");
    expect(headers.ttl).toBe("86400");
    expect((seen[0]!.body as Uint8Array).length).toBeGreaterThan(86 + 16);
    const gone = vi.fn(async () => new Response("expired", { status: 410 }));
    expect(await sendPush(sub, { title: "Pilot", body: "Hi" }, keys, { fetch: gone })).toEqual({ ok: false, gone: true, status: 410, error: "expired" });
  });

  it("accepts only real push subscriptions", () => {
    const keys = { p256dh: RFC.uaPublic, auth: RFC.auth };
    expect(validSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys })).toMatchObject({ endpoint: "https://fcm.googleapis.com/fcm/send/x" });
    expect(validSubscription({ endpoint: "http://fcm.googleapis.com/x", keys })).toBeNull();
    expect(validSubscription({ endpoint: "https://localhost/x", keys })).toBeNull();
    expect(validSubscription({ endpoint: "https://push.example/x", keys: { p256dh: "short", auth: RFC.auth } })).toBeNull();
    expect(validSubscription(null)).toBeNull();
  });

  it("turns Markdown into a short notification line", () => {
    expect(notificationText("**Reminder:** call [Sam](https://x.y) about the `boiler`")).toBe("Reminder: call Sam about the boiler");
    expect(notificationText("word ".repeat(100), 20)).toHaveLength(20);
    expect(notificationText("## Shopping\n\n- **Milk**\n* _Eggs_\n---\n1. snake_case - 5")).toBe("Shopping Milk Eggs 1. snake_case - 5");
  });

  it("shows a table as plain words", () => {
    const table = "| Nation | Grant |\n|---|:---:|\n| **England** | £7,500 |\n| Wales | |";
    expect(previewText(table)).toBe("Nation · Grant England · £7,500 Wales");
    expect(notificationText(`Here you go:\n\n${table}\n\nAnything else?`)).toBe("Here you go: Nation · Grant England · £7,500 Wales Anything else?");
    expect(previewText("Nation | Grant\n--- | ---\nEngland | a \\| b")).toBe("Nation · Grant England · a | b");
    // The stored preview is cut at 500 characters, which can be in the line of dashes.
    expect(previewText("| Nation | Grant |\n|---|-")).toBe("Nation · Grant");
    // Not a table.
    expect(previewText("Use a | b, or c || d")).toBe("Use a | b, or c || d");
  });

  it("keeps code in the line under a chat's name", () => {
    expect(previewText("```js\nlet a = 1;\n```")).toBe("let a = 1;");
  });
});
