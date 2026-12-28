/**
 * Web Push from a Worker, with WebCrypto only: VAPID (RFC 8292) to identify the sender, and the
 * aes128gcm payload encryption of RFC 8291 so the push service can't read the message. Used for
 * phone and desktop notifications of the messages the assistant starts (reminders, finished tasks).
 */

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidKeys {
  /** Uncompressed P-256 public key, base64url (65 bytes): the browser's applicationServerKey. */
  publicKey: string;
  /** The private key as a JWK (ECDSA P-256). */
  privateJwk: JsonWebKey;
}

const enc = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  return { publicKey: b64url(raw), privateJwk: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey };
}

/** The Authorization header for one push service: a signed JWT naming its origin, plus our key. */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  // WebCrypto's ECDSA signature is r||s, which is what JOSE's ES256 expects.
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** An ECDH key pair for one message; tests pass a fixed one (and salt) to match RFC 8291. */
export interface EphemeralKeys {
  privateKey: CryptoKey;
  publicRaw: Uint8Array;
}

export async function ephemeralKeys(): Promise<EphemeralKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicRaw: new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer) };
}

/** RFC 8291 (aes128gcm, one record): the body to POST to the subscription's endpoint. */
export async function encryptPush(
  plaintext: Uint8Array,
  sub: PushSubscriptionJson,
  opts: { salt?: Uint8Array; keys?: EphemeralKeys } = {},
): Promise<Uint8Array> {
  const uaPublic = fromB64url(sub.keys.p256dh);
  const authSecret = fromB64url(sub.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("That push subscription's keys are malformed.");
  const as = opts.keys ?? (await ephemeralKeys());
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits(
    // The standard field is `public` (workers-types spells it `$public`).
    { name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    as.privateKey,
    256,
  ));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode("WebPush: info\0"), uaPublic, as.publicRaw), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record: the text, then the 0x02 "last record" delimiter.
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([as.publicRaw.length]), as.publicRaw, cipher);
}

export type PushOutcome = { ok: true } | { ok: false; gone: boolean; status: number; error: string };

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Send one notification. `gone`: the browser unsubscribed or the subscription expired. */
export async function sendPush(
  sub: PushSubscriptionJson,
  message: { title: string; body: string; url?: string; tag?: string },
  keys: VapidKeys,
  opts: { subject?: string; ttlSeconds?: number; fetch?: Fetcher } = {},
): Promise<PushOutcome> {
  const body = await encryptPush(enc.encode(JSON.stringify(message)), sub);
  const fetcher = opts.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
  let res: Response;
  try {
    res = await fetcher(sub.endpoint, {
      method: "POST",
      headers: {
        authorization: await vapidAuthorization(sub.endpoint, keys, opts.subject ?? "https://nuxpilot.dev"),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(opts.ttlSeconds ?? 24 * 3600),
        urgency: "normal",
      },
      body,
    });
  } catch (err) {
    return { ok: false, gone: false, status: 0, error: String(err).slice(0, 200) };
  }
  if (res.ok) return { ok: true };
  const text = (await res.text().catch(() => "")).slice(0, 200);
  return { ok: false, gone: res.status === 404 || res.status === 410, status: res.status, error: text || `status ${res.status}` };
}

/** Only real push services: https, and not a local or private address. */
export function validSubscription(raw: unknown): PushSubscriptionJson | null {
  const s = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== "string" || typeof s.keys?.p256dh !== "string" || typeof s.keys?.auth !== "string") return null;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || /^(localhost|127\.|10\.|192\.168\.|\[)/.test(url.hostname) || s.endpoint.length > 1000) return null;
  try {
    if (fromB64url(s.keys.p256dh).length !== 65 || fromB64url(s.keys.auth).length < 16) return null;
  } catch {
    return null;
  }
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

/** The line under a chat's name in the list. Unlike a notification it keeps code: a reply may be nothing else. */
export const previewText = (markdown: string) => notificationText(markdown.replace(/```[\w-]*/g, " "), 140);

/** A table's rows as plain words: "| Nation | Grant |" becomes "Nation · Grant", and the line of dashes goes. */
function withoutTables(markdown: string): string {
  const lines = markdown.split("\n");
  const isRule = (l: string | undefined) => l !== undefined && l.includes("|") && l.includes("-") && /^[\s|:-]+$/.test(l);
  const cells = (l: string) => l.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim()).filter(Boolean).join(" · ");
  const out: string[] = [];
  let inTable = false;
  for (const [i, line] of lines.entries()) {
    if (line.includes("|") && isRule(lines[i + 1])) inTable = true;
    else if (!line.includes("|")) inTable = false;
    if (!inTable) out.push(line);
    else if (!isRule(line)) out.push(cells(line));
  }
  return out.join("\n");
}

/** A notification's text from a message written in Markdown: plain, one paragraph, short. */
export function notificationText(markdown: string, max = 180): string {
  const t = withoutTables(markdown.replace(/```[\s\S]*?```/g, " "))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-+*]\s+|(?:[-*_]\s*){3,}$)/gm, "")
    .replace(/[*`#>~]+|(?<!\w)_+|_+(?!\w)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
