import { DurableObject } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { open, type Sealed, seal } from "@nuxpilot/crypto";
import { DiscordApiError, discordApi, type DiscordMessage, FORWARD_HEADER, newerId, nextPollDelay, POLL_STEPS } from "../channels/discord";

/**
 * How Discord DMs reach the owner's hub. Discord sends ordinary messages only over its Gateway (a
 * connection kept open), so there are two modes, chosen on the Channels page:
 *
 * - "poll" (default): check the owner's DM with the bot on a timer. Often while they are
 *   talking (every 4 s), less as the conversation cools (15 s, then 45 s). The object sleeps
 *   between checks, which costs nothing, so this uses about 1% of the time an open connection
 *   would. The catch: the first reply after a quiet spell can take up to ~45 s to start.
 * - "gateway" (Instant DMs): hold the Gateway connection. Outgoing sockets keep a Durable
 *   Object awake, so this one is billed for every second it is connected (about 80% of the
 *   Workers Paid plan's included Durable Object time). An alarm every minute reconnects it.
 *
 * Its own object (one per owner), so the hub can sleep. Each message is forwarded to the hub's
 * Discord webhook with a shared secret, the same path slash commands take. The bot token is
 * kept sealed in storage, like channel settings in the hub.
 */

export interface LinkConfig {
  owner: string;
  botToken: string;
  botUserId: string;
  forwardSecret: string;
  mode: "poll" | "gateway";
  /** DM channels to check (the owner's linked accounts). */
  channels: string[];
}

export interface LinkStatus {
  mode: "poll" | "gateway" | "off";
  connected: boolean;
  channels: number;
  lastCheckAt: number | null;
  nextCheckAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
}

const GATEWAY_WATCHDOG_MS = 60_000;
/** DIRECT_MESSAGES. DM content needs no privileged intent. */
const GATEWAY_INTENTS = 1 << 12;

const aad = (owner: string) => `${owner}:discord-link`;

export class DiscordLink extends DurableObject<Env> {
  #config: LinkConfig | null = null;
  #ws: WebSocket | null = null;
  #heartbeat: ReturnType<typeof setInterval> | null = null;
  #seq: number | null = null;
  #acked = true;
  /** The owner's last /stop: messages sent before it are not forwarded. Kept in memory for a check under way. */
  #stopId: string | undefined;

  // ---- From the hub -----------------------------------------------------------------------

  /** Save the settings (sealed) and start checking or connecting. */
  async configure(config: LinkConfig): Promise<LinkStatus> {
    const before = await this.#load();
    const sealed = await seal(this.env, JSON.stringify(config), aad(config.owner));
    await this.ctx.storage.put({ config: sealed, owner: config.owner });
    this.#config = config;
    // New channels start at their newest message, so old history is not answered again.
    const last = (await this.ctx.storage.get<Record<string, string>>("last")) ?? {};
    for (const ch of config.channels) {
      if (last[ch]) continue;
      try {
        const [newest] = await this.#api<DiscordMessage[]>("GET", `/channels/${ch}/messages?limit=1`);
        last[ch] = newest?.id ?? "0";
      } catch (err) {
        await this.#error(err);
      }
    }
    for (const ch of Object.keys(last)) if (!config.channels.includes(ch)) delete last[ch];
    await this.ctx.storage.put("last", last);
    if (before?.mode === "gateway" && config.mode !== "gateway") this.#disconnect();
    if (config.mode === "gateway") {
      await this.#connect();
      await this.ctx.storage.setAlarm(Date.now() + GATEWAY_WATCHDOG_MS);
    } else if (config.channels.length) {
      await this.#activity();
      await this.ctx.storage.setAlarm(Date.now() + 1_000);
    } else await this.ctx.storage.deleteAlarm();
    return this.status();
  }

  /** Discord was disconnected: forget everything and stop. */
  async disable(): Promise<void> {
    this.#disconnect();
    this.#config = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** The owner and the bot just spoke in this DM: check often for a while. */
  async activity(): Promise<void> {
    const config = await this.#load();
    if (!config || config.mode !== "poll" || !config.channels.length) return;
    await this.#activity();
    const soon = Date.now() + POLL_STEPS[0]![1];
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > soon) await this.ctx.storage.setAlarm(soon);
  }

  /**
   * /stop arrives at once, but DMs wait for the next check: skip the ones sent before it.
   * Returns how many. (Discord's ids are in order of time, interactions included.)
   */
  async skipBefore(stopId: string): Promise<number> {
    const config = await this.#load();
    if (!config || config.mode !== "poll") return 0;
    this.#stopId = stopId;
    let skipped = 0;
    for (const ch of config.channels) {
      const from = (await this.ctx.storage.get<Record<string, string>>("last"))?.[ch];
      if (!from) continue;
      const messages = await this.#api<DiscordMessage[]>("GET", `/channels/${ch}/messages?after=${from}&limit=50`);
      // A check may have moved on while Discord answered.
      const last = (await this.ctx.storage.get<Record<string, string>>("last")) ?? {};
      const before = messages.filter((m) => newerId(m.id, last[ch]) && !newerId(m.id, stopId));
      skipped += before.filter((m) => !m.author.bot && m.author.id !== config.botUserId).length;
      for (const m of before) if (newerId(m.id, last[ch])) last[ch] = m.id;
      await this.ctx.storage.put("last", last);
    }
    return skipped;
  }

