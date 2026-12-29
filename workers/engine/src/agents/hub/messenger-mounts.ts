import { createXAdapter } from "@chat-adapter/x";
import { Think } from "@cloudflare/think";
import { chatSdkMessenger, defaultChatSdkEvent, type MessengerEvent } from "@cloudflare/think/messengers";
import telegramMessenger from "@cloudflare/think/messengers/telegram";
import { type ArrivalAdapter, commandsAsMessages, safeTelegramText, messengerAdapter, noteArrivals, slackAdapter, waitForFile, whatsAppAdapter } from "../../channels/adapter-fixes";
import { parseCommand } from "../../channels/commands";
import { DiscordAdapter } from "../../channels/discord";
import { findIdentity } from "../../channels/identity";
import { splitsLongReplies } from "../../channels/long-replies";
import { type InboundMediaDeps, ingestInboundMedia } from "../../channels/inbound-media";
import { metaVerifier, xVerifier } from "../../channels/webhooks";
import { CHAT_IMAGE_SCHEME } from "../../stored-files";
import { MAIN_CHAT_ID } from "./types";
import { HubService } from "./service";

/** The messengers Think mounts for this hub, and what happens to a message before it reaches a chat. */
export class MessengerMounts extends HubService {
  getMessengers(): ReturnType<Think<Env>["getMessengers"]> {
    const messengers: ReturnType<Think<Env>["getMessengers"]> = {};
    const telegram = this.hub.channelStore.telegramSettings();
    if (telegram) {
      messengers.telegram = this.#withInboundMedia("telegram", splitsLongReplies(safeTelegramText(commandsAsMessages(telegramMessenger({
        token: telegram.token,
        userName: telegram.username,
        secretToken: telegram.secret,
        conversation: (event) => this.hub.resolveConversation(event),
        // Think's own limit cuts in the middle of a word; splitsLongReplies takes its place.
        delivery: { visibleSoftLimit: undefined },
      })))));
    }

    const saved = this.hub.channelStore.channelConfig();
    const conversation = (event: MessengerEvent) => this.hub.resolveConversation(event);
    // These platforms post finished messages: no editing, so no streaming.
    const capabilities = { canEditMessages: false, canStream: false, supportsAttachments: true };
    const wa = saved.whatsapp;
    if (wa?.accessToken && wa.phoneNumberId && wa.appSecret && wa.verifyToken) {
      messengers.whatsapp = this.#withInboundMedia("whatsapp", chatSdkMessenger({
        adapter: whatsAppAdapter({ accessToken: wa.accessToken, phoneNumberId: wa.phoneNumberId, appSecret: wa.appSecret, verifyToken: wa.verifyToken, userName: this.hub.assistantLabel }),
        provider: "whatsapp",
        userName: this.hub.assistantLabel,
        capabilities,
        verifyWebhook: metaVerifier(wa.appSecret),
        conversation,
      }));
    }
    const fb = saved.messenger;
    if (fb?.pageAccessToken && fb.appSecret && fb.verifyToken) {
      messengers.messenger = this.#withInboundMedia("messenger", chatSdkMessenger({
        adapter: messengerAdapter({ pageAccessToken: fb.pageAccessToken, appSecret: fb.appSecret, verifyToken: fb.verifyToken, userName: this.hub.assistantLabel }),
        provider: "messenger",
        userName: this.hub.assistantLabel,
        capabilities,
        verifyWebhook: metaVerifier(fb.appSecret),
        conversation,
      }));
    }
    const x = saved.x;
    if (x?.consumerSecret && (x.userAccessToken || (x.clientId && x.refreshToken))) {
      messengers.x = this.#withInboundMedia("x", chatSdkMessenger({
        adapter: createXAdapter({
          consumerSecret: x.consumerSecret,
          ...(x.userAccessToken ? { userAccessToken: x.userAccessToken } : {}),
          ...(x.clientId ? { clientId: x.clientId } : {}),
          ...(x.clientSecret ? { clientSecret: x.clientSecret } : {}),
          ...(x.refreshToken ? { refreshToken: x.refreshToken } : {}),
          ...(x.userId ? { userId: x.userId } : {}),
        }),
        provider: "x",
        userName: x.username || this.hub.assistantLabel,
        capabilities: { ...capabilities, supportsAttachments: false },
        verifyWebhook: xVerifier(x.consumerSecret),
        conversation,
      }));
    }
    const slack = saved.slack;
    if (slack?.botToken && slack.signingSecret) {
      messengers.slack = this.#withInboundMedia("slack", chatSdkMessenger({
        adapter: slackAdapter({ botToken: slack.botToken, signingSecret: slack.signingSecret, botUserId: slack.botUserId, userName: this.hub.assistantLabel }),
        provider: "slack",
        userName: this.hub.assistantLabel,
        capabilities: { canEditMessages: true, canStream: false, supportsAttachments: true },
        // The adapter checks Slack's signature itself (and answers its URL check).
        verifyWebhook: false,
        conversation,
      }));
    }
    const discord = this.hub.channelStore.discordSettings();
    if (discord) {
      messengers.discord = this.#withInboundMedia("discord", chatSdkMessenger({
        adapter: new DiscordAdapter({
          settings: discord,
          userName: this.hub.assistantLabel,
          onStop: (userId, stopId) => this.hub.commands.stopDiscord(userId, stopId),
          onActivity: () => void this.hub.channelStore.discordLink().activity().catch(() => {}),
        }),
        provider: "discord",
        userName: this.hub.assistantLabel,
        capabilities: { canEditMessages: true, canStream: false, supportsAttachments: true },
        // The adapter checks Discord's Ed25519 signature, or DiscordLink's secret.
        verifyWebhook: false,
        conversation,
      }));
    }
    return messengers;
  }

  /**
   * Photos, voice notes and files sent from a messaging app: Think's default event lists them by
   * name only, so ours stores them first (see channels/inbound-media.ts). The hub runs this while
   * the platform's download closure is still live.
   */
  #withInboundMedia<D extends { toEvent?: unknown }>(id: string, definition: D): D {
    type Normalized = Parameters<typeof defaultChatSdkEvent>[0];
    type Input = Parameters<typeof defaultChatSdkEvent>[1];
    // From the moment a message arrives /stop catches it; resolveConversation drops the ones that aren't for Main.
    const { adapter } = definition as unknown as { adapter: ArrivalAdapter };
    noteArrivals(adapter, (message) => {
      if (!parseCommand(message.text)) this.hub.commands.requestArrived(id, message.id);
    });
    if (id === "messenger") waitForFile(adapter);
    return {
      ...definition,
      toEvent: (input: Input) => ingestInboundMedia(defaultChatSdkEvent({ ...definition, id } as unknown as Normalized, input), this.#inboundDeps()),
    };
  }

  #inboundDeps(): InboundMediaDeps {
    return {
      isOwner: async (platform, userId) => (await findIdentity(this.env, platform, userId))?.userId === this.hub.name,
      saveImage: async (bytes, mediaType) => {
        if (!this.env.FILES) throw new Error("This instance has no file storage (R2) for images.");
        const rel = `c/${MAIN_CHAT_ID}/${crypto.randomUUID()}`;
        await this.env.FILES.put(this.hub.files.objectKey(rel), bytes, { httpMetadata: { contentType: mediaType } });
        return `${CHAT_IMAGE_SCHEME}${rel}`;
      },
      saveFile: async (platform, name, bytes) => {
        const dir = `/workspace/uploads/${platform}/${new Date().toISOString().slice(0, 10)}`;
        let path = `${dir}/${name}`;
        if (await this.hub.files.stat(path)) path = `${dir}/${Date.now().toString(36)}-${name}`;
        await this.hub.files.write(path, bytes);
        void this.hub.docs.refresh(false).catch(() => {});
        return path;
      },
      transcribe: async (bytes) => {
        if (!this.env.AI) throw new Error("Voice notes need the Workers AI binding.");
        return this.hub.media.whisper(bytes, "voice-note");
      },
    };
  }
}
