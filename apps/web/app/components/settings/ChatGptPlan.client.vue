<script setup lang="ts">
import type { ChatGptStatus } from "@nuxpilot/engine/web-types";
import { useHub } from "~/composables/useHub";

/** Connecting the owner's ChatGPT plan, inside the model form. */
const props = defineProps<{ userId: string }>();
/** `list`: gets the plan's models. Null when nothing is connected. */
const emit = defineEmits<{ change: [list: (() => ReturnType<typeof hub.chatGptModels>) | null] }>();
const hub = useHub(props.userId);
const dialogs = useDialogs();
const assistant = useAssistantName();

const status = ref<ChatGptStatus | null>(null);
const loadError = ref("");
/** The OpenAI page of a sign-in that has started. */
const signIn = ref("");
const address = ref("");
const busy = ref<"" | "start" | "finish" | "disconnect">("");

function show(s: ChatGptStatus) {
  status.value = s;
  emit("change", s.connected ? () => hub.chatGptModels() : null);
}
onMounted(async () => {
  try {
    show(await hub.chatGptStatus());
  } catch (e) {
    loadError.value = errorText(e);
  }
});

async function start(other: boolean) {
  busy.value = "start";
  try {
    signIn.value = await hub.connectChatGpt(other);
    address.value = "";
  } catch (e) {
    dialogs.fail("Could not start the sign-in", errorText(e));
  } finally {
    busy.value = "";
  }
}

async function finish() {
  if (busy.value || !address.value.trim()) return;
  busy.value = "finish";
  try {
    show(await hub.finishChatGpt(address.value));
    signIn.value = "";
    dialogs.ok("ChatGPT connected", "Now choose a model.");
  } catch (e) {
    dialogs.fail("ChatGPT isn't connected", errorText(e));
  } finally {
    // The address holds a code that works once.
    address.value = "";
    busy.value = "";
  }
}

async function disconnect() {
  const ok = await dialogs.confirm({ title: "Disconnect ChatGPT?", description: "Its stored sign-in is deleted, and every job that uses your ChatGPT plan stops working until you connect it again or choose another model.", confirmLabel: "Disconnect", danger: true });
  if (!ok) return;
  busy.value = "disconnect";
  try {
    if (await hub.disconnectChatGpt()) dialogs.ok("ChatGPT disconnected");
    else dialogs.fail("Disconnected here, but OpenAI didn't confirm", "You can also remove NuxPilot in ChatGPT, under Settings → Usage.");
    show(await hub.chatGptStatus());
  } catch (e) {
    dialogs.fail("Could not disconnect", errorText(e));
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <div class="flex flex-col gap-3" data-chatgpt-plan>
    <UAlert v-if="loadError" color="error" variant="subtle" icon="i-lucide-circle-alert" :description="loadError" />
    <template v-else-if="status?.connected">
      <div class="flex flex-wrap items-center gap-2">
        <UBadge label="Connected" color="success" variant="subtle" />
        <span class="text-sm">{{ status.email }}</span>
        <UButton label="Disconnect" size="xs" color="neutral" variant="outline" :loading="busy === 'disconnect'" @click="disconnect" />
      </div>
      <p class="text-xs text-muted">
        Uses your plan's normal allowance.
        <ULink to="https://chatgpt.com/settings/usage" external target="_blank" class="text-primary">See your usage and set a limit for NuxPilot</ULink>.
      </p>
    </template>
    <template v-else-if="status && !signIn">
      <UAlert color="info" variant="subtle" icon="i-lucide-info" title="You need ChatGPT Plus or Pro" description="OpenAI doesn't let a free account be used in other apps." />
      <p class="text-sm text-muted">You sign in on OpenAI's website and allow NuxPilot to use your plan. NuxPilot can't see your ChatGPT conversations.</p>
      <p class="text-sm text-muted">By connecting, you agree that {{ assistant }} also uses your plan when you're not there, for the jobs you choose it for: messages from your apps, scheduled tasks, research and the nightly review.</p>
      <div class="flex flex-wrap gap-2">
        <UButton label="Continue with ChatGPT" color="neutral" :loading="busy === 'start'" @click="start(false)" />
        <UButton v-if="status.email" label="Use another account" color="neutral" variant="ghost" :disabled="busy === 'start'" @click="start(true)" />
      </div>
    </template>
    <template v-else-if="signIn">
      <ol class="list-decimal ps-5 text-sm flex flex-col gap-2">
        <li>
          <UButton :to="signIn" external target="_blank" label="Open the OpenAI sign-in" size="sm" color="neutral" variant="outline" trailing-icon="i-lucide-external-link" />
          <span class="block pt-1 text-muted">Sign in and allow NuxPilot to use your plan.</span>
        </li>
        <li>You then land on a page that <strong>can't be opened</strong>. That's expected. Copy its whole address, which starts with <code>http://127.0.0.1</code>.</li>
        <li>Paste it here:</li>
      </ol>
      <div class="flex gap-2">
        <!-- Inside the model form, so Enter must not save the model. -->
        <UInput v-model="address" placeholder="http://127.0.0.1:47615/auth/callback?code=…" autocomplete="off" class="flex-1" aria-label="Address of the page that can't be opened" @keydown.enter.prevent="finish" />
        <UButton label="Finish" :loading="busy === 'finish'" :disabled="!address.trim()" @click="finish" />
      </div>
      <div><UButton label="Cancel" size="xs" color="neutral" variant="link" class="p-0" @click="signIn = ''" /></div>
    </template>
  </div>
</template>
