/**
 * Registering the WhatsApp, Messenger and X webhooks through each platform's API, so the owner
 * doesn't have to paste a callback URL and verify token into a developer console.
 *
 * Each platform calls the URL back while it registers it (Meta's hub.challenge GET, X's CRC), so
 * the channel's settings must already be saved: Hub.messengerHandshake answers from them.
 *
 * - Messenger: app-level `POST /{app-id}/subscriptions` (object=page) with the app token
 *   `{app-id}|{app-secret}`, then `POST /{page-id}/subscribed_apps` with the Page token.
 * - WhatsApp: needs both halves. The business account is linked to the app and pointed at us with
 *   `POST /{waba-id}/subscribed_apps` (`override_callback_uri`, `verify_token`), and the app itself
 *   must subscribe to the `messages` field with `POST /{app-id}/subscriptions`
 *   (object=whatsapp_business_account, app token). Without the second, Meta accepts the first and
 *   then delivers nothing.
 * - X: `POST /2/webhooks` with the app's bearer token, then subscribe the account with
 *   `POST /2/account_activity/webhooks/{id}/subscriptions/all` using its user token.
 */

import { checkMessenger, GRAPH } from "./webhooks";

export type SetupFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface WebhookSetup {
  /** set: registered; skipped: not attempted (see note); failed: the platform refused (see note). */
  webhook: "set" | "skipped" | "failed";
  note?: string;
}

