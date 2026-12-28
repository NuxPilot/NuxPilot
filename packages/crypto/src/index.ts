/**
 * AES-256-GCM envelope for secrets at rest (D1 `credentials`).
 *
 * Master keys come from Worker secrets named CREDENTIALS_KEY_V<n> (base64, 32 bytes) and only the
 * engine Worker has them. CREDENTIALS_KEY_CURRENT names the version used for new encryptions;
 * older versions stay configured until every row is re-encrypted (see `needsRotation`).
 *
 * The AAD binds a ciphertext to its row (`<userId>:<credentialId>`), so a ciphertext copied into
 * another row will not decrypt.
 */

export interface Sealed {
  ciphertext: string;
  iv: string;
  keyVersion: number;
}

/** Any env-like object holding CREDENTIALS_KEY_* values (a Worker `Env` works directly). */
export type KeyEnv = object;
const get = (env: KeyEnv, name: string) => (env as Record<string, unknown>)[name];

const b64 = {
  enc(bytes: ArrayBuffer | Uint8Array): string {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = "";
    for (const b of u8) s += String.fromCharCode(b);
    return btoa(s);
  },
  dec(s: string): Uint8Array<ArrayBuffer> {
    const bin = atob(s);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

export function currentKeyVersion(env: KeyEnv): number {
  const v = Number(get(env, "CREDENTIALS_KEY_CURRENT") ?? 1);
  if (!Number.isInteger(v) || v < 1) throw new Error("CREDENTIALS_KEY_CURRENT must be a positive integer");
  return v;
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(env: KeyEnv, version: number): Promise<CryptoKey> {
  const raw = get(env, `CREDENTIALS_KEY_V${version}`);
  if (typeof raw !== "string" || !raw) throw new Error(`Missing secret CREDENTIALS_KEY_V${version}`);
  const cacheKey = `${version}:${raw}`;
  let p = keyCache.get(cacheKey);
  if (!p) {
    const bytes = b64.dec(raw);
    if (bytes.byteLength !== 32) throw new Error(`CREDENTIALS_KEY_V${version} must be 32 bytes (base64)`);
    p = crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    keyCache.set(cacheKey, p);
  }
  return p;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function seal(env: KeyEnv, plaintext: string, aad: string): Promise<Sealed> {
  const keyVersion = currentKeyVersion(env);
  const key = await importKey(env, keyVersion);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(aad) },
    key,
    enc.encode(plaintext),
  );
  return { ciphertext: b64.enc(ct), iv: b64.enc(iv), keyVersion };
}

export async function open(env: KeyEnv, sealed: Sealed, aad: string): Promise<string> {
  const key = await importKey(env, sealed.keyVersion);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64.dec(sealed.iv), additionalData: enc.encode(aad) },
    key,
    b64.dec(sealed.ciphertext),
  );
  return dec.decode(pt);
}

export const needsRotation = (env: KeyEnv, sealed: Pick<Sealed, "keyVersion">) =>
  sealed.keyVersion !== currentKeyVersion(env);

export const credentialAad = (userId: string, credentialId: string) => `${userId}:${credentialId}`;

/** Display hint: last 4 chars only. */
export const secretHint = (s: string) => (s.length > 8 ? `…${s.slice(-4)}` : "…");

/** 32 random bytes, base64 — for generating a CREDENTIALS_KEY_V<n> value. */
export function generateKey(): string {
  return b64.enc(crypto.getRandomValues(new Uint8Array(32)));
}