  async status(): Promise<LinkStatus> {
    const config = await this.#load();
    const s = await this.ctx.storage.get<{ lastCheckAt?: number; lastError?: string; lastErrorAt?: number }>("status");
    return {
      mode: config?.mode ?? "off",
      connected: Boolean(this.#ws),
      channels: config?.channels.length ?? 0,
      lastCheckAt: s?.lastCheckAt ?? null,
      nextCheckAt: config?.mode === "poll" ? await this.ctx.storage.getAlarm() : null,
      lastError: s?.lastError ?? null,
      lastErrorAt: s?.lastErrorAt ?? null,
    };
  }

  // ---- Timer -------------------------------------------------------------------------------

  override async alarm(): Promise<void> {
    const config = await this.#load();
    if (!config) return;
    if (config.mode === "gateway") {
      if (!this.#ws) await this.#connect();
      await this.ctx.storage.setAlarm(Date.now() + GATEWAY_WATCHDOG_MS);
      return;
    }
    if (!config.channels.length) return;
    let wait: number | null = null;
    try {
      await this.#check(config);
    } catch (err) {
      await this.#error(err);
      if (err instanceof DiscordApiError && err.status === 401) return; // bad token: stop until reconfigured
      if (err instanceof DiscordApiError && err.retryAfterMs) wait = err.retryAfterMs;
    }
    const lastActivity = (await this.ctx.storage.get<number>("activityAt")) ?? 0;
    await this.ctx.storage.setAlarm(Date.now() + Math.max(wait ?? 0, nextPollDelay(lastActivity)));
  }

  /** One round of checking: anything new in each DM goes to the hub, oldest first. */
  async #check(config: LinkConfig) {
    const last = (await this.ctx.storage.get<Record<string, string>>("last")) ?? {};
    for (const ch of config.channels) {
      const after = last[ch];
      const query = after ? `after=${after}&limit=50` : "limit=1";
      const messages = await this.#api<DiscordMessage[]>("GET", `/channels/${ch}/messages?${query}`);
      // Newest first from Discord.
      for (const m of [...messages].reverse()) {
        if (!newerId(m.id, last[ch])) continue;
        last[ch] = m.id;
        await this.ctx.storage.put("last", last);
        if (!after || m.author.bot || m.author.id === config.botUserId) continue;
        if (this.#stopId && !newerId(m.id, this.#stopId)) continue;
        await this.#activity();
        await this.#forward(config, m);
      }
      if (!after && !messages.length) last[ch] = "0";
    }
    await this.ctx.storage.put("last", last);
    await this.#status({ lastCheckAt: Date.now() });
  }

  // ---- Gateway (Instant DMs) ---------------------------------------------------------------

  async #connect(): Promise<void> {
    const config = await this.#load();
    if (!config || config.mode !== "gateway" || this.#ws) return;
    const resume = await this.ctx.storage.get<{ sessionId: string; url: string; seq: number | null }>("session");
    const base = resume?.url ?? "wss://gateway.discord.gg";
    let ws: WebSocket | null;
    try {
      const res = await fetch(`${base.replace(/^wss:/, "https:")}/?v=10&encoding=json`, { headers: { Upgrade: "websocket" } });
      ws = res.webSocket;
      if (!ws) throw new Error(`Discord's Gateway answered ${res.status}.`);
    } catch (err) {
      await this.#error(err);
      return;
    }
    ws.accept();
    this.#ws = ws;
    this.#seq = resume?.seq ?? null;
    ws.addEventListener("message", (e) => {
      void this.#onGateway(config, JSON.parse(String(e.data)) as GatewayPayload, resume ?? null).catch((err) => this.#error(err));
    });
    ws.addEventListener("close", (e) => {
      if (this.#ws !== ws) return;
      this.#stopHeartbeat();
      this.#ws = null;
      // 4004: bad token. 4013/4014: bad intents. Don't hammer Discord; the hub shows the error.
      if ([4004, 4010, 4011, 4012, 4013, 4014].includes(e.code)) {
        void this.#error(new Error(`Discord closed the connection (${e.code}${e.reason ? `: ${e.reason}` : ""}).`));
        void this.ctx.storage.deleteAlarm();
        return;
      }
      if (e.code === 4007 || e.code === 4009) void this.ctx.storage.delete("session");
      // Reconnect shortly; the watchdog alarm also covers it.
      void this.ctx.storage.setAlarm(Date.now() + 3_000);
    });
  }

  async #onGateway(config: LinkConfig, p: GatewayPayload, resume: { sessionId: string; seq: number | null } | null) {
    if (typeof p.s === "number") {
      this.#seq = p.s;
    }
    switch (p.op) {
      case 10: {
        // Hello: heartbeat on Discord's interval (the first one jittered), then identify or resume.
        const every = (p.d as { heartbeat_interval: number }).heartbeat_interval;
        this.#stopHeartbeat();
        this.#acked = true;
        setTimeout(() => this.#beat(), Math.floor(every * Math.random()));
        this.#heartbeat = setInterval(() => this.#beat(), every);
        if (resume) this.#send({ op: 6, d: { token: config.botToken, session_id: resume.sessionId, seq: resume.seq } });
        else this.#send({ op: 2, d: { token: config.botToken, intents: GATEWAY_INTENTS, properties: { os: "cloudflare", browser: "nuxpilot", device: "nuxpilot" } } });
        return;
      }
      case 11:
        this.#acked = true;
        return;
      case 1:
        this.#beat(true);
        return;
      case 7: // Reconnect (resume)
        this.#ws?.close(4000, "reconnect");
        return;
      case 9: // Invalid session: start a new one unless Discord says it can resume
        if (!p.d) await this.ctx.storage.delete("session");
        this.#ws?.close(4000, "invalid session");
        return;
      case 0: {
        if (p.t === "READY") {
          const d = p.d as { session_id: string; resume_gateway_url: string };
          await this.ctx.storage.put("session", { sessionId: d.session_id, url: d.resume_gateway_url, seq: this.#seq });
          await this.#status({ lastCheckAt: Date.now(), lastError: undefined, lastErrorAt: undefined });
        } else if (p.t === "MESSAGE_CREATE") {
          const m = p.d as DiscordMessage;
          if (!m.guild_id && !m.author.bot && m.author.id !== config.botUserId) await this.#forward(config, m);
        }
        const s = await this.ctx.storage.get<{ sessionId: string; url: string; seq: number | null }>("session");
        if (s) await this.ctx.storage.put("session", { ...s, seq: this.#seq });
        return;
      }
    }
  }

  #beat(now = false) {
    if (!now && !this.#acked) {
      // No ack since the last beat: the connection is a zombie. Close and resume.
      this.#ws?.close(4000, "no heartbeat ack");
      return;
    }
    this.#acked = false;
    this.#send({ op: 1, d: this.#seq });
  }

  #send(payload: unknown) {
    try {
      this.#ws?.send(JSON.stringify(payload));
    } catch (err) {
      void this.#error(err);
    }
  }

  #stopHeartbeat() {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
  }

  #disconnect() {
    this.#stopHeartbeat();
    const ws = this.#ws;
    this.#ws = null;
    try {
      ws?.close(1000, "switched off");
    } catch {}
  }

  // ---- Shared ------------------------------------------------------------------------------

  /** Hand one DM to the hub's Discord webhook (Think's messenger runtime). */
  async #forward(config: LinkConfig, message: DiscordMessage) {
    const hub = await getAgentByName(this.env.Hub, config.owner);
    const res = await hub.fetch(
      new Request("https://engine.internal/messengers/discord/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", [FORWARD_HEADER]: config.forwardSecret },
        body: JSON.stringify({ message }),
      }),
    );
    await hub.noteWebhook("discord", res.status).catch(() => {});
    if (!res.ok) throw new Error(`The hub answered ${res.status} for a Discord message.`);
  }

