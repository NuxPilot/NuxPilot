/**
 * Webhook security for the Meta (WhatsApp, Messenger) and X channels: signature checks on each
 * POST, and the GET handshakes each platform uses to confirm a webhook URL. Think's messenger
 * runtime only accepts POSTs, so the engine answers the handshakes before forwarding.
 */

const enc = new TextEncoder();

async function hmac(secret: string, data: string | ArrayBuffer): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, typeof data === "string" ? enc.encode(data) : data));
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/** Constant-time string comparison. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Meta signs each webhook body: `X-Hub-Signature-256: sha256=<hex HMAC with the app secret>`. */
export async function metaSignatureValid(appSecret: string, body: ArrayBuffer, header: string | null): Promise<boolean> {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  return same(header.slice(7).toLowerCase(), hex(await hmac(appSecret, body)));
}

/** Slack signs `v0:<timestamp>:<body>` with the signing secret; older than 5 minutes is a replay. */
export async function slackSignatureValid(signingSecret: string, body: string, timestamp: string | null, header: string | null, now = Date.now()): Promise<boolean> {
  if (!signingSecret || !timestamp || !header?.startsWith("v0=")) return false;
  if (!(Math.abs(now / 1000 - Number(timestamp)) <= 300)) return false;
  return same(header.slice(3), hex(await hmac(signingSecret, `v0:${timestamp}:${body}`)));
}

/** X signs each webhook body: `x-twitter-webhooks-signature: sha256=<base64 HMAC with the consumer secret>`. */
export async function xSignatureValid(consumerSecret: string, body: ArrayBuffer, header: string | null): Promise<boolean> {
  if (!consumerSecret || !header?.startsWith("sha256=")) return false;
  return same(header.slice(7), b64(await hmac(consumerSecret, body)));
}

export const metaVerifier = (appSecret: string) => async (request: Request) =>
  metaSignatureValid(appSecret, await request.arrayBuffer(), request.headers.get("x-hub-signature-256"));

export const xVerifier = (consumerSecret: string) => async (request: Request) =>
  xSignatureValid(consumerSecret, await request.arrayBuffer(), request.headers.get("x-twitter-webhooks-signature"));

/** Meta's subscription check: echo `hub.challenge` when the verify token matches. */
export function metaHandshake(url: URL, verifyToken: string): Response {
  const ok =
    url.searchParams.get("hub.mode") === "subscribe" &&
    !!verifyToken &&
    same(url.searchParams.get("hub.verify_token") ?? "", verifyToken);
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  return ok ? new Response(challenge, { headers: { "content-type": "text/plain" } }) : new Response("Forbidden", { status: 403 });
}

/** X's CRC check: answer with the HMAC of `crc_token` under the consumer secret. */
export async function xHandshake(url: URL, consumerSecret: string): Promise<Response> {
  const token = url.searchParams.get("crc_token");
  if (!token || !consumerSecret) return new Response("Bad request", { status: 400 });
  return Response.json({ response_token: `sha256=${b64(await hmac(consumerSecret, token))}` });
}

export const randomSecret = (bytes = 24) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

// ---- Credential checks used when connecting from Settings --------------------------------------

export const GRAPH = "https://graph.facebook.com/v25.0";

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
const plainFetch: Fetcher = (url, init) => fetch(url, init);

async function getJson<T>(url: string, token: string, what: string, fetcher: Fetcher): Promise<T> {
  const res = await fetcher(url, { headers: { authorization: `Bearer ${token}` } });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string }; detail?: string; title?: string };
  if (!res.ok) throw new Error(`${what}: ${data.error?.message ?? data.detail ?? data.title ?? `HTTP ${res.status}`}`);
  return data;
}

/** The WhatsApp number the token can send from, e.g. "+44 7700 900123 (Pilot)". */
export async function checkWhatsApp(accessToken: string, phoneNumberId: string, fetcher: Fetcher = plainFetch): Promise<string> {
  if (!/^\d+$/.test(phoneNumberId)) throw new Error("The phone number ID is the long number from WhatsApp → API Setup, not the phone number.");
  const r = await getJson<{ display_phone_number?: string; verified_name?: string }>(
    `${GRAPH}/${phoneNumberId}?fields=display_phone_number,verified_name`,
    accessToken,
    "WhatsApp",
    fetcher,
  );
  return [r.display_phone_number, r.verified_name && `(${r.verified_name})`].filter(Boolean).join(" ") || phoneNumberId;
}

/** The Facebook Page the token belongs to: its id and name. */
export async function checkMessenger(pageAccessToken: string, fetcher: Fetcher = plainFetch): Promise<{ id: string; name: string }> {
  const r = await getJson<{ name?: string; id: string }>(`${GRAPH}/me?fields=name,id`, pageAccessToken, "Messenger", fetcher);
  return { id: r.id, name: r.name ?? r.id };
}

/** The person behind a Messenger account id, or null when Meta won't say. */
export async function messengerPerson(pageAccessToken: string, id: string, fetcher: Fetcher = plainFetch): Promise<string | null> {
  if (!/^\d+$/.test(id)) return null;
  const r = await getJson<{ first_name?: string; last_name?: string }>(`${GRAPH}/${id}?fields=first_name,last_name`, pageAccessToken, "Messenger", fetcher);
  return [r.first_name, r.last_name].filter(Boolean).join(" ") || null;
}

/** The X account a user access token acts as: id and @handle. */
export async function checkX(userAccessToken: string, fetcher: Fetcher = plainFetch): Promise<{ id: string; username: string }> {
  const r = await getJson<{ data?: { id: string; username: string } }>("https://api.x.com/2/users/me", userAccessToken, "X", fetcher);
  if (!r.data) throw new Error("X: the token did not return an account");
  return r.data;
}
