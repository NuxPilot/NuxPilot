import { decodeDiscordThread, type DiscordSettings } from "../../channels/discord";
import { listIdentities } from "../../channels/identity";
import { webhookChannel } from "../../channels/policy";
import { type ChannelSettings, decodeChannelRow, encodeChannelRow, SEALED_CHANNELS } from "../../channels/sealed-config";
import { metaHandshake, xHandshake } from "../../channels/webhooks";
import { HubService } from "./service";
import type { ChannelHealth } from "./types";

/**
 * Channel settings saved from Settings → Channels, in the hub's own storage (`channel_config`).
 * Rows with bot tokens or app secrets are sealed with the credentials envelope
 * (`channels/sealed-config.ts`). Think reads `getMessengers()` synchronously, but only after
 * awaiting `configureChannels()`, so the rows are opened there, once per start, and kept in
 * memory. Worker secrets (`TELEGRAM_BOT_TOKEN`, ...) take precedence when set.
 * Also tracks how each channel is doing.
 */
/**
 * Discord regularly sends badly signed requests on purpose, to check that we refuse them. A 401 is
 * the right answer, not a problem to show. A real mismatch can't come from a wrong setting: the
 * public key is read from Discord with the bot token.
 */
const expectedRefusal = (id: string, status: number | null) => id === "discord" && status === 401;

export class ChannelStore extends HubService {
  /** Sealed rows, opened at start. Plain rows are read from SQL each time, as before. */
  opened: Record<string, ChannelSettings> | null = null;

