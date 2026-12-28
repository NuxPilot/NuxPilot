import { generateVapidKeys, type PushSubscriptionJson, sendPush, validSubscription, type VapidKeys } from "../../push";
import type { PushDevice } from "./types";
import { HubService } from "./service";

/** Push notifications to the installed app or a browser. */
export class PushNotices extends HubService {
  #pushTable() {
    this.hub.sql`CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      label TEXT NOT NULL, created_at INTEGER NOT NULL, last_ok_at INTEGER, last_error TEXT
    )`;
  }

  /** The VAPID keys push services know this app by: made once, kept sealed with the channel rows. */
  async #vapidKeys(): Promise<VapidKeys> {
    const saved = this.hub.channelStore.channelConfig().push;
    if (saved?.publicKey && saved.privateJwk) return { publicKey: saved.publicKey, privateJwk: JSON.parse(saved.privateJwk) as JsonWebKey };
    const keys = await generateVapidKeys();
    await this.hub.channelStore.saveChannelConfig("push", { publicKey: keys.publicKey, privateJwk: JSON.stringify(keys.privateJwk) });
    return keys;
  }

  /** For the browser's pushManager.subscribe(): the app's public key. */
  async pushPublicKey(): Promise<string> {
    return (await this.#vapidKeys()).publicKey;
  }

  /** This device wants notifications. The same endpoint again just updates its keys and name. */
  async savePushSubscription(subscription: unknown, label: string): Promise<PushDevice[]> {
    const sub = validSubscription(subscription);
    if (!sub) throw new Error("The browser gave an unusable subscription. Try again, or use another browser.");
    this.#pushTable();
    const name = String(label ?? "").replace(/[\p{Cc}]/gu, "").trim().slice(0, 60) || "This device";
    this.hub.sql`INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, created_at) VALUES (${crypto.randomUUID()}, ${sub.endpoint}, ${sub.keys.p256dh}, ${sub.keys.auth}, ${name}, ${Date.now()})
             ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, last_error = NULL`;
    return this.listPushDevices();
  }

  /** Stop notifications for a device: by its endpoint (this browser) or its id (the list). */
  async removePushSubscription(endpointOrId: string): Promise<PushDevice[]> {
    this.#pushTable();
    this.hub.sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpointOrId} OR id = ${endpointOrId}`;
    return this.listPushDevices();
  }

  async listPushDevices(): Promise<PushDevice[]> {
    this.#pushTable();
    return this.hub.sql<{ id: string; label: string; created_at: number; last_ok_at: number | null; last_error: string | null }>`
      SELECT id, label, created_at, last_ok_at, last_error FROM push_subscriptions ORDER BY created_at`.map((r) => ({
      id: r.id,
      label: r.label,
      createdAt: r.created_at,
      lastOkAt: r.last_ok_at,
      lastError: r.last_error,
    }));
  }

  /** "Send a test" on the Notifications card: to every device with notifications on. */
  async sendTestPush(): Promise<{ sent: number; devices: PushDevice[] }> {
    const sent = await this.pushAll({ title: await this.hub.assistantName(), body: "Notifications work. You'll get one when a reminder or a task of yours is done.", url: "/chat/main", tag: "test" });
    return { sent, devices: await this.listPushDevices() };
  }

  /** Send to every device; drop the ones the browser has unsubscribed. Returns how many got it. */
  async pushAll(message: { title: string; body: string; url: string; tag: string }): Promise<number> {
    this.#pushTable();
    const rows = this.hub.sql<{ id: string; endpoint: string; p256dh: string; auth: string }>`SELECT id, endpoint, p256dh, auth FROM push_subscriptions`;
    if (!rows.length) return 0;
    const keys = await this.#vapidKeys();
    let sent = 0;
    await Promise.all(rows.map(async (r) => {
      const sub: PushSubscriptionJson = { endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } };
      const out = await sendPush(sub, message, keys, this.hub.pushFetch ? { fetch: this.hub.pushFetch } : {});
      if (out.ok) {
        sent++;
        this.hub.sql`UPDATE push_subscriptions SET last_ok_at = ${Date.now()}, last_error = NULL WHERE id = ${r.id}`;
      } else if (out.gone) {
        this.hub.sql`DELETE FROM push_subscriptions WHERE id = ${r.id}`;
      } else {
        this.hub.sql`UPDATE push_subscriptions SET last_error = ${`${out.status ? `Error ${out.status}: ` : ""}${out.error}`.slice(0, 300)} WHERE id = ${r.id}`;
      }
    }));
    return sent;
  }
}
