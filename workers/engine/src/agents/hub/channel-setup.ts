import { COMMANDS } from "../../channels/commands";
import { checkDiscordBot, discordApi, registerSlashCommands } from "../../channels/discord";
import { accountEmail, approvePairing, cancelEmail, listIdentities, listPending, listPendingEmails, looksLikeEmail, nameIdentity, normalizeEmail, type PendingEmail, requestEmail, unlinkIdentity } from "../../channels/identity";
import { channelLabel } from "../../channels/policy";
import { checkSlack, slackManifest } from "../../channels/slack";
import { deleteWebhook, getMe, getWebhookInfo, looksLikeBotToken, setMyCommands, setWebhook, telegramWebhookPath } from "../../channels/telegram";
import {
  appIdForToken,
  messengerPage,
  NOT_PUBLIC,
  PageNotSubscribed,
  publicCallback,
  registerMessengerWebhook,
  registerWhatsAppWebhook,
  registerXWebhook,
  UNNAMED_PAGE,
  type WebhookSetup,
} from "../../channels/webhook-setup";
import { checkWhatsApp, checkX, messengerPerson, randomSecret } from "../../channels/webhooks";
import type { LinkStatus } from "../discord-link";
import type { ChannelsOverview } from "./types";
import { HubService } from "./service";