  #channelRows() {
    this.hub.sql`CREATE TABLE IF NOT EXISTS channel_config (id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`;
    return this.hub.sql<{ id: string; config_json: string }>`SELECT id, config_json FROM channel_config`;
  }

  async openChannels(): Promise<Record<string, ChannelSettings>> {
    if (this.opened) return this.opened;
    const opened: Record<string, ChannelSettings> = {};
    for (const r of this.#channelRows()) {
      const d = await decodeChannelRow(this.env, this.hub.name, r.id, r.config_json);
      if (!d.ok) {
        // A lost or wrong credentials key: the channel reads as not connected; reconnecting saves it again.
        console.error("[channels] cannot open settings", JSON.stringify({ channel: r.id, error: d.error }));
        continue;
      }
      if (d.reseal) await this.#writeChannelRow(r.id, d.settings); // plaintext from before sealing, or an old key
      if (SEALED_CHANNELS.has(r.id)) opened[r.id] = d.settings;
    }
    this.opened = opened;
    return opened;
  }

  /** Every channel's settings: plain rows from SQL, sealed ones as opened at start. */
  channelConfig(): Record<string, ChannelSettings> {
    if (!this.opened) console.warn("[channels] settings read before start; sealed channels are not visible yet");
    const out: Record<string, ChannelSettings> = {};
    for (const r of this.#channelRows()) {
      const v = JSON.parse(r.config_json) as ChannelSettings & { sealed?: unknown };
      if (!v.sealed) out[r.id] = v;
      else if (this.opened?.[r.id]) out[r.id] = this.opened[r.id]!;
    }
    return out;
  }

  telegramSettings(): { token: string; username: string; secret: string; source: "secret" | "settings" } | null {
    const env = this.env;
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET) {
      return {
        token: env.TELEGRAM_BOT_TOKEN,
        username: env.TELEGRAM_BOT_USERNAME || "nuxpilot_bot",
        secret: env.TELEGRAM_WEBHOOK_SECRET,
        source: "secret",
      };
    }
    const saved = this.channelConfig().telegram;
    return saved?.token && saved.secret
      ? { token: saved.token, username: saved.username ?? "nuxpilot_bot", secret: saved.secret, source: "settings" }
      : null;
  }

  discordSettings(): DiscordSettings | null {
    const d = this.channelConfig().discord;
    if (!d?.botToken || !d.applicationId || !d.publicKey || !d.forwardSecret) return null;
    return {
      botToken: d.botToken,
      applicationId: d.applicationId,
      publicKey: d.publicKey,
      botUserId: d.botUserId ?? "",
      forwardSecret: d.forwardSecret,
      account: d.account ?? "Discord bot",
      mode: d.mode === "gateway" ? "gateway" : "poll",
    };
  }

  discordLink() {
    return this.env.DISCORD_LINK.get(this.env.DISCORD_LINK.idFromName(this.hub.name));
  }

  /** Tell DiscordLink the settings and which DMs to watch (the owner's linked Discord accounts). */
  async syncDiscordLink(): Promise<void> {
    const d = this.discordSettings();
    if (!d) {
      await this.discordLink().disable();
      return;
    }
    const channels = (await listIdentities(this.env, this.hub.name))
      .filter((i) => i.platform === "discord" && i.threadId?.startsWith("discord:@me:"))
      .map((i) => decodeDiscordThread(i.threadId!).channelId)
      .filter(Boolean);
    await this.discordLink().configure({ owner: this.hub.name, botToken: d.botToken, botUserId: d.botUserId, forwardSecret: d.forwardSecret, mode: d.mode, channels });
  }

  /**
   * The GET handshakes Meta and X use to confirm a webhook URL. Think's messenger runtime only
   * takes POSTs, so the engine calls this for GETs on `/messengers/<id>/webhook`.
   */
  async messengerHandshake(url: string): Promise<Response> {
    const u = new URL(url);
    const id = u.pathname.split("/")[2] ?? "";
    const saved = this.channelConfig()[id];
    let res: Response;
    if ((id === "whatsapp" || id === "messenger") && saved?.verifyToken) res = await metaHandshake(u, saved.verifyToken);
    else if (id === "x" && saved?.consumerSecret) res = await xHandshake(u, saved.consumerSecret);
    else return new Response("Not found", { status: 404 });
    this.#noteHandshake(id, res.status);
    return res;
  }

  #channelStatusTable() {
    this.hub.sql`CREATE TABLE IF NOT EXISTS channel_status (id TEXT PRIMARY KEY, event_at INTEGER, verified_at INTEGER,
             reject_at INTEGER, reject_status INTEGER, error_at INTEGER, error TEXT)`;
  }

  /**
   * A webhook POST: accepted, or refused (a 401/403 means its signature or secret did not match).
   * Called by the engine entry after the hub answered: Think's messenger runtime takes webhooks
   * before our onRequest, so this cannot be noted from inside.
   */
  async noteWebhook(id: string, status: number) {
    if (!webhookChannel(`/messengers/${id}/webhook`)) return;
    if (expectedRefusal(id, status)) return;
    this.#channelStatusTable();
    const now = Date.now();
    if (status < 400) this.hub.sql`INSERT INTO channel_status (id, event_at) VALUES (${id}, ${now}) ON CONFLICT(id) DO UPDATE SET event_at = excluded.event_at`;
    else this.hub.sql`INSERT INTO channel_status (id, reject_at, reject_status) VALUES (${id}, ${now}, ${status})
                  ON CONFLICT(id) DO UPDATE SET reject_at = excluded.reject_at, reject_status = excluded.reject_status`;
  }

  /** The platform checked the webhook URL (Meta's verify token, X's CRC). Only successes count. */
  #noteHandshake(id: string, status: number) {
    if (status >= 400) return void this.noteWebhook(id, status);
    this.#channelStatusTable();
    this.hub.sql`INSERT INTO channel_status (id, verified_at) VALUES (${id}, ${Date.now()}) ON CONFLICT(id) DO UPDATE SET verified_at = excluded.verified_at`;
  }

  noteSendError(id: string, error: string) {
    this.#channelStatusTable();
    this.hub.sql`INSERT INTO channel_status (id, error_at, error) VALUES (${id}, ${Date.now()}, ${error.slice(0, 500)})
             ON CONFLICT(id) DO UPDATE SET error_at = excluded.error_at, error = excluded.error`;
  }

  channelHealth(): Record<string, ChannelHealth> {
    this.#channelStatusTable();
    const out: Record<string, ChannelHealth> = {};
    for (const r of this.hub.sql<{ id: string; event_at: number | null; verified_at: number | null; reject_at: number | null; reject_status: number | null; error_at: number | null; error: string | null }>`SELECT * FROM channel_status`) {
      out[r.id] = {
        lastEventAt: r.event_at,
        verifiedAt: r.verified_at,
        // Rows saved before these were skipped.
        rejectedAt: expectedRefusal(r.id, r.reject_status) ? null : r.reject_at,
        rejectStatus: expectedRefusal(r.id, r.reject_status) ? null : r.reject_status,
        lastErrorAt: r.error_at,
        lastError: r.error,
      };
    }
    return out;
  }

  async saveChannelConfig(id: string, config: ChannelSettings) {
    const opened = await this.openChannels(); // creates the table
    await this.#writeChannelRow(id, config);
    if (SEALED_CHANNELS.has(id)) opened[id] = config;
  }

  async #writeChannelRow(id: string, config: ChannelSettings) {
    const json = await encodeChannelRow(this.env, this.hub.name, id, config);
    this.hub.sql`INSERT INTO channel_config (id, config_json, updated_at) VALUES (${id}, ${json}, ${Date.now()})
             ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`;
  }
}
