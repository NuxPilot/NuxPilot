import { generateKey } from "@nuxpilot/crypto";
import { describe, expect, it } from "vitest";
import { decodeChannelRow, encodeChannelRow } from "../src/channels/sealed-config";

const env1 = { CREDENTIALS_KEY_CURRENT: "1", CREDENTIALS_KEY_V1: generateKey() };
const env2 = { ...env1, CREDENTIALS_KEY_CURRENT: "2", CREDENTIALS_KEY_V2: generateKey() };
const tg = { token: "123456:ABC-secret", username: "pilot_bot", secret: "webhook-secret" };

describe("sealed channel rows", () => {
  it("seals token rows and round-trips them", async () => {
    const json = await encodeChannelRow(env1, "u1", "telegram", tg);
    expect(json).not.toContain("ABC-secret");
    expect(json).not.toContain("webhook-secret");
    expect(await decodeChannelRow(env1, "u1", "telegram", json)).toEqual({ ok: true, settings: tg, reseal: false });
  });

  it("keeps rows with nothing secret plain", async () => {
    const json = await encodeChannelRow(env1, "u1", "notify", { preference: "email" });
    expect(JSON.parse(json)).toEqual({ preference: "email" });
    expect(await decodeChannelRow(env1, "u1", "notify", json)).toEqual({ ok: true, settings: { preference: "email" }, reseal: false });
  });

  it("asks to reseal plaintext token rows from before sealing, and rows under an old key", async () => {
    expect(await decodeChannelRow(env1, "u1", "telegram", JSON.stringify(tg))).toEqual({ ok: true, settings: tg, reseal: true });
    const old = await encodeChannelRow(env1, "u1", "telegram", tg);
    expect(await decodeChannelRow(env2, "u1", "telegram", old)).toEqual({ ok: true, settings: tg, reseal: true });
  });

  it("won't open a row for another user or channel, or with the wrong key", async () => {
    const json = await encodeChannelRow(env1, "u1", "telegram", tg);
    expect((await decodeChannelRow(env1, "u2", "telegram", json)).ok).toBe(false);
    expect((await decodeChannelRow(env1, "u1", "x", json)).ok).toBe(false);
    expect((await decodeChannelRow({ CREDENTIALS_KEY_V1: generateKey() }, "u1", "telegram", json)).ok).toBe(false);
    expect((await decodeChannelRow(env1, "u1", "telegram", "{not json")).ok).toBe(false);
  });
});
