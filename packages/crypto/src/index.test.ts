import { describe, expect, it } from "vitest";
import { credentialAad, generateKey, needsRotation, open, seal, secretHint } from "./index";

const v1 = generateKey();
const v2 = generateKey();

describe("credential envelope", () => {
  it("round-trips with the current key", async () => {
    const env = { CREDENTIALS_KEY_V1: v1, CREDENTIALS_KEY_CURRENT: "1" };
    const aad = credentialAad("u1", "c1");
    const s = await seal(env, "sk-secret-value", aad);
    expect(s.keyVersion).toBe(1);
    expect(s.ciphertext).not.toContain("sk-secret");
    expect(await open(env, s, aad)).toBe("sk-secret-value");
  });

  it("uses a fresh IV each time", async () => {
    const env = { CREDENTIALS_KEY_V1: v1 };
    const a = await seal(env, "x", "a");
    const b = await seal(env, "x", "a");
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("rejects a ciphertext moved to another row (AAD mismatch)", async () => {
    const env = { CREDENTIALS_KEY_V1: v1 };
    const s = await seal(env, "secret", credentialAad("u1", "c1"));
    await expect(open(env, s, credentialAad("u1", "c2"))).rejects.toThrow();
  });

  it("rejects tampering", async () => {
    const env = { CREDENTIALS_KEY_V1: v1 };
    const s = await seal(env, "secret", "a");
    const bytes = Uint8Array.from(atob(s.ciphertext), (c) => c.charCodeAt(0));
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    const tampered = { ...s, ciphertext: btoa(String.fromCharCode(...bytes)) };
    await expect(open(env, tampered, "a")).rejects.toThrow();
  });

  it("decrypts old versions after rotation and flags them", async () => {
    const old = { CREDENTIALS_KEY_V1: v1, CREDENTIALS_KEY_CURRENT: "1" };
    const s = await seal(old, "secret", "a");
    const rotated = { CREDENTIALS_KEY_V1: v1, CREDENTIALS_KEY_V2: v2, CREDENTIALS_KEY_CURRENT: "2" };
    expect(needsRotation(rotated, s)).toBe(true);
    expect(await open(rotated, s, "a")).toBe("secret");
    expect((await seal(rotated, "secret", "a")).keyVersion).toBe(2);
  });

  it("errors clearly on a missing or malformed key", async () => {
    await expect(seal({}, "x", "a")).rejects.toThrow(/CREDENTIALS_KEY_V1/);
    await expect(seal({ CREDENTIALS_KEY_V1: btoa("short") }, "x", "a")).rejects.toThrow(/32 bytes/);
  });

  it("hints show only the last 4 characters", () => {
    expect(secretHint("sk-ant-1234567890abcd")).toBe("…abcd");
    expect(secretHint("short")).toBe("…");
  });
});
