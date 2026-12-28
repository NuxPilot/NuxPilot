import { listIdentities } from "../../channels/identity";
import { sendVoice, telegramChatId } from "../../channels/telegram";
import { audioBytes, speakable, VOICE_MODEL, VOICE_MODES, VOICES, voiceSettings, type VoiceSettings, wantsVoice } from "../../channels/voice";
import { recordWorkersAi } from "../../usage";
import { HubService } from "./service";

/** Spoken replies in Telegram. */
export class VoiceReplies extends HubService {
  voice(): VoiceSettings {
    return voiceSettings(this.hub.channelStore.channelConfig().voice);
  }

  async setVoiceReplies(mode: string, voice: string): Promise<VoiceSettings> {
    if (!(VOICE_MODES as readonly string[]).includes(mode)) throw new Error("Unknown option");
    if (!VOICES.some((v) => v.id === voice)) throw new Error("Unknown voice");
    await this.hub.channelStore.saveChannelConfig("voice", { mode, voice });
    return this.voice();
  }

  /**
   * After a Telegram reply: read it aloud and send it as a voice message, when the owner's
   * setting asks for it. Never fails the turn; a problem shows on the Channels page.
   */
  async maybeVoiceReply(input: { threadId: string; userText: string; replyText: string }): Promise<void> {
    const settings = this.voice();
    if (!wantsVoice(settings.mode, input.userText)) return;
    const text = speakable(input.replyText);
    if (!text) return;
    try {
      await this.#speakToTelegram(input.threadId, text, settings.voice);
    } catch (err) {
      console.warn("[voice] reply failed", String(err));
      this.hub.channelStore.noteSendError("telegram", `Voice reply: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async #speakToTelegram(threadId: string, text: string, voice: string): Promise<void> {
    const telegram = this.hub.channelStore.telegramSettings();
    const chatId = telegramChatId(threadId);
    if (!telegram || !chatId) throw new Error("Telegram isn't connected.");
    if (!this.env.AI) throw new Error("Voice replies need the Workers AI binding.");
    const audio = await audioBytes(
      await this.env.AI.run(VOICE_MODEL, { text, speaker: voice as never, encoding: "opus", container: "ogg" }),
    );
    void recordWorkersAi(this.env, { userId: this.hub.name, agent: "voice-reply", model: VOICE_MODEL, units: { characters: text.length }, channel: "telegram" });
    await sendVoice(telegram.token, chatId, audio);
  }

  /** Settings → Channels → "Send a sample": hear the chosen voice in Telegram. */
  async sendVoiceSample(voice: string): Promise<void> {
    const accounts = (await listIdentities(this.env, this.hub.name)).filter((a) => a.platform === "telegram" && a.threadId);
    const latest = accounts.sort((a, b) => (b.lastInboundAt ?? 0) - (a.lastInboundAt ?? 0))[0];
    if (!latest?.threadId) throw new Error("Link your Telegram account first (see Link your account above).");
    const label = VOICES.find((v) => v.id === voice)?.label.split(" (")[0] ?? voice;
    await this.#speakToTelegram(latest.threadId, `Hi, I'm ${await this.hub.assistantName()}. This is the ${label} voice. Send me a voice note and I'll answer like this.`, voice);
  }
}
