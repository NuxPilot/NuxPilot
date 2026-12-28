import { describe, expect, it } from "vitest";
import { metaHandshake, metaSignatureValid, slackSignatureValid, xHandshake, xSignatureValid } from "../src/channels/webhooks";

const enc = new TextEncoder();
async function sign(secret: string, data: string, as: "hex" | "base64") {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return as === "hex" ? Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("") : btoa(String.fromCharCode(...sig));
}
const body = (s: string) => enc.encode(s).buffer as ArrayBuffer;

describe("webhook signatures", () => {
  it("accepts Meta's sha256 HMAC and nothing else", async () => {
    const sig = await sign("app-secret", '{"a":1}', "hex");
    expect(await metaSignatureValid("app-secret", body('{"a":1}'), `sha256=${sig}`)).toBe(true);
    expect(await metaSignatureValid("app-secret", body('{"a":2}'), `sha256=${sig}`)).toBe(false);
    expect(await metaSignatureValid("other", body('{"a":1}'), `sha256=${sig}`)).toBe(false);
    expect(await metaSignatureValid("app-secret", body('{"a":1}'), null)).toBe(false);
    expect(await metaSignatureValid("", body('{"a":1}'), `sha256=${sig}`)).toBe(false);
  });

  it("accepts Slack's timestamped HMAC, and no replays", async () => {
    const now = 1_800_000_000_000;
    const ts = String(now / 1000);
    const sig = `v0=${await sign("sign", `v0:${ts}:{"a":1}`, "hex")}`;
    expect(await slackSignatureValid("sign", '{"a":1}', ts, sig, now)).toBe(true);
    expect(await slackSignatureValid("sign", '{"a":2}', ts, sig, now)).toBe(false);
    expect(await slackSignatureValid("", '{"a":1}', ts, sig, now)).toBe(false);
    expect(await slackSignatureValid("sign", '{"a":1}', ts, sig, now + 6 * 60_000)).toBe(false);
    expect(await slackSignatureValid("sign", '{"a":1}', "soon", sig, now)).toBe(false);
  });

  it("accepts X's base64 HMAC and nothing else", async () => {
    const sig = await sign("consumer", "payload", "base64");
    expect(await xSignatureValid("consumer", body("payload"), `sha256=${sig}`)).toBe(true);
    expect(await xSignatureValid("consumer", body("tampered"), `sha256=${sig}`)).toBe(false);
  });
});

describe("webhook handshakes", () => {
  it("echoes Meta's challenge only for the right verify token", async () => {
    const ok = metaHandshake(new URL("https://x/w?hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123"), "tok");
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("123");
    expect(metaHandshake(new URL("https://x/w?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123"), "tok").status).toBe(403);
    expect(metaHandshake(new URL("https://x/w?hub.mode=subscribe&hub.verify_token=&hub.challenge=1"), "").status).toBe(403);
  });

  it("answers X's CRC with the HMAC of the token", async () => {
    const r = await xHandshake(new URL("https://x/w?crc_token=abc"), "consumer");
    expect(await r.json()).toEqual({ response_token: `sha256=${await sign("consumer", "abc", "base64")}` });
    expect((await xHandshake(new URL("https://x/w"), "consumer")).status).toBe(400);
  });
});