  #api<T>(method: string, path: string) {
    const config = this.#config;
    if (!config) throw new Error("Discord is not set up.");
    return discordApi<T>(config.botToken, method, path);
  }

  async #load(): Promise<LinkConfig | null> {
    if (this.#config) return this.#config;
    const sealed = await this.ctx.storage.get<Sealed>("config");
    if (!sealed) return null;
    const owner = (await this.ctx.storage.get<string>("owner")) ?? "";
    try {
      const config = JSON.parse(await open(this.env, sealed, aad(owner))) as LinkConfig;
      this.#config = config;
      return config;
    } catch (err) {
      console.warn("[discord-link] settings would not open", String(err));
      return null;
    }
  }

  async #activity() {
    await this.ctx.storage.put("activityAt", Date.now());
  }

  async #status(change: { lastCheckAt?: number; lastError?: string | undefined; lastErrorAt?: number | undefined }) {
    const s = (await this.ctx.storage.get<Record<string, unknown>>("status")) ?? {};
    await this.ctx.storage.put("status", { ...s, ...change });
  }

  async #error(err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[discord-link]", message);
    await this.#status({ lastError: message.slice(0, 300), lastErrorAt: Date.now() });
  }
}

interface GatewayPayload {
  op: number;
  d: unknown;
  s?: number | null;
  t?: string | null;
}