/** Settings → Channels: the overview, connecting and disconnecting, and linking accounts. */
export class ChannelSetup extends HubService {
  /** Bots connected before commands existed get the "/" menu once, when Channels is opened. */
  async #ensureTelegramCommands(token: string): Promise<void> {
    const want = COMMANDS.map((c) => c.name).join(",");
    if ((await this.ctx.storage.get<string>("telegram-commands")) === want) return;
    try {
      await setMyCommands(token, COMMANDS);
      await this.ctx.storage.put("telegram-commands", want);
    } catch (err) {
      console.warn("[telegram] commands menu", String(err));
    }
  }

  /** Telegram's own report on delivering to us: no webhook, a different URL, or a recent error. */
  async #telegramWebhookProblem(token: string): Promise<string | null> {
    try {
      const info = await getWebhookInfo(token);
      if (!info.url) return "Telegram has no webhook for this bot, so messages never reach NuxPilot. Press Replace bot and paste the same token from the deployed app.";
      if (!info.url.endsWith(telegramWebhookPath)) return `Telegram sends this bot's messages to ${info.url}, not to NuxPilot. Another app may be using the same bot. Press Replace bot to point it back here.`;
      const day = 24 * 60 * 60;
      if (info.last_error_date && Date.now() / 1000 - info.last_error_date < day) {
        const when = new Date(info.last_error_date * 1000).toLocaleString("en-GB", { timeZone: "UTC" });
        return `Telegram could not deliver a message at ${when} UTC: ${info.last_error_message ?? "unknown error"}.${info.pending_update_count ? ` ${info.pending_update_count} waiting.` : ""}`;
      }
      return null;
    } catch (err) {
      return `Could not ask Telegram about the bot: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** Messenger names already asked for since the hub started; null when Meta wouldn't say. */
  readonly #names = new Map<string, Promise<string | null>>();
  #pageNamed = false;

  /** The name behind a Messenger account's number. */
  accountName(platform: string, id: string): Promise<string | null> {
    const token = this.hub.channelStore.channelConfig().messenger?.pageAccessToken;
    if (platform !== "messenger" || !token) return Promise.resolve(null);
    let name = this.#names.get(id);
    if (!name) {
      const fetcher = this.hub.channelFetch;
      name = messengerPerson(token, id, (url, init) => fetcher(url, { ...init, signal: AbortSignal.timeout(5_000) })).catch((err) => {
        console.warn("[messenger] account name", String(err));
        return null;
      });
      this.#names.set(id, name);
    }
    return name;
  }

  /** Messenger accounts and Pages connected before names were asked for. */
  async #nameMessenger(): Promise<void> {
    for (const i of await listIdentities(this.env, this.hub.name)) {
      if (i.platform !== "messenger" || (i.display && i.display !== i.platformUserId)) continue;
      const name = await this.accountName(i.platform, i.platformUserId);
      if (name) await nameIdentity(this.env, i.id, name);
    }
    const saved = this.hub.channelStore.channelConfig().messenger;
    if (this.#pageNamed || saved?.account !== UNNAMED_PAGE || !saved.pageAccessToken || !saved.appSecret) return;
    this.#pageNamed = true;
    const page = await messengerPage(this.hub.channelFetch, { pageAccessToken: saved.pageAccessToken, appSecret: saved.appSecret });
    await this.hub.channelStore.saveChannelConfig("messenger", { ...saved, account: page.name });
  }

  async channelsOverview(): Promise<ChannelsOverview> {
    await this.#nameMessenger().catch((err) => console.warn("[messenger] names", String(err)));
    const telegram = this.hub.channelStore.telegramSettings();
    const [identities, pending, pendingEmails, telegramProblem] = await Promise.all([
      listIdentities(this.env, this.hub.name),
      listPending(this.env),
      listPendingEmails(this.env),
      telegram ? this.#telegramWebhookProblem(telegram.token) : Promise.resolve(null),
      telegram ? this.#ensureTelegramCommands(telegram.token) : Promise.resolve(),
    ]);
    const health = this.hub.channelStore.channelHealth();
    return {
      channels: [
        {
          id: "telegram",
          label: "Telegram",
          configured: Boolean(telegram),
          source: telegram?.source ?? null,
          account: telegram ? `@${telegram.username}` : null,
          webhookPath: telegramWebhookPath,
          verifyToken: null,
          health: { ...health.telegram, problem: telegramProblem },
        },
        ...(["slack", "discord", "whatsapp", "messenger", "x"] as const).map((id) => {
          const c = this.hub.channelStore.channelConfig()[id];
          return {
            id,
            label: channelLabel(id),
            configured: Boolean(c),
            source: c ? ("settings" as const) : null,
            account: c?.account ?? null,
            webhookPath: `/messengers/${id}/webhook`,
            // Shown so the owner can paste it into Meta's webhook settings; it only proves the URL.
            verifyToken: id === "x" ? null : (c?.verifyToken ?? null),
            health: { ...health[id], problem: null },
          };
        }),
      ],
      noticePreference: this.hub.channelStore.channelConfig().notify?.preference ?? "auto",
      voice: this.hub.voiceReplies.voice(),
      email: {
        accountAddress: await accountEmail(this.env, this.hub.name),
        assistantAddress: this.hub.channelStore.channelConfig().email?.address ?? null,
        lastInboundAt: Number(this.hub.channelStore.channelConfig().email?.lastInboundAt) || null,
        lastError: health.email?.lastError ?? null,
        lastErrorAt: health.email?.lastErrorAt ?? null,
        pending: pendingEmails,
      },
      identities: identities.map((i) => ({ ...i, label: channelLabel(i.platform) })),
      pending: pending.map((p) => ({ ...p, label: channelLabel(p.platform) })),
      discord: await this.#discordOverview(),
      slackManifest: slackManifest("https://YOUR-APP/messengers/slack/webhook", await this.hub.assistantName()),
    };
  }

  async #discordOverview(): Promise<ChannelsOverview["discord"]> {
    const d = this.hub.channelStore.discordSettings();
    if (!d) return null;
    const status = await this.hub.channelStore.discordLink().status().catch((err): LinkStatus => ({
      mode: d.mode, connected: false, channels: 0, lastCheckAt: null, nextCheckAt: null, lastError: String(err), lastErrorAt: Date.now(),
    }));
    return {
      ...status,
      mode: d.mode,
      endpointSet: this.hub.channelStore.channelConfig().discord?.endpointUrl ? true : false,
      // Add the bot and its commands to a server (View Channels + Send Messages), so the owner can DM it.
      inviteUrl: `https://discord.com/oauth2/authorize?client_id=${d.applicationId}&scope=bot+applications.commands&permissions=3072&integration_type=0`,
    };
  }

  /**
   * Connect Slack: check the bot token, save it sealed with the signing secret, restart so the
   * messenger mounts. The Events URL goes into the Slack app (the manifest has it).
   */
  async connectSlack(botToken: string, signingSecret: string): Promise<{ account: string }> {
    botToken = String(botToken ?? "").trim();
    signingSecret = String(signingSecret ?? "").trim();
    if (!/^[0-9a-f]{32}$/i.test(signingSecret)) throw new Error("That doesn't look like a signing secret. It is on Basic Information → App Credentials: 32 letters and numbers.");
    const me = await checkSlack(botToken);
    await this.hub.channelStore.saveChannelConfig("slack", { botToken, signingSecret, botUserId: me.botUserId, account: me.account });
    await this.hub.audit("channel.connected", "slack", { account: me.account });
    this.hub.restartSoon();
    return { account: me.account };
  }

  /**
   * Connect Discord from just the bot token: the bot, its application and its public key come
   * from Discord. Registers /ask and the chat commands, then (after the restart that mounts the
   * messenger) points the application's Interactions Endpoint at this app.
   */
  async connectDiscord(botToken: string, origin: string): Promise<{ account: string; endpoint: "pending" | "skipped"; note?: string }> {
    botToken = String(botToken ?? "").trim();
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(botToken)) throw new Error("That doesn't look like a Discord bot token. Developer Portal → your app → Bot → Reset Token, then copy it.");
    const bot = await checkDiscordBot(botToken);
    await registerSlashCommands(botToken, bot.applicationId);
    const previous = this.hub.channelStore.channelConfig().discord;
    const settings: Record<string, string> = {
      botToken,
      applicationId: bot.applicationId,
      publicKey: bot.publicKey,
      botUserId: bot.botUserId,
      forwardSecret: previous?.forwardSecret ?? randomSecret(24),
      account: `@${bot.username}`,
      mode: previous?.mode === "gateway" ? "gateway" : "poll",
    };
    const url = new URL("/messengers/discord/webhook", origin);
    let endpoint: "pending" | "skipped" = "skipped";
    let note: string | undefined;
    if (url.protocol === "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      endpoint = "pending";
      await this.hub.schedule(3, "setDiscordEndpoint", { url: url.toString() });
    } else {
      note = "Discord can only reach a public https address, so slash commands were not pointed here. Connect again from the deployed app.";
    }
    await this.hub.channelStore.saveChannelConfig("discord", settings);
    await this.hub.audit("channel.connected", "discord", { account: settings.account });
    this.hub.restartSoon();
    return { account: settings.account!, endpoint, note };
  }

  /** Scheduled after connecting (the messenger is mounted by then): Discord checks the URL with a PING. */
  async setDiscordEndpoint(payload: { url: string }): Promise<void> {
    const d = this.hub.channelStore.discordSettings();
    if (!d) return;
    try {
      await discordApi(d.botToken, "PATCH", "/applications/@me", { interactions_endpoint_url: payload.url });
      await this.hub.channelStore.saveChannelConfig("discord", { ...this.hub.channelStore.channelConfig().discord!, endpointUrl: payload.url });
    } catch (err) {
      console.warn("[discord] endpoint", String(err));
      this.hub.channelStore.noteSendError("discord", `Couldn't set the Interactions Endpoint URL: ${err instanceof Error ? err.message : String(err)}. Paste it in the Developer Portal (General Information) instead.`);
    }
    await this.hub.channelStore.syncDiscordLink().catch((err) => console.warn("[discord] link", String(err)));
  }

  /** Instant DMs on or off (Channels page). Off: DiscordLink checks the DM on a timer instead. */
  async setDiscordMode(mode: string): Promise<ChannelsOverview["discord"]> {
    if (mode !== "poll" && mode !== "gateway") throw new Error("Choose checking (poll) or instant (gateway).");
    const saved = this.hub.channelStore.channelConfig().discord;
    if (!saved || !this.hub.channelStore.discordSettings()) throw new Error("Connect Discord first.");
    await this.hub.channelStore.saveChannelConfig("discord", { ...saved, mode });
    await this.hub.channelStore.syncDiscordLink();
    return this.#discordOverview();
  }

  /**
   * Connect a Telegram bot: check the token, register the webhook at the web app's public
   * address (`origin`, from the owner's browser) with a fresh secret, save, then restart the hub
   * so the messenger mounts.
   */
  async connectTelegram(token: string, origin: string): Promise<{ username: string; webhook: "set" | "skipped"; note?: string }> {
    token = token.trim();
    if (!looksLikeBotToken(token)) throw new Error("That doesn't look like a bot token. It comes from @BotFather and looks like 123456789:AA…");
    if (this.hub.channelStore.telegramSettings()?.source === "secret") throw new Error("Telegram is set by Worker secrets; change it with wrangler instead.");
    const me = await getMe(token);
    const secret = randomSecret();

    let webhook: "set" | "skipped" = "skipped";
    let note: string | undefined;
    const url = new URL(telegramWebhookPath, origin);
    if (url.protocol === "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      await setWebhook(token, url.toString(), secret);
      await setMyCommands(token, COMMANDS).catch((err) => console.warn("[telegram] commands menu", String(err)));
      webhook = "set";
    } else {
      note = "Telegram can only deliver to a public https address, so the webhook was not registered. Connect again from the deployed app.";
    }

    await this.hub.channelStore.saveChannelConfig("telegram", { token, username: me.username, secret });
    await this.hub.audit("channel.connected", "telegram", { account: `@${me.username}` });
    this.hub.restartSoon();
    return { username: me.username, webhook, note };
  }

  /**
   * Connect WhatsApp, Messenger or X from Settings: check the credentials against the platform,
   * keep (or create) the webhook verify token, save, register the webhook through the platform's
   * API when it can (from the web app's public `origin`), and restart so the messenger mounts.
   * The settings are saved before registering because each platform calls the URL back while it
   * registers it. If registering fails the channel stays connected and the card's manual steps
   * still work.
   */
  async connectChannel(
    id: string,
    fields: Record<string, string>,
    origin?: string,
  ): Promise<{ account: string; verifyToken: string | null } & WebhookSetup> {
    const f = Object.fromEntries(Object.entries(fields ?? {}).map(([k, v]) => [k, String(v ?? "").trim()]));
    const need = (...keys: string[]) => {
      const missing = keys.filter((k) => !f[k]);
      if (missing.length) throw new Error(`Missing: ${missing.join(", ")}`);
    };
    const fetcher = this.hub.channelFetch;
    const previous = this.hub.channelStore.channelConfig()[id];
    let config: Record<string, string>;
    let pageId = "";
    switch (id) {
      case "whatsapp": {
        need("accessToken", "phoneNumberId", "appSecret");
        const account = await checkWhatsApp(f.accessToken!, f.phoneNumberId!, fetcher);
        config = {
          accessToken: f.accessToken!,
          phoneNumberId: f.phoneNumberId!,
          appSecret: f.appSecret!,
          ...(f.wabaId ? { wabaId: f.wabaId } : {}),
          account,
        };
        break;
      }
      case "messenger": {
        need("pageAccessToken", "appSecret");
        const page = await messengerPage(fetcher, { pageAccessToken: f.pageAccessToken!, appSecret: f.appSecret!, appId: f.appId });
        pageId = page.id;
        config = { pageAccessToken: f.pageAccessToken!, appSecret: f.appSecret!, account: page.name };
        break;
      }
      case "x": {
        need("consumerSecret");
        if (!f.userAccessToken && !(f.clientId && f.refreshToken)) {
          throw new Error("Give a user access token, or a client ID with a refresh token.");
        }
        let account = "X account";
        let userId = f.userId ?? "";
        if (f.userAccessToken) {
          const me = await checkX(f.userAccessToken, fetcher);
          account = `@${me.username}`;
          userId = me.id;
        }
        config = {
          consumerSecret: f.consumerSecret!,
          ...(f.userAccessToken ? { userAccessToken: f.userAccessToken } : {}),
          ...(f.clientId ? { clientId: f.clientId } : {}),
          ...(f.clientSecret ? { clientSecret: f.clientSecret } : {}),
          ...(f.refreshToken ? { refreshToken: f.refreshToken } : {}),
          ...(userId ? { userId } : {}),
          username: account.startsWith("@") ? account.slice(1) : "",
          account,
        };
        break;
      }
      default:
        throw new Error("Unknown channel");
    }
    const verifyToken = id === "x" ? null : (previous?.verifyToken ?? randomSecret(16));
    if (verifyToken) config.verifyToken = verifyToken;
    await this.hub.channelStore.saveChannelConfig(id, config);
    await this.hub.audit("channel.connected", id, { account: config.account });

    let setup: WebhookSetup;
    try {
      setup = await this.#registerChannelWebhook(id, f, config, pageId, origin);
    } catch (err) {
      if (err instanceof PageNotSubscribed) {
        setup = {
          webhook: "failed",
          note: `one step is left for you. In your Meta app's Messenger API settings, under Generate access tokens, press Add Subscriptions next to your Page, tick messages and confirm. Then message the Page. (Meta said: ${err.message})`,
        };
      } else setup = { webhook: "failed", note: `${err instanceof Error ? err.message : String(err)}. You can still set the webhook by hand with the steps on the card.` };
    }
    this.hub.restartSoon();
    return { account: config.account!, verifyToken, ...setup };
  }

  /** The platform half of connectChannel. Throws with the platform's own words when it refuses. */
  async #registerChannelWebhook(
    id: string,
    f: Record<string, string>,
    config: Record<string, string>,
    pageId: string,
    origin: string | undefined,
  ): Promise<WebhookSetup> {
    const fetcher = this.hub.channelFetch;
    const callbackUrl = publicCallback(origin, id);
    switch (id) {
      case "whatsapp": {
        if (!f.wabaId) return { webhook: "skipped", note: "Add the WhatsApp Business Account ID to have NuxPilot set the webhook, or set it by hand with the steps on the card." };
        if (!callbackUrl) return { webhook: "skipped", note: NOT_PUBLIC };
        await registerWhatsAppWebhook(fetcher, { wabaId: f.wabaId, accessToken: config.accessToken!, appSecret: config.appSecret!, callbackUrl, verifyToken: config.verifyToken! });
        return { webhook: "set" };
      }
      case "messenger": {
        if (!callbackUrl) return { webhook: "skipped", note: NOT_PUBLIC };
        const appId = f.appId || (await appIdForToken(fetcher, config.pageAccessToken!));
        await registerMessengerWebhook(fetcher, {
          appId,
          appSecret: config.appSecret!,
          pageId,
          pageAccessToken: config.pageAccessToken!,
          callbackUrl,
          verifyToken: config.verifyToken!,
        });
        return { webhook: "set" };
      }
      case "x": {
        if (!f.bearerToken) return { webhook: "skipped", note: "Add the app's bearer token to have NuxPilot register the webhook, or register it by hand with the steps on the card." };
        if (!callbackUrl) return { webhook: "skipped", note: NOT_PUBLIC };
        const r = await registerXWebhook(fetcher, { bearerToken: f.bearerToken, userAccessToken: config.userAccessToken, callbackUrl });
        if (!r.subscribed) {
          return {
            webhook: "set",
            note: `The webhook is registered (id ${r.webhookId}), but the account is not subscribed to it yet: that needs a user access token. Subscribe it with POST /2/account_activity/webhooks/${r.webhookId}/subscriptions/all.`,
          };
        }
        return { webhook: "set" };
      }
      default:
        return { webhook: "skipped" };
    }
  }

  async disconnectChannel(id: string): Promise<void> {
    if (!["telegram", "whatsapp", "messenger", "x", "slack", "discord"].includes(id)) throw new Error("Unknown channel");
    if (id === "discord") await this.hub.channelStore.discordLink().disable().catch((err) => console.warn("[discord] disable", String(err)));
    if (id === "telegram") {
      const telegram = this.hub.channelStore.telegramSettings();
      if (telegram?.source === "secret") throw new Error("Telegram is set by Worker secrets; remove them with wrangler instead.");
      if (telegram) await deleteWebhook(telegram.token).catch((err) => console.warn("[channels] deleteWebhook", err));
    }
    this.hub.sql`DELETE FROM channel_config WHERE id = ${id}`;
    if (this.hub.channelStore.opened) delete this.hub.channelStore.opened[id];
    await this.hub.audit("channel.disconnected", id);
    this.hub.restartSoon();
  }

  /** Link the account that was sent `code`, then greet it in its own chat. */
  async approvePairing(code: string): Promise<{ platform: string; label: string; display: string | null }> {
    const result = await approvePairing(this.env, this.hub.name, code);
    if (!result.ok) {
      throw new Error(
        result.reason === "linked_elsewhere"
          ? "That account is already linked to another user."
          : "No account is waiting with that code. Codes expire after an hour; send the bot a new message for a fresh one.",
      );
    }
    const { identity } = result;
    await this.hub.audit("channel.linked", identity.platform, { account: identity.display ?? identity.platformUserId });
    if (identity.platform === "discord") await this.hub.channelStore.syncDiscordLink().catch((err) => console.warn("[discord] link", String(err)));
    if (identity.threadId && this.hub.getMessengers()[identity.platform]) {
      await this.hub.deliverNotice(`You're linked. Messages here now go to ${await this.hub.assistantName()}, in the same conversation as the web app.`, {
        channel: identity.platform,
        thread: identity.threadId,
      }).catch((err) => console.warn("[channels] pairing notice", err));
    }
    return { platform: identity.platform, label: channelLabel(identity.platform), display: identity.display };
  }

  async unlinkIdentity(id: string): Promise<boolean> {
    const account = (await listIdentities(this.env, this.hub.name)).find((i) => i.id === id);
    const done = await unlinkIdentity(this.env, this.hub.name, id);
    if (done && account) await this.hub.audit("channel.unlinked", account.platform, { account: account.display ?? account.platformUserId });
    if (this.hub.channelStore.discordSettings()) await this.hub.channelStore.syncDiscordLink().catch((err) => console.warn("[discord] link", String(err)));
    return done;
  }

  /**
   * Add another of the owner's own addresses (their account address always works). It starts
   * working when a mail from it brings the code returned here, so a typo lets nobody in.
   */
  async linkEmailAddress(address: string): Promise<PendingEmail> {
    const a = normalizeEmail(address);
    if (!looksLikeEmail(a)) throw new Error("That isn't an email address.");
    const result = a === (await accountEmail(this.env, this.hub.name)) ? { linked: "here" as const } : await requestEmail(this.env, this.hub.name, a);
    if ("linked" in result) throw new Error(result.linked === "here" ? "That address can already email your assistant." : "That address is already linked to another user.");
    return result;
  }

  async cancelEmailAddress(address: string): Promise<void> {
    await cancelEmail(this.env, normalizeEmail(address));
  }
}
