<script setup lang="ts">
import { transcribe } from "~/composables/usePilotChat";

/**
 * Speak instead of typing: record in the browser, the hub turns it into text (Whisper), and the
 * text lands in the message box to check before sending. Hidden where the browser can't record.
 */
const props = defineProps<{ userId: string; disabled?: boolean }>();
const emit = defineEmits<{ text: [value: string] }>();
const dialogs = useDialogs();

const MAX_SECONDS = 120;
const supported = ref(false);
const state = ref<"idle" | "recording" | "working">("idle");
const seconds = ref(0);
let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  supported.value = typeof window.MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
});
onBeforeUnmount(() => release());

function release() {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

async function start() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
    dialogs.fail(
      denied ? "Microphone blocked" : "No microphone found",
      denied ? "Allow microphone access for this site in your browser's address bar, then try again." : "Plug in or turn on a microphone, then try again.",
    );
    return;
  }
  chunks = [];
  recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => void finish();
  recorder.start();
  seconds.value = 0;
  state.value = "recording";
  timer = setInterval(() => {
    seconds.value++;
    if (seconds.value >= MAX_SECONDS) stop();
  }, 1000);
}

function stop() {
  if (recorder?.state === "recording") recorder.stop();
  release();
}

async function finish() {
  const audio = new Blob(chunks, { type: recorder?.mimeType || "audio/webm" });
  recorder = null;
  if (!audio.size) {
    state.value = "idle";
    return;
  }
  state.value = "working";
  try {
    const text = await transcribe(props.userId, audio);
    if (text) emit("text", text);
    else dialogs.fail("Nothing heard", "The recording had no speech in it. Try again a little closer to the mic.");
  } catch (e) {
    dialogs.fail("Couldn't turn that into text", errorText(e));
  } finally {
    state.value = "idle";
  }
}

const label = computed(() =>
  state.value === "recording" ? `Stop recording (${seconds.value}s of ${MAX_SECONDS}s)` : state.value === "working" ? "Turning speech into text…" : "Speak your message",
);
</script>

<template>
  <UTooltip v-if="supported" :text="label">
    <UButton
      :icon="state === 'recording' ? 'i-lucide-square' : 'i-lucide-mic'"
      :color="state === 'recording' ? 'error' : 'neutral'"
      :variant="state === 'recording' ? 'soft' : 'ghost'"
      :loading="state === 'working'"
      :disabled="disabled && state === 'idle'"
      :aria-label="label"
      :aria-pressed="state === 'recording'"
      @click="state === 'recording' ? stop() : state === 'idle' ? start() : undefined"
    >
      <span v-if="state === 'recording'" class="text-xs tabular-nums">{{ seconds }}s</span>
    </UButton>
  </UTooltip>
</template>