/** The public callback URL for a channel, or null when the platform could not reach `origin`. */
export function publicCallback(origin: string | undefined, id: string): string | null {
  if (!origin) return null;
  let url: URL;
  try {
    url = new URL(`/messengers/${id}/webhook`, origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
  return url.toString();
}

export const NOT_PUBLIC =
  "Platforms can only deliver to a public https address, so the webhook was not registered. Connect again from the deployed app.";

type ErrorBody = { error?: { message?: string }; errors?: { message?: string; detail?: string }[]; detail?: string; title?: string };

function errorText(data: ErrorBody, status: number): string {
  return data.error?.message ?? data.errors?.[0]?.message ?? data.errors?.[0]?.detail ?? data.detail ?? data.title ?? `HTTP ${status}`;
}

async function send<T>(fetcher: SetupFetch, what: string, url: string, init: RequestInit): Promise<T> {
  const res = await fetcher(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const data = (await res.json().catch(() => ({}))) as T & ErrorBody;
  if (!res.ok || data.error || (data.errors && !(data as { data?: unknown }).data)) throw new Error(`${what}: ${errorText(data, res.status)}`);
  return data;
}

const form = (fields: Record<string, string>) => new URLSearchParams(fields);
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Graph POSTs answer `{ success: true }`; anything else is a refusal. */
async function graphPost(fetcher: SetupFetch, what: string, path: string, fields: Record<string, string>, token?: string) {
  const r = await send<{ success?: boolean }>(fetcher, what, `${GRAPH}${path}`, {
    method: "POST",
    headers: token ? bearer(token) : {},
    body: form(fields),
  });
  if (r.success !== true) throw new Error(`${what}: Meta did not confirm it`);
}

// ---- Messenger ---------------------------------------------------------------------------------

export const MESSENGER_FIELDS = "messages,messaging_postbacks";

/** The app a Page or system user token was issued by (`GET /app`). */
export async function appIdForToken(fetcher: SetupFetch, token: string): Promise<string> {
  const r = await send<{ id?: string }>(fetcher, "Finding the app ID", `${GRAPH}/app?fields=id`, { headers: bearer(token) });
  if (!r.id) throw new Error("Finding the app ID: Meta did not return one");
  return r.id;
}

/** Stands for a Page whose name Meta won't give. */
export const UNNAMED_PAGE = "Facebook Page";

/**
 * The Page a token belongs to. Reading a Page's name needs `pages_read_engagement`, which the
 * Messenger use case doesn't include, so when Meta refuses, ask it about the token itself instead
 * (`/debug_token`, with the app token): that gives the Page's id, which is all we need.
 */
export async function messengerPage(fetcher: SetupFetch, o: { pageAccessToken: string; appSecret: string; appId?: string }): Promise<{ id: string; name: string }> {
  try {
    return await checkMessenger(o.pageAccessToken, fetcher);
  } catch (err) {
    console.warn("[messenger] page name", String(err));
  }
  const appId = o.appId || (await appIdForToken(fetcher, o.pageAccessToken).catch((err) => {
    throw new Error(`${err instanceof Error ? err.message : String(err)}. Fill in the App ID (App settings → Basic) and try again.`);
  }));
  if (!/^\d+$/.test(appId)) throw new Error("The app ID is the number at the top of your app's dashboard.");
  const { data } = await send<{ data?: { is_valid?: boolean; profile_id?: string; scopes?: string[]; error?: { message?: string } } }>(
    fetcher,
    "Checking the token",
    `${GRAPH}/debug_token?${new URLSearchParams({ input_token: o.pageAccessToken })}`,
    { headers: bearer(`${appId}|${o.appSecret}`) },
  );
  if (!data?.is_valid) throw new Error(`Meta says the Page access token isn't valid${data?.error?.message ? `: ${data.error.message}` : ""}. Generate a new one and try again.`);
  if (!data.profile_id) throw new Error("That token isn't for a Page. Use the one from Generate access tokens in the Messenger settings, not your own or the WhatsApp token.");
  // Not checked: pages_manage_metadata. Only subscribing the Page needs it, and the owner can do that by hand.
  if (data.scopes && !data.scopes.includes("pages_messaging")) {
    throw new Error("Meta hasn't given this token permission to send messages (pages_messaging). In the Messenger settings, connect the Page again, allow everything it asks, and generate a new token.");
  }
  return { id: data.profile_id, name: `${UNNAMED_PAGE} (ID ${data.profile_id})` };
}

/** The app's webhook is set; only the Page's own subscription is left, which the owner can do in Meta. */
export class PageNotSubscribed extends Error {}

export async function registerMessengerWebhook(
  fetcher: SetupFetch,
  o: { appId: string; appSecret: string; pageId: string; pageAccessToken: string; callbackUrl: string; verifyToken: string },
): Promise<void> {
  if (!/^\d+$/.test(o.appId)) throw new Error("The app ID is the number at the top of your app's dashboard.");
  await graphPost(fetcher, "Setting the webhook", `/${o.appId}/subscriptions`, {
    object: "page",
    callback_url: o.callbackUrl,
    verify_token: o.verifyToken,
    fields: MESSENGER_FIELDS,
    include_values: "true",
    access_token: `${o.appId}|${o.appSecret}`,
  });
  // Tokens made in the Messenger settings often lack pages_manage_metadata, which this needs.
  await graphPost(fetcher, "Subscribing the Page", `/${o.pageId}/subscribed_apps`, { subscribed_fields: MESSENGER_FIELDS }, o.pageAccessToken).catch((err) => {
    throw new PageNotSubscribed(err instanceof Error ? err.message : String(err));
  });
}

// ---- WhatsApp ----------------------------------------------------------------------------------

interface AppSubscription { object: string; callback_url?: string; active?: boolean; fields?: { name: string }[] }

/**
 * Subscribe the app to WhatsApp messages. An app that already gets them somewhere else keeps its
 * address: the business account's own override sends ours here. Fields already on are kept, since
 * the POST replaces the list.
 */
async function subscribeAppToWhatsApp(fetcher: SetupFetch, o: { appId: string; appSecret: string; callbackUrl: string; verifyToken: string }): Promise<void> {
  const what = "Switching on messages for the app";
  const appToken = `${o.appId}|${o.appSecret}`;
  const now = await send<{ data?: AppSubscription[] }>(fetcher, what, `${GRAPH}/${o.appId}/subscriptions`, { headers: bearer(appToken) });
  const hook = now.data?.find((s) => s.object === "whatsapp_business_account");
  const fields = hook?.fields?.map((f) => f.name) ?? [];
  if (hook?.active && hook.callback_url && hook.callback_url !== o.callbackUrl && fields.includes("messages")) return;
  await graphPost(fetcher, what, `/${o.appId}/subscriptions`, {
    object: "whatsapp_business_account",
    callback_url: o.callbackUrl,
    verify_token: o.verifyToken,
    fields: [...new Set([...fields, "messages"])].join(","),
    include_values: "true",
  }, appToken);
}

export async function registerWhatsAppWebhook(
  fetcher: SetupFetch,
  o: { wabaId: string; accessToken: string; appSecret: string; callbackUrl: string; verifyToken: string },
): Promise<void> {
  if (!/^\d+$/.test(o.wabaId)) throw new Error("The WhatsApp Business Account ID is the long number from WhatsApp → API Setup.");
  if (o.callbackUrl.length > 200) throw new Error("Meta only accepts callback URLs up to 200 characters.");
  await graphPost(
    fetcher,
    "Setting the webhook",
    `/${o.wabaId}/subscribed_apps`,
    { override_callback_uri: o.callbackUrl, verify_token: o.verifyToken },
    o.accessToken,
  );
  await subscribeAppToWhatsApp(fetcher, { appId: await appIdForToken(fetcher, o.accessToken), appSecret: o.appSecret, callbackUrl: o.callbackUrl, verifyToken: o.verifyToken });
}

// ---- X -----------------------------------------------------------------------------------------

const X_API = "https://api.x.com/2";

interface XWebhook { id: string; url: string; valid?: boolean }

/**
 * Register (or reuse) the webhook for `callbackUrl` and, given the account's user token,
 * subscribe that account's DMs to it. Returns the webhook id and whether the account is subscribed.
 */
export async function registerXWebhook(
  fetcher: SetupFetch,
  o: { bearerToken: string; userAccessToken?: string; callbackUrl: string },
): Promise<{ webhookId: string; subscribed: boolean }> {
  if (o.callbackUrl.length > 200) throw new Error("X only accepts webhook URLs up to 200 characters.");
  const list = await send<{ data?: XWebhook[] }>(fetcher, "Listing X webhooks", `${X_API}/webhooks`, { headers: bearer(o.bearerToken) });
  let hook = list.data?.find((w) => w.url === o.callbackUrl);
  if (hook && hook.valid === false) {
    // X marks a webhook invalid after a failed CRC; PUT asks it to check again.
    await send(fetcher, "Re-checking the X webhook", `${X_API}/webhooks/${encodeURIComponent(hook.id)}`, { method: "PUT", headers: bearer(o.bearerToken) });
  }
  if (!hook) {
    const made = await send<{ data?: XWebhook }>(fetcher, "Creating the X webhook", `${X_API}/webhooks`, {
      method: "POST",
      headers: { ...bearer(o.bearerToken), "content-type": "application/json" },
      body: JSON.stringify({ url: o.callbackUrl }),
    });
    if (!made.data?.id) throw new Error("Creating the X webhook: X did not return an id");
    hook = made.data;
  }
  if (!o.userAccessToken) return { webhookId: hook.id, subscribed: false };
  const sub = await send<{ data?: { subscribed?: boolean } }>(
    fetcher,
    "Subscribing the account",
    `${X_API}/account_activity/webhooks/${encodeURIComponent(hook.id)}/subscriptions/all`,
    { method: "POST", headers: { ...bearer(o.userAccessToken), "content-type": "application/json" }, body: "{}" },
  );
  return { webhookId: hook.id, subscribed: sub.data?.subscribed === true };
}
