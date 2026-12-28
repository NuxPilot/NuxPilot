<script setup lang="ts">
import type { VoiceSettings } from "@nuxpilot/engine/web-types";
import { ref } from "vue";

/** Voice replies are Telegram-only for now: it is the one app that shows them as voice messages. */
const props = defineProps<{ userId: string; linked: boolean }>();
const voice = defineModel<VoiceSettings>({ required: true });
const assistant = useAssistantName();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const busy = ref("");

const VOICE_MODES: { label: string; value: VoiceSettings["mode"] }[] = [
  { label: "Off: always reply in text", value: "off" },
  { label: "When I send a voice note", value: "voice-notes" },
  { label: "Always (text and voice)", value: "always" },
];
const VOICE_CHOICES: { label: string; value: VoiceSettings["voice"] }[] = [
  { label: "Luna (warm, female)", value: "luna" },
  { label: "Asteria (clear, female)", value: "asteria" },
  { label: "Athena (calm, female)", value: "athena" },
  { label: "Orion (approachable, male)", value: "orion" },
  { label: "Apollo (confident, male)", value: "apollo" },
  { label: "Arcas (natural, male)", value: "arcas" },
];

async function setVoice(change: Partial<VoiceSettings>) {
  const before = { ...voice.value };
  const next = { ...voice.value, ...change };
  if (next.mode === before.mode && next.voice === before.voice) return;
  voice.value = next;
  try {
    voice.value = await hub.setVoiceReplies(next.mode, next.voice);
  } catch (e) {
    voice.value = before;
    dialogs.fail("Could not save", errorText(e));
  }
}

async function voiceSample() {
  busy.value = "voice";
  try {
    await hub.sendVoiceSample(voice.value.voice);
    dialogs.ok("Sample sent", "Check your Telegram chat with the bot.");
  } catch (e) {
    dialogs.fail("Could not send the sample", errorText(e));
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <UPageCard
    title="Voice replies (Telegram)"
    :description="`${assistant} can read its replies aloud and send them as Telegram voice messages, as well as the text. Long replies are cut short in the voice message, and code and links stay in the text only. Voice notes you send are always transcribed, whatever this is set to. Uses Workers AI (Deepgram Aura 2, English), which costs a little per reply.`"
    variant="subtle"
  >
    <div class="flex flex-wrap items-center gap-2">
      <USelect
        :model-value="voice.mode"
        :items="VOICE_MODES"
        class="w-full sm:w-auto sm:min-w-64"
        aria-label="When to send voice replies"
        @update:model-value="setVoice({ mode: $event })"
      />
      <USelect
        :model-value="voice.voice"
        :items="VOICE_CHOICES"
        class="w-full sm:w-auto sm:min-w-56"
        aria-label="Voice"
        @update:model-value="setVoice({ voice: $event })"
      />
      <UButton
        label="Send a sample"
        icon="i-lucide-volume-2"
        color="neutral"
        variant="outline"
        :disabled="!linked"
        :loading="busy === 'voice'"
        @click="voiceSample"
      />
    </div>
    <p v-if="!linked" class="text-xs text-muted mt-2">Link your Telegram account (at the top of this page) to hear a sample.</p>
  </UPageCard>
</template>
